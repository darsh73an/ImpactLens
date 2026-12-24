import { createRequire } from "node:module";

import { inject } from "vitest";

declare module "vitest" {
  interface ProvidedContext {
    compiledAnalyzerPath: string;
  }
}

// Use Node's loader so the trusted production entry point starts a compiled worker.
const require = createRequire(import.meta.url);
export const { identifyRoutesWithCompilerQueue, typeScriptAnalyzer } = require(
  inject("compiledAnalyzerPath"),
) as typeof import("../src/index.js");
