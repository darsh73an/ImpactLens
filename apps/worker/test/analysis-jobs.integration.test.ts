import { execFileSync, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createConnection, createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { Redis } from "ioredis";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  analysisIdentity,
  analysisVersion,
  createAnalysisQueue,
  factorImpactAnalysisVersion,
  impactReportVersion,
  legacyAnalysisVersion,
  previousImpactAnalysisVersion,
  previousImpactReportVersion,
  scoringImpactAnalysisVersion,
} from "@impactlens/shared/analysis";
import type { AnalysisQueue, PinnedComparison } from "@impactlens/shared/analysis";
import { createAnalysisStore } from "@impactlens/shared/analysis-store";
import { createDatabase } from "@impactlens/shared/database";

import { typeScriptAnalyzer } from "../../../packages/code-analyzer/test/compiled-analyzer.js";
import { createApp } from "../../api/src/app.js";
import { preparePinnedImpact } from "../src/analysis-pipeline.js";
import { startAnalysisWorker } from "../src/analysis-worker.js";
import { createDependencyGraphStore } from "../src/dependency-graph-store.js";
import * as gitWorkspace from "../src/diff-git.js";
import { DiffError } from "../src/diff-types.js";
import { buildImpactReport } from "../src/impact-report.js";
import type { ImpactReport } from "../src/impact-report.js";
import { emptyReportRevision, legacyRoute, reportFixture } from "./impact-report-fixture.js";

import { evaluateMilestoneReport, milestoneFixture } from "./milestone-impact-fixture.js";
import { regressionFixture } from "./regression-test-fixture.js";

const databaseUrl = process.env.IMPACTLENS_TEST_DATABASE_URL;
const redisUrl = process.env.IMPACTLENS_TEST_REDIS_URL;
const realFetch = globalThis.fetch;
const baseSha = "a".repeat(40);
const headSha = "b".repeat(40);
const laterSha = "c".repeat(40);
const analysesPath = "/api/v1/analyses";
const waitOptions = { timeout: 8_000, interval: 25 };

const reportSchema = z.looseObject({
  id: z.string(),
  status: z.enum(["queued", "processing", "completed", "failed"]),
  attempts: z.number(),
  baseSha: z.string(),
  headSha: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  error: z.object({ code: z.string(), message: z.string() }).nullable(),
  result: z.unknown().optional(),
});

function result(comparison: PinnedComparison): ImpactReport {
  return buildImpactReport(
    { ...comparison, complete: true, files: [] },
    {
      base: emptyReportRevision(comparison.repositoryUrl, comparison.baseSha),
      head: emptyReportRevision(comparison.repositoryUrl, comparison.headSha),
    },
  );
}

function deferred() {
  let resolve!: (value?: PromiseLike<void>) => void;
  const promise = new Promise<void>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

function mockGitHub(pins: { baseSha: string; headSha: string }) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const href = input instanceof Request ? input.url : input;
    const url = new URL(href);
    if (url.hostname !== "api.github.com") return realFetch(input, init);

    const [, , owner, name, resource] = url.pathname.split("/");
    if (!resource) {
      return Response.json({
        full_name: `${owner}/${name}`,
        private: false,
        visibility: "public",
      });
    }
    const sha = url.pathname.endsWith("/base")
      ? pins.baseSha
      : url.pathname.endsWith("/later")
        ? laterSha
        : pins.headSha;
    return Response.json({
      ref: `refs/heads/${url.pathname.split("/").at(-1) ?? ""}`,
      object: { type: "commit", sha },
    });
  });
}

async function listen(app: ReturnType<typeof createApp>) {
  const server = createServer(app);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing listener address");
  return {
    request: (path: string, init?: RequestInit) =>
      realFetch(`http://127.0.0.1:${String(address.port)}${path}`, init),
    async close() {
      server.close();
      await once(server, "close");
    },
  };
}

async function setup(
  cleanup: (() => Promise<void>)[],
  retryDelayMs = 80,
  pins = { baseSha, headSha },
) {
  if (!databaseUrl || !redisUrl) throw new Error("Missing integration service URLs");
  const serviceRedisUrl = redisUrl;
  mockGitHub(pins);

  const prefix = `impactlens-test-${randomUUID()}`;
  const repositoryUrl = `https://github.com/impactlens-fixture/${prefix}`;
  const id = analysisIdentity({ repositoryUrl, ...pins }).id;
  const database = createDatabase(databaseUrl);
  const store = createAnalysisStore(database);
  const queue = createAnalysisQueue(redisUrl, { prefix, retryDelayMs });

  cleanup.push(async () => {
    const client = new Redis(redisUrl, {
      commandTimeout: 2_000,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
    });
    try {
      let cursor = "0";
      do {
        const [next, keys] = await client.scan(cursor, "MATCH", `${prefix}:*`);
        if (keys.length) await client.del(...keys);
        cursor = next;
      } while (cursor !== "0");
    } finally {
      client.disconnect();
      await queue.close();
      try {
        await database.analysisJob.deleteMany({ where: { repositoryUrl } });
        await database.dependencyGraphRevision.deleteMany({
          where: { repositoryId: repositoryUrl },
        });
      } finally {
        await database.$disconnect();
      }
    }
  });

  async function startApi(producer: AnalysisQueue = queue, analysisStore = store) {
    const api = await listen(createApp(analysisStore, producer));
    cleanup.push(() => api.close());
    return api;
  }

  const api = await startApi();

  function post(head = "head", send = api.request) {
    return send(analysesPath, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repositoryUrl, base: "refs/heads/base", head: `refs/heads/${head}` }),
    });
  }

  async function atStatus(status: z.infer<typeof reportSchema>["status"], runId = id) {
    return vi.waitFor(async () => {
      const response = await api.request(`${analysesPath}/${runId}`);
      expect(response.status).toBe(200);
      const report = reportSchema.parse(await response.json());
      expect(report.status).toBe(status);
      return report;
    }, waitOptions);
  }

  async function atQueueState(state: string) {
    return vi.waitFor(async () => {
      const job = await queue.getJob(id);
      expect(await job?.getState()).toBe(state);
      if (!job) throw new Error("Missing job");
      return job;
    }, waitOptions);
  }

  function startWorker(
    compare: NonNullable<Parameters<typeof startAnalysisWorker>[0]["analyze"]> = (input) =>
      Promise.resolve(result(input)),
    overrides: { redisUrl?: string; store?: typeof store } = {},
  ) {
    const worker = startAnalysisWorker({
      redisUrl: overrides.redisUrl ?? serviceRedisUrl,
      store: overrides.store ?? store,
      prefix,
      analyze: compare,
      lockDuration: 1_000,
      stalledInterval: 200,
      reconcileInterval: 100,
    });
    void worker.done.catch(() => undefined);
    cleanup.push(() => worker.close());
    return worker;
  }

  async function crashWorker() {
    const child = fork(new URL("./fixtures/interrupted-analysis-worker.ts", import.meta.url), [], {
      execArgv: ["--conditions=impactlens-source", "--import", "tsx"],
      env: { ...process.env, IMPACTLENS_TEST_QUEUE_PREFIX: prefix },
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    const exited = once(child, "exit");
    cleanup.push(async () => {
      child.kill("SIGKILL");
      await exited;
    });
    let processing = false;
    child.once("message", (message: unknown) => {
      processing = message === "processing";
    });
    // The fixture sends this only after its claim is persisted and the processor is invoked.
    await vi.waitFor(() => {
      if (child.exitCode !== null) throw new Error("Worker child exited before processing");
      expect(processing).toBe(true);
    }, waitOptions);
    child.kill("SIGKILL");
    expect(await exited).toEqual([null, "SIGKILL"]);
  }

  return {
    api,
    startApi,
    database,
    store,
    queue,
    repositoryUrl,
    prefix,
    id,
    post,
    atStatus,
    atQueueState,
    startWorker,
    crashWorker,
    redisUrl,
    databaseUrl,
  };
}

async function prepareGitFixture(cleanup: (() => Promise<void>)[], fixture = reportFixture) {
  const workspace = await mkdtemp(join(tmpdir(), "impactlens-report-git-"));
  cleanup.push(() => rm(workspace, { recursive: true, force: true }));
  const source = join(workspace, "source");
  const bare = join(workspace, "bare");
  await mkdir(source);
  const git = (...args: string[]) =>
    execFileSync("/usr/bin/git", args, {
      cwd: source,
      encoding: "utf8",
      env: {
        PATH: "/usr/bin:/bin",
        HOME: workspace,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_AUTHOR_NAME: "Report Fixture",
        GIT_AUTHOR_EMAIL: "report@example.test",
        GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z",
        GIT_COMMITTER_NAME: "Report Fixture",
        GIT_COMMITTER_EMAIL: "report@example.test",
        GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z",
      },
    }).trim();

  async function commit(side: keyof typeof reportFixture) {
    for (const { path, text } of fixture[side]) {
      const destination = join(source, path);
      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, text);
    }
    git("add", "--all");
    git("commit", "--quiet", "-m", side);
    return git("rev-parse", "HEAD");
  }

  git("init", "--quiet", "--template=");
  const baseSha = await commit("base");
  const headPaths = new Set(fixture.head.map(({ path }) => path));
  for (const { path } of fixture.base) {
    if (!headPaths.has(path)) await rm(join(source, path));
  }
  const headSha = await commit("head");
  git("clone", "--quiet", "--bare", "--template=", source, bare);
  const workspaceCalls = vi
    .spyOn(gitWorkspace, "withGitWorkspace")
    .mockImplementation(async (task) => {
      const run = gitWorkspace.createGitRunner(bare);
      return task((args, ...limits) =>
        args[0] === "fetch" ? Promise.resolve(Buffer.alloc(0)) : run(args, ...limits),
      );
    });
  return { baseSha, headSha, workspaceCalls };
}

describe.skipIf(!databaseUrl || !redisUrl)("analysis jobs with PostgreSQL and Redis", () => {
  const cleanup: (() => Promise<void>)[] = [];
  afterEach(async () => {
    const failures: unknown[] = [];
    for (const close of cleanup.splice(0).reverse()) {
      try {
        await close();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, "Integration cleanup failed");
  }, 12_000);

  it("reads exact Git trees, publishes labelled evidence by run ID, and serves legacy diff runs", async () => {
    const { workspaceCalls, ...pins } = await prepareGitFixture(cleanup);
    const f = await setup(cleanup, 80, pins);
    f.startWorker((comparison, version) =>
      preparePinnedImpact(comparison, typeScriptAnalyzer, version),
    );
    expect((await f.post()).status).toBe(202);
    const completed = await f.atStatus("completed");
    expect(completed).toMatchObject({
      attempts: 1,
      result: {
        ...pins,
        runId: f.id,
        reportVersion: impactReportVersion,
        exactDiffComplete: true,
        complete: true,
        summary: { changedFiles: 2, deleted: 1, modified: 1 },
        riskFactors: {
          C: { score: 7, evidence: { additions: 2, deletions: 5 } },
          D: { score: 29, evidence: { confirmedEndpoints: 2, maxRuntimeDepth: 3 } },
          A: { score: 20, evidence: { anchoredChanges: 1 } },
          T: { score: null },
          H: { score: null },
        },
        riskAssessment: {
          modelVersion: "risk-score-v1",
          score: 1235 / 70,
          severity: "High",
          evidenceCoverage: { ratio: 0.7, status: "partial" },
          severityFloors: [{ reason: "breaking-public-api" }],
        },
        files: [
          { kind: "deleted", old: { path: legacyRoute }, lines: { deletions: 2 } },
          { kind: "modified", new: { path: "logic.ts" }, lines: { additions: 2, deletions: 3 } },
        ],
        revisions: {
          base: {
            commitSha: pins.baseSha,
            affectedEndpoints: [{ status: "removed", route: { path: "/api/legacy" } }],
            summary: { changedSymbols: 2, affectedSymbols: { total: 1 } },
          },
          head: {
            commitSha: pins.headSha,
            affectedEndpoints: [
              { route: { path: "/api/current" }, handlerImpact: { distance: 3 } },
            ],
            summary: { changedSymbols: 3, affectedSymbols: { total: 4, typeOnly: 1 } },
          },
        },
      },
    });
    const reportEvidence = z
      .object({
        revisions: z.object({
          head: z.object({
            evidence: z.object({
              nodes: z.array(z.object({ symbol: z.object({ name: z.string() }).optional() })),
            }),
          }),
        }),
      })
      .parse(completed.result);
    expect(
      reportEvidence.revisions.head.evidence.nodes.some(({ symbol }) => symbol?.name === "\0"),
    ).toBe(true);
    const raw = await f.database.analysisJob.findUniqueOrThrow({ where: { id: f.id } });
    expect(raw.result).toEqual({ reportJson: JSON.stringify(completed.result) });
    expect((await f.post()).status).toBe(200);
    expect(await f.atStatus("completed")).toEqual(completed);
    expect(workspaceCalls).toHaveBeenCalledTimes(1);

    const legacy = analysisIdentity(
      { repositoryUrl: f.repositoryUrl, ...pins },
      legacyAnalysisVersion,
    );
    await f.database.analysisJob.create({ data: legacy });
    await f.queue.enqueue(legacy.id);
    expect(await f.atStatus("completed", legacy.id)).toMatchObject({
      result: { ...pins, complete: true, files: [{ kind: "deleted" }, { kind: "modified" }] },
    });
    expect(await f.atStatus("completed")).toEqual(completed);
    expect(workspaceCalls).toHaveBeenCalledTimes(2);

    const previous = analysisIdentity(
      { repositoryUrl: f.repositoryUrl, ...pins },
      previousImpactAnalysisVersion,
    );
    expect(previous.id).not.toBe(f.id);
    await f.database.analysisJob.create({ data: previous });
    await f.queue.enqueue(previous.id);
    const previousRun = await f.atStatus("completed", previous.id);
    expect(previousRun).toMatchObject({
      result: {
        ...pins,
        reportVersion: previousImpactReportVersion,
        runId: previous.id,
        analyzerVersion: previousImpactAnalysisVersion,
      },
    });
    expect(previousRun.result).not.toHaveProperty("riskFactors");
    expect(previousRun.result).not.toHaveProperty("riskAssessment");
    expect(await f.atStatus("completed")).toEqual(completed);
    expect(workspaceCalls).toHaveBeenCalledTimes(3);

    const factorsOnly = analysisIdentity(
      { repositoryUrl: f.repositoryUrl, ...pins },
      factorImpactAnalysisVersion,
    );
    expect(factorsOnly.id).not.toBe(f.id);
    await f.database.analysisJob.create({ data: factorsOnly });
    await f.queue.enqueue(factorsOnly.id);
    const factorsRun = await f.atStatus("completed", factorsOnly.id);
    expect(factorsRun).toMatchObject({
      result: {
        ...pins,
        reportVersion: previousImpactReportVersion,
        runId: factorsOnly.id,
        analyzerVersion: factorImpactAnalysisVersion,
        riskFactors: { C: { score: 7 }, D: { score: 29 }, A: { score: 20 } },
      },
    });
    expect(factorsRun.result).not.toHaveProperty("riskAssessment");
    expect(await f.atStatus("completed")).toEqual(completed);
    expect(workspaceCalls).toHaveBeenCalledTimes(4);
  }, 20_000);

  it("publishes ranked static test evidence and isolates a prior scoring result for the same Git pins", async () => {
    const { workspaceCalls, ...pins } = await prepareGitFixture(cleanup, regressionFixture);
    const f = await setup(cleanup, 80, pins);
    f.startWorker((comparison, version) =>
      preparePinnedImpact(comparison, typeScriptAnalyzer, version),
    );
    expect((await f.post()).status).toBe(202);
    const completed = await f.atStatus("completed");
    expect(completed).toMatchObject({
      attempts: 1,
      result: {
        ...pins,
        runId: f.id,
        reportVersion: impactReportVersion,
        testRecommendations: {
          execution: "not-run",
          status: "linked",
          gap: { linked: 3, withoutConfirmedLink: 1 },
          recommendations: [
            { path: "tests/a.test.ts", rank: 1, relationship: "confirmed" },
            { path: "tests/b.spec.js", rank: 2, relationship: "confirmed" },
            { path: "tests/old.test.ts", rank: 3, headStatus: "absent", relationship: "confirmed" },
            { path: "tests/file.spec.jsx", rank: 4, relationship: "confirmed" },
            { path: "tests/types.test.ts", rank: 5, relationship: "confirmed" },
            { path: "tests/near.spec.tsx", rank: 6, relationship: "confirmed" },
            { path: "tests/route.test.mjs", rank: 7, relationship: "confirmed" },
            { path: "src/core.spec.ts", rank: 8, relationship: "heuristic" },
          ],
        },
        riskFactors: { T: { score: 25 } },
        riskAssessment: { evidenceCoverage: { ratio: 0.9 } },
      },
    });
    const old = analysisIdentity(
      { ...pins, repositoryUrl: f.repositoryUrl },
      scoringImpactAnalysisVersion,
    );
    await f.database.analysisJob.create({ data: old });
    await f.queue.enqueue(old.id);
    const legacy = await f.atStatus("completed", old.id);
    expect(legacy.result).toMatchObject({
      ...pins,
      runId: old.id,
      reportVersion: previousImpactReportVersion,
      analyzerVersion: scoringImpactAnalysisVersion,
      riskFactors: { T: { score: null, evidence: null } },
      riskAssessment: { evidenceCoverage: { ratio: 0.3 } },
    });
    expect(legacy.result).toHaveProperty(
      "revisions.head.skipped",
      expect.arrayContaining([{ path: "src/core.spec.ts", reason: "not-indexed" }]),
    );
    expect(legacy.result).not.toHaveProperty("testRecommendations");
    const graphs = await f.database.dependencyGraphRevision.findMany({
      where: { repositoryId: f.repositoryUrl },
      select: { commitSha: true, dependencyAnalyzerVersion: true },
    });
    expect(graphs).toHaveLength(4);
    for (const sha of [pins.baseSha, pins.headSha]) {
      expect(
        graphs
          .filter(({ commitSha }) => commitSha === sha)
          .map(({ dependencyAnalyzerVersion }) => dependencyAnalyzerVersion)
          .sort(),
      ).toEqual(["typescript-dependencies-v3", "typescript-dependencies-v3-test-roots-v1"]);
    }
    const raw = await f.database.analysisJob.findUniqueOrThrow({ where: { id: f.id } });
    expect(raw.result).toEqual({ reportJson: JSON.stringify(completed.result) });
    expect((await f.post()).status).toBe(200);
    expect(await f.atStatus("completed")).toEqual(completed);
    expect(workspaceCalls).toHaveBeenCalledTimes(2);
  }, 20_000);

  it("matches independent impact labels after graph and report publication, rollback and retry", async () => {
    const { workspaceCalls, ...pins } = await prepareGitFixture(cleanup, milestoneFixture);
    const f = await setup(cleanup, 250, pins);
    const second = createDatabase(f.databaseUrl);
    cleanup.push(() => second.$disconnect());
    const comparison = { repositoryUrl: f.repositoryUrl, ...pins };
    const prepare = () => preparePinnedImpact(comparison, typeScriptAnalyzer);
    const entered = deferred();
    const retry = deferred();
    let staged: { graphs: number; visibleGraphs: number; visibleRun: unknown } | undefined;
    const complete = vi
      .fn<typeof f.store.complete>()
      .mockImplementationOnce((id, token, report, writeEvidence) =>
        f.store.complete(id, token, report, async (tx) => {
          if (!writeEvidence) throw new Error("Missing graph writer");
          await writeEvidence(tx);
          staged = {
            graphs: await tx.dependencyGraphRevision.count({
              where: { repositoryId: f.repositoryUrl },
            }),
            visibleGraphs: await second.dependencyGraphRevision.count({
              where: { repositoryId: f.repositoryUrl },
            }),
            visibleRun: await f.atStatus("processing"),
          };
          throw new Error("simulated failure after staging both graphs");
        }),
      )
      .mockImplementation((...args) => f.store.complete(...args));
    expect((await f.post()).status).toBe(202);
    const analyze = vi
      .fn(prepare)
      .mockImplementationOnce(prepare)
      .mockImplementationOnce(async () => {
        entered.resolve();
        await retry.promise;
        return prepare();
      });
    f.startWorker(analyze, { store: { ...f.store, complete } });

    try {
      await entered.promise;
      expect(
        await second.dependencyGraphRevision.count({ where: { repositoryId: f.repositoryUrl } }),
      ).toBe(0);
      expect(await f.atStatus("processing")).toMatchObject({ attempts: 2, result: null });
      expect(staged).toMatchObject({
        graphs: 2,
        visibleGraphs: 0,
        visibleRun: { attempts: 1, result: null },
      });
      const first = complete.mock.calls[0];
      const staleWrite = vi.fn(first[3]);
      expect(await f.store.complete(f.id, first[1], first[2], staleWrite)).toBe(false);
      expect(staleWrite).not.toHaveBeenCalled();
    } finally {
      retry.resolve();
    }

    const completed = await f.atStatus("completed");
    const prepared = (await analyze.mock.settledResults[1].value) as Awaited<
      ReturnType<typeof prepare>
    >;
    expect(completed.attempts).toBe(2);
    expect(completed.result).toEqual(prepared.report);
    expect(prepared.report.complete).toBe(true);
    const perfect = (tp: number) => ({
      tp,
      fp: 0,
      fn: 0,
      precision: 1,
      recall: 1,
      f1: 1,
      extra: [],
      missing: [],
    });
    expect(evaluateMilestoneReport(prepared.report)).toEqual({
      symbols: perfect(8),
      files: perfect(7),
      endpoints: perfect(3),
    });
    const reader = createDependencyGraphStore(second);
    for (const graph of prepared.graphs) expect(await reader.load(graph.scope)).toEqual(graph);
    const [graph] = prepared.graphs;
    expect(await reader.load({ ...graph.scope, commitSha: laterSha })).toBeUndefined();
    expect((await f.post()).status).toBe(200);
    expect(await f.atStatus("completed")).toEqual(completed);
    expect(workspaceCalls).toHaveBeenCalledTimes(2);
  }, 25_000);

  it("keeps the report hidden when PostgreSQL rejects completion and publishes the retry", async () => {
    const f = await setup(cleanup, 250);
    const first = deferred();
    const gate = deferred();
    const complete = vi
      .fn<typeof f.store.complete>()
      .mockImplementationOnce(async (id) => {
        try {
          await f.database.analysisJob.update({
            where: { id },
            data: { status: "completed", attemptToken: null, finishedAt: new Date() },
          });
          throw new Error("Database accepted a completed run without a result");
        } finally {
          first.resolve();
        }
      })
      .mockImplementation((...args) => f.store.complete(...args));
    const analyze = vi.fn(async (input: PinnedComparison) => {
      if (analyze.mock.calls.length > 1) await gate.promise;
      return result(input);
    });
    expect((await f.post()).status).toBe(202);
    f.startWorker(analyze, { store: { ...f.store, complete } });
    try {
      await first.promise;
      expect(await f.atStatus("processing")).toMatchObject({ result: null, finishedAt: null });
    } finally {
      gate.resolve();
    }
    expect(await f.atStatus("completed")).toMatchObject({
      attempts: 2,
      result: { runId: f.id, reportVersion: impactReportVersion },
    });
    expect(complete).toHaveBeenCalledTimes(2);
  }, 15_000);

  it("lists durable summaries by newest submission with stable cursor pages", async () => {
    const f = await setup(cleanup);
    const pageSchema = z.object({
      analyses: z.array(reportSchema),
      nextCursor: z.string().nullable(),
    });

    async function history(cursor?: string) {
      const response = await f.api.request(
        cursor ? `${analysesPath}?cursor=${cursor}` : analysesPath,
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      return pageSchema.parse(await response.json());
    }

    expect(await history()).toEqual({ analyses: [], nextCursor: null });
    const createdAt = new Date("2026-01-01T00:00:00Z");
    const identities = Array.from({ length: 26 }, (_, index) =>
      analysisIdentity({
        repositoryUrl: f.repositoryUrl,
        baseSha,
        headSha: index.toString(16).padStart(40, "0"),
      }),
    );
    await f.database.analysisJob.createMany({
      data: identities.map((identity) => ({
        ...identity,
        createdAt,
        status: "failed",
        errorCode: "DIFF_LIMIT",
        finishedAt: createdAt,
        deliverySettled: true,
      })),
    });
    await f.post();
    f.startWorker();
    const completed = await f.atStatus("completed");

    const first = await history();
    expect(first.analyses).toHaveLength(25);
    expect(first.analyses[0]).toMatchObject({ id: f.id, status: "completed", baseSha, headSha });
    expect(first.analyses[0]).not.toHaveProperty("result");
    expect(first.nextCursor).toBe(first.analyses.at(-1)?.id);
    expect(first.nextCursor).not.toBeNull();
    const second = await history(first.nextCursor ?? undefined);
    expect(second.nextCursor).toBeNull();
    expect([...first.analyses, ...second.analyses].map(({ id }) => id)).toEqual([
      f.id,
      ...identities
        .map(({ id }) => id)
        .sort()
        .reverse(),
    ]);
    expect(await f.atStatus("completed")).toEqual(completed);
  }, 15_000);

  it("deduplicates concurrent submissions, persists lifecycle, and isolates revision pairs", async () => {
    const f = await setup(cleanup);
    const otherDatabase = createDatabase(f.databaseUrl);
    const otherQueue = createAnalysisQueue(f.redisUrl, { prefix: f.prefix });
    cleanup.push(
      () => otherDatabase.$disconnect(),
      () => otherQueue.close(),
    );
    const otherApi = await f.startApi(otherQueue, createAnalysisStore(otherDatabase));
    const responses = await Promise.all(
      Array.from({ length: 24 }, (_, index) =>
        f.post(index % 2 ? "head" : "alias", index % 2 ? f.api.request : otherApi.request),
      ),
    );
    for (const response of responses) {
      expect(response.status).toBe(202);
      expect(response.headers.get("location")).toBe(`${analysesPath}/${f.id}`);
      expect(reportSchema.parse(await response.json())).toMatchObject({
        id: f.id,
        baseSha,
        headSha,
        status: "queued",
        attempts: 0,
      });
    }
    expect(await f.database.analysisJob.count({ where: { repositoryUrl: f.repositoryUrl } })).toBe(
      1,
    );
    await f.atQueueState("waiting");
    const unknown = analysisIdentity({
      repositoryUrl: f.repositoryUrl,
      baseSha,
      headSha: laterSha,
    });
    expect((await f.api.request(`${analysesPath}/${unknown.id}`)).status).toBe(404);

    const gate = deferred();
    const compare = vi.fn(async (input: PinnedComparison) => {
      if (input.headSha === headSha) await gate.promise;
      return result(input);
    });
    f.startWorker(compare);
    try {
      const processing = await f.atStatus("processing");
      expect(processing).toMatchObject({ attempts: 1, finishedAt: null });
      expect(processing.startedAt).toBeTypeOf("string");
    } finally {
      gate.resolve();
    }
    const completed = await f.atStatus("completed");
    expect(completed).toMatchObject({
      attempts: 1,
      result: { reportVersion: impactReportVersion, complete: true, baseSha, headSha },
    });
    expect(completed.finishedAt).toBeTypeOf("string");
    expect((await f.atQueueState("completed")).returnvalue).toBeNull();
    expect((await f.post()).status).toBe(200);
    expect(compare).toHaveBeenCalledTimes(1);

    const later = reportSchema.parse(await (await f.post("later")).json());
    expect(later.id).not.toBe(f.id);
    expect(await f.atStatus("completed", later.id)).toMatchObject({
      result: { headSha: laterSha },
    });
    expect(await f.atStatus("completed")).toEqual(completed);
  }, 15_000);

  it("retries transient Git failures with exponential backoff and the same pins", async () => {
    const f = await setup(cleanup, 250);
    const compare = vi
      .fn<(input: PinnedComparison, version: string) => Promise<ImpactReport>>()
      .mockRejectedValue(new DiffError("GIT_TRANSIENT"));
    expect((await f.post()).status).toBe(202);

    // Drain each failed delivery before another worker can promote its delayed retry.
    for (const [index, delay] of [250, 500].entries()) {
      const draining = deferred();
      const worker = f.startWorker(async (input, version) => {
        draining.resolve(worker.close());
        return compare(input, version);
      });
      await draining.promise;
      expect(await f.atQueueState("delayed")).toMatchObject({ attemptsMade: index + 1, delay });
      expect(await f.atStatus("queued")).toMatchObject({ attempts: index + 1, error: null });
    }

    f.startWorker(compare);
    expect(await f.atStatus("failed")).toMatchObject({
      attempts: 3,
      result: null,
      error: { code: "GIT_TRANSIENT" },
    });
    expect((await f.atQueueState("failed")).attemptsMade).toBe(3);
    expect(compare.mock.calls).toEqual(
      Array.from({ length: 3 }, () => [
        { repositoryUrl: f.repositoryUrl, baseSha, headSha },
        analysisVersion,
      ]),
    );
    expect((await f.post()).status).toBe(200);
  }, 15_000);

  it("stops on a permanent resource error and persists a sanitized diagnostic", async () => {
    const f = await setup(cleanup);
    const error = new DiffError("REPOSITORY_LIMIT");
    error.message = "private local path and transport details";
    const compare = vi.fn().mockRejectedValue(error);
    expect((await f.post()).status).toBe(202);
    f.startWorker(compare);
    expect(await f.atStatus("failed")).toMatchObject({
      attempts: 1,
      result: null,
      error: { code: "REPOSITORY_LIMIT" },
    });
    expect((await f.atQueueState("failed")).failedReason).toBe("REPOSITORY_LIMIT");
    expect(compare).toHaveBeenCalledTimes(1);
  });

  it("recovers an active job after its worker process is killed", async () => {
    const f = await setup(cleanup);
    expect((await f.post()).status).toBe(202);
    await f.crashWorker();
    expect(await f.atStatus("processing")).toMatchObject({ attempts: 1 });
    f.startWorker();
    expect(await f.atStatus("completed")).toMatchObject({ attempts: 2 });
    expect((await f.atQueueState("completed")).stalledCounter).toBe(1);
  }, 15_000);

  it("persists terminal failure after the BullMQ stall budget is exhausted", async () => {
    const f = await setup(cleanup);
    expect((await f.post()).status).toBe(202);
    await f.crashWorker();
    await f.crashWorker();
    const compare = vi.fn((input: PinnedComparison) => Promise.resolve(result(input)));
    f.startWorker(compare);
    expect(await f.atStatus("failed")).toMatchObject({
      attempts: 2,
      error: { code: "ANALYSIS_INTERRUPTED" },
    });
    expect(compare).not.toHaveBeenCalled();
  }, 20_000);

  it("redelivers after Redis connectivity returns and preserves the queued run during outage", async () => {
    const f = await setup(cleanup);
    const upstream = new URL(f.redisUrl);
    let available = false;
    const proxy = createTcpServer((incoming) => {
      if (!available) {
        incoming.destroy();
        return;
      }
      const outgoing = createConnection({
        host: upstream.hostname,
        port: Number(upstream.port || 6379),
      });
      incoming.on("error", () => outgoing.destroy());
      outgoing.on("error", () => incoming.destroy());
      incoming.on("close", () => outgoing.destroy());
      outgoing.on("close", () => incoming.destroy());
      incoming.pipe(outgoing).pipe(incoming);
    });
    proxy.listen(0, "127.0.0.1");
    await once(proxy, "listening");
    cleanup.push(async () => {
      proxy.close();
      await once(proxy, "close");
    });

    const address = proxy.address();
    if (!address || typeof address === "string") throw new Error("Missing proxy address");
    const proxied = new URL(f.redisUrl);
    proxied.hostname = "127.0.0.1";
    proxied.port = String(address.port);
    const queue = createAnalysisQueue(proxied.href, { prefix: f.prefix });
    cleanup.push(() => queue.close());
    const api = await f.startApi(queue);
    f.startWorker(undefined, { redisUrl: proxied.href });

    expect((await f.post("head", api.request)).status).toBe(202);
    expect(await f.atStatus("queued")).toMatchObject({ attempts: 0 });
    expect(await f.queue.getJob(f.id)).toBeUndefined();
    available = true;
    expect(await f.atStatus("completed")).toMatchObject({ attempts: 1 });
    await f.atQueueState("completed");
  }, 15_000);

  it("recreates a missing delivery and rejects writes from stale attempts", async () => {
    const f = await setup(cleanup);
    expect((await f.post()).status).toBe(202);
    await (await f.atQueueState("waiting")).remove();

    const row = await f.store.readDelivery(f.id);
    if (!row) throw new Error("Missing durable run");
    const oldToken = await f.store.claim(row);
    if (!oldToken) throw new Error("Missing first claim");
    expect(await f.store.claim(row)).toBeUndefined();
    await expect(
      f.database.analysisJob.update({
        where: { id: f.id },
        data: { status: "completed" },
      }),
    ).rejects.toThrow();

    const gate = deferred();
    const entered = deferred();
    f.startWorker(async (input) => {
      entered.resolve();
      await gate.promise;
      return result(input);
    });
    try {
      await entered.promise;
      expect(await f.atStatus("processing")).toMatchObject({ attempts: 2, result: null });
      expect(await f.store.complete(f.id, oldToken, { reportJson: "{}" })).toBe(false);
      expect(await f.atStatus("processing")).toMatchObject({ attempts: 2, result: null });
    } finally {
      gate.resolve();
    }
    expect(await f.atStatus("completed")).toMatchObject({ attempts: 2 });
    expect(await f.store.recordAttemptFailure(f.id, oldToken, "GIT_FAILED")).toBe(false);
    expect(await f.atStatus("completed")).toMatchObject({ attempts: 2, error: null });
  });

  it("replays a committed result without comparing again when the commit response is lost", async () => {
    const f = await setup(cleanup);
    const compare = vi.fn((input: PinnedComparison) => Promise.resolve(result(input)));
    expect((await f.post()).status).toBe(202);
    const complete = vi.fn<typeof f.store.complete>(async (...args) => {
      await f.store.complete(...args);
      throw new Error("simulated connection loss after the commit");
    });
    f.startWorker(compare, { store: { ...f.store, complete } });
    expect(await f.atStatus("completed")).toMatchObject({ attempts: 1 });
    await f.atQueueState("completed");
    expect(compare).toHaveBeenCalledTimes(1);
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it("keeps a committed result when the BullMQ delivery ends in failure", async () => {
    const f = await setup(cleanup);
    const compare = vi.fn((input: PinnedComparison) => Promise.resolve(result(input)));
    expect((await f.post()).status).toBe(202);
    const readDelivery = vi
      .fn<typeof f.store.readDelivery>()
      .mockRejectedValue(new Error("secret"));

    // The first processor commits before a failure prevents its Redis acknowledgment.
    const snapshot = await f.store.readDelivery(f.id);
    if (!snapshot) throw new Error("Missing durable run");
    const token = await f.store.claim(snapshot);
    if (!token) throw new Error("Missing claim");
    const { repositoryUrl, baseSha, headSha } = snapshot;
    expect(
      await f.store.complete(f.id, token, {
        reportJson: JSON.stringify(result({ repositoryUrl, baseSha, headSha })),
      }),
    ).toBe(true);
    f.startWorker(compare, { store: { ...f.store, readDelivery } });

    await vi.waitFor(async () => {
      const job = await f.database.analysisJob.findUniqueOrThrow({ where: { id: f.id } });
      expect(job.deliverySettled).toBe(true);
      expect(await f.queue.getJob(f.id)).toBeUndefined();
    }, waitOptions);
    expect(await f.atStatus("completed")).toMatchObject({ attempts: 1, error: null });
    expect(compare).not.toHaveBeenCalled();
    expect(readDelivery).toHaveBeenCalledTimes(3);
  });

  it("finishes active work on close and leaves the next run available", async () => {
    const f = await setup(cleanup);
    const gate = deferred();
    const compare = vi.fn(async (input: PinnedComparison) => {
      await gate.promise;
      return result(input);
    });
    expect((await f.post()).status).toBe(202);
    const worker = f.startWorker(compare);
    let queuedId: string;
    let draining: Promise<void>;
    try {
      await f.atStatus("processing");
      const queued = await f.post("later");
      expect(queued.status).toBe(202);
      queuedId = reportSchema.parse(await queued.json()).id;
      draining = worker.close();
    } finally {
      gate.resolve();
    }
    await draining;
    expect(await f.atStatus("completed")).toMatchObject({ attempts: 1 });
    expect(await f.atStatus("queued", queuedId)).toMatchObject({ attempts: 0 });
    expect(compare).toHaveBeenCalledTimes(1);
  });

  it("enforces the durable attempt budget after Redis loses the job", async () => {
    const f = await setup(cleanup);
    expect((await f.post()).status).toBe(202);
    await (await f.atQueueState("waiting")).remove();
    for (let attempt = 0; attempt < 3; attempt++) {
      const row = await f.store.readDelivery(f.id);
      if (!row) throw new Error("Missing durable run");
      expect(await f.store.claim(row)).toBeTruthy();
    }
    const compare = vi.fn((input: PinnedComparison) => Promise.resolve(result(input)));
    f.startWorker(compare);
    expect(await f.atStatus("failed")).toMatchObject({
      attempts: 3,
      error: { code: "ANALYSIS_INTERRUPTED" },
    });
    await f.atQueueState("failed");
    expect(compare).not.toHaveBeenCalled();
  });

  it("reconciles exhausted BullMQ deliveries when claim persistence fails", async () => {
    const f = await setup(cleanup);
    const readDelivery = vi
      .fn<typeof f.store.readDelivery>()
      .mockRejectedValue(new Error("secret"));
    expect((await f.post()).status).toBe(202);
    f.startWorker(undefined, { store: { ...f.store, readDelivery } });
    expect(await f.atStatus("failed")).toMatchObject({
      attempts: 0,
      error: { code: "ANALYSIS_UNAVAILABLE" },
    });
    expect((await f.atQueueState("failed")).failedReason).toBe("ANALYSIS_UNAVAILABLE");
    expect(readDelivery).toHaveBeenCalledTimes(3);
  });
});
