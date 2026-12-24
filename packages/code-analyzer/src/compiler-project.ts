import { posix } from "node:path";

import ts from "typescript";

import { isCommonJsRequire } from "./compiler-bindings.js";
import { readCompilerProjects, withinRepository } from "./compiler-config.js";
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

/** Runs inside the compiler worker. Keep the Program here for subsequent AST work. */
export function createTypeScriptProject(
  files: readonly RepositoryFile[],
  additionalRootPaths: readonly string[] = [],
) {
  const tree = createRepositoryHost(files);
  const project = readCompilerProjects(tree, files);
  const { options, optionsFor, packages } = project;
  const caches = new Map<ts.CompilerOptions, ts.ModuleResolutionCache>();

  function resolveModule(name: string, from: string, mode: ts.ResolutionMode) {
    const localOptions = optionsFor(from);
    const relative = ts.isExternalModuleNameRelative(name);
    if (
      (relative && !withinRepository(posix.dirname(from), name)) ||
      project.blocksAlias(from, name)
    ) {
      return {
        options: localOptions,
        failure: "outside-repository" as const,
        resolution: { resolvedModule: undefined },
      };
    }
    let cache = caches.get(localOptions);
    if (!cache) {
      cache = ts.createModuleResolutionCache(repositoryRoot, (path) => path, localOptions);
      caches.set(localOptions, cache);
    }
    const resolution = ts.resolveModuleName(name, from, localOptions, tree, cache, undefined, mode);
    if (resolution.resolvedModule) return { options: localOptions, resolution };

    const packageMatch = packages.size ? /^(?:@[^/]+\/)?[^/]+/u.exec(name)?.[0] : undefined;
    if (packageMatch && packages.has(packageMatch)) {
      const workspace = packages.get(packageMatch);
      if (name === packageMatch && workspace) {
        const local = ts.resolveModuleName(
          workspace,
          from,
          localOptions,
          tree,
          cache,
          undefined,
          mode,
        );
        if (local.resolvedModule) {
          // The internal lookup may end in .ts even when the actual specifier does not.
          const resolvedModule = { ...local.resolvedModule, resolvedUsingTsExtension: false };
          return { options: localOptions, resolution: { ...local, resolvedModule } };
        }
      }
      return { options: localOptions, failure: "unsupported-resolution" as const, resolution };
    }
    return {
      options: localOptions,
      failure: name.startsWith("#") ? ("unsupported-resolution" as const) : undefined,
      resolution,
    };
  }

  const host = {
    ...tree,
    resolveRepositoryModule: resolveModule,
    moduleMode: (source: ts.SourceFile, literal: ts.StringLiteralLike) =>
      ts.getModeForUsageLocation(source, literal, optionsFor(source.fileName)),
  };
  const compilerHost: ts.CompilerHost = {
    ...host,
    getSourceFile: (path, target) => {
      const source = host.readFile(path);
      return source === undefined ? undefined : ts.createSourceFile(path, source, target, true);
    },
    resolveModuleNameLiterals: (literals, from, _reference, _options, source) =>
      literals.map(
        (literal) => resolveModule(literal.text, from, host.moduleMode(source, literal)).resolution,
      ),
    getDefaultLibFileName: () => "",
    getNewLine: () => "\n",
    useCaseSensitiveFileNames: () => true,
    getCanonicalFileName: (path) => path,
    writeFile: () => {
      throw new Error("The compiler host is read-only.");
    },
  };
  const rootNames = [
    ...new Set([...project.rootNames, ...additionalRootPaths.map(host.realpath)]),
  ].sort();
  let program = ts.createProgram({ rootNames, options, host: compilerHost });
  const requireRoots = new Set<string>();
  // TypeScript already follows JavaScript require calls. Supply one bounded pass of
  // additional roots for literal requires in indexed TypeScript source.
  for (const source of program.getSourceFiles()) {
    if (
      source.isDeclarationFile ||
      !/\.[cm]?tsx?$/u.test(source.fileName) ||
      !source.text.includes("require")
    )
      continue;
    const checker = program.getTypeChecker();
    const pending: ts.Node[] = [source];
    while (pending.length) {
      const node = pending.pop();
      if (!node) break;
      if (
        ts.isCallExpression(node) &&
        isCommonJsRequire(node.expression, checker) &&
        node.arguments.length === 1
      ) {
        const argument = node.arguments[0];
        if (ts.isStringLiteralLike(argument)) {
          const { resolvedModule } = resolveModule(
            argument.text,
            source.fileName,
            ts.ModuleKind.CommonJS,
          ).resolution;
          const path = resolvedModule?.resolvedFileName;
          if (path && repositoryPath(path) && supportedSource(path) && !program.getSourceFile(path))
            requireRoots.add(path);
        }
      }
      node.forEachChild((child) => {
        pending.push(child);
      });
    }
  }
  if (requireRoots.size) {
    program = ts.createProgram({
      rootNames: [...rootNames, ...[...requireRoots].sort()],
      options,
      host: compilerHost,
      oldProgram: program,
    });
  }
  return { program, host, project, files, rootNames };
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
  testPaths?: readonly string[],
  legacyConstruction = false,
): CompilerResult {
  const { program, project: configs } = project;
  const { config } = configs;
  const skipped: string[] = [];
  const indexedFiles: [ts.SourceFile, TypeScriptParseResult["files"][number]][] = [];
  const roots = new Set(project.rootNames);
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

  diagnostics.push(...configs.warnings);
  let diagnosticsTruncated =
    addDiagnostics(configs.diagnostics, "configuration") || configs.warningsTruncated;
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
          project.files,
          new Set(testPaths),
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
    legacyConstruction,
  );
  if (!routes) return { ...indexed, ...dependencies };
  return { ...indexed, ...dependencies, ...routes.collect(index.declarations) };
}
