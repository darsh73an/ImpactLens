import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { fork } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { setTimeout } from "node:timers/promises";
import { URL } from "node:url";

import { Queue } from "bullmq";

import {
  analysisConfigHash,
  analysisExecution,
  analysisVersion,
  analysisQueueName,
  createAnalysisQueue,
} from "@impactlens/shared/analysis";
import { createAnalysisStore } from "@impactlens/shared/analysis-store";
import { createDatabase } from "@impactlens/shared/database";

import { createApp } from "../../api/dist/app.js";
import { preparePinnedImpact } from "../dist/analysis-pipeline.js";
import { startAnalysisWorker } from "../dist/analysis-worker.js";
import { withGitWorkspace } from "../dist/diff-git.js";
import { createRevisionSnapshotStore } from "../dist/revision-snapshot-store.js";
import { createFixture, evaluateFixture } from "./fixture.mjs";

function localService(name, protocols) {
  const value = process.env[name];
  assert(value, `Set ${name} for a dedicated benchmark service.`);
  const { protocol, hostname } = new URL(value);
  assert(protocols.includes(protocol) && hostname === "127.0.0.1");
  return value;
}

const databaseUrl = localService("IMPACTLENS_BENCH_DATABASE_URL", ["postgres:", "postgresql:"]);
const redisUrl = localService("IMPACTLENS_BENCH_REDIS_URL", ["redis:"]);
const endpoint = "/api/v1/analyses";
const now = () => performance.timeOrigin + performance.now();

async function workerProcess(prefix, bundle, mode) {
  const database = createDatabase(databaseUrl);
  const store = createAnalysisStore(database);
  const snapshots = mode === "reuse" ? createRevisionSnapshotStore(database) : undefined;
  const workspace = (task) =>
    withGitWorkspace((run) =>
      task(async (args, ...limits) => {
        if (args[0] !== "fetch") return run(args, ...limits);
        await run(["bundle", "unbundle", bundle], 1024);
        return Buffer.alloc(0);
      }),
    );
  let measurement;
  const worker = startAnalysisWorker({
    redisUrl,
    prefix,
    store: {
      ...store,
      async complete(id, ...args) {
        const started = now();
        const completed = await store.complete(id, ...args);
        const committedAt = now();
        process.send({
          id,
          ...measurement,
          committedAt,
          publicationMs: committedAt - started,
          peakRssKiB: process.resourceUsage().maxRSS,
          memory: process.memoryUsage(),
          published: completed,
        });
        return completed;
      },
    },
    async analyze(pins, version) {
      const timings = {};
      measurement = { claimedAt: now(), workerPid: process.pid, timings };
      const prepared = await preparePinnedImpact(pins, undefined, version, {
        timings,
        workspace,
        snapshots,
      });
      measurement.graphHashes = prepared.graphs.map(({ contentHash }) => contentHash);
      return prepared;
    },
  });
  try {
    await once(process, "message");
  } finally {
    await worker.close();
    await worker.done;
    await database.$disconnect();
    process.disconnect();
  }
}

async function poll(read) {
  const deadline = performance.now() + 60_000;
  do {
    const value = await read();
    if (value) return value;
    await setTimeout(30);
  } while (performance.now() < deadline);
  throw new Error("Timed out waiting for a benchmark observation");
}

async function runMode(fixture, mode, database, waveCount) {
  const { repositoryUrl, baseSha } = fixture.pins;
  const store = createAnalysisStore(database);
  const prefix = `impactlens-bench-${randomUUID()}`;
  // The standalone benchmark exercises the authenticated API path with a local fixture identity.
  const identity = { issuer: "https://impactlens-benchmark.example", subject: prefix };
  const { id: ownerId } = await store.provisionUser(identity.issuer, identity.subject);
  const queue = new Queue(analysisQueueName, { connection: { url: redisUrl }, prefix });
  const producer = createAnalysisQueue(redisUrl, { prefix });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, options) => {
    const url = new URL(input.url ?? input);
    if (url.hostname !== "api.github.com") return realFetch(input, options);
    const [, , owner, name, resource] = url.pathname.split("/");
    assert.equal(`https://github.com/${owner}/${name}`, repositoryUrl);
    if (!resource)
      return Promise.resolve(
        globalThis.Response.json({
          full_name: `${owner}/${name}`,
          private: false,
          visibility: "public",
          default_branch: "base",
        }),
      );
    const ref = url.pathname.split("/").at(-1);
    const sha = ref === "base" ? baseSha : fixture.heads[Number(ref.slice(5))]?.headSha;
    assert(sha);
    return Promise.resolve(
      globalThis.Response.json({ ref: `refs/heads/${ref}`, object: { type: "commit", sha } }),
    );
  };

  const server = createApp(store, producer, async () => identity).listen(0, "127.0.0.1");
  const observations = new Map();
  const children = [];
  try {
    await once(server, "listening");
    const url = `http://127.0.0.1:${server.address().port}${endpoint}`;
    for (let index = 0; index < 2; index++) {
      const child = fork(new URL(import.meta.url), ["--worker", prefix, fixture.bundle, mode]);
      const exited = once(child, "exit");
      child.on("message", (message) => observations.set(message.id, message));
      children.push({ child, exited });
    }

    async function burst(indexes) {
      const started = now();
      const requests = await Promise.all(
        indexes.flatMap((index) =>
          Array.from({ length: 3 }, async () => {
            const response = await realFetch(url, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                repositoryUrl,
                base: "refs/heads/base",
                head: `refs/heads/head-${index}`,
              }),
            });
            const job = await response.json();
            return {
              index,
              status: response.status,
              id: job.id,
              baseSha: job.baseSha,
              headSha: job.headSha,
              ms: now() - started,
            };
          }),
        ),
      );
      const jobs = await Promise.all(
        indexes.map(async (index) => {
          const { headSha, editedGroups } = fixture.heads[index];
          const { id } = analysisExecution(
            { repositoryUrl, baseSha, headSha },
            analysisVersion,
            analysisConfigHash,
            1,
            ownerId,
          );
          const submitted = requests.filter((request) => request.index === index);
          if (!submitted.some((request) => request.id === id)) {
            return { index, id, headSha, status: "not-accepted" };
          }
          const saved = await poll(async () => {
            const current = await store.get(id, ownerId);
            return current?.status === "completed" || current?.status === "failed"
              ? current
              : undefined;
          });
          const response = await realFetch(`${url}/${id}`);
          const publicJob = await response.json();
          const reportJson = saved.result?.reportJson;
          const report = reportJson && JSON.parse(reportJson);
          const measurement = report && (await poll(() => observations.get(id)));
          return {
            index,
            id,
            headSha,
            status: saved.status,
            attempts: saved.attempts,
            errorCode: saved.errorCode,
            apiReadStatus: response.status,
            pinsMatch:
              publicJob.id === id &&
              publicJob.headSha === headSha &&
              publicJob.baseSha === baseSha &&
              report?.runId === id &&
              report.headSha === headSha &&
              report.baseSha === baseSha &&
              report.repositoryUrl === repositoryUrl,
            apiMatchesSaved: report && JSON.stringify(publicJob.result) === JSON.stringify(report),
            complete: report?.complete,
            reportHash: report && createHash("sha256").update(reportJson).digest("hex"),
            accuracy: report?.complete
              ? evaluateFixture(report, fixture.groups, editedGroups)
              : undefined,
            toCommitMs: measurement && measurement.committedAt - started,
            ...measurement,
          };
        }),
      );
      return { requests, jobs };
    }

    const waves = [];
    for (let wave = 0; wave < waveCount; wave++) {
      waves.push(await burst(Array.from({ length: 4 }, (_, index) => wave * 4 + index)));
    }
    const countRows = async () => ({
      jobs: await database.analysisJob.count({ where: { repositoryUrl } }),
      graphs: await database.dependencyGraphRevision.count({
        where: { repositoryId: repositoryUrl },
      }),
      snapshots: await database.revisionSnapshot.findMany({
        where: { repositoryId: repositoryUrl },
        select: { commitSha: true, analyzerVersion: true, configHash: true, graphId: true },
        orderBy: { commitSha: "asc" },
      }),
    });
    const beforeReplay = await countRows();
    let replay;
    if (mode === "reuse") {
      const replayJobs = waves.at(-1).jobs.filter(({ status }) => status === "completed");
      for (const { id } of replayJobs) {
        await poll(async () => (await (await queue.getJob(id))?.getState()) === "completed");
        await (await queue.getJob(id)).remove();
        await database.analysisJob.delete({ where: { id } });
        observations.delete(id);
      }
      replay = await burst(replayJobs.map(({ index }) => index));
    }
    return {
      workers: children.map(({ child }) => child.pid),
      waves,
      beforeReplay,
      replay,
      afterReplay: await countRows(),
    };
  } finally {
    globalThis.fetch = realFetch;
    await new Promise((resolve) => server.close(resolve));
    for (const { child } of children) child.send("stop");
    for (const { exited } of children) assert.deepEqual(await exited, [0, null]);
    await queue.obliterate();
    await Promise.all([queue.close(), producer.close()]);
    await database.analysisJob.deleteMany({ where: { repositoryUrl } });
    await database.user.delete({ where: { id: ownerId } });
    await database.dependencyGraphRevision.deleteMany({ where: { repositoryId: repositoryUrl } });
  }
}

async function main() {
  const database = createDatabase(databaseUrl);
  const scratch = await mkdtemp(join(tmpdir(), "impactlens-concurrency-"));
  try {
    assert.equal(await database.analysisJob.count(), 0, "Use a dedicated empty benchmark database");
    assert.equal(
      await database.dependencyGraphRevision.count(),
      0,
      "Use a dedicated empty benchmark database",
    );
    const fixtures = [];
    for (const [name, waveCount] of [
      ["medium", 3],
      ["large", 2],
    ]) {
      const { bundle, ...fixture } = createFixture(name, scratch, waveCount * 4 - 1);
      const full = await runMode({ ...fixture, bundle }, "full", database, waveCount);
      const reuse = await runMode({ ...fixture, bundle }, "reuse", database, waveCount);
      fixtures.push({ ...fixture, full, reuse });
      process.stderr.write(`Finished concurrent ${name} waves.\n`);
    }
    return { measuredAt: new Date().toISOString(), requestsPerHead: 3, fixtures };
  } finally {
    await database.$disconnect();
    await rm(scratch, { recursive: true, force: true });
  }
}

if (process.argv[2] === "--worker") {
  await workerProcess(...process.argv.slice(3));
} else {
  process.stdout.write(JSON.stringify(await main(), null, 2) + "\n");
}
