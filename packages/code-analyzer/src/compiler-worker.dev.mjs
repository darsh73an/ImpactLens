import { tsImport } from "tsx/esm/api";

await tsImport("./compiler-worker.ts", import.meta.url);
