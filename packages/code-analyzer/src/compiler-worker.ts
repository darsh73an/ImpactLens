import { parentPort, workerData } from "node:worker_threads";

import { createTypeScriptProject, describeTypeScriptProject } from "./compiler-project.js";
import type { RepositoryFile } from "./types.js";

if (parentPort) {
  try {
    const project = createTypeScriptProject(workerData as readonly RepositoryFile[]);
    parentPort.postMessage(describeTypeScriptProject(project));
  } catch {
    parentPort.postMessage(null);
  }
}
