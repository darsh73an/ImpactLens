import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { execPath } from "node:process";
import { fileURLToPath, URL } from "node:url";

export default function setup(project) {
  const packageDir = fileURLToPath(new URL("../", import.meta.url));
  const distDir = join(packageDir, "dist");
  mkdirSync(distDir, { recursive: true });
  const output = mkdtempSync(join(distDir, "vitest-"));
  const cleanup = () => rmSync(output, { recursive: true, force: true });
  try {
    const require = createRequire(import.meta.url);
    execFileSync(
      execPath,
      [
        require.resolve("typescript/bin/tsc"),
        "--project",
        join(packageDir, "tsconfig.build.json"),
        "--outDir",
        output,
      ],
      { stdio: "inherit" },
    );
    project.provide("compiledAnalyzerPath", join(output, "index.js"));
    return cleanup;
  } catch (error) {
    cleanup();
    throw error;
  }
}
