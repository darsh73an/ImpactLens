import { execFileSync, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createConnection, createServer as createTcpServer } from "node:net";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

import { Redis } from "ioredis";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  analysisConfigHash,
  analysisConfigurationHash,
  analysisDeliveryId,
  analysisExecution,
  analysisVersion,
  bindingImpactAnalysisVersion,
  createAnalysisQueue,
  createInstallationQueue,
  dependencyImpactAnalysisVersion,
  factorImpactAnalysisVersion,
  impactReportVersion,
  labelledImpactAnalysisVersion,
  labelledImpactReportVersion,
  legacyAnalysisVersion,
  previousImpactAnalysisVersion,
  previousImpactReportVersion,
  projectImpactAnalysisVersion,
  scoringImpactAnalysisVersion,
  testImpactAnalysisVersion,
  testImpactReportVersion,
  testRouteImpactAnalysisVersion,
} from "@impactlens/shared/analysis";
import type { AnalysisQueue, PinnedComparison } from "@impactlens/shared/analysis";
import { createAnalysisStore } from "@impactlens/shared/analysis-store";
import { createDatabase } from "@impactlens/shared/database";

import { typeScriptAnalyzer } from "../../../packages/code-analyzer/test/compiled-analyzer.js";
import { createApp } from "../../api/src/app.js";
import {
  createAuthenticatedApp,
  fixtureIssuer,
} from "../../api/test/fixtures/authenticated-app.js";
import { preparePinnedImpact } from "../src/analysis-pipeline.js";
import { startAnalysisWorker } from "../src/analysis-worker.js";
import { createDependencyGraphStore } from "../src/dependency-graph-store.js";
import * as gitWorkspace from "../src/diff-git.js";
import { DiffError } from "../src/diff-types.js";
import { buildImpactReport } from "../src/impact-report.js";
import type { ImpactReport } from "../src/impact-report.js";
import {
  createRevisionSnapshotStore,
  prepareRevisionSnapshot,
  writeRevisionEvidence,
} from "../src/revision-snapshot-store.js";
import type { AnalysisTimings } from "../src/analysis-timing.js";
import { SourceParseError } from "@impactlens/code-analyzer";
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
const statusWaitOptions = { timeout: 10_000, interval: 150 };

const reportSchema = z.looseObject({
  id: z.string(),
  status: z.enum(["queued", "processing", "completed", "failed"]),
  attempts: z.number(),
  generation: z.number(),
  previousRunId: z.string().nullable(),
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

function affectedSymbolNames(revision: ImpactReport["revisions"]["head"]) {
  const nodes = new Map(revision.evidence.nodes.map((node) => [node.id, node]));
  return revision.affectedSymbols.map(({ shortestPath }) => {
    const node = nodes.get(shortestPath.nodeId);
    if (node?.kind !== "symbol") throw new Error("Missing affected symbol evidence");
    return [node.symbol.name, shortestPath.usage] as const;
  });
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
  const database = createDatabase(databaseUrl);
  const store = createAnalysisStore(database);
  const { id: ownerId } = await store.provisionUser(fixtureIssuer, prefix);
  function ownedIdentity(comparison: PinnedComparison, version = analysisVersion) {
    return {
      ...analysisExecution(comparison, version, analysisConfigurationHash(version), 1, ownerId),
      ownerId,
    };
  }
  const id = ownedIdentity({ repositoryUrl, ...pins }).id;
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
        await database.user.delete({ where: { id: ownerId } });
        await database.dependencyGraphRevision.deleteMany({
          where: { repositoryId: repositoryUrl },
        });
      } finally {
        await database.$disconnect();
      }
    }
  });

  async function startApi(producer: AnalysisQueue = queue, analysisStore = store) {
    const api = await listen(createAuthenticatedApp(analysisStore, producer, prefix));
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

  function rerun(runId = id, send = api.request) {
    return send(`${analysesPath}/${runId}/rerun`, { method: "POST" });
  }

  async function atStatus(status: z.infer<typeof reportSchema>["status"], runId = id) {
    return vi.waitFor(async () => {
      const response = await api.request(`${analysesPath}/${runId}`);
      expect(response.status).toBe(200);
      const report = reportSchema.parse(await response.json());
      expect(report.status).toBe(status);
      return report;
    }, statusWaitOptions);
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
    ownedIdentity,
    ownerId,
    database,
    store,
    queue,
    repositoryUrl,
    prefix,
    id,
    post,
    rerun,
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

  async function compareTrees(base: Record<string, string>, head: Record<string, string>) {
    const files = (tree: Record<string, string>) =>
      Object.entries(tree).map(([path, text]) => ({ path, text }));
    const pins = await prepareGitFixture(cleanup, { base: files(base), head: files(head) });
    const f = await setup(cleanup, 80, pins);
    f.startWorker((comparison, version) =>
      preparePinnedImpact(comparison, typeScriptAnalyzer, version),
    );
    expect((await f.post()).status).toBe(202);
    return (await f.atStatus("completed")).result as ImpactReport;
  }

  it("publishes precise changes and separate shortest and runtime evidence from pinned workspace trees", async () => {
    const logic = "packages/lib/src/logic.ts";
    const siblings = "packages/app/src/siblings.ts";
    const entry = "packages/app/src/entry.ts";
    const head = {
      "package.json": '{"workspaces":["packages/*"]}',
      "tsconfig.json": '{"files":[],"references":[{"path":"./packages/lib"}]}',
      "packages/lib/package.json": '{"name":"@fixture/lib","main":"src/logic.ts"}',
      "packages/lib/tsconfig.json": '{"include":["src"]}',
      "packages/app/jsconfig.json":
        '{"include":["src","__tests__/helpers"],"compilerOptions":{"paths":{"@logic":["../lib/src/logic"]}}}',
      "impactlens.tests.json": '{"suffixes":[".verify"]}',
      [logic]: "export class Changed { value = 2; } export const stable = 4;\n",
      [siblings]: "{ const item = 1; }\n",
      "packages/app/src/bridge.ts":
        'import { Changed } from "@fixture/lib"; export function run() { return new Changed(); }\n',
      [entry]:
        'import { run } from "./bridge"; export type Short = import("@logic").Changed; export function Runtime() { return run(); }\n',
      "packages/app/src/consumer.cjs":
        'const logic = require("@logic"); require("../../../../repository/packages/lib/src/logic");\n',
      "packages/app/__tests__/logic.ts": 'import { Changed } from "@logic"; new Changed();\n',
      "packages/app/__tests__/helpers/db.ts": 'import { Changed } from "@logic"; new Changed();\n',
      "packages/app/tests/logic.integration-test.ts": "export {};\n",
      "packages/app/tests/logic.verify.ts": 'import { Changed } from "@logic"; new Changed();\n',
    };
    const base = {
      ...head,
      [logic]: head[logic].replace("value = 2", "value = 1"),
      [siblings]: head[siblings].repeat(2),
    };
    const asFiles = (tree: Record<string, string>) =>
      Object.entries(tree).map(([path, text]) => ({ path, text }));
    const pins = await prepareGitFixture(cleanup, { base: asFiles(base), head: asFiles(head) });
    const f = await setup(cleanup, 80, pins);
    const comparison = { ...pins, repositoryUrl: f.repositoryUrl };
    const snapshots = createRevisionSnapshotStore(f.database);
    f.startWorker((pinned, version) =>
      preparePinnedImpact(pinned, typeScriptAnalyzer, version, { snapshots }),
    );
    expect((await f.post()).status).toBe(202);
    const saved = await f.atStatus("completed");
    const report = saved.result as ImpactReport;
    const fresh = await preparePinnedImpact(comparison, typeScriptAnalyzer);
    expect(report).toEqual({ ...fresh.report, runId: f.id });
    const timings: AnalysisTimings = {};
    const replay = await preparePinnedImpact(comparison, typeScriptAnalyzer, analysisVersion, {
      snapshots,
      timings,
    });
    expect(timings.snapshotHits).toBe(2);
    expect(timings.compilerRequests).toBeUndefined();
    expect(JSON.stringify(replay.report)).toBe(JSON.stringify(fresh.report));
    expect(replay.graphs).toEqual(fresh.graphs);
    const revision = report.revisions.head;
    const nodes = new Map(revision.evidence.nodes.map((node) => [node.id, node]));
    expect(
      revision.changedSymbols
        .map(({ id }) => nodes.get(id))
        .map((node) => node?.kind === "symbol" && node.symbol.name)
        .sort(),
    ).toEqual(["Changed", "value"]);
    expect(report.revisions.base.mappingOmissions).toContainEqual(
      expect.objectContaining({ path: siblings, reason: "ambiguous-declaration" }),
    );
    const hit = revision.affectedFiles.find(({ path }) => path === entry);
    expect(hit).toMatchObject({
      shortestPath: { usage: "type-only", distance: 1 },
      runtimePath: { usage: "runtime", distance: 2 },
    });
    expect(hit?.shortestPath.nodeId).not.toBe(hit?.runtimePath?.nodeId);
    for (const witness of [hit?.shortestPath, hit?.runtimePath]) {
      expect(witness && nodes.get(witness.nodeId)?.path).toBe(entry);
    }
    expect(revision.affectedFiles).toContainEqual(
      expect.objectContaining({ path: "packages/app/src/consumer.cjs", usage: "runtime" }),
    );
    expect(
      revision.observations.unresolved.flatMap((item) =>
        item.kind === "dependency" ? [[item.sourcePath, item.observation.reason]] : [],
      ),
    ).toContainEqual(["packages/app/src/consumer.cjs", "outside-repository"]);
    expect(report.testRecommendations?.revisions.head.files.map(({ path }) => path)).toEqual([
      "packages/app/__tests__/logic.ts",
      "packages/app/tests/logic.integration-test.ts",
      "packages/app/tests/logic.verify.ts",
    ]);
    expect(report.testRecommendations?.recommendations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: "packages/app/__tests__/logic.ts",
          relationship: "confirmed",
        }),
        expect.objectContaining({
          path: "packages/app/tests/logic.verify.ts",
          relationship: "confirmed",
        }),
      ]),
    );
  }, 20_000);

  const nextPackage = '{"dependencies":{"next":"16.0.0"}}';
  const get = "export function GET() { return 1; }\n";
  const server = 'import express from "express";\nconst app = express();\n';

  it("Day 32 preserves available method/path shapes after explicit handlers change", async () => {
    const path = "app/status/route.ts";
    const base = {
      "package.json": nextPackage,
      [path]: get + "export function OPTIONS() {}\n",
      "server.ts":
        server +
        'app.head("/x", () => 1);\napp.get("/x", () => 2);\napp.get("/users/:id", () => 3);\n',
    };
    const head = {
      ...base,
      [path]: get,
      "server.ts": server + 'app.get("/x", () => 2);\napp.get("/users/:userId", () => 4);\n',
    };
    const report = await compareTrees(base, head);
    expect(report.riskFactors.A.evidence.routeSurface).toEqual({ added: [], removed: [] });
    expect(report.riskAssessment.severityFloors).toEqual([]);
    expect(
      report.revisions.base.affectedEndpoints.every(({ status }) => status !== "removed"),
    ).toBe(true);
    expect(
      report.revisions.base.affectedEndpoints.flatMap((e) => e.headAvailability?.via ?? []).sort(),
    ).toEqual(["equivalent-path", "implicit-method", "implicit-method"]);
  });

  it.each([false, true])(
    "Day 32 retains confirmed deletion with documentation edit %s",
    async (docs) => {
      const head = { "server.ts": server, "README.md": docs ? "changed\n" : "initial\n" };
      const report = await compareTrees(
        { ...head, "server.ts": server + 'app.get("/gone", () => 1);\n', "README.md": "initial\n" },
        head,
      );
      expect(report.riskFactors.A.score).toBe(docs ? null : 20);
      expect(report.riskFactors.A.evidence.routeSurface?.removed).toMatchObject([
        { path: "/gone", confirmed: true },
      ]);
      if (docs)
        expect(report.revisions.head.mappingOmissions).toMatchObject([{ path: "README.md" }]);
      expect(report.riskAssessment.severityFloors.map((f) => f.reason)).toEqual([
        "breaking-public-api",
      ]);
      expect(report.riskAssessment.severity).toBe("High");
    },
  );

  it("Day 32 withholds behavioral severity for churn alone", async () => {
    const report = await compareTrees(
      { "README.md": "old\n" },
      { "README.md": "new\n".repeat(100) },
    );
    expect(report.riskAssessment).toMatchObject({
      score: 100,
      severity: "Insufficient evidence",
      evidenceCoverage: { ratio: 0.3 },
    });
  });

  it("Day 32 separates erased members from implemented declarations", async () => {
    const report = await compareTrees(
      { "model.ts": "export {};\n" },
      {
        "model.ts": `export interface Shape { size: number; read(): number }
export class Box { size = 1; read() { return this.size; } }
export function measured() { return 1; }
`,
        "model.test.ts": 'import { measured } from "./model"; measured();\n',
      },
    );
    expect(report.riskFactors.T.evidence).toMatchObject({ eligibleSymbols: 4, linkedSymbols: 1 });
    expect(report.riskFactors.T.score).toBe(75);
  });

  it("Day 32 distinguishes workspace applications from convention-only library candidates", async () => {
    const metadata = {
      "package.json": '{"workspaces":["apps/*"]}',
      "apps/web/package.json": nextPackage,
    };
    const report = await compareTrees(metadata, {
      ...metadata,
      "app/status/route.ts": get,
      "apps/web/src/app/health/route.ts": get,
    });
    expect(report.revisions.head.affectedEndpoints.map(({ route }) => route.path)).toEqual([
      "/health",
    ]);
    expect(report.revisions.head.observations.ambiguous).toMatchObject([
      {
        kind: "route",
        observation: { reason: "framework-evidence", source: { path: "app/status/route.ts" } },
      },
    ]);
    expect(report.riskAssessment.severityFloors).toEqual([]);
  });

  it("traces changed eager local initializers through their callable to HTTP endpoints", async () => {
    const server = {
      path: "server.ts",
      text: `import express from "express";
import { recordVisit } from "./visits";
const app = express();
function handler() {
  const ignored = recordVisit();
  return 204;
}
function invoked() {
  const run = () => {
    const ignored = recordVisit();
  };
  run();
}
function deferred() {
  const run = () => {
    const ignored = recordVisit();
  };
  const object = { callback: () => recordVisit() };
  const instance = class { field = recordVisit(); };
  function later() { recordVisit(); }
  return 204;
}
function immediate() {
  const ignored = (() => recordVisit())();
}
function destructured() {
  const [ignored = recordVisit()] = [];
}
function shadowed() {
  const recordVisit = () => {};
  const ignored = recordVisit();
}
app.get("/eager", handler);
app.get("/invoked", invoked);
app.get("/immediate", immediate);
app.get("/destructured", destructured);
app.get("/deferred", deferred);
app.get("/shadowed", shadowed);
`,
    };
    const visits = (value: number) => ({
      path: "visits.ts",
      text: `let count = 0;
export function recordVisit() { count += ${String(value)}; logVisit(); }
function logVisit() { if (count < 0) recordVisit(); }
`,
    });
    const pins = await prepareGitFixture(cleanup, {
      base: [server, visits(1)],
      head: [server, visits(2)],
    });
    const f = await setup(cleanup, 80, pins);
    f.startWorker((comparison, version) =>
      preparePinnedImpact(comparison, typeScriptAnalyzer, version),
    );
    expect((await f.post()).status).toBe(202);
    const { result } = await f.atStatus("completed");
    const { head } = (result as ImpactReport).revisions;
    expect(head.traversal).toMatchObject({ complete: true, limitsHit: [] });
    expect(head.affectedEndpoints.map(({ route }) => route.path).sort()).toEqual([
      "/destructured",
      "/eager",
      "/immediate",
      "/invoked",
    ]);
    expect(
      Object.fromEntries(
        head.affectedEndpoints.map(({ route, handlerImpact }) => [
          route.path,
          handlerImpact?.distance,
        ]),
      ),
    ).toEqual({ "/destructured": 1, "/eager": 1, "/immediate": 1, "/invoked": 2 });
    const names = affectedSymbolNames(head).map(([name]) => name);
    expect(names).toEqual(expect.arrayContaining(["handler", "ignored", "invoked", "logVisit"]));
    expect(names).not.toContain("deferred");
    expect(names).not.toContain("shadowed");
  }, 20_000);

  it("traces retargeted named re-exports through barrels without affecting unrelated HTTP endpoints", async () => {
    const sources = (value: string, shape: string) => [
      { path: "package.json", text: nextPackage },
      {
        path: "service.ts",
        text: `export function first() {}
export function second() {}
export function stable() {}
export type Before = string;
export type After = number;
`,
      },
      {
        path: "barrel.ts",
        text: `export { ${value} as current, stable } from "./service";
export type { ${shape} as Shape } from "./service";
${value === "first" ? 'export { first as dropping } from "./service";' : 'export type { second as dropping } from "./service";'}
`,
      },
      {
        path: "public.ts",
        text: `export { current as selected, stable as unrelated, type Shape as Input } from "./barrel";`,
      },
      {
        path: "app/api/selected/route.ts",
        text: 'export { selected as GET } from "../../../public";\n',
      },
      {
        path: "server.ts",
        text: `import express from "express";
import { current, dropping } from "./barrel";
import { selected as invoke, unrelated, type Input } from "./public";
import * as api from "./public";
import { second } from "./service";
const app = express();
function direct() { current(); }
function chained() { invoke(); }
function namespace() { api.selected(); }
function unaffected() { unrelated(); }
function targetOnly() { second(); }
function typed(input: Input) { return input; }
function erased() { dropping(); }
app.get("/direct", direct);
app.get("/chained", chained);
app.get("/namespace", namespace);
app.get("/registered", invoke);
app.get("/registered-stable", unrelated);
app.get("/unchanged", unaffected);
app.get("/target-only", targetOnly);
app.get("/types", typed);
app.get("/erased", erased);
`,
      },
    ];
    const pins = await prepareGitFixture(cleanup, {
      base: sources("first", "Before"),
      head: sources("second", "After"),
    });
    const f = await setup(cleanup, 80, pins);
    const snapshots = createRevisionSnapshotStore(f.database);
    f.startWorker((comparison, version) =>
      preparePinnedImpact(comparison, typeScriptAnalyzer, version, { snapshots }),
    );
    expect((await f.post()).status).toBe(202);
    const { result } = await f.atStatus("completed");
    const { base, head } = (result as ImpactReport).revisions;
    expect(base.affectedEndpoints.map(({ route }) => route.path)).toEqual(["/erased"]);
    expect(head.affectedEndpoints.map(({ route }) => route.path).sort()).toEqual([
      "/api/selected",
      "/chained",
      "/direct",
      "/namespace",
      "/registered",
    ]);
    const affected = affectedSymbolNames(head);
    expect(affected).toEqual(
      expect.arrayContaining([
        ["direct", "runtime"],
        ["chained", "runtime"],
        ["namespace", "runtime"],
        ["typed", "type-only"],
      ]),
    );
    expect(affected.map(([name]) => name)).not.toContain("unaffected");
    expect(affected.map(([name]) => name)).not.toContain("targetOnly");
    const chained = head.affectedEndpoints.find(({ route }) => route.path === "/chained");
    const edges = new Map(head.evidence.edges.map((step) => [step.edge.id, step]));
    expect(
      chained?.handlerImpact?.path?.steps.map((id) => {
        const step = edges.get(id);
        return [step?.sourcePath, step?.edge.evidence.kind, step?.edge.usage];
      }),
    ).toEqual([
      ["public.ts", "export-binding", "runtime"],
      ["server.ts", "export-binding", "runtime"],
    ]);
    const comparison = {
      repositoryUrl: f.repositoryUrl,
      baseSha: pins.baseSha,
      headSha: pins.headSha,
    };
    const timings: AnalysisTimings = {};
    const reused = await preparePinnedImpact(comparison, typeScriptAnalyzer, analysisVersion, {
      snapshots,
      timings,
    });
    const fresh = await preparePinnedImpact(comparison, typeScriptAnalyzer);
    expect(timings.snapshotHits).toBe(2);
    expect(timings.compilerRequests).toBeUndefined();
    expect(reused.graphs).toEqual(fresh.graphs);
    expect(JSON.stringify(reused.report)).toBe(JSON.stringify(fresh.report));
    expect(result).toEqual({ ...reused.report, runId: f.id });
  }, 20_000);

  it("preserves import retargeting evidence on a two-hit snapshot replay", async () => {
    const sources = (target: string) => [
      { path: "old.ts", text: "export function value() { return 1; }\n" },
      { path: "new.ts", text: "export function value() { return 2; }\n" },
      {
        path: "service.ts",
        text:
          'import { value } from "./' + target + '";\nexport function read() { return value(); }\n',
      },
      { path: "client.test.ts", text: 'import { read } from "./service";\nread();\n' },
    ];
    const pins = await prepareGitFixture(cleanup, { base: sources("old"), head: sources("new") });
    const f = await setup(cleanup, 80, pins);
    const snapshots = createRevisionSnapshotStore(f.database);
    f.startWorker((comparison, version) =>
      preparePinnedImpact(comparison, typeScriptAnalyzer, version, { snapshots }),
    );
    expect((await f.post()).status).toBe(202);
    const saved = (await f.atStatus("completed")).result as ImpactReport;
    expect(affectedSymbolNames(saved.revisions.head)).toEqual([["read", "runtime"]]);
    expect(saved.testRecommendations?.recommendations).toMatchObject([
      { path: "client.test.ts", relationship: "confirmed" },
    ]);
    const timings: AnalysisTimings = {};
    const replay = await preparePinnedImpact(
      { ...pins, repositoryUrl: f.repositoryUrl },
      typeScriptAnalyzer,
      analysisVersion,
      { snapshots, timings },
    );
    expect(timings.snapshotHits).toBe(2);
    expect(timings.compilerRequests).toBeUndefined();
    expect(saved).toEqual({ ...replay.report, runId: f.id });
  }, 20_000);

  it("replays middleware evidence and pinned test exclusions from two snapshots", async () => {
    const sources = (method: string) => [
      { path: "impactlens.tests.json", text: '{"suffixes":[".check"]}' },
      {
        path: "server.ts",
        text: `import express from "express";
export const app = express();
const handler = () => 1;
app.${method}("/user", handler);
`,
      },
      {
        path: "server.check.ts",
        text: `import { app } from "./server";
app.get("/test", () => 1);
app.use("/", () => 1);
`,
      },
    ];
    const pins = await prepareGitFixture(cleanup, { base: sources("get"), head: sources("use") });
    const f = await setup(cleanup, 80, pins);
    const snapshots = createRevisionSnapshotStore(f.database);
    f.startWorker((comparison, version) =>
      preparePinnedImpact(comparison, typeScriptAnalyzer, version, { snapshots }),
    );
    expect((await f.post()).status).toBe(202);
    const saved = (await f.atStatus("completed")).result as ImpactReport;
    expect(saved.revisions.base.affectedEndpoints).toMatchObject([
      { status: "indeterminate", route: { path: "/user" }, possibleMiddleware: { path: "/user" } },
    ]);
    expect(saved.revisions.head.routeAnalyzerVersion).toBe("typescript-routes-v4");
    expect(saved.riskFactors.A.evidence.routeSurface).toMatchObject({
      added: [],
      removed: [{ path: "/user", confirmed: false }],
    });
    expect(saved.riskAssessment.severityFloors).toEqual([]);
    const timings: AnalysisTimings = {};
    const replay = await preparePinnedImpact(
      { ...pins, repositoryUrl: f.repositoryUrl },
      typeScriptAnalyzer,
      analysisVersion,
      { snapshots, timings },
    );
    expect(timings.snapshotHits).toBe(2);
    expect(timings.compilerRequests).toBeUndefined();
    expect(saved).toEqual({ ...replay.report, runId: f.id });
  }, 20_000);

  it("replays construction and custom test evidence from both pinned snapshots", async () => {
    const sources = (value: number) => [
      { path: "package.json", text: nextPackage },
      { path: "impactlens.tests.json", text: '{"directories":["cases"]}' },
      { path: "logic.ts", text: `export function value() { return ${String(value)}; }` },
      {
        path: "client.ts",
        text: `import { value } from "./logic";
export class Client { field = value(); constructor() { value(); } }`,
      },
      {
        path: "app/user/route.ts",
        text: `import { Client } from "../../client";
export function GET() { return new Client(); }`,
      },
      {
        path: "cases/client.ts",
        text: 'import { GET } from "../app/user/route"; function verify() { GET(); }',
      },
    ];
    const pins = await prepareGitFixture(cleanup, { base: sources(1), head: sources(2) });
    const f = await setup(cleanup, 80, pins);
    const snapshots = createRevisionSnapshotStore(f.database);
    f.startWorker((comparison, version) =>
      preparePinnedImpact(comparison, typeScriptAnalyzer, version, { snapshots }),
    );
    expect((await f.post()).status).toBe(202);
    const saved = (await f.atStatus("completed")).result as ImpactReport;
    expect(saved.revisions.head.affectedEndpoints).toMatchObject([
      { route: { path: "/user" }, handlerImpact: { distance: 2 } },
    ]);
    expect(saved.testRecommendations?.recommendations).toMatchObject([
      { path: "cases/client.ts", relationship: "confirmed" },
    ]);
    expect(saved.riskFactors.T).toMatchObject({
      score: 75,
      evidence: { eligibleSymbols: 4, linkedSymbols: 1 },
    });
    const timings: AnalysisTimings = {};
    const replay = await preparePinnedImpact(
      { ...pins, repositoryUrl: f.repositoryUrl },
      typeScriptAnalyzer,
      analysisVersion,
      { snapshots, timings },
    );
    expect(timings.snapshotHits).toBe(2);
    expect(timings.compilerRequests).toBeUndefined();
    expect(saved).toEqual({ ...replay.report, runId: f.id });
  }, 20_000);

  it("keeps historical v4 through v9 graphs and reports readable while the current analyzer fully indexes the same pins", async () => {
    const initial = (value: number) => [
      {
        path: "entry.ts",
        text: `export function entry() { return ${String(value)}; }\n`,
      },
    ];
    const fixture = { base: initial(1), head: initial(2) };
    const { baseSha, headSha } = await prepareGitFixture(cleanup, fixture);
    const f = await setup(cleanup, 80, { baseSha, headSha });
    const comparison = { repositoryUrl: f.repositoryUrl, baseSha, headSha };
    const snapshots = createRevisionSnapshotStore(f.database);
    const graphs = createDependencyGraphStore(f.database);
    const timings: AnalysisTimings = {};
    const oldIdentity = f.ownedIdentity(comparison, testImpactAnalysisVersion);
    const v5Identity = f.ownedIdentity(comparison, dependencyImpactAnalysisVersion);
    const v6Identity = f.ownedIdentity(comparison, labelledImpactAnalysisVersion);
    const v7Identity = f.ownedIdentity(comparison, projectImpactAnalysisVersion);
    const v8Identity = f.ownedIdentity(comparison, bindingImpactAnalysisVersion);
    const v9Identity = f.ownedIdentity(comparison, testRouteImpactAnalysisVersion);
    await f.database.analysisJob.createMany({
      data: [oldIdentity, v5Identity, v6Identity, v7Identity, v8Identity, v9Identity],
    });
    f.startWorker(async (pinned, version) => {
      if (version === analysisVersion)
        return preparePinnedImpact(pinned, typeScriptAnalyzer, version, { snapshots, timings });
      const v4 = version === testImpactAnalysisVersion;
      const v6 = version === labelledImpactAnalysisVersion;
      const v9 = version === testRouteImpactAnalysisVersion;
      const v8 = version === bindingImpactAnalysisVersion || v9;
      const v7 = version === projectImpactAnalysisVersion || v8;
      const symbolVersion = v7
        ? "typescript-route-symbols-v3"
        : v6
          ? "typescript-route-symbols-v2"
          : "typescript-route-symbols-v1";
      const oldIndexes = new Map<
        string,
        Awaited<ReturnType<typeof typeScriptAnalyzer.identifyRoutes>>
      >();
      const legacyAnalyzer = {
        ...typeScriptAnalyzer,
        async identifyRoutes(...args: Parameters<typeof typeScriptAnalyzer.identifyRoutes>) {
          // The simple fixture has the same declarations and edges under historical analyzers.
          const resolved = await typeScriptAnalyzer.identifyRoutes(...args);
          const index = {
            ...resolved,
            analyzerVersion: symbolVersion,
            symbols: resolved.symbols.map((symbol) => {
              const legacy = { ...symbol, analyzerVersion: symbolVersion };
              if (!v7) delete legacy.correspondence;
              if (!v6 && !v7) delete legacy.declarationSpace;
              return legacy;
            }),
            dependencyAnalyzerVersion: v8
              ? "typescript-dependencies-v6"
              : v7
                ? "typescript-dependencies-v5"
                : v4
                  ? "typescript-dependencies-v3"
                  : "typescript-dependencies-v4",
            routeAnalyzerVersion: v9
              ? "typescript-routes-v4"
              : v4
                ? "typescript-routes-v1"
                : v6 || v7
                  ? "typescript-routes-v3"
                  : "typescript-routes-v2",
          };
          oldIndexes.set(index.revision.commitSha, index);
          return index;
        },
      };
      const previous = await preparePinnedImpact(pinned, legacyAnalyzer, version);
      for (const graph of previous.graphs) {
        const index = oldIndexes.get(graph.scope.commitSha);
        if (!index) throw new Error("Missing historical route index");
        const snapshot = prepareRevisionSnapshot(
          {
            repositoryId: graph.scope.repositoryId,
            commitSha: graph.scope.commitSha,
            configHash: graph.scope.configHash,
            analyzerVersion: version,
          },
          {
            graph,
            routes: {
              revision: index.revision,
              analyzerVersion: index.analyzerVersion,
              dependencyAnalyzerVersion: graph.scope.dependencyAnalyzerVersion,
              routeAnalyzerVersion: index.routeAnalyzerVersion,
              routes: index.routes,
              routeObservations: index.routeObservations,
              ...(v9 && { middlewarePrefixes: index.middlewarePrefixes }),
            },
            inputs: { selectedFiles: 1, omissions: [], otherFiles: 0 },
            testFiles: [],
            ...(v8 && { bindingUses: [] }),
            skipped: [],
            diagnostics: [],
            diagnosticsTruncated: false,
          },
          { status: "miss" },
        );
        if (!snapshot) throw new Error("Missing historical snapshot");
        previous.publications.set(graph.id, snapshot);
      }
      return previous;
    });
    await f.queue.enqueue(oldIdentity.id);
    await f.queue.enqueue(v5Identity.id);
    await f.queue.enqueue(v6Identity.id);
    await f.queue.enqueue(v7Identity.id);
    await f.queue.enqueue(v8Identity.id);
    await f.queue.enqueue(v9Identity.id);
    const historical = await f.atStatus("completed", oldIdentity.id);
    const v5Report = await f.atStatus("completed", v5Identity.id);
    const v6Report = await f.atStatus("completed", v6Identity.id);
    expect(v6Report.result).toMatchObject({
      analyzerVersion: labelledImpactAnalysisVersion,
      reportVersion: labelledImpactReportVersion,
    });
    expect(historical.result).toMatchObject({
      analyzerVersion: testImpactAnalysisVersion,
      reportVersion: testImpactReportVersion,
    });
    expect(v5Report.result).toMatchObject({
      analyzerVersion: dependencyImpactAnalysisVersion,
      reportVersion: testImpactReportVersion,
    });
    const v7Report = await f.atStatus("completed", v7Identity.id);
    expect(v7Report.result).toMatchObject({
      analyzerVersion: projectImpactAnalysisVersion,
      reportVersion: impactReportVersion,
      configHash: analysisConfigurationHash(projectImpactAnalysisVersion),
    });
    const v8Report = await f.atStatus("completed", v8Identity.id);
    expect(v8Report.result).toMatchObject({
      analyzerVersion: bindingImpactAnalysisVersion,
      reportVersion: impactReportVersion,
      configHash: analysisConfigurationHash(bindingImpactAnalysisVersion),
    });
    const v9Report = await f.atStatus("completed", v9Identity.id);
    expect(v9Report.result).toMatchObject({
      analyzerVersion: testRouteImpactAnalysisVersion,
      reportVersion: impactReportVersion,
      configHash: analysisConfigurationHash(testRouteImpactAnalysisVersion),
    });
    const historicalRuns = [historical, v5Report, v6Report, v7Report, v8Report, v9Report].map(
      (run) => {
        if (typeof run.analyzerVersion !== "string") throw new Error("Missing analyzer version");
        const graph = (run.result as ImpactReport).revisions.head.graph;
        if (!graph) throw new Error("Missing historical graph");
        return { run, graph, key: { ...graph.scope, analyzerVersion: run.analyzerVersion } };
      },
    );
    for (const { key } of historicalRuns) {
      expect(await snapshots.load(key)).toMatchObject({ status: "hit" });
      expect(await snapshots.load({ ...key, analyzerVersion: analysisVersion })).toEqual({
        status: "miss",
      });
    }
    expect((await f.post()).status).toBe(202);
    const current = await f.atStatus("completed");
    expect(current.result).toMatchObject({
      analyzerVersion: analysisVersion,
      reportVersion: impactReportVersion,
    });
    expect(timings).toMatchObject({ snapshotMisses: 2, compilerRequests: 2 });
    expect(timings.snapshotHits).toBeUndefined();
    const newGraph = (current.result as ImpactReport).revisions.head.graph;
    for (const { run, graph, key } of historicalRuns) {
      expect(current.id).not.toBe(run.id);
      expect(newGraph?.id).not.toBe(graph.id);
      expect((await f.atStatus("completed", run.id)).result).toEqual(run.result);
      expect(await graphs.load(graph.scope)).toMatchObject({ contentHash: graph.contentHash });
      expect(await snapshots.load(key)).toMatchObject({ status: "hit" });
    }
  }, 20_000);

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
          modelVersion: "risk-score-v2",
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

    const legacy = f.ownedIdentity(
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

    const previous = f.ownedIdentity(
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

    const factorsOnly = f.ownedIdentity(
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
    const old = f.ownedIdentity(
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
      ).toEqual(["typescript-dependencies-v6", "typescript-dependencies-v7-test-roots-v2"]);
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
    const snapshots = createRevisionSnapshotStore(second);
    const prepare = () =>
      preparePinnedImpact(comparison, typeScriptAnalyzer, analysisVersion, { snapshots });
    const baseKey = {
      repositoryId: f.repositoryUrl,
      commitSha: pins.baseSha,
      analyzerVersion: analysisVersion,
      configHash: analysisConfigHash,
    };
    const entered = deferred();
    const retry = deferred();
    let staged:
      | {
          graphs: number;
          snapshots: number;
          visibleGraphs: number;
          visibleSnapshot: string;
          visibleRun: unknown;
        }
      | undefined;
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
            snapshots: await tx.revisionSnapshot.count({
              where: { repositoryId: f.repositoryUrl },
            }),
            visibleGraphs: await second.dependencyGraphRevision.count({
              where: { repositoryId: f.repositoryUrl },
            }),
            visibleSnapshot: (await snapshots.load(baseKey)).status,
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
      expect(await snapshots.load(baseKey)).toEqual({ status: "miss" });
      expect(staged).toMatchObject({
        graphs: 2,
        snapshots: 2,
        visibleGraphs: 0,
        visibleSnapshot: "miss",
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
    expect(completed.result).toEqual({ ...prepared.report, runId: f.id });
    expect(prepared.report.complete).toBe(true);
    expect((await snapshots.load(baseKey)).status).toBe("hit");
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

  it("reuses a base across distinct runs and preserves the full report through fallback and repair", async () => {
    const { workspaceCalls, ...pins } = await prepareGitFixture(cleanup, {
      ...regressionFixture,
      base: [
        ...regressionFixture.base,
        {
          path: legacyRoute,
          text: 'import { oldValue } from "../../../src/retired";\nexport function DELETE() { return oldValue(); }\n',
        },
      ],
    });
    const f = await setup(cleanup, 80, pins);
    const comparison = { repositoryUrl: f.repositoryUrl, ...pins };
    const snapshots = createRevisionSnapshotStore(f.database);
    const baseKey = {
      repositoryId: f.repositoryUrl,
      commitSha: pins.baseSha,
      analyzerVersion: analysisVersion,
      configHash: analysisConfigHash,
    };
    const headKey = { ...baseKey, commitSha: pins.headSha };
    const timings: AnalysisTimings = {};
    const worker = f.startWorker((pinned, version) =>
      preparePinnedImpact(pinned, typeScriptAnalyzer, version, {
        snapshots,
        timings: pinned.baseSha === pinned.headSha ? undefined : timings,
      }),
    );

    const seed = await f.store.submit({ ...comparison, headSha: pins.baseSha }, f.ownerId);
    await f.queue.enqueue(seed.id);
    expect((await f.atStatus("completed", seed.id)).attempts).toBe(1);
    expect((await snapshots.load(baseKey)).status).toBe("hit");
    expect(await snapshots.load(headKey)).toEqual({ status: "miss" });

    expect((await f.post()).status).toBe(202);
    const completed = await f.atStatus("completed");
    await worker.close();
    expect(timings).toMatchObject({ snapshotHits: 1, snapshotMisses: 1, compilerRequests: 1 });
    const full = await preparePinnedImpact(comparison, typeScriptAnalyzer);
    expect(completed.result).toEqual({ ...full.report, runId: f.id });
    expect(full.report.revisions.base.affectedEndpoints).toEqual(
      expect.arrayContaining([expect.objectContaining({ status: "removed" })]),
    );
    expect(full.report.revisions.head.affectedEndpoints).toEqual(
      expect.arrayContaining([expect.objectContaining({ status: "observed" })]),
    );
    expect(full.report.testRecommendations?.recommendations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "tests/old.test.ts", headStatus: "absent" }),
      ]),
    );
    expect(full.report.riskAssessment.severity).toBe("High");

    for (const foreign of [
      { ...baseKey, repositoryId: "https://github.com/impactlens-fixture/other" },
      { ...baseKey, commitSha: laterSha },
      { ...baseKey, analyzerVersion: previousImpactAnalysisVersion },
      { ...baseKey, configHash: "a".repeat(64) },
    ]) {
      expect(await snapshots.load(foreign)).toEqual({ status: "miss" });
    }
    const allHits: AnalysisTimings = {};
    const replay = await preparePinnedImpact(comparison, typeScriptAnalyzer, analysisVersion, {
      snapshots,
      timings: allHits,
    });
    expect(JSON.stringify(replay.report)).toBe(JSON.stringify(full.report));
    expect(replay.graphs).toEqual(full.graphs);
    expect(allHits.snapshotHits).toBe(2);
    expect(allHits.compilerRequests).toBeUndefined();
    expect(workspaceCalls).toHaveBeenCalledTimes(4);

    const unavailableTimings: AnalysisTimings = {};
    const unavailable = await preparePinnedImpact(comparison, typeScriptAnalyzer, analysisVersion, {
      snapshots: { load: () => Promise.reject(new Error("snapshot read failed")) },
      timings: unavailableTimings,
    });
    expect(JSON.stringify(unavailable.report)).toBe(JSON.stringify(full.report));
    expect(unavailable.publications.size).toBe(0);
    expect(unavailableTimings).toMatchObject({ snapshotUnavailable: 2, compilerRequests: 2 });

    const headGraph = full.graphs.find(({ scope }) => scope.commitSha === pins.headSha);
    if (!headGraph) throw new Error("Missing full head graph");
    await f.database.revisionSnapshot.updateMany({
      where: baseKey,
      data: { metadata: "{}" },
    });
    expect((await snapshots.load(baseKey)).status).toBe("invalid");
    await f.database.revisionSnapshot.updateMany({
      where: baseKey,
      data: { graphId: headGraph.id },
    });
    expect((await snapshots.load(baseKey)).status).toBe("invalid");
    await f.database.dependencyEdge.deleteMany({ where: { graphId: headGraph.id } });
    expect((await snapshots.load(headKey)).status).toBe("invalid");
    const repairedTimings: AnalysisTimings = {};
    const repaired = await preparePinnedImpact(comparison, typeScriptAnalyzer, analysisVersion, {
      snapshots,
      timings: repairedTimings,
    });
    expect(repairedTimings).toMatchObject({ snapshotInvalid: 2, compilerRequests: 2 });
    expect(JSON.stringify(repaired.report)).toBe(JSON.stringify(full.report));
    await f.database.$transaction(async (tx) => {
      for (const graph of repaired.graphs) {
        await writeRevisionEvidence(tx, graph, repaired.publications.get(graph.id));
      }
    });
    expect((await snapshots.load(baseKey)).status).toBe("hit");
    expect(await snapshots.load(headKey)).toMatchObject({
      status: "hit",
      revision: { graph: headGraph },
    });
  }, 45_000);

  it("preserves shared snapshots and another owner's evidence after terminal deletion", async () => {
    const pins = await prepareGitFixture(cleanup, regressionFixture);
    const f = await setup(cleanup, 80, pins);
    const otherSubject = `owner-${randomUUID()}`;
    const { id: otherOwner } = await f.store.provisionUser(fixtureIssuer, otherSubject);
    cleanup.push(async () => {
      await f.database.analysisJob.deleteMany({ where: { ownerId: otherOwner } });
      await f.database.user.delete({ where: { id: otherOwner } });
    });
    const otherApi = await listen(createAuthenticatedApp(f.store, f.queue, otherSubject));
    cleanup.push(() => otherApi.close());

    const snapshots = createRevisionSnapshotStore(f.database);
    const timings: AnalysisTimings = {};
    f.startWorker((pinned, version) =>
      preparePinnedImpact(pinned, typeScriptAnalyzer, version, { snapshots, timings }),
    );
    expect((await f.post()).status).toBe(202);
    const alice = await f.atStatus("completed");
    const baseKey = {
      repositoryId: f.repositoryUrl,
      commitSha: pins.baseSha,
      analyzerVersion: analysisVersion,
      configHash: analysisConfigHash,
    };
    const headKey = { ...baseKey, commitSha: pins.headSha };
    const baseSnapshot = await snapshots.load(baseKey);
    const headSnapshot = await snapshots.load(headKey);
    expect(baseSnapshot.status).toBe("hit");
    expect(headSnapshot.status).toBe("hit");

    const submission = await f.post("head", otherApi.request);
    expect(submission.status).toBe(202);
    const { id: otherId } = reportSchema.parse(await submission.json());
    expect(otherId).not.toBe(f.id);
    const otherPath = `${analysesPath}/${otherId}`;
    const bob = await vi.waitFor(async () => {
      const response = await otherApi.request(otherPath);
      const job = reportSchema.parse(await response.json());
      expect(job.status).toBe("completed");
      return job;
    }, statusWaitOptions);
    expect(timings.snapshotHits).toBe(2);
    expect(bob.result).toEqual({
      ...z.record(z.string(), z.unknown()).parse(alice.result),
      runId: otherId,
    });
    const evidence = z.object({
      revisions: z.object({
        head: z.object({
          graph: z.object({ id: z.string() }),
          evidence: z.object({ nodes: z.array(z.object({ id: z.string() })).min(1) }),
        }),
      }),
    });
    evidence.parse(bob.result);
    const unauthorized = await f.api.request(otherPath);
    expect(unauthorized.status).toBe(404);
    expect(await unauthorized.json()).toEqual({
      error: { code: "ANALYSIS_NOT_FOUND", message: "Analysis not found." },
    });

    const removed = await f.api.request(`${analysesPath}/${f.id}`, {
      method: "DELETE",
      headers: { "X-Confirm-Delete": "true" },
    });
    expect(removed.status).toBe(204);
    expect((await f.api.request(`${analysesPath}/${f.id}`)).status).toBe(404);
    expect(await (await otherApi.request(otherPath)).json()).toMatchObject({ result: bob.result });
    expect(await snapshots.load(baseKey)).toEqual(baseSnapshot);
    expect(await snapshots.load(headKey)).toEqual(headSnapshot);
  });

  it("deduplicates overlapping snapshot publications and keeps partial graphs ineligible", async () => {
    const { baseSha: pinnedBase, headSha: pinnedHead } = await prepareGitFixture(cleanup, {
      base: reportFixture.base,
      head: [...reportFixture.head, { path: "broken.ts", text: "export const = ;\n" }],
    });
    const pins = { baseSha: pinnedBase, headSha: pinnedHead };
    const f = await setup(cleanup, 80, pins);
    const second = createDatabase(f.databaseUrl);
    cleanup.push(() => second.$disconnect());
    const comparison = { ...pins, repositoryUrl: f.repositoryUrl };
    const snapshots = createRevisionSnapshotStore(f.database);
    const baseKey = {
      repositoryId: f.repositoryUrl,
      commitSha: pins.baseSha,
      analyzerVersion: analysisVersion,
      configHash: analysisConfigHash,
    };
    const partialKey = { ...baseKey, commitSha: pins.headSha };
    const prepared = await preparePinnedImpact(comparison, typeScriptAnalyzer, analysisVersion, {
      snapshots,
    });
    const reverse = { ...comparison, baseSha: pins.headSha, headSha: pins.baseSha };
    const overlapping = await preparePinnedImpact(reverse, typeScriptAnalyzer, analysisVersion, {
      snapshots,
    });
    expect(prepared.graphs).toHaveLength(2);
    expect(prepared.publications.size).toBe(1);
    expect(overlapping.publications.size).toBe(1);
    expect(prepared.report.complete).toBe(false);
    expect(prepared.report.revisions.head.skipped).toContainEqual({
      path: "broken.ts",
      reason: "syntax-error",
    });

    async function publish(store: typeof f.store, pins: PinnedComparison, output: typeof prepared) {
      const run = await store.submit(pins);
      const delivery = await store.readDelivery(run.id);
      if (!delivery) throw new Error("Missing fixture delivery");
      const token = await store.claim(delivery);
      if (!token) throw new Error("Missing fixture claim");
      return store.complete(
        run.id,
        token,
        { reportJson: JSON.stringify(output.report) },
        async (tx) => {
          for (const graph of output.graphs) {
            await writeRevisionEvidence(tx, graph, output.publications.get(graph.id));
          }
        },
      );
    }
    expect(
      await Promise.all([
        publish(f.store, comparison, prepared),
        publish(createAnalysisStore(second), reverse, overlapping),
      ]),
    ).toEqual([true, true]);
    expect(
      await f.database.revisionSnapshot.count({ where: { repositoryId: f.repositoryUrl } }),
    ).toBe(1);
    expect((await snapshots.load(baseKey)).status).toBe("hit");
    expect(await snapshots.load(partialKey)).toEqual({ status: "miss" });

    for (const code of ["PARSER_LIMIT", "PARSER_TIMEOUT"] as const) {
      const partial = await preparePinnedImpact(
        comparison,
        {
          ...typeScriptAnalyzer,
          identifyRoutes: () => Promise.reject(new SourceParseError(code)),
        },
        analysisVersion,
        { snapshots },
      );
      expect(partial.report).toMatchObject({ complete: false, exactDiffComplete: true });
      expect(partial.report.revisions.head.unavailable).toBe(code);
      expect(partial.graphs).toHaveLength(1);
      expect(partial.publications.size).toBe(0);
    }
  }, 20_000);

  it("indexes unchanged importers against the new revision's compiler configuration", async () => {
    const sources = [
      { path: "a.ts", text: "export function value() { return 'a'; }\n" },
      { path: "b.ts", text: "export function value() { return 'b'; }\n" },
      {
        path: "consumer.ts",
        text: 'import { value } from "selected";\nexport const fromAlias = value();\n',
      },
    ];
    const config = (target: string) => ({
      path: "tsconfig.json",
      text: JSON.stringify({ compilerOptions: { paths: { selected: [target] } } }) + "\n",
    });
    const { baseSha: pinnedBase, headSha: pinnedHead } = await prepareGitFixture(cleanup, {
      base: [...sources, config("./a.ts")],
      head: [...sources, config("./b.ts")],
    });
    const pins = { baseSha: pinnedBase, headSha: pinnedHead };
    const f = await setup(cleanup, 80, pins);
    const comparison = { repositoryUrl: f.repositoryUrl, ...pins };
    const snapshots = createRevisionSnapshotStore(f.database);
    const seed = await preparePinnedImpact(
      { ...comparison, headSha: pins.baseSha },
      typeScriptAnalyzer,
      analysisVersion,
      { snapshots },
    );
    await f.database.$transaction(async (tx) => {
      for (const graph of seed.graphs) {
        await writeRevisionEvidence(tx, graph, seed.publications.get(graph.id));
      }
    });
    const timings: AnalysisTimings = {};
    const output = await preparePinnedImpact(comparison, typeScriptAnalyzer, analysisVersion, {
      snapshots,
      timings,
    });
    expect(timings).toMatchObject({ snapshotHits: 1, snapshotMisses: 1, compilerRequests: 1 });
    for (const graph of output.graphs) {
      const calls = graph.edges.filter(
        ({ kind, sourceId }) =>
          kind === "CALLS" && graph.nodes.get(sourceId)?.path === "consumer.ts",
      );
      expect(calls.map(({ targetId }) => graph.nodes.get(targetId)?.path)).toEqual([
        graph.scope.commitSha === pins.baseSha ? "a.ts" : "b.ts",
      ]);
    }
  }, 20_000);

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
      f.ownedIdentity({
        repositoryUrl: f.repositoryUrl,
        baseSha,
        headSha: index.toString(16).padStart(40, "0"),
      }),
    );
    const successors = identities.map((identity) => ({
      ...analysisExecution(identity, identity.analyzerVersion, identity.configHash, 2, f.ownerId),
      ownerId: f.ownerId,
    }));
    await f.database.analysisJob.createMany({
      data: [...identities, ...successors].map((identity) => ({
        ...identity,
        createdAt: new Date(createdAt.getTime() + identity.generation),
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
    // Every predecessor is on a later page than the first page's successors.
    const queries = vi.spyOn(f.database, "$queryRaw");
    const page = await f.store.list(undefined, f.ownerId);
    expect(page).toHaveLength(26);
    expect(queries).toHaveBeenCalledOnce();
    queries.mockRestore();
    const second = await history(first.nextCursor ?? undefined);
    expect(second.nextCursor).not.toBeNull();
    const third = await history(second.nextCursor ?? undefined);
    expect(third.nextCursor).toBeNull();
    const byId = new Map([
      [f.id, null],
      ...identities.map(({ id }) => [id, null] as const),
      ...successors.map(({ id }, index) => [id, identities[index].id] as const),
    ]);
    const actual = [...first.analyses, ...second.analyses, ...third.analyses];
    const descendingIds = (rows: { id: string }[]) =>
      rows
        .map(({ id }) => id)
        .sort()
        .reverse();
    expect(actual.map(({ id }) => id)).toEqual([
      f.id,
      ...descendingIds(successors),
      ...descendingIds(identities),
    ]);
    for (const { id, previousRunId } of actual) expect(previousRunId).toBe(byId.get(id));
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
    const unknown = f.ownedIdentity({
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

  it("reruns a failed execution with pinned commits and deduplicates requests from separate APIs", async () => {
    const f = await setup(cleanup);
    const secondDatabase = createDatabase(f.databaseUrl);
    cleanup.push(() => secondDatabase.$disconnect());
    const secondApi = await f.startApi(f.queue, createAnalysisStore(secondDatabase));
    const entered = deferred();
    const gate = deferred();
    const compare = vi.fn(async () => {
      entered.resolve();
      await gate.promise;
      throw new DiffError("GIT_FAILED");
    });
    expect((await f.post()).status).toBe(202);
    const worker = f.startWorker(compare);
    let oldToken: string | null | undefined;
    try {
      await entered.promise;
      oldToken = (await f.store.readDelivery(f.id))?.attemptToken;
      expect(oldToken).toBeTruthy();
      expect((await f.rerun()).status).toBe(409);
    } finally {
      gate.resolve();
    }
    const failed = await f.atStatus("failed");
    await worker.close();
    const duplicate = await f.post();
    expect(duplicate.status).toBe(200);
    expect(await duplicate.json()).toMatchObject({ id: f.id, status: "failed", generation: 1 });
    vi.mocked(globalThis.fetch).mockImplementation(realFetch);

    const responses = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        f.rerun(f.id, (index % 2 ? secondApi : f.api).request),
      ),
    );
    const runs = await Promise.all(
      responses.map(async (response) => {
        expect(response.status).toBe(202);
        const job = reportSchema.parse(await response.json());
        expect(response.headers.get("location")).toBe(`${analysesPath}/${job.id}`);
        expect(job).toMatchObject({
          generation: 2,
          previousRunId: f.id,
          baseSha,
          headSha,
          attempts: 0,
        });
        return job.id;
      }),
    );
    const [rerunId] = runs;
    expect(new Set(runs)).toEqual(new Set([rerunId]));
    expect(rerunId).not.toBe(f.id);
    expect(await f.database.analysisJob.count({ where: { repositoryUrl: f.repositoryUrl } })).toBe(
      2,
    );

    const resumed = deferred();
    const finish = deferred();
    const recovered = vi.fn(async (pins: PinnedComparison) => {
      resumed.resolve();
      await finish.promise;
      return result(pins);
    });
    f.startWorker(recovered);
    try {
      await resumed.promise;
      if (!oldToken) throw new Error("Missing stale token");
      expect(await f.store.complete(rerunId, oldToken, { stale: true })).toBe(false);
      expect(await f.store.complete(f.id, oldToken, { stale: true })).toBe(false);
      expect(await f.atStatus("processing", rerunId)).toMatchObject({ attempts: 1, result: null });
    } finally {
      finish.resolve();
    }
    const completed = await f.atStatus("completed", rerunId);
    expect(completed.result).toMatchObject({ runId: rerunId, baseSha, headSha });
    expect(recovered).toHaveBeenCalledExactlyOnceWith(
      { repositoryUrl: f.repositoryUrl, baseSha, headSha },
      analysisVersion,
    );
    expect(await f.atStatus("failed")).toEqual(failed);
    const retry = await f.rerun();
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({ id: rerunId, status: "completed" });
  }, 15_000);

  it("reruns partial and complete Git reports, reuses valid snapshots and repairs invalid snapshots", async () => {
    const fixture = await prepareGitFixture(cleanup, {
      base: [{ path: "src/value.ts", text: "export const value = 1;\n" }],
      head: [{ path: "src/value.ts", text: "export const value = 2;\n" }],
    });
    const pins = { baseSha: fixture.baseSha, headSha: fixture.headSha };
    const f = await setup(cleanup, 80, pins);
    const snapshots = createRevisionSnapshotStore(f.database);
    const key = {
      repositoryId: f.repositoryUrl,
      commitSha: pins.baseSha,
      analyzerVersion: analysisVersion,
      configHash: analysisConfigHash,
    };
    const headKey = { ...key, commitSha: pins.headSha };
    const identifyRoutes = vi.fn<typeof typeScriptAnalyzer.identifyRoutes>((...args) => {
      if (args[1].commitSha === pins.headSha && partial) {
        return Promise.reject(new SourceParseError("PARSER_TIMEOUT"));
      }
      return typeScriptAnalyzer.identifyRoutes(...args);
    });
    let partial = true;
    const executions: AnalysisTimings[] = [];
    f.startWorker((pinned, version) => {
      const timings: AnalysisTimings = {};
      executions.push(timings);
      return preparePinnedImpact(pinned, { ...typeScriptAnalyzer, identifyRoutes }, version, {
        snapshots,
        timings,
      });
    });
    expect((await f.post()).status).toBe(202);
    const original = await f.atStatus("completed");
    expect(original.result).toMatchObject({
      complete: false,
      exactDiffComplete: true,
      revisions: { head: { unavailable: "PARSER_TIMEOUT" } },
    });
    const repeated = await f.post();
    expect(repeated.status).toBe(200);
    expect(await repeated.json()).toMatchObject({ id: f.id, status: "completed" });
    expect((await snapshots.load(key)).status).toBe("hit");
    expect(await snapshots.load(headKey)).toEqual({ status: "miss" });

    partial = false;
    async function rerun(source: string, generation: number) {
      const response = await f.rerun(source);
      expect(response.status).toBe(202);
      const { id } = reportSchema.parse(await response.json());
      const completed = await f.atStatus("completed", id);
      expect(completed).toMatchObject({
        ...pins,
        generation,
        previousRunId: source,
        attempts: 1,
        result: { runId: id, complete: true, reportVersion: impactReportVersion },
      });
      return completed;
    }
    const recovered = await rerun(f.id, 2);
    expect(executions[1]).toMatchObject({
      snapshotHits: 1,
      snapshotMisses: 1,
      compilerRequests: 1,
    });
    const graphs = await f.database.dependencyGraphRevision.findMany({
      where: { repositoryId: f.repositoryUrl },
      orderBy: { id: "asc" },
    });
    const again = await rerun(recovered.id, 3);
    expect(executions[2]).toMatchObject({ snapshotHits: 2 });
    expect(executions[2]?.compilerRequests).toBeUndefined();
    await f.database.revisionSnapshot.updateMany({ where: headKey, data: { metadata: "{}" } });
    const repaired = await rerun(again.id, 4);
    expect(executions[3]).toMatchObject({
      snapshotHits: 1,
      snapshotInvalid: 1,
      compilerRequests: 1,
    });
    expect((await snapshots.load(headKey)).status).toBe("hit");
    expect(identifyRoutes).toHaveBeenCalledTimes(4);
    expect(await f.atStatus("completed")).toEqual(original);
    expect(await f.atStatus("completed", recovered.id)).toEqual(recovered);
    expect(await f.atStatus("completed", again.id)).toEqual(again);
    expect(repaired.result).toEqual({ ...(recovered.result as ImpactReport), runId: repaired.id });
    expect(
      await f.database.dependencyGraphRevision.findMany({
        where: { repositoryId: f.repositoryUrl },
        orderBy: { id: "asc" },
      }),
    ).toEqual(graphs);
    const retry = await f.rerun(f.id);
    expect(await retry.json()).toMatchObject({ id: recovered.id, status: "completed" });
    const repeat = await f.post();
    expect(await repeat.json()).toMatchObject({ id: f.id, generation: 1 });
  }, 30_000);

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

  it("enqueues the first API submission on a fresh healthy Redis connection", async () => {
    const f = await setup(cleanup);
    const resolvePrefix = vi.fn(() => Promise.resolve(f.prefix));
    const queue = createInstallationQueue(f.redisUrl, resolvePrefix);
    cleanup.push(() => queue.close());
    const warn = vi.spyOn(console, "warn");
    const api = await f.startApi(queue);
    expect((await f.post("head", api.request)).status).toBe(202);
    expect(await f.store.readDelivery(f.id)).toMatchObject({ status: "queued", attempts: 0 });
    expect(await (await f.queue.getJob(f.id))?.getState()).toBe("waiting");
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("enqueue_deferred"));
    await Promise.all([queue.checkConnection(), queue.checkConnection()]);
    expect(resolvePrefix).toHaveBeenCalledOnce();
  });

  it("bounds stalled Redis initialization and releases shared connections on timeout and close", async () => {
    const sockets = new Set<Socket>();
    let connections = 0;
    const server = createTcpServer((socket) => {
      // Accept TCP and consume the handshake without responding.
      connections++;
      sockets.add(socket);
      socket.resume();
      socket.on("close", () => sockets.delete(socket));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    cleanup.push(async () => {
      for (const socket of sockets) socket.destroy();
      server.close();
      await once(server, "close");
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing listener address");
    const queue = createAnalysisQueue(`redis://127.0.0.1:${String(address.port)}`);
    cleanup.push(() => queue.close());

    const started = performance.now();
    const pending = [
      queue.checkConnection(),
      queue.enqueue("never-written"),
      queue.getJob("missing"),
    ];
    const outcomes = await Promise.allSettled(pending);
    expect(outcomes.map(({ status }) => status)).toEqual(["rejected", "rejected", "rejected"]);
    expect(performance.now() - started).toBeLessThan(3_000);
    expect(connections).toBe(1);
    await vi.waitFor(() => {
      expect(sockets.size).toBe(0);
    });

    const next = expect(queue.checkConnection()).rejects.toThrow();
    await vi.waitFor(() => {
      expect(sockets.size).toBe(1);
    });
    expect(connections).toBe(2);
    await queue.close();
    await next;
    await vi.waitFor(() => {
      expect(sockets.size).toBe(0);
    });
    await expect(queue.checkConnection()).rejects.toThrow("closed");
  });

  it("redelivers after Redis connectivity returns and preserves the queued run during outage", async () => {
    const f = await setup(cleanup);
    const upstream = new URL(f.redisUrl);
    let available = false;
    const sockets = new Set<Socket>();
    const proxy = createTcpServer((incoming) => {
      if (!available) {
        incoming.destroy();
        return;
      }
      const outgoing = createConnection({
        host: upstream.hostname,
        port: Number(upstream.port || 6379),
      });
      sockets.add(incoming);
      incoming.on("error", () => outgoing.destroy());
      outgoing.on("error", () => incoming.destroy());
      incoming.on("close", () => {
        sockets.delete(incoming);
        outgoing.destroy();
      });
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
    await queue.checkConnection();

    available = false;
    for (const socket of sockets) socket.destroy();
    await vi.waitFor(async () => {
      await expect(queue.checkConnection()).rejects.toThrow();
    }, waitOptions);
    available = true;
    await vi.waitFor(() => queue.checkConnection(), waitOptions);
    expect(await (await queue.getJob(f.id))?.getState()).toBe("completed");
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

  it("fences one replacement when concurrent reconcilers see a completed Redis delivery after database rollback", async () => {
    const f = await setup(cleanup);
    const entered = deferred();
    const firstGate = deferred();
    expect((await f.post()).status).toBe(202);
    const firstWorker = f.startWorker(async (pins) => {
      entered.resolve();
      await firstGate.promise;
      return result(pins);
    });
    let oldToken: string | null | undefined;
    try {
      await entered.promise;
      oldToken = (await f.store.readDelivery(f.id))?.attemptToken;
      expect(oldToken).toBeTruthy();
    } finally {
      firstGate.resolve();
    }
    const beforeRestore = await f.atStatus("completed");
    const oldDelivery = await f.atQueueState("completed");
    await firstWorker.close();
    // Restore the pre-publication durable state while Redis retains the acknowledged delivery.
    await f.database.$executeRaw`
      UPDATE analysis_jobs
      SET status = 'processing', attempt_token = ${oldToken}::uuid, result = NULL,
          finished_at = NULL, delivery_settled = FALSE
      WHERE id = ${f.id}
    `;
    expect(await oldDelivery.getState()).toBe("completed");
    expect(await f.atStatus("processing")).toMatchObject({ attempts: 1, result: null });

    const secondDatabase = createDatabase(f.databaseUrl);
    cleanup.push(() => secondDatabase.$disconnect());
    const secondStore = createAnalysisStore(secondDatabase);
    const bothObserved = deferred();
    const replacements: string[] = [];
    const resumed = deferred();
    const finish = deferred();
    let inspections = 0;
    function interruptAfterRotation(store: typeof f.store): typeof f.store {
      return {
        ...store,
        async replaceCompletedDelivery(row) {
          if (++inspections === 2) bothObserved.resolve();
          await bothObserved.promise;
          const replacement = await store.replaceCompletedDelivery(row);
          if (!replacement) return;
          replacements.push(replacement);
          throw new Error("Worker interrupted after rotation and before enqueue");
        },
      };
    }
    const compare = vi.fn(async (pins: PinnedComparison) => {
      resumed.resolve();
      await finish.promise;
      return result(pins);
    });
    f.startWorker(compare, { store: interruptAfterRotation(f.store) });
    f.startWorker(compare, { store: interruptAfterRotation(secondStore) });
    try {
      await Promise.race([
        resumed.promise,
        new Promise<never>((_, reject) => {
          const timeout = setTimeout(() => {
            reject(new Error("Replacement did not start"));
          }, 5_000);
          timeout.unref();
        }),
      ]);
      expect(inspections).toBe(2);
      expect(replacements).toHaveLength(1);
      const processing = await f.store.readDelivery(f.id);
      expect(processing).toMatchObject({ deliveryToken: replacements[0], attempts: 2 });
      expect(oldToken && (await f.store.complete(f.id, oldToken, { stale: true }))).toBe(false);
      expect(oldToken && (await f.store.recordAttemptFailure(f.id, oldToken, "GIT_FAILED"))).toBe(
        false,
      );
      expect(await f.atStatus("processing")).toMatchObject({ attempts: 2, result: null });

      // Redis can replay a superseded delivery. It is acknowledged without claiming the row.
      await oldDelivery.retry("completed");
      await f.atQueueState("completed");
      expect(compare).toHaveBeenCalledTimes(1);
    } finally {
      bothObserved.resolve();
      finish.resolve();
    }
    const recovered = await f.atStatus("completed");
    expect(recovered).toMatchObject({
      id: f.id,
      generation: 1,
      attempts: 2,
      result: beforeRestore.result,
    });
    const row = await f.store.readDelivery(f.id);
    if (!row) throw new Error("Missing recovered execution");
    await vi.waitFor(async () => {
      expect(await (await f.queue.getJob(analysisDeliveryId(row)))?.getState()).toBe("completed");
      expect(
        (await f.database.analysisJob.findUniqueOrThrow({ where: { id: f.id } })).deliverySettled,
      ).toBe(true);
    }, waitOptions);
    expect(await f.database.analysisJob.count({ where: { repositoryUrl: f.repositoryUrl } })).toBe(
      1,
    );
    expect(await f.atStatus("completed")).toEqual(recovered);
  }, 15_000);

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

  it("reports separate API and worker readiness across real dependency outages and recovery", async () => {
    if (!databaseUrl || !redisUrl) throw new Error("Missing integration service URLs");
    async function interruptibleConnection(href: string) {
      const url = new URL(href);
      const target = { port: Number(url.port), host: url.hostname };
      const sockets = new Set<ReturnType<typeof createConnection>>();
      let available = true;
      const proxy = createTcpServer((incoming) => {
        if (!available) {
          incoming.destroy();
          return;
        }
        const upstream = createConnection(target);
        sockets.add(incoming);
        sockets.add(upstream);
        incoming.on("error", () => upstream.destroy());
        upstream.on("error", () => incoming.destroy());
        incoming.once("close", () => {
          sockets.delete(incoming);
          upstream.destroy();
        });
        upstream.once("close", () => {
          sockets.delete(upstream);
          incoming.destroy();
        });
        incoming.pipe(upstream).pipe(incoming);
      });
      proxy.listen(0, "127.0.0.1");
      await once(proxy, "listening");
      cleanup.push(async () => {
        for (const socket of sockets) socket.destroy();
        proxy.close();
        await once(proxy, "close");
      });
      const address = proxy.address();
      if (!address || typeof address === "string") throw new Error("Missing proxy address");
      url.hostname = "127.0.0.1";
      url.port = String(address.port);
      return {
        url: url.href,
        disconnect() {
          available = false;
          for (const socket of sockets) socket.destroy();
        },
        connect() {
          available = true;
        },
      };
    }
    const postgres = await interruptibleConnection(databaseUrl);
    const redis = await interruptibleConnection(redisUrl);
    const database = createDatabase(postgres.url);
    const original = await database.queueInstallation.findUnique({ where: { id: 1 } });
    if (original) {
      await database.queueInstallation.update({
        where: { id: 1 },
        data: { redisEndpointHash: null },
      });
    }
    const namespace = original?.namespace ?? "readiness-fixture";
    const store = createAnalysisStore(database, { queue: { namespace, redisUrl: redis.url } });
    const queue = createInstallationQueue(redis.url, store.queuePrefix);
    const scratch = await mkdtemp(join(tmpdir(), "impactlens-day37-readiness-"));
    cleanup.push(async () => {
      await queue.close();
      if (original) {
        await database.queueInstallation.update({
          where: { id: 1 },
          data: { redisEndpointHash: original.redisEndpointHash },
        });
      } else {
        await database.queueInstallation.deleteMany({ where: { namespace } });
      }
      await database.$disconnect();
      await rm(scratch, { recursive: true, force: true });
    });
    const api = await listen(createApp(store, queue));
    cleanup.push(() => api.close());

    redis.disconnect();
    const worker = fork(new URL("../src/index.ts", import.meta.url), [], {
      execArgv: ["--conditions=impactlens-source", "--import", "tsx"],
      env: {
        ...process.env,
        DATABASE_URL: postgres.url,
        REDIS_URL: redis.url,
        ANALYSIS_QUEUE_NAMESPACE: namespace,
        WORKER_GIT_SCRATCH_DIR: scratch,
        WORKER_HEALTH_PORT: "0",
      },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    const exited = once(worker, "exit");
    cleanup.push(async () => {
      worker.kill("SIGTERM");
      expect(await exited).toEqual([0, null]);
    });
    if (!worker.stdout || !worker.stderr) throw new Error("Missing worker output");
    worker.stderr.resume();
    const lines = createInterface({ input: worker.stdout });
    const listener = z.object({ event: z.literal("listening"), port: z.number() });
    let port: number | undefined;
    lines.on("line", (line) => {
      const parsed = listener.safeParse(JSON.parse(line));
      if (parsed.success) port = parsed.data.port;
    });
    await vi.waitFor(() => {
      expect(port).toBeTypeOf("number");
    }, waitOptions);
    const workerRequest = (path: string) => realFetch(`http://127.0.0.1:${String(port)}${path}`);

    async function waitForReadiness(
      service: "api" | "worker",
      request: typeof workerRequest,
      unavailable: string[],
    ) {
      await vi.waitFor(async () => {
        expect((await request("/health")).status).toBe(200);
        const readiness = await request("/ready");
        const state = z
          .object({ service: z.string(), unavailable: z.array(z.string()) })
          .parse(await readiness.json());
        expect(state.unavailable, service).toEqual(
          unavailable.length ? expect.arrayContaining(unavailable) : [],
        );
        expect({ httpStatus: readiness.status, service: state.service }).toEqual({
          httpStatus: unavailable.length ? 503 : 200,
          service,
        });
      }, statusWaitOptions);
    }
    await Promise.all([
      waitForReadiness("api", api.request, ["redis"]),
      waitForReadiness("worker", workerRequest, ["redis", "consumer"]),
    ]);
    redis.connect();
    await Promise.all([
      waitForReadiness("api", api.request, []),
      waitForReadiness("worker", workerRequest, []),
    ]);
    postgres.disconnect();
    await Promise.all([
      waitForReadiness("api", api.request, ["postgresql"]),
      waitForReadiness("worker", workerRequest, ["postgresql"]),
    ]);
    postgres.connect();
    await Promise.all([
      waitForReadiness("api", api.request, []),
      waitForReadiness("worker", workerRequest, []),
    ]);
  }, 30_000);
});
