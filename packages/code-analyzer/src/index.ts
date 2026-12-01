import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

import { parserLimits, selectCompilerFiles, supportedSource } from "./repository-files.js";
import { SourceParseError } from "./types.js";
import type { LanguageAnalyzer, TypeScriptParseResult, RepositoryFile } from "./types.js";

export { SourceParseError };
export type {
  LanguageAnalyzer,
  ParseDiagnostic,
  ParsedSource,
  ParseResult,
  RepositoryFile,
  TypeScriptParseResult,
} from "./types.js";

function runCompiler(files: readonly RepositoryFile[]): Promise<TypeScriptParseResult> {
  const fromSource = import.meta.url.endsWith(".ts");
  const entry = new URL(
    fromSource ? "./compiler-worker.dev.mjs" : "./compiler-worker.js",
    import.meta.url,
  );
  return new Promise((resolve, reject) => {
    const worker = new Worker(entry, {
      workerData: files,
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

    let result: TypeScriptParseResult | null = null;
    let failure: SourceParseError | undefined;
    const timer = setTimeout(() => {
      failure = new SourceParseError("PARSER_TIMEOUT");
      void worker.terminate().catch(() => {});
    }, parserLimits.timeoutMs);

    worker.once("message", (reply: TypeScriptParseResult | null) => {
      result = reply;
    });
    worker.on("error", (error: NodeJS.ErrnoException) => {
      failure ??= new SourceParseError(
        error.code === "ERR_WORKER_OUT_OF_MEMORY" ? "PARSER_LIMIT" : "PARSER_FAILED",
      );
    });
    worker.once("exit", (code) => {
      clearTimeout(timer);
      if (code === 0 && result && !failure) resolve(result);
      else reject(failure ?? new SourceParseError("PARSER_FAILED"));
    });
  });
}

let parsing = false;

export const typeScriptAnalyzer: LanguageAnalyzer<TypeScriptParseResult> = {
  supports: supportedSource,
  async parse(files) {
    if (parsing) throw new SourceParseError("PARSER_BUSY");
    parsing = true;
    try {
      return await runCompiler(selectCompilerFiles(files));
    } catch (error) {
      if (error instanceof SourceParseError) throw error;
      throw new SourceParseError("PARSER_FAILED");
    } finally {
      parsing = false;
    }
  },
};
