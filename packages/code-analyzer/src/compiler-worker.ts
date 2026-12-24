import { parentPort, workerData } from "node:worker_threads";

import { createTypeScriptProject, describeTypeScriptProject } from "./compiler-project.js";
import { SourceParseError } from "./types.js";
import type { CompilerReply, CompilerRequest } from "./types.js";

if (parentPort) {
  let reply: CompilerReply;
  try {
    const {
      files,
      revision,
      operation,
      additionalRootPaths,
      excludeTestRoutes,
      legacyConstruction,
    } = workerData as CompilerRequest;
    const project = createTypeScriptProject(files, additionalRootPaths);
    reply = {
      result: describeTypeScriptProject(
        project,
        revision,
        operation,
        excludeTestRoutes ? additionalRootPaths : undefined,
        legacyConstruction,
      ),
    };
  } catch (error) {
    reply =
      error instanceof SourceParseError
        ? { error: error.code, limit: error.limit }
        : { error: "PARSER_FAILED" };
  }
  parentPort.postMessage(reply);
}
