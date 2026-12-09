import { posix } from "node:path";

import ts from "typescript";

import {
  createRepositoryHost,
  parserLimits,
  repositoryPath,
  repositoryRoot,
  supportedSource,
} from "./repository-files.js";
import type { ParseDiagnostic, RepositoryFile, TypeScriptParseResult } from "./types.js";

export type RepositoryHost = ReturnType<typeof createRepositoryHost>;
const maxProjects = 32;
const maxConfigReads = 256;

// Use the pinned compiler's matcher with the virtual tree, without consulting ts.sys.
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

export function withinRepository(directory: string, reference: string) {
  // eslint-disable-next-line no-control-regex
  if (!reference || reference.startsWith("/") || /[\\:\x00-\x1f\x7f-\x9f]/u.test(reference)) return;
  const parts = directory === repositoryRoot ? [] : repositoryPath(directory)?.split("/");
  if (!parts) return;
  for (const part of reference.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!parts.length) return;
      parts.pop();
    } else if (part === "node_modules" || part === ".git") return;
    else parts.push(part);
  }
  return posix.join(repositoryRoot, ...parts);
}

export function matchesModulePattern(name: string, pattern: string) {
  const wildcard = pattern.indexOf("*");
  if (wildcard < 0) return name === pattern;
  const prefix = pattern.slice(0, wildcard);
  const suffix = pattern.slice(wildcard + 1);
  return (
    name.length >= prefix.length + suffix.length && name.startsWith(prefix) && name.endsWith(suffix)
  );
}

function compilerOptions(parsed?: ts.ParsedCommandLine): ts.CompilerOptions {
  return {
    ...parsed?.options,
    allowJs: true,
    noEmit: true,
    noLib: true,
    lib: undefined,
    types: [],
    typeRoots: [],
    plugins: undefined,
    traceResolution: false,
    maxNodeModuleJsDepth: 0,
  };
}

export function readCompilerProjects(host: RepositoryHost, files: readonly RepositoryFile[]) {
  const directories = new Map<string, string>();
  const manifests = new Set<string>();
  for (const { path } of files) {
    const name = posix.basename(path);
    const directory = posix.dirname(host.realpath(path));
    if (name === "package.json") manifests.add(directory);
    if (name === "tsconfig.json" || (name === "jsconfig.json" && !directories.has(directory)))
      directories.set(directory, host.realpath(path));
  }

  const warnings: ParseDiagnostic[] = [];
  let warningsTruncated = false;
  function warn(code: string, path?: string) {
    if (warnings.length >= parserLimits.maxDiagnostics) {
      warningsTruncated = true;
      return;
    }
    warnings.push({ phase: "configuration", code, severity: "warning", ...(path && { path }) });
  }
  const diagnostics: ts.Diagnostic[] = [];
  function recordDiagnostics(entries: readonly ts.Diagnostic[]) {
    const room = parserLimits.maxDiagnostics - diagnostics.length;
    diagnostics.push(...entries.slice(0, room));
    if (entries.length > room) warningsTruncated = true;
  }
  const parsedPaths = new Set<string>();
  const extendedConfigs = new Map();
  const configsRead = new Set<string>();
  const exceeded = new Set<"configs" | "projects">();
  const jsonHost: ts.ParseConfigFileHost = {
    ...host,
    readFile: (file) => {
      const path = repositoryPath(file);
      if (!path || !host.fileExists(file)) return;
      if (configsRead.size >= maxConfigReads && !configsRead.has(path)) {
        exceeded.add("configs");
        return;
      }
      configsRead.add(path);
      return host.readFile(file);
    },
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
      recordDiagnostics([diagnostic]);
    },
  };
  const projects = new Map<
    string,
    {
      options: ts.CompilerOptions;
      parsed?: ts.ParsedCommandLine;
      blocked?: boolean;
      blockedAliases?: string[];
    }
  >();
  const active = new Set<string>();

  function visit(file: string) {
    const path = repositoryPath(file);
    if (!path) return;
    if (active.has(file)) {
      warn("PROJECT_REFERENCE_CYCLE", path);
      return;
    }
    if (parsedPaths.has(file)) return;
    const directory = posix.dirname(file);
    if (parsedPaths.size >= maxProjects) {
      exceeded.add("projects");
      if (!projects.has(directory))
        projects.set(directory, { options: compilerOptions(), blocked: true });
      return;
    }
    if (projects.has(directory)) {
      warn("PROJECT_CONFIG_CONFLICT", path);
      return;
    }
    parsedPaths.add(file);
    active.add(file);
    const { error } = ts.readConfigFile(file, (path) => jsonHost.readFile(path));
    if (error) recordDiagnostics([error]);
    const parsed = error
      ? undefined
      : ts.getParsedCommandLineOfConfigFile(file, { allowJs: true }, jsonHost, extendedConfigs);
    recordDiagnostics(parsed?.errors ?? []);
    const options = compilerOptions(parsed);
    // TypeScript 6 still supports baseUrl in existing config files.
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    const baseUrl = options.baseUrl;
    const aliasRoot =
      typeof baseUrl === "string"
        ? baseUrl
        : typeof options.pathsBasePath === "string"
          ? options.pathsBasePath
          : directory;
    const invalidBase = repositoryRoot !== aliasRoot && !repositoryPath(aliasRoot);
    const blockedAliases: string[] = [];
    if (invalidBase) {
      warn("PROJECT_ALIAS_OUTSIDE_REPOSITORY", path);
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      options.baseUrl = undefined;
    }
    if (options.paths) {
      options.paths = Object.fromEntries(
        Object.entries(options.paths).filter(([pattern, targets]) => {
          if (!Array.isArray(targets) || targets.some((target) => typeof target !== "string")) {
            warn("PROJECT_ALIASES_UNSUPPORTED", path);
            return false;
          }
          if (invalidBase || targets.some((target) => !withinRepository(aliasRoot, target))) {
            warn("PROJECT_ALIAS_OUTSIDE_REPOSITORY", path);
            blockedAliases.push(pattern);
            return false;
          }
          return true;
        }),
      );
    }
    projects.set(directory, { options, parsed, blockedAliases });
    if (Array.isArray(parsed?.options.plugins) && parsed.options.plugins.length)
      warn("COMPILER_PLUGINS_IGNORED", path);

    const raw: unknown = parsed?.raw;
    const references =
      raw && typeof raw === "object" && "references" in raw ? raw.references : undefined;
    if (Array.isArray(references)) {
      for (const entry of references as unknown[]) {
        const reference =
          entry && typeof entry === "object" && "path" in entry && typeof entry.path === "string"
            ? withinRepository(directory, entry.path)
            : undefined;
        const target =
          reference &&
          (reference.endsWith(".json") ? reference : posix.join(reference, "tsconfig.json"));
        if (target && host.fileExists(target)) visit(target);
        else warn("PROJECT_REFERENCE_UNAVAILABLE", path);
      }
    }
    active.delete(file);
  }

  const rootPath = directories.get(repositoryRoot);
  if (rootPath) visit(rootPath);
  const candidates = [...directories].sort(
    ([left], [right]) =>
      Number(manifests.has(right)) - Number(manifests.has(left)) ||
      left.split("/").length - right.split("/").length ||
      (left < right ? -1 : 1),
  );
  for (const [directory, file] of candidates) {
    if (!projects.has(directory)) visit(file);
  }
  if (exceeded.has("projects")) warn("PROJECT_SELECTION_LIMIT");
  if (exceeded.has("configs")) warn("PROJECT_CONFIG_READ_LIMIT");

  const root = projects.get(repositoryRoot);
  const options = root?.options ?? compilerOptions();
  const configPath = rootPath && repositoryPath(rootPath);
  const config: TypeScriptParseResult["config"] = configPath
    ? { path: configPath, status: root?.parsed ? "loaded" : "fallback" }
    : null;

  type Project = NonNullable<ReturnType<typeof projects.get>>;
  const owners = new Map<string, Project | null>();
  function projectAt(file: string) {
    const parent = posix.dirname(file);
    const cached = owners.get(parent);
    if (cached !== undefined) return cached;
    let owner: Project | null = null;
    for (
      let directory = parent;
      directory.startsWith(repositoryRoot);
      directory = posix.dirname(directory)
    ) {
      const project = projects.get(directory);
      if (project) {
        owner = project;
        break;
      }
    }
    owners.set(parent, owner);
    return owner;
  }

  const roots = new Set<string>();
  for (const { parsed } of projects.values()) {
    for (const file of parsed?.fileNames ?? []) {
      // An overlapping parent include must not re-add sources excluded by a nearer config.
      const enclosing = projectAt(file);
      if (repositoryPath(file) && (!enclosing || enclosing.parsed === parsed)) roots.add(file);
    }
  }
  for (const { path } of files) {
    if (!supportedSource(path)) continue;
    const file = host.realpath(path);
    const project = projectAt(file);
    if (!project?.parsed && !project?.blocked) roots.add(file);
  }

  // The shared Program uses root language/checker settings, while nested resolution uses local options.
  // Only warn about explicit settings that can change static binding and declaration semantics.
  const settingKeys = [
    "jsx",
    "moduleDetection",
    "preserveConstEnums",
    "isolatedModules",
    "verbatimModuleSyntax",
    "experimentalDecorators",
  ] as const;
  for (const [directory, project] of projects) {
    if (project === root) continue;
    if (
      settingKeys.some(
        (key) => project.options[key] !== undefined && project.options[key] !== options[key],
      )
    )
      warn(
        "NESTED_COMPILER_OPTIONS_UNSUPPORTED",
        repositoryPath(
          typeof project.options.configFilePath === "string"
            ? project.options.configFilePath
            : directory,
        ),
      );
  }

  return {
    config,
    options,
    rootNames: [...roots].sort(),
    diagnostics,
    warnings,
    packages: workspacePackages(host, files, warn),
    get warningsTruncated() {
      return warningsTruncated;
    },
    optionsFor: (file: string) => projectAt(file)?.options ?? options,
    blocksAlias: (file: string, name: string) =>
      projectAt(file)?.blockedAliases?.some((pattern) => matchesModulePattern(name, pattern)),
  };
}

/** Explicit npm workspace entries only. Package export maps and build output are not emulated. */
function workspacePackages(
  host: RepositoryHost,
  files: readonly RepositoryFile[],
  warn: (code: string, path: string) => void,
) {
  function manifest(path: string) {
    const text = host.readFile(path);
    if (!text) return;
    try {
      const json: unknown = JSON.parse(text);
      if (json && typeof json === "object" && !Array.isArray(json))
        return json as Record<string, unknown>;
    } catch {
      // Malformed package metadata cannot establish a local workspace package.
    }
  }
  const workspaces = manifest("package.json")?.workspaces;
  const packages = Array.isArray(workspaces)
    ? workspaces
    : workspaces && typeof workspaces === "object" && "packages" in workspaces
      ? workspaces.packages
      : undefined;
  const patterns = Array.isArray(packages)
    ? packages.slice(0, maxProjects).flatMap((entry: unknown) => {
        if (typeof entry !== "string") return [];
        const wildcard = entry.endsWith("/*");
        const path = withinRepository(repositoryRoot, wildcard ? entry.slice(0, -2) : entry);
        return path && !path.includes("*") ? [{ path, wildcard }] : [];
      })
    : [];
  if (workspaces !== undefined && (!Array.isArray(packages) || patterns.length !== packages.length))
    warn("WORKSPACE_PATTERNS_UNSUPPORTED", "package.json");
  const entries = new Map<string, string | undefined>();
  if (!patterns.length) return entries;
  for (const { path } of files) {
    if (!path.endsWith("/package.json")) continue;
    const directory = posix.dirname(host.realpath(path));
    if (
      !patterns.some(
        ({ path, wildcard }) => path === (wildcard ? posix.dirname(directory) : directory),
      )
    )
      continue;
    const config = manifest(path);
    const name = config?.name;
    if (typeof name !== "string" || !/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/u.test(name)) continue;
    if (entries.has(name)) {
      entries.set(name, undefined);
      continue;
    }
    const entry =
      config?.exports !== undefined || config?.module !== undefined
        ? undefined
        : typeof config?.main === "string"
          ? withinRepository(directory, config.main)
          : posix.join(directory, "index");
    entries.set(name, entry?.startsWith(`${directory}/`) ? entry : undefined);
  }
  return entries;
}
