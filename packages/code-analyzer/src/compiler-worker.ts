import { parentPort, workerData } from "node:worker_threads";

import { createTypeScriptProject, describeTypeScriptProject } from "./compiler-project.js";
import { SourceParseError } from "./types.js";
import type { CompilerReply, CompilerRequest } from "./types.js";

if (parentPort) {
  let reply: CompilerReply;
  try {
    const { files, revision, dependencies } = workerData as CompilerRequest;
    const project = createTypeScriptProject(files);
    reply = { result: describeTypeScriptProject(project, revision, dependencies) };
  } catch (error) {
    reply = { error: error instanceof SourceParseError ? error.code : "PARSER_FAILED" };
  }
  parentPort.postMessage(reply);
}
