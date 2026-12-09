import { lstat, mkdir, opendir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";

import { gitLimits, runInGitWorkspace } from "./diff-git.js";
import type { RunGit } from "./diff-git.js";
import { DiffError } from "./diff-types.js";

const staleMs = 120_000;
const scratchName = /^run-([1-9]\d*)-(\d+)-([a-f0-9]{32})-[a-zA-Z0-9]{6}(?![\s\S])/;

async function processStart(pid: string) {
  try {
    const stat = await readFile(`/proc/${pid}/stat`, "utf8");
    const start = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
    if (!start || !/^\d+$/.test(start)) throw new DiffError("WORKSPACE_FAILED");
    return start;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

export async function createGitScratch(
  root: string,
  bytes: number,
  limits: Readonly<typeof gitLimits> = gitLimits,
) {
  const uid = process.getuid?.();
  const start = await processStart(String(process.pid));
  const boot = (await readFile("/proc/sys/kernel/random/boot_id", "utf8"))
    .trim()
    .replaceAll("-", "");
  if (uid === undefined || !start || !/^[a-f0-9]{32}$/.test(boot)) {
    throw new DiffError("WORKSPACE_FAILED");
  }
  await mkdir(root, { mode: 0o700 }).catch((error: unknown) => {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
  });
  const dir = await lstat(root);
  if (!dir.isDirectory() || dir.uid !== uid || (dir.mode & 0o777) !== 0o700) {
    throw new DiffError("WORKSPACE_FAILED");
  }

  async function cleanup(now = Date.now()) {
    const entries = await opendir(root);
    let removed = 0;
    for await (const entry of entries) {
      const owner = scratchName.exec(entry.name);
      if (!owner || !entry.isDirectory()) continue;
      const path = join(root, entry.name);
      try {
        const current = await lstat(path);
        if (!current.isDirectory() || current.uid !== uid || now - current.mtimeMs < staleMs)
          continue;
        if (owner[3] === boot && (await processStart(owner[1])) === owner[2]) continue;
        await rm(path, { recursive: true, force: true });
        removed++;
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      }
    }
    return removed;
  }

  async function checkStorage(workspace: string) {
    let total = 0;
    let entries = 0;
    async function visit(path: string) {
      const directory = await opendir(path);
      for await (const entry of directory) {
        if (++entries > 4096) throw new DiffError("REPOSITORY_LIMIT");
        const child = join(path, entry.name);
        const info = await lstat(child).catch((error: unknown) => {
          // Git may have moved its incoming pack into place during this scan.
          if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
          throw error;
        });
        if (!info) continue;
        total += Math.max(info.size, info.blocks * 512);
        if (total > bytes) throw new DiffError("REPOSITORY_LIMIT");
        if (info.isDirectory())
          await visit(child).catch((error: unknown) => {
            if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
              throw error;
          });
      }
    }
    await visit(workspace);
  }

  const prefix = join(root, `run-${String(process.pid)}-${start}-${boot}-`);
  function workspace<T>(task: (run: RunGit) => Promise<T>) {
    return runInGitWorkspace(
      prefix,
      task,
      { ...limits, packBytes: Math.min(bytes, limits.packBytes) },
      checkStorage,
    );
  }

  return { cleanup, workspace };
}
