import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

import { parserLimits, selectCompilerFiles, supportedSource } from "./repository-files.js";
import { sourceLimit, SourceParseError } from "./types.js";
import type {
  CompilerReply,
  CompilerRequest,
  CompilerResult,
  RepositoryFile,
  RouteAnalyzer,
  SourceRevision,
  TypeScriptParseResult,
} from "./types.js";

export { SourceParseError };
export { parserLimits };
export type {
  ApiRoute,
  DependencyAnalyzer,
  DependencyEndpoint,
  DependencyEvidence,
  DependencyIndex,
  DependencyKind,
  DependencyUncertainty,
  LanguageAnalyzer,
  ParseDiagnostic,
  ParsedSource,
  ParseResult,
  RepositoryFile,
  RouteAnalyzer,
  RouteIndex,
  RouteObservation,
  RouteSource,
  SourcePosition,
  SourceRange,
  SourceRevision,
  SourceSymbol,
  StaticDependency,
  SymbolAnalyzer,
  SymbolIndex,
  SymbolKind,
  TypeScriptParseResult,
} from "./types.js";

function runCompiler(request: CompilerRequest): Promise<CompilerResult> {
  const fromSource = import.meta.url.endsWith(".ts");
  const entry = new URL(
    fromSource ? "./compiler-worker.dev.mjs" : "./compiler-worker.js",
    import.meta.url,
  );
  return new Promise((resolve, reject) => {
    const worker = new Worker(entry, {
      workerData: request,
      execArgv: [],
      env: fromSource
        ? {
            TSX_DISABLE_CACHE: "1",
            TSX_TSCONFIG_PATH: fileURLToPath(new URL("../tsconfig.json", import.meta.url)),
          }
        : {},
      stdout: true,
      stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 },
    });
    worker.stdout.resume();
    worker.stderr.resume();

    let reply: CompilerReply | undefined;
    let failure: SourceParseError | undefined;
    const timer = setTimeout(() => {
      failure = new SourceParseError("PARSER_TIMEOUT");
      void worker.terminate().catch(() => {});
    }, parserLimits.timeoutMs);

    worker.once("message", (message: CompilerReply) => {
      reply = message;
    });
    worker.on("error", (error: NodeJS.ErrnoException) => {
      failure ??= new SourceParseError(
        error.code === "ERR_WORKER_OUT_OF_MEMORY" ? "PARSER_LIMIT" : "PARSER_FAILED",
      );
    });
    worker.once("exit", (code) => {
      clearTimeout(timer);
      if (code === 0 && reply && !failure) {
        if ("result" in reply) resolve(reply.result);
        else reject(new SourceParseError(reply.error, reply.limit));
      } else reject(failure ?? new SourceParseError("PARSER_FAILED"));
    });
  });
}

export const maxCoordinatedCompilerRequests = 8;

let parsing = false;
const compilerWaiters: (() => void)[] = [];

async function analyze(
  files: readonly RepositoryFile[],
  revision?: SourceRevision,
  operation?: CompilerRequest["operation"],
  additionalRootPaths?: readonly string[],
  waitForCompiler = false,
  excludeTestRoutes = false,
  legacyConstruction = false,
) {
  if (parsing) {
    if (!waitForCompiler || compilerWaiters.length >= maxCoordinatedCompilerRequests - 1)
      throw new SourceParseError("PARSER_BUSY");
    await new Promise<void>((resolve) => {
      compilerWaiters.push(resolve);
    });
  } else {
    parsing = true;
  }
  try {
    const selected = selectCompilerFiles(files);
    if (additionalRootPaths && additionalRootPaths.length > parserLimits.maxFiles) {
      sourceLimit("source-files", additionalRootPaths.length, parserLimits.maxFiles);
    }
    if (!additionalRootPaths?.length)
      return await runCompiler({ files: selected, revision, operation, legacyConstruction });
    const requestedRoots = new Set(additionalRootPaths);
    return await runCompiler({
      files: selected,
      revision,
      operation,
      excludeTestRoutes,
      legacyConstruction,
      additionalRootPaths: selected
        .filter(({ path }) => requestedRoots.has(path) && supportedSource(path))
        .map(({ path }) => path),
    });
  } catch (error) {
    if (error instanceof SourceParseError) throw error;
    throw new SourceParseError("PARSER_FAILED");
  } finally {
    // Keep the slot reserved between waking the next request and its continuation.
    const next = compilerWaiters.shift();
    if (next) next();
    else parsing = false;
  }
}

function normalizeRevision(revision: unknown): SourceRevision {
  if (
    !revision ||
    typeof revision !== "object" ||
    !("repositoryId" in revision) ||
    typeof revision.repositoryId !== "string" ||
    revision.repositoryId.length > 1_024 ||
    Buffer.byteLength(revision.repositoryId) > 1_024 ||
    !revision.repositoryId.trim() ||
    !("commitSha" in revision) ||
    typeof revision.commitSha !== "string" ||
    revision.commitSha.length !== 40 ||
    !/^[a-fA-F0-9]{40}$/u.test(revision.commitSha)
  ) {
    throw new SourceParseError("INVALID_REVISION");
  }
  return { repositoryId: revision.repositoryId, commitSha: revision.commitSha.toLowerCase() };
}

async function identifyRoutes(
  files: readonly RepositoryFile[],
  revision: SourceRevision,
  additionalRootPaths?: readonly string[],
  waitForCompiler = false,
  excludeTestRoutes = false,
  legacyConstruction = false,
) {
  const result = await analyze(
    files,
    normalizeRevision(revision),
    "routes",
    additionalRootPaths,
    waitForCompiler,
    excludeTestRoutes,
    legacyConstruction,
  );
  if (!("routes" in result)) throw new SourceParseError("PARSER_FAILED");
  return result;
}

export const identifyRoutesWithCompilerQueue: RouteAnalyzer<TypeScriptParseResult>["identifyRoutes"] =
  (files, revision, additionalRootPaths, excludeTestRoutes, legacyConstruction) =>
    identifyRoutes(
      files,
      revision,
      additionalRootPaths,
      true,
      excludeTestRoutes,
      legacyConstruction,
    );

export const typeScriptAnalyzer: RouteAnalyzer<TypeScriptParseResult> = {
  supports: supportedSource,
  parse: (files) => analyze(files),
  async indexSymbols(files, revision) {
    const result = await analyze(files, normalizeRevision(revision));
    if (!("symbols" in result)) {
      throw new SourceParseError("PARSER_FAILED");
    }
    return result;
  },
  async resolveDependencies(files, revision) {
    const result = await analyze(files, normalizeRevision(revision), "dependencies");
    if (!("dependencies" in result) || !("symbols" in result)) {
      throw new SourceParseError("PARSER_FAILED");
    }
    return result;
  },
  identifyRoutes: (files, revision, additionalRootPaths, excludeTestRoutes, legacyConstruction) =>
    identifyRoutes(
      files,
      revision,
      additionalRootPaths,
      false,
      excludeTestRoutes,
      legacyConstruction,
    ),
};
