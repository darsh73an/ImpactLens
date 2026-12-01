import ts from "typescript";

import { resolveTypeScriptDependencies } from "./compiler-dependencies.js";
import { prepareTypeScriptRoutes } from "./compiler-routes.js";
import { createSymbolIndex } from "./compiler-symbols.js";
import {
  createRepositoryHost,
  parserLimits,
  repositoryPath,
  repositoryRoot,
  supportedSource,
} from "./repository-files.js";
import type {
  CompilerRequest,
  CompilerResult,
  ParseDiagnostic,
  RepositoryFile,
  SourceRevision,
  TypeScriptParseResult,
} from "./types.js";

type RepositoryHost = ReturnType<typeof createRepositoryHost>;

// The pinned compiler uses this matcher for ts.sys.readDirectory. Reuse its glob semantics
// with our own directory listing so config discovery never needs ts.sys or a checkout.
const { matchFiles } = ts as typeof ts & {
  matchFiles: (
    path: string,
    extensions: readonly string[],
    excludes: readonly string[] | undefined,
    includes: readonly string[],
    useCaseSensitiveFileNames: boolean,
    currentDirectory: string,
    depth: number | undefined,
    getEntries: RepositoryHost["getFileSystemEntries"],
    realpath: RepositoryHost["realpath"],
  ) => string[];
};

function readProjectConfig(host: RepositoryHost) {
  const configPath = ["tsconfig.json", "jsconfig.json"].find((path) => host.fileExists(path));
  if (!configPath) return { config: null };

  const fileName = host.realpath(configPath);
  const { error } = ts.readConfigFile(fileName, host.readFile);
  const diagnostics: ts.Diagnostic[] = error ? [error] : [];
  const jsonHost: ts.ParseConfigFileHost = {
    ...host,
    useCaseSensitiveFileNames: true,
    readDirectory: (path, extensions, excludes, includes, depth) =>
      matchFiles(
        path,
        extensions,
        excludes,
        includes,
        true,
        repositoryRoot,
        depth,
        host.getFileSystemEntries,
        host.realpath,
      ),
    onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
      diagnostics.push(diagnostic);
    },
  };
  const parsed = error
    ? undefined
    : ts.getParsedCommandLineOfConfigFile(fileName, { allowJs: true }, jsonHost, new Map());

  return {
    config: { path: configPath, status: parsed ? ("loaded" as const) : ("fallback" as const) },
    parsed,
    diagnostics,
  };
}

/** Runs inside the compiler worker. Keep the Program here for subsequent AST work. */
export function createTypeScriptProject(
  files: readonly RepositoryFile[],
  additionalRootPaths: readonly string[] = [],
) {
  const host = createRepositoryHost(files);
  const { config, parsed, diagnostics = [] } = readProjectConfig(host);
  const rootNames = parsed
    ? additionalRootPaths.length
      ? [...new Set([...parsed.fileNames, ...additionalRootPaths.map(host.realpath).sort()])]
      : parsed.fileNames
    : files
        .filter(({ path }) => supportedSource(path))
        .map(({ path }) => host.realpath(path))
        .sort();
  const options = Object.assign(parsed?.options ?? {}, {
    allowJs: true,
    noEmit: true,
    noLib: true,
    lib: undefined,
    types: [],
    typeRoots: [],
    plugins: undefined,
    traceResolution: false,
    maxNodeModuleJsDepth: 0,
  } satisfies ts.CompilerOptions);
  const compilerHost: ts.CompilerHost = {
    ...host,
    getSourceFile: (path, target) => {
      const source = host.readFile(path);
      return source === undefined ? undefined : ts.createSourceFile(path, source, target, true);
    },
    getDefaultLibFileName: () => "",
    getNewLine: () => "\n",
    useCaseSensitiveFileNames: () => true,
    getCanonicalFileName: (path) => path,
    writeFile: () => {
      throw new Error("The compiler host is read-only.");
    },
  };
  const program = ts.createProgram({ rootNames, options, host: compilerHost });
  return { program, host, config, parsed, diagnostics, files };
}

const severities = {
  [ts.DiagnosticCategory.Error]: "error",
  [ts.DiagnosticCategory.Warning]: "warning",
  [ts.DiagnosticCategory.Suggestion]: "suggestion",
  [ts.DiagnosticCategory.Message]: "message",
} as const;

function sanitizeDiagnostic(
  diagnostic: ts.Diagnostic,
  phase: ParseDiagnostic["phase"],
): ParseDiagnostic {
  const sanitized: ParseDiagnostic = {
    phase,
    code: diagnostic.code,
    severity: severities[diagnostic.category],
  };
  const { file, start } = diagnostic;
  if (file && start !== undefined) {
    const path = repositoryPath(file.fileName);
    if (path) {
      const { line, character } = file.getLineAndCharacterOfPosition(start);
      Object.assign(sanitized, { path, line: line + 1, column: character + 1 });
    }
  }
  return sanitized;
}

export function describeTypeScriptProject(
  project: ReturnType<typeof createTypeScriptProject>,
  revision?: SourceRevision,
  operation?: CompilerRequest["operation"],
): CompilerResult {
  const { program, config, parsed } = project;
  const skipped: string[] = [];
  const indexedFiles: [ts.SourceFile, TypeScriptParseResult["files"][number]][] = [];
  const roots = new Set(program.getRootFileNames());
  const sources = program
    .getSourceFiles()
    .filter((source) => supportedSource(source.fileName))
    .sort((a, b) => (a.fileName < b.fileName ? -1 : Number(a.fileName > b.fileName)));
  const files: TypeScriptParseResult["files"][number][] = [];
  const diagnostics: ParseDiagnostic[] = [];

  function addDiagnostics(values: readonly ts.Diagnostic[], phase: ParseDiagnostic["phase"]) {
    const remaining = parserLimits.maxDiagnostics - diagnostics.length;
    for (const value of values.slice(0, remaining)) {
      diagnostics.push(sanitizeDiagnostic(value, phase));
    }
    return values.length > remaining;
  }

  if (parsed?.projectReferences?.length) {
    diagnostics.push({
      phase: "configuration",
      code: "PROJECT_REFERENCES_IGNORED",
      severity: "warning",
    });
  }
  let diagnosticsTruncated = addDiagnostics(project.diagnostics, "configuration");
  diagnosticsTruncated =
    addDiagnostics(parsed?.errors ?? [], "configuration") || diagnosticsTruncated;
  diagnosticsTruncated =
    addDiagnostics(program.getOptionsDiagnostics(), "configuration") || diagnosticsTruncated;

  for (const source of sources) {
    const path = repositoryPath(source.fileName);
    if (!path) continue;
    const file: TypeScriptParseResult["files"][number] = {
      path,
      language: /\.(?:[cm]?js|jsx)$/u.test(path) ? "javascript" : "typescript",
      jsx: path.endsWith(".jsx") || path.endsWith(".tsx"),
      declaration: source.isDeclarationFile,
      root: roots.has(source.fileName),
    };
    files.push(file);
    if (!diagnosticsTruncated || revision) {
      const syntax = program.getSyntacticDiagnostics(source);
      if (!diagnosticsTruncated) diagnosticsTruncated = addDiagnostics(syntax, "syntax");
      if (revision) {
        if (syntax.some((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error)) {
          skipped.push(path);
        } else {
          indexedFiles.push([source, file]);
        }
      }
    }
  }
  const result = { config, files, diagnostics, diagnosticsTruncated };
  if (!revision) return result;
  const indexedSources = new Map(indexedFiles.map(([source, { path }]) => [source, path]));
  const routes =
    operation === "routes"
      ? prepareTypeScriptRoutes(
          program,
          project.host,
          indexedSources,
          project.files.map(({ path }) => path),
        )
      : undefined;
  const index = createSymbolIndex(program, revision, !!operation, routes?.callbacks);
  for (const path of skipped) index.skipFile(path);
  for (const [source, file] of indexedFiles) index.addFile(source, file);
  const indexed = { ...result, ...index.result };
  if (!operation) return indexed;
  const dependencies = resolveTypeScriptDependencies(
    program,
    project.host,
    index.declarations,
    indexedSources,
  );
  if (!routes) return { ...indexed, ...dependencies };
  return { ...indexed, ...dependencies, ...routes.collect(index.declarations) };
}
