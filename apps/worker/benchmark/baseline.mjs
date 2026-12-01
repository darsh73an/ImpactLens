import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { availableParallelism, cpus, release, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { Queue, QueueEvents } from "bullmq";
import { Redis } from "ioredis";

import {
  analysisAttempts,
  analysisJobName,
  analysisQueueName,
  analysisRetryDelayMs,
  analysisVersion,
} from "@impactlens/shared/analysis";
import { createAnalysisStore } from "@impactlens/shared/analysis-store";
import { createDatabase } from "@impactlens/shared/database";

import { preparePinnedImpact } from "../dist/analysis-pipeline.js";
import { startAnalysisWorker } from "../dist/analysis-worker.js";
import { createDependencyGraphStore } from "../dist/dependency-graph-store.js";
import { withGitWorkspace } from "../dist/diff-git.js";
import { createFixture, evaluateFixture, fixtureSizes } from "./fixture.mjs";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const coldSamples = 5;
const warmSamples = 32;
const warmups = 2;

function serviceUrl(name, protocols) {
  const value = process.env[name];
  assert(value, `Set ${name} for a dedicated, migrated local benchmark service.`);
  const url = new URL(value);
  assert(protocols.includes(url.protocol) && url.hostname === "127.0.0.1", `Use a local ${name}.`);
  return value;
}

const databaseUrl = serviceUrl("IMPACTLENS_BENCH_DATABASE_URL", ["postgres:", "postgresql:"]);
const redisUrl = serviceUrl("IMPACTLENS_BENCH_REDIS_URL", ["redis:"]);

function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

async function runSeries(fixture, count, primingCount) {
  const database = createDatabase(databaseUrl);
  const store = createAnalysisStore(database);
  const graphStore = createDependencyGraphStore(database);
  const prefix = `impactlens-bench-${randomUUID()}`;
  const queue = new Queue(analysisQueueName, { connection: { url: redisUrl }, prefix });
  const events = new QueueEvents(analysisQueueName, { connection: { url: redisUrl }, prefix });
  const { pins, bundle, groups } = fixture;
  // Supply the generated pack offline. Keep the fresh bare workspace, Git
  // process bounds, exact object reads and cleanup used by production.
  const workspace = (task) =>
    withGitWorkspace((run) =>
      task(async (args, ...limits) => {
        if (args[0] !== "fetch") return run(args, ...limits);
        await run(["bundle", "unbundle", bundle], 1024);
        return Buffer.alloc(0);
      }),
    );

  let timings;
  let prepared;
  let finished;
  let accepted;
  let preparedAt;
  let inFlightId;
  const worker = startAnalysisWorker({
    redisUrl,
    store: {
      ...store,
      async complete(...args) {
        const started = performance.now();
        timings.publicationPreparation = started - preparedAt;
        const completed = await store.complete(...args);
        finished = performance.now();
        timings.databaseWrite = finished - started;
        return completed;
      },
    },
    prefix,
    async analyze(comparison, version) {
      timings.queueAndClaim = performance.now() - accepted;
      assert.deepEqual(comparison, pins);
      prepared = await preparePinnedImpact(comparison, undefined, version, { timings, workspace });
      preparedAt = performance.now();
      return prepared;
    },
  });

  try {
    await Promise.all([queue.waitUntilReady(), events.waitUntilReady()]);
    const samples = [];
    for (let index = -primingCount; index < count; index++) {
      timings = {};
      prepared = undefined;
      finished = undefined;

      const started = performance.now();
      const submission = await store.submit(pins);
      accepted = performance.now();
      assert.equal(submission.attempts, 0);
      inFlightId = submission.id;
      const job = await queue.add(
        analysisJobName,
        {},
        {
          jobId: submission.id,
          attempts: analysisAttempts,
          backoff: { type: "exponential", delay: analysisRetryDelayMs },
        },
      );
      await job.waitUntilFinished(events, 60_000);
      const peakRssKiB = process.resourceUsage().maxRSS;
      assert(prepared, "Missing fixture analysis");
      const partial = !prepared.report.complete || prepared.graphs.length !== 2;
      const failure = partial
        ? Object.entries(prepared.report.revisions).map(([side, revision]) => ({
            side,
            unavailable: revision.unavailable,
            traversal: revision.traversal?.limitsHit,
            mappingOmissions: revision.mappingOmissions.length,
          }))
        : undefined;
      assert(Number.isFinite(finished));
      timings.endToEnd = finished - started;
      timings.acceptedToPersisted = finished - accepted;
      timings.report -= timings.traversal + timings.risk;

      const saved = await store.get(submission.id);
      const reportJson = saved.result.reportJson;
      assert.equal(saved.attempts, 1);
      assert.equal(saved.status, "completed");
      assert.deepEqual(JSON.parse(reportJson), JSON.parse(JSON.stringify(prepared.report)));
      const accuracy = partial ? undefined : evaluateFixture(prepared.report, groups);
      if (accuracy) {
        assert(
          Object.values(accuracy).every(({ fp, fn }) => fp === 0 && fn === 0),
          JSON.stringify(accuracy),
        );
      }

      const loadStarted = performance.now();
      const loadedGraphs = [];
      for (const graph of prepared.graphs) loadedGraphs.push(await graphStore.load(graph.scope));
      timings.databaseLoad = performance.now() - loadStarted;
      for (const [graphIndex, graph] of prepared.graphs.entries()) {
        assert.equal(loadedGraphs[graphIndex]?.contentHash, graph.contentHash);
      }
      const graphs = prepared.graphs.map((graph) => ({
        sha: graph.scope.commitSha,
        nodes: graph.nodes.size,
        edges: graph.edges.length,
        uncertain: graph.uncertain.length,
        hash: graph.contentHash,
      }));
      const [storage] = await database.$queryRaw`
        SELECT (
          (SELECT COALESCE(sum(pg_column_size(g)), 0) FROM dependency_graph_revisions g
              WHERE g.repository_id = ${pins.repositoryUrl}) +
          (SELECT COALESCE(sum(pg_column_size(n)), 0) FROM source_symbols n
              JOIN dependency_graph_revisions g ON g.id = n.graph_id
              WHERE g.repository_id = ${pins.repositoryUrl}) +
          (SELECT COALESCE(sum(pg_column_size(e)), 0) FROM dependency_edges e
              JOIN dependency_graph_revisions g ON g.id = e.graph_id
              WHERE g.repository_id = ${pins.repositoryUrl})
        ) AS bytes
      `;
      if (index >= 0) {
        samples.push({
          timingsMs: timings,
          peakRssKiB,
          graphRowBytes: Number(storage.bytes),
          reportBytes: Buffer.byteLength(reportJson),
          reportHash: sha256(reportJson),
          graphs,
          accuracy,
          failure,
        });
      }
      // Reset exact identities so each iteration performs a fresh publish and full index.
      await job.remove();
      await database.analysisJob.delete({ where: { id: submission.id } });
      await database.dependencyGraphRevision.deleteMany({
        where: { repositoryId: pins.repositoryUrl },
      });
      inFlightId = undefined;
    }
    return samples;
  } finally {
    try {
      await worker.close();
      await worker.done;
      await queue.obliterate();
      if (inFlightId) {
        await database.analysisJob.deleteMany({ where: { id: inFlightId } });
        await database.dependencyGraphRevision.deleteMany({
          where: { repositoryId: pins.repositoryUrl },
        });
      }
    } finally {
      await Promise.all([queue.close(), events.close(), database.$disconnect()]);
    }
  }
}

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const median = (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2;
  return { median, ...(n >= 30 && { p95: sorted[Math.ceil(n * 0.95) - 1] }) };
}

function summarize(samples) {
  const keys = Object.keys(samples[0].timingsMs);
  return Object.fromEntries(
    keys.map((key) => [key, stats(samples.map(({ timingsMs }) => timingsMs[key]))]),
  );
}

function child(fixture, samples, warmupCount) {
  return JSON.parse(
    execFileSync(
      process.execPath,
      [
        fileURLToPath(import.meta.url),
        "--series",
        JSON.stringify(fixture),
        String(samples),
        String(warmupCount),
      ],
      {
        encoding: "utf8",
        maxBuffer: 2 * 1024 * 1024,
        timeout: 75_000 * (samples + warmupCount + 1),
      },
    ),
  );
}

async function main() {
  const database = createDatabase(databaseUrl);
  const redis = new Redis(redisUrl, {
    lazyConnect: true,
    connectTimeout: 2000,
    retryStrategy: () => null,
  });
  let postgresVersion;
  let redisVersion;
  try {
    assert.equal(await database.analysisJob.count(), 0, "Use an empty benchmark database");
    assert.equal(
      await database.dependencyGraphRevision.count(),
      0,
      "Use an empty benchmark database",
    );
    [postgresVersion] = await database.$queryRaw`SHOW server_version`;
    const serverInfo = await redis.info("server");
    redisVersion = /^redis_version:([^\r\n]+)/m.exec(serverInfo)?.[1];
  } finally {
    redis.disconnect();
    await database.$disconnect();
  }
  const scratch = mkdtempSync(join(tmpdir(), "impactlens-benchmark-"));
  try {
    const quick = process.argv[2] === "--smoke";
    const fixtures = [];
    for (const name of Object.keys(fixtureSizes)) {
      const fixture = createFixture(name, scratch);
      const input = {
        name,
        groups: fixture.groups,
        sourceFiles: fixture.sourceFiles,
        sourceBytes: fixture.sourceBytes,
        pins: fixture.pins,
      };
      const cold = Array.from({ length: quick ? 1 : coldSamples }, () => child(fixture, 1, 0)[0]);
      const warm = child(fixture, quick ? 1 : warmSamples, quick ? 1 : warmups);
      const completeCold = cold.filter(({ failure }) => !failure);
      const completeWarm = warm.filter(({ failure }) => !failure);
      const complete = [...completeCold, ...completeWarm];
      assert(new Set(complete.map(({ reportHash }) => reportHash)).size <= 1);
      const result = {
        ...input,
        cold: completeCold.length ? summarize(completeCold) : null,
        warm: completeWarm.length ? summarize(completeWarm) : null,
      };
      const { graphs, reportHash, accuracy } = complete[0] ?? {};
      const raw = (samples) =>
        samples.map(({ timingsMs, peakRssKiB, graphRowBytes, reportBytes, failure }) => ({
          timingsMs,
          peakRssKiB,
          graphRowBytes,
          reportBytes,
          failure,
        }));
      fixtures.push({
        ...result,
        graphs,
        reportHash,
        accuracy,
        completedSamples: { cold: completeCold.length, warm: completeWarm.length },
        samples: { cold: raw(cold), warm: raw(warm) },
      });
      process.stderr.write(
        `Measured ${name} (${completeCold.length}/${cold.length} cold complete, ${completeWarm.length}/${warm.length} warm complete).\n`,
      );
    }
    return {
      measuredAt: new Date().toISOString(),
      environment: {
        node: process.version,
        platform: process.platform,
        architecture: process.arch,
        kernel: release(),
        cpu: cpus()[0].model,
        availableCpus: availableParallelism(),
        ramBytes: totalmem(),
        postgresVersion: postgresVersion.server_version,
        redisVersion,
        gitVersion: execFileSync("/usr/bin/git", ["--version"], { encoding: "utf8" }).trim(),
        impactLensHead: execFileSync("/usr/bin/git", ["rev-parse", "HEAD"], {
          cwd: repoRoot,
          encoding: "utf8",
        }).trim(),
      },
      analyzerVersion: analysisVersion,
      warmupsPerFixture: quick ? 1 : warmups,
      fixtures,
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const results =
  process.argv[2] === "--series"
    ? await runSeries(JSON.parse(process.argv[3]), Number(process.argv[4]), Number(process.argv[5]))
    : await main();
process.stdout.write(JSON.stringify(results, null, 2) + "\n");
