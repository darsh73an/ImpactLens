import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import { createGitScratch } from "../src/git-scratch.js";
import { parseWorkerResources } from "../src/environment.js";

it("reclaims only abandoned aged worker scratch and preserves live, new and foreign directories", async () => {
  const root = await mkdtemp(join(tmpdir(), "impactlens-day37-scratch-"));
  try {
    const scratch = await createGitScratch(root, 96 * 1024 * 1024);
    const boot = (await readFile("/proc/sys/kernel/random/boot_id", "utf8"))
      .trim()
      .replaceAll("-", "");
    const old = new Date(Date.now() - 180_000);
    const stale = `run-999999999-1-${boot}-abc123`;
    const recent = `run-999999999-1-${boot}-abc456`;
    const priorBoot = "run-1-1-" + "0".repeat(32) + "-abc123";
    const link = `run-999999999-1-${boot}-abc789`;
    for (const name of [stale, recent, priorBoot, "unrelated"]) {
      await mkdir(join(root, name));
    }
    for (const name of [stale, priorBoot]) await utimes(join(root, name), old, old);
    await symlink(join(root, "unrelated"), join(root, link));
    await scratch.workspace(async (run) => {
      const names = await readdir(root);
      const live = names.find((name) => name.startsWith(`run-${String(process.pid)}-`));
      if (!live) throw new Error("Missing live scratch");
      await utimes(join(root, live), old, old);
      expect(await scratch.cleanup()).toBe(2);
      expect(await scratch.cleanup()).toBe(0);
      expect(await readdir(root)).toEqual(
        expect.arrayContaining([live, recent, link, "unrelated"]),
      );
      expect((await lstat(join(root, link))).isSymbolicLink()).toBe(true);
      await expect(run(["rev-parse", "--is-bare-repository"], 8)).resolves.toEqual(
        Buffer.from("true\n"),
      );
    });
    expect((await readdir(root)).sort()).toEqual([recent, link, "unrelated"].sort());
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("checks workspace storage and releases the directory even when the budget is exceeded", async () => {
  const root = await mkdtemp(join(tmpdir(), "impactlens-day37-bound-"));
  try {
    const scratch = await createGitScratch(root, 1_024);
    await expect(scratch.workspace(() => Promise.resolve())).rejects.toMatchObject({
      code: "REPOSITORY_LIMIT",
    });
    expect(await readdir(root)).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("validates the namespace, worker concurrency and scratch settings", () => {
  expect(() => parseWorkerResources({})).toThrow(/ANALYSIS_QUEUE_NAMESPACE/);
  expect(() => parseWorkerResources({ ANALYSIS_QUEUE_NAMESPACE: "wrong:prefix" })).toThrow(
    /ANALYSIS_QUEUE_NAMESPACE/,
  );
  expect(() =>
    parseWorkerResources({ ANALYSIS_QUEUE_NAMESPACE: "valid", WORKER_CONCURRENCY: "0" }),
  ).toThrow(/WORKER_CONCURRENCY/);
  expect(() =>
    parseWorkerResources({ ANALYSIS_QUEUE_NAMESPACE: "valid", WORKER_GIT_SCRATCH_DIR: "./tmp" }),
  ).toThrow(/WORKER_GIT_SCRATCH_DIR/);
  expect(
    parseWorkerResources({
      ANALYSIS_QUEUE_NAMESPACE: "valid",
      WORKER_CONCURRENCY: "2",
      WORKER_GIT_SCRATCH_MIB: "16",
    }),
  ).toMatchObject({ namespace: "valid", concurrency: 2, scratchBytes: 16 * 1024 * 1024 });
});
