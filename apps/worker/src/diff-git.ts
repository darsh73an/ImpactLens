import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

import { DiffError } from "./diff-types.js";

export const gitLimits = {
  wallTimeMs: 30_000,
  cpuSeconds: 10,
  addressSpaceBytes: 384 * 1024 * 1024,
  packBytes: 64 * 1024 * 1024,
};

const gitSettings = [
  "core.hooksPath=/dev/null",
  "credential.helper=",
  "http.followRedirects=false",
  "http.sslVerify=true",
  "http.maxRequests=1",
  "fetch.fsckObjects=true",
  "fetch.unpackLimit=1",
  "pack.threads=1",
  "core.deltaBaseCacheLimit=8m",
  "core.packedGitWindowSize=8m",
  "core.packedGitLimit=32m",
  "protocol.allow=never",
  "protocol.https.allow=always",
].flatMap((setting) => ["-c", setting]);

// Git uses an English locale here. Inspect only bounded diagnostics and never surface them.
export function classifyGitFailure(
  command: string | undefined,
  code: number | null,
  signal: NodeJS.Signals | null,
  diagnostics: string,
) {
  if (code === 124) return "DIFF_TIMEOUT";
  if (
    signal === "SIGXCPU" ||
    signal === "SIGXFSZ" ||
    /^(?:fatal|error): .*?(?:File too large|Out of memory|Cannot allocate memory|died of signal (?:24|25))\b/im.test(
      diagnostics,
    )
  ) {
    return "REPOSITORY_LIMIT";
  }
  if (
    command === "fetch" &&
    /^(?:fatal|error): .*?(?:the requested URL returned error: (?:429|5\d\d)\b|could not resolve host|failed to connect to|connection reset|operation timed out|remote end hung up unexpectedly|RPC failed; curl (?:18|28|52|55|56|92)\b)/im.test(
      diagnostics,
    )
  ) {
    return "GIT_TRANSIENT";
  }
  return "GIT_FAILED";
}

export type RunGit = (
  args: readonly string[],
  maxBytes: number,
  outputLimit?: "REPOSITORY_LIMIT" | "DIFF_LIMIT" | "INCOMPLETE_DIFF",
  input?: string,
) => Promise<Buffer>;

export function createGitRunner(
  workspace: string,
  limits: Readonly<typeof gitLimits> = gitLimits,
  checkStorage?: () => Promise<void>,
): RunGit {
  const deadline = performance.now() + limits.wallTimeMs;
  const env = {
    PATH: "/usr/bin:/bin",
    HOME: workspace,
    XDG_CONFIG_HOME: workspace,
    TMPDIR: workspace,
    LC_ALL: "C",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_ATTR_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_ALLOW_PROTOCOL: "https",
  };

  return async (args, maxBytes, outputLimit = "INCOMPLETE_DIFF", input) => {
    const remainingMs = deadline - performance.now();
    if (remainingMs <= 0) throw new DiffError("DIFF_TIMEOUT");

    return new Promise<Buffer>((resolve, reject) => {
      // The limits apply to Git and its transport/indexing children.
      const child = spawn(
        "/usr/bin/timeout",
        [
          // Enforce a wall deadline even if the worker dies while Git is running.
          "--kill-after=1s",
          `${(Math.ceil(remainingMs) / 1000).toFixed(3)}s`,
          "/usr/bin/prlimit",
          `--cpu=${String(limits.cpuSeconds)}`,
          `--as=${String(limits.addressSpaceBytes)}`,
          `--fsize=${String(limits.packBytes)}`,
          "--nofile=64",
          "--core=0",
          "--",
          "/usr/bin/git",
          ...gitSettings,
          ...args,
        ],
        { cwd: workspace, env, detached: true, stdio: ["pipe", "pipe", "pipe"] },
      );
      let failure: DiffError | undefined;
      let size = 0;
      let stderrBytes = 0;
      const chunks: Buffer[] = [];
      const diagnostics: Buffer[] = [];

      function stop(error: DiffError) {
        failure ??= error;
        if (child.pid !== undefined) {
          try {
            // Kill the group, including git-remote-https and index-pack.
            process.kill(-child.pid, "SIGKILL");
          } catch {
            // The group may have exited since the limit was detected.
          }
        }
      }

      const timer = setTimeout(() => {
        stop(new DiffError("DIFF_TIMEOUT"));
      }, remainingMs);
      let checking: Promise<void> | undefined;
      const storageTimer =
        checkStorage &&
        setInterval(() => {
          checking ??= checkStorage()
            .catch((error: unknown) => {
              stop(error instanceof DiffError ? error : new DiffError("WORKSPACE_FAILED"));
            })
            .finally(() => {
              checking = undefined;
            });
        }, 100);
      child.stdout.on("data", (chunk: Buffer) => {
        if (failure) return;
        size += chunk.length;
        if (size > maxBytes) {
          stop(new DiffError(outputLimit));
          return;
        }
        chunks.push(chunk);
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderrBytes += chunk.length;
        if (stderrBytes > 64 * 1024) {
          stop(new DiffError("GIT_FAILED"));
        } else {
          diagnostics.push(chunk);
        }
      });
      child.once("error", () => {
        stop(new DiffError("GIT_FAILED"));
      });
      child.stdin.on("error", () => {
        // Early exit is also observed on the child. Never surface stdin or Git details.
      });
      child.stdin.end(input);
      child.once("close", (code, signal) => {
        clearTimeout(timer);
        clearInterval(storageTimer);
        if (failure) {
          reject(failure);
        } else if (code !== 0) {
          reject(
            new DiffError(
              classifyGitFailure(
                args[0],
                code,
                signal,
                Buffer.concat(diagnostics).toString("utf8"),
              ),
            ),
          );
        } else if (stderrBytes && (args[0] === "diff" || args[0] === "diff-tree")) {
          // Git can exit successfully even after warning that rename detection was skipped.
          reject(new DiffError("INCOMPLETE_DIFF"));
        } else {
          void Promise.resolve(checking)
            .then(() => {
              if (failure) throw failure;
              return checkStorage?.();
            })
            .then(() => {
              resolve(Buffer.concat(chunks, size));
            }, reject);
        }
      });
    });
  };
}

export async function withGitWorkspace<T>(
  task: (run: RunGit) => Promise<T>,
  limits: Readonly<typeof gitLimits> = gitLimits,
): Promise<T> {
  return runInGitWorkspace(join(tmpdir(), "impactlens-diff-"), task, limits);
}

export async function runInGitWorkspace<T>(
  prefix: string,
  task: (run: RunGit) => Promise<T>,
  limits: Readonly<typeof gitLimits>,
  checkStorage?: (workspace: string) => Promise<void>,
): Promise<T> {
  const started = performance.now();
  const workspace = await mkdtemp(prefix).catch(() => {
    throw new DiffError("WORKSPACE_FAILED");
  });
  try {
    const run = createGitRunner(
      workspace,
      {
        ...limits,
        wallTimeMs: limits.wallTimeMs - (performance.now() - started),
      },
      checkStorage && (() => checkStorage(workspace)),
    );
    await run(["init", "--bare", "--quiet", "--object-format=sha1", "--template="], 0);
    const result = await task(run);
    if (performance.now() - started >= limits.wallTimeMs) throw new DiffError("DIFF_TIMEOUT");
    return result;
  } finally {
    await rm(workspace, { recursive: true, force: true }).catch(() => {
      throw new DiffError("WORKSPACE_FAILED");
    });
  }
}
