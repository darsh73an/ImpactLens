import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  analysisQueueName,
  createInstallationQueue,
  QueueNamespaceMismatch,
} from "@impactlens/shared/analysis";
import type { PinnedComparison } from "@impactlens/shared/analysis";
import { createAnalysisStore, publicJob } from "@impactlens/shared/analysis-store";
import { createDatabase } from "@impactlens/shared/database";
import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { expect, it, vi } from "vitest";

import { startInstalledAnalysisWorker } from "../src/analysis-worker.js";
import { createGitRunner } from "../src/diff-git.js";
import { createGitScratch } from "../src/git-scratch.js";
import { buildImpactReport } from "../src/impact-report.js";
import { createRevisionSnapshotStore } from "../src/revision-snapshot-store.js";
import { emptyReportRevision } from "./impact-report-fixture.js";

const firstUrl = process.env.IMPACTLENS_TEST_DATABASE_URL;
const secondUrl = process.env.IMPACTLENS_TEST_SECOND_DATABASE_URL;
const redisUrl = process.env.IMPACTLENS_TEST_REDIS_URL;
const backupUrl = process.env.IMPACTLENS_TEST_BACKUP_DATABASE_URL;
const queueName = "day37-isolation";
const wait = { timeout: 10_000, interval: 50 };

function comparison(label: string) {
  return {
    repositoryUrl: `https://github.com/fixture/${label}-${randomUUID()}`,
    baseSha: "a".repeat(40),
    headSha: "b".repeat(40),
  };
}

function analyze(pins: PinnedComparison) {
  return Promise.resolve(
    buildImpactReport(
      { ...pins, complete: true, files: [] },
      {
        base: emptyReportRevision(pins.repositoryUrl, pins.baseSha),
        head: emptyReportRevision(pins.repositoryUrl, pins.headSha),
      },
    ),
  );
}

it.skipIf(!firstUrl || !secondUrl || !redisUrl)(
  "isolates identical execution IDs across PostgreSQL databases sharing Redis",
  async () => {
    if (!firstUrl || !secondUrl || !redisUrl || firstUrl === secondUrl)
      throw new Error("Require two disposable databases");
    const db = createDatabase(firstUrl);
    const otherDb = createDatabase(secondUrl);
    const config = { namespace: queueName, redisUrl };
    const first = createAnalysisStore(db, { queue: config });
    const second = createAnalysisStore(otherDb, { queue: config });
    const firstQueue = createInstallationQueue(redisUrl, first.queuePrefix);
    const secondQueue = createInstallationQueue(redisUrl, second.queuePrefix);
    const otherAnalyze = vi.fn(analyze);
    const pins = comparison("queue-isolation");
    const worker = startInstalledAnalysisWorker({
      redisUrl,
      store: second,
      analyze: otherAnalyze,
      reconcileInterval: 50,
    });
    let firstWorker: ReturnType<typeof startInstalledAnalysisWorker> | undefined;
    try {
      const [a, b] = await Promise.all([first.queuePrefix(), second.queuePrefix()]);
      expect(a).not.toBe(b);
      await expect(
        createAnalysisStore(db, { queue: { ...config, namespace: "wrong" } }).queuePrefix(),
      ).rejects.toBeInstanceOf(QueueNamespaceMismatch);
      const wrongRedis = new URL(redisUrl);
      wrongRedis.pathname = "/1";
      await expect(
        createAnalysisStore(db, { queue: { ...config, redisUrl: wrongRedis.href } }).queuePrefix(),
      ).rejects.toBeInstanceOf(QueueNamespaceMismatch);
      const run = await first.submit(pins);
      await vi.waitFor(() => firstQueue.checkConnection(), wait);
      await firstQueue.enqueue(run.id);
      await vi.waitFor(() => worker.checkQueue(), wait);
      await vi.waitFor(() => secondQueue.checkConnection(), wait);

      await expect(secondQueue.getJob(run.id)).resolves.toBeUndefined();
      await expect((await firstQueue.getJob(run.id))?.getState()).resolves.toBe("waiting");
      await expect(first.readDelivery(run.id)).resolves.toMatchObject({
        attempts: 0,
        status: "queued",
      });
      expect(otherAnalyze).not.toHaveBeenCalled();

      const twin = await second.submit(pins);
      expect(twin.id).toBe(run.id);
      await vi.waitFor(async () => {
        expect(await second.readDelivery(twin.id)).toMatchObject({
          attempts: 1,
          status: "completed",
        });
      }, wait);
      expect(otherAnalyze).toHaveBeenCalledOnce();
      await expect((await firstQueue.getJob(run.id))?.getState()).resolves.toBe("waiting");
      await expect(first.readDelivery(run.id)).resolves.toMatchObject({
        attempts: 0,
        status: "queued",
      });
      firstWorker = startInstalledAnalysisWorker({
        redisUrl,
        store: first,
        analyze,
        reconcileInterval: 50,
      });
      await vi.waitFor(async () => {
        expect(await first.readDelivery(run.id)).toMatchObject({
          attempts: 1,
          status: "completed",
        });
      }, wait);
    } finally {
      await Promise.all([worker.close(), firstWorker?.close()]);
      await Promise.all([firstQueue.close(), secondQueue.close()]);
      await Promise.all([
        db.analysisJob.deleteMany({ where: { repositoryUrl: pins.repositoryUrl } }),
        otherDb.analysisJob.deleteMany({ where: { repositoryUrl: pins.repositoryUrl } }),
      ]);
      await Promise.all([db.$disconnect(), otherDb.$disconnect()]);
    }
  },
);

it.skipIf(!secondUrl || !redisUrl)(
  "limits real worker deliveries to the configured concurrency",
  async () => {
    if (!secondUrl || !redisUrl) throw new Error("Require disposable services");
    const db = createDatabase(secondUrl);
    const store = createAnalysisStore(db, { queue: { namespace: queueName, redisUrl } });
    const scratchRoot = await mkdtemp(join(tmpdir(), "impactlens-day37-concurrency-"));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const inputs = Array.from({ length: 3 }, () => comparison("worker-concurrency"));
    const scratch = await createGitScratch(scratchRoot, 96 * 1024 * 1024);
    let peak = 0;
    let working = 0;
    const work = vi.fn(async (pins: PinnedComparison) => {
      working++;
      peak = Math.max(peak, working);
      try {
        await scratch.workspace(async (run) => {
          await run(["rev-parse", "--is-bare-repository"], 8);
          await gate;
        });
        return await analyze(pins);
      } finally {
        working--;
      }
    });
    const worker = startInstalledAnalysisWorker({
      redisUrl,
      store,
      concurrency: 2,
      analyze: work,
      reconcileInterval: 50,
    });
    try {
      const runs = await Promise.all(inputs.map((pins) => store.submit(pins)));
      const count = (status: "queued" | "processing" | "completed") =>
        db.analysisJob.count({
          where: { id: { in: runs.map(({ id }) => id) }, status },
        });
      await vi.waitFor(async () => {
        expect(await count("processing")).toBe(2);
        expect(await count("queued")).toBe(1);
      }, wait);
      release();
      await vi.waitFor(async () => {
        expect(await count("completed")).toBe(3);
      }, wait);
      expect(work).toHaveBeenCalledTimes(3);
      expect(peak).toBe(2);
    } finally {
      release();
      await worker.close();
      await db.analysisJob.deleteMany({
        where: { repositoryUrl: { in: inputs.map(({ repositoryUrl }) => repositoryUrl) } },
      });
      await db.$disconnect();
      await rm(scratchRoot, { recursive: true, force: true });
    }
  },
);

it.skipIf(!secondUrl || !redisUrl).each([1, 8])(
  "drains cold compiler reports on the first attempt at concurrency %i",
  async (concurrency) => {
    if (!secondUrl || !redisUrl) throw new Error("Require disposable services");
    const db = createDatabase(secondUrl);
    const store = createAnalysisStore(db, { queue: { namespace: queueName, redisUrl } });
    const queue = createInstallationQueue(redisUrl, store.queuePrefix);
    const directory = await mkdtemp(join(tmpdir(), "impactlens-day41-compiler-"));
    const inputs = Array.from({ length: concurrency }, () => comparison("compiler-concurrency"));
    const repositoryIds = inputs.map(({ repositoryUrl }) => repositoryUrl);
    let worker: ReturnType<typeof startInstalledAnalysisWorker> | undefined;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    try {
      const source = join(directory, "source");
      const bare = join(directory, "bare");
      await mkdir(source);
      const git = (...args: string[]) =>
        execFileSync("/usr/bin/git", args, {
          cwd: source,
          encoding: "utf8",
          env: {
            HOME: directory,
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_CONFIG_GLOBAL: "/dev/null",
            GIT_AUTHOR_NAME: "Compiler Fixture",
            GIT_AUTHOR_EMAIL: "compiler@example.test",
            GIT_COMMITTER_NAME: "Compiler Fixture",
            GIT_COMMITTER_EMAIL: "compiler@example.test",
          },
        }).trim();
      git("init", "--quiet", "--template=");
      await writeFile(
        join(source, "consumer.ts"),
        'import { value } from "./value";\nexport function read() { return value(); }\n',
      );
      await writeFile(join(source, "value.ts"), "export function value() { return 1; }\n");
      git("add", "--all");
      git("commit", "--quiet", "-m", "base");
      const baseSha = git("rev-parse", "HEAD");
      await writeFile(join(source, "value.ts"), "export function value() { return 2; }\n");
      git("commit", "--quiet", "-am", "head");
      const headSha = git("rev-parse", "HEAD");
      git("clone", "--quiet", "--bare", "--template=", source, bare);

      const runs = await Promise.all(
        inputs.map(({ repositoryUrl }) => store.submit({ repositoryUrl, baseSha, headSha })),
      );
      await vi.waitFor(() => queue.checkConnection(), wait);
      await Promise.all(runs.map(({ id }) => queue.enqueue(id)));
      let prepared = 0;
      const snapshots = createRevisionSnapshotStore(db);
      worker = startInstalledAnalysisWorker({
        redisUrl,
        store,
        concurrency,
        snapshots,
        // The burst spans several renewals while deliveries wait for the compiler.
        lockDuration: 3_000,
        async workspace(task) {
          const run = createGitRunner(bare);
          // The fixture already holds the pinned Git objects. All reads and analysis are real.
          const result = await task((args, ...limits) =>
            args[0] === "fetch" ? Promise.resolve(Buffer.alloc(0)) : run(args, ...limits),
          );
          prepared++;
          await gate;
          return result;
        },
      });
      await vi.waitFor(() => {
        expect(prepared).toBe(concurrency);
      }, wait);
      const drained = worker.close();
      release();
      await drained;

      for (const { id } of runs) {
        const job = await store.get(id);
        if (!job) throw new Error("Missing completed analysis");
        expect(job).toMatchObject({
          status: "completed",
          errorCode: null,
          attempts: 1,
        });
        const delivery = await queue.getJob(id);
        expect(delivery).toMatchObject({ attemptsMade: 1, attemptsStarted: 1 });
        await expect(delivery?.getState()).resolves.toBe("completed");
        expect(publicJob(job).result).toMatchObject({
          complete: true,
          files: [{ kind: "modified", new: { path: "value.ts" } }],
          revisions: { head: { affectedFiles: [{ path: "consumer.ts", usage: "runtime" }] } },
        });
      }
      expect(
        await db.revisionSnapshot.count({ where: { repositoryId: { in: repositoryIds } } }),
      ).toBe(concurrency * 2);
    } finally {
      release();
      await worker?.close();
      await queue.close();
      await db.analysisJob.deleteMany({ where: { repositoryUrl: { in: repositoryIds } } });
      await db.dependencyGraphRevision.deleteMany({
        where: { repositoryId: { in: repositoryIds } },
      });
      await db.$disconnect();
      await rm(directory, { recursive: true, force: true });
    }
  },
  45_000,
);

async function disposableRedis(directory: string) {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No Redis fixture port");
  await new Promise<void>((resolve, reject) =>
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    }),
  );
  const child = spawn(
    "redis-server",
    [
      "--bind",
      "127.0.0.1",
      "--port",
      String(address.port),
      "--dir",
      directory,
      "--dbfilename",
      "fixture.rdb",
      "--save",
      "",
      "--appendonly",
      "no",
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  const closed = once(child, "close");
  const url = `redis://127.0.0.1:${String(address.port)}`;
  const client = new Redis(url, {
    connectTimeout: 500,
    commandTimeout: 1000,
    retryStrategy: () => null,
    lazyConnect: true,
  });
  client.on("error", () => {});
  async function close() {
    client.disconnect();
    child.kill("SIGTERM");
    await closed;
  }
  try {
    let output = "";
    await Promise.race([
      closed.then(() => {
        throw new Error("Redis fixture exited");
      }),
      (async () => {
        for await (const chunk of child.stdout) {
          output += String(chunk);
          if (/Ready to accept connections/i.test(output)) return;
        }
      })(),
    ]);
    await client.connect();
    return { client, close, url };
  } catch (error) {
    await close().catch(() => undefined);
    throw error;
  }
}

it.skipIf(!backupUrl)(
  "restores a PostgreSQL dump and Redis RDB and reconciles missing and stale deliveries",
  async () => {
    if (!backupUrl) throw new Error("Missing disposable backup database");
    const destination = new URL(backupUrl);
    if (destination.hostname !== "127.0.0.1")
      throw new Error("Use a loopback disposable PostgreSQL cluster");
    const name = `day37_restore_${randomUUID().replaceAll("-", "")}`;
    destination.pathname = `/${name}`;
    const directory = await mkdtemp(join(tmpdir(), "impactlens-day37-restore-"));
    const live = join(directory, "live");
    const restored = join(directory, "restored");
    await Promise.all([mkdir(live), mkdir(restored)]);
    const sourceDb = createDatabase(backupUrl);
    const restoredDb = createDatabase(destination.href);
    const fixed = comparison("restore-completed");
    const stale = comparison("restore-stale");
    const missing = comparison("restore-missing");
    let liveRedis: Awaited<ReturnType<typeof disposableRedis>> | undefined;
    let restoredRedis: Awaited<ReturnType<typeof disposableRedis>> | undefined;
    let sourceQueue: ReturnType<typeof createInstallationQueue> | undefined;
    let markerWorker: Worker | undefined;
    let markerConnection: Redis | undefined;
    let worker: ReturnType<typeof startInstalledAnalysisWorker> | undefined;
    let created = false;

    try {
      liveRedis = await disposableRedis(live);
      const namespace = "day37-backup";
      // The configured source is a disposable service dedicated to this backup test.
      await sourceDb.queueInstallation.updateMany({
        where: { namespace },
        data: { redisEndpointHash: null },
      });
      const source = createAnalysisStore(sourceDb, {
        queue: { namespace, redisUrl: liveRedis.url },
      });
      const a = await source.submit(fixed);
      const b = await source.submit(stale);
      const c = await source.submit(missing);
      const aDelivery = await source.readDelivery(a.id);
      const bDelivery = await source.readDelivery(b.id);
      if (!aDelivery || !bDelivery) throw new Error("Missing backup fixture deliveries");
      const aToken = await source.claim(aDelivery);
      const bToken = await source.claim(bDelivery);
      if (!aToken || !bToken) throw new Error("Missing backup fixture claims");
      await expect(source.complete(a.id, aToken, { historical: true })).resolves.toBe(true);
      sourceQueue = createInstallationQueue(liveRedis.url, source.queuePrefix);
      const prefix = await source.queuePrefix();
      markerConnection = new Redis(liveRedis.url, { maxRetriesPerRequest: null });
      markerWorker = new Worker(analysisQueueName, async () => {}, {
        connection: markerConnection,
        prefix,
      });
      await vi.waitFor(() => sourceQueue?.checkConnection(), wait);
      await sourceQueue.enqueue(b.id);
      await vi.waitFor(async () => {
        expect(await (await sourceQueue?.getJob(b.id))?.getState()).toBe("completed");
      }, wait);
      await markerWorker.close();
      markerConnection.disconnect();
      markerConnection = undefined;
      markerWorker = undefined;
      await sourceQueue.close();
      sourceQueue = undefined;

      const dump = join(directory, "database.dump");
      execFileSync("pg_dump", ["--format=custom", "--file", dump, "--dbname", backupUrl], {
        timeout: 10_000,
      });
      await liveRedis.client.save();
      await copyFile(join(live, "fixture.rdb"), join(restored, "fixture.rdb"));
      await liveRedis.close();
      liveRedis = undefined;

      execFileSync("createdb", ["--maintenance-db", backupUrl, name], { timeout: 10_000 });
      created = true;
      execFileSync(
        "pg_restore",
        ["--exit-on-error", "--no-owner", "--dbname", destination.href, dump],
        { timeout: 10_000 },
      );
      restoredRedis = await disposableRedis(restored);
      await expect(
        createAnalysisStore(restoredDb, {
          queue: { namespace, redisUrl: restoredRedis.url },
        }).queuePrefix(),
      ).rejects.toBeInstanceOf(QueueNamespaceMismatch);
      await restoredDb.queueInstallation.update({
        where: { id: 1 },
        data: { redisEndpointHash: null },
      });
      const recovered = createAnalysisStore(restoredDb, {
        queue: { namespace, redisUrl: restoredRedis.url },
      });
      expect(await recovered.queuePrefix()).toBe(prefix);
      const redisKeys = await restoredRedis.client.scan(
        0,
        "MATCH",
        `${prefix}:analysis:*`,
        "COUNT",
        100,
      );
      expect(redisKeys[1]).toContain(`${prefix}:analysis:${b.id}`);
      const recoveredAnalyze = vi.fn(analyze);
      worker = startInstalledAnalysisWorker({
        redisUrl: restoredRedis.url,
        store: recovered,
        analyze: recoveredAnalyze,
        reconcileInterval: 50,
      });
      await vi.waitFor(async () => {
        expect(await recovered.readDelivery(b.id)).toMatchObject({
          attempts: 2,
          status: "completed",
          deliveryToken: expect.any(String) as string,
        });
        expect(await recovered.readDelivery(c.id)).toMatchObject({
          attempts: 1,
          status: "completed",
        });
      }, wait);
      await expect(recovered.complete(b.id, bToken, { stale: true })).resolves.toBe(false);
      expect(await recovered.get(a.id)).toMatchObject({
        attempts: 1,
        status: "completed",
        result: { historical: true },
      });
      expect(recoveredAnalyze).toHaveBeenCalledTimes(2);
    } finally {
      try {
        await markerWorker?.close();
        markerConnection?.disconnect();
        await Promise.all([worker?.close(), sourceQueue?.close()]);
        await Promise.all([liveRedis?.close(), restoredRedis?.close()]);
        await sourceDb.analysisJob.deleteMany({
          where: {
            repositoryUrl: {
              in: [fixed.repositoryUrl, stale.repositoryUrl, missing.repositoryUrl],
            },
          },
        });
      } finally {
        await Promise.all([sourceDb.$disconnect(), restoredDb.$disconnect()]);
        if (created)
          execFileSync("dropdb", ["--maintenance-db", backupUrl, name], { timeout: 10_000 });
        await rm(directory, { recursive: true, force: true });
      }
    }
  },
  45_000,
);
