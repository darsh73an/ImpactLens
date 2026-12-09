import { posix } from "node:path";

import { sourceLimit, SourceParseError } from "./types.js";
import type { RepositoryFile } from "./types.js";

export const parserLimits = {
  maxFiles: 2_000,
  maxPathBytes: 1_024,
  maxPathSegments: 64,
  maxFileBytes: 512 * 1_024,
  maxJsonBytes: 64 * 1_024,
  maxTreeBytes: 8 * 1_024 * 1_024,
  maxDiagnostics: 200,
  maxSymbols: 20_000,
  maxSymbolBytes: 16 * 1_024 * 1_024,
  maxDependencies: 20_000,
  maxDependencyBytes: 8 * 1_024 * 1_024,
  maxUncertainDependencies: 4_000,
  maxUncertainDependencyBytes: 2 * 1_024 * 1_024,
  maxBindingSteps: 200_000,
  timeoutMs: 5_000,
} as const;

export const repositoryRoot = "/repository";

export function supportedSource(path: string): boolean {
  return /\.(?:[cm]?[jt]s|[jt]sx)$/u.test(path);
}

function jsonFile(path: string): boolean {
  return path.endsWith(".json");
}

/** Apply the input budget before copying any repository data to the compiler worker. */
export function selectCompilerFiles(files: unknown): RepositoryFile[] {
  if (!Array.isArray(files)) throw new SourceParseError("INVALID_SOURCE_TREE");
  if (files.length > parserLimits.maxFiles)
    sourceLimit("source-files", files.length, parserLimits.maxFiles);

  const inputs: readonly unknown[] = files;
  const selected: RepositoryFile[] = [];
  const paths = new Set<string>();
  let totalBytes = 0;
  for (const input of inputs) {
    if (
      !input ||
      typeof input !== "object" ||
      !("path" in input) ||
      typeof input.path !== "string" ||
      !("text" in input) ||
      typeof input.text !== "string"
    ) {
      throw new SourceParseError("INVALID_SOURCE_TREE");
    }
    const { path, text } = input;
    if (path.length > parserLimits.maxPathBytes)
      sourceLimit("source-path-length", path.length, parserLimits.maxPathBytes);
    const pathBytes = Buffer.byteLength(path);
    if (pathBytes > parserLimits.maxPathBytes)
      sourceLimit("source-path-bytes", pathBytes, parserLimits.maxPathBytes);
    const segments = path.split("/");
    // TypeScript also recognizes drive paths, URL schemes and backslashes. Git paths here are POSIX.
    if (
      // eslint-disable-next-line no-control-regex
      /[\\:\x00-\x1f\x7f-\x9f]/u.test(path) ||
      segments.some((s) => !s || s === "." || s === "..")
    ) {
      throw new SourceParseError("INVALID_SOURCE_TREE");
    }
    if (segments.length > parserLimits.maxPathSegments)
      sourceLimit("source-path-segments", segments.length, parserLimits.maxPathSegments);
    if (paths.has(path)) throw new SourceParseError("INVALID_SOURCE_TREE");
    paths.add(path);

    if (segments.includes(".git") || segments.includes("node_modules")) continue;
    const isJson = jsonFile(path);
    if (!isJson && !supportedSource(path)) continue;
    const maxBytes = isJson ? parserLimits.maxJsonBytes : parserLimits.maxFileBytes;
    if (text.length > maxBytes) sourceLimit("source-file-length", text.length, maxBytes);
    const bytes = Buffer.byteLength(text);
    totalBytes += bytes;
    if (bytes > maxBytes) sourceLimit("source-file-bytes", bytes, maxBytes);
    if (totalBytes > parserLimits.maxTreeBytes)
      sourceLimit("source-tree-bytes", totalBytes, parserLimits.maxTreeBytes);
    if (text.includes("\0")) throw new SourceParseError("INVALID_SOURCE_TREE");
    selected.push({ path, text });
  }

  // A regular Git tree cannot contain a path as both a file and a directory.
  for (const path of paths) {
    for (let parent = posix.dirname(path); parent !== "."; parent = posix.dirname(parent)) {
      if (paths.has(parent)) throw new SourceParseError("INVALID_SOURCE_TREE");
    }
  }
  return selected;
}

function absolutePath(path: string): string {
  return posix.resolve(repositoryRoot, path);
}

export function repositoryPath(path: string): string | undefined {
  const absolute = absolutePath(path);
  return absolute.startsWith(`${repositoryRoot}/`)
    ? absolute.slice(repositoryRoot.length + 1)
    : undefined;
}

type Directory = { files: string[]; directories: string[] };

/** All compiler lookups are backed by this tree. There is no disk or network fallback. */
export function createRepositoryHost(files: readonly RepositoryFile[]) {
  const entries = new Map<string, string>();
  const directories = new Map<string, Directory>([
    [repositoryRoot, { files: [], directories: [] }],
  ]);

  function directory(path: string): Directory {
    const existing = directories.get(path);
    if (existing) return existing;

    const created: Directory = { files: [], directories: [] };
    directories.set(path, created);
    directory(posix.dirname(path)).directories.push(posix.basename(path));
    return created;
  }

  for (const { path, text } of files) {
    const absolute = absolutePath(path);
    entries.set(absolute, text);
    directory(posix.dirname(absolute)).files.push(posix.basename(absolute));
  }

  return {
    fileExists: (path: string) => entries.has(absolutePath(path)),
    readFile: (path: string) => entries.get(absolutePath(path)),
    directoryExists: (path: string) => directories.has(absolutePath(path)),
    getDirectories: (path: string) => directories.get(absolutePath(path))?.directories ?? [],
    getFileSystemEntries: (path: string) =>
      directories.get(absolutePath(path)) ?? { files: [], directories: [] },
    getCurrentDirectory: () => repositoryRoot,
    realpath: absolutePath,
  };
}
