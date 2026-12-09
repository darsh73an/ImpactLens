import { randomUUID } from "node:crypto";

import type { AnalysisQueue } from "@impactlens/shared/analysis";
import { createAnalysisStore } from "@impactlens/shared/analysis-store";
import { createDatabase } from "@impactlens/shared/database";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import { createApp } from "../src/app.js";
import { issuer, token, verify } from "./fixtures/clerk-session.js";

const databaseUrl = process.env.IMPACTLENS_TEST_DATABASE_URL;
const endpoint = "/api/v1/analyses";
const baseSha = "a".repeat(40);
const headSha = "b".repeat(40);

function fixture(admission = { perUser: 1, global: 2, perMinute: 12, globalCreations: 60 }) {
  if (!databaseUrl) throw new Error("Missing integration database");
  const db = createDatabase(databaseUrl);
  const other = createDatabase(databaseUrl);
  const stores = [
    createAnalysisStore(db, { admission }),
    createAnalysisStore(other, { admission }),
  ];
  const queue = { enqueue: vi.fn().mockResolvedValue(undefined) } as unknown as AnalysisQueue;
  const apis = stores.map((store) => request(createApp(store, queue, verify)));
  const subjects = Array.from({ length: 4 }, () => randomUUID());
  const auth = subjects.map((sub) => token({ sub }));
  const repositoryUrl = `https://github.com/fixture/repo-${randomUUID()}`;

  const submit = (api: number, owner: number, index: number) =>
    apis[api]
      .post(endpoint)
      .set("Authorization", auth[owner])
      .send({
        repositoryUrl: `${repositoryUrl}-${String(index)}`,
        base: "refs/heads/base",
        head: "refs/heads/head",
      });
  const rerun = (api: number, owner: number, id: string) =>
    apis[api].post(`${endpoint}/${id}/rerun`).set("Authorization", auth[owner]).send({});
  const get = (owner: number, id: string, suffix = "") =>
    apis[0].get(`${endpoint}/${id}${suffix}`).set("Authorization", auth[owner]);
  let tip = headSha;
  let latency = 0;
  const upstream = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    if (latency) await new Promise((resolve) => setTimeout(resolve, latency));
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname.includes("/git/ref/")) {
      const ref = url.pathname.split("/").at(-1);
      return Response.json({
        ref: `refs/heads/${ref ?? ""}`,
        object: { type: "commit", sha: ref === "base" ? baseSha : tip },
      });
    }
    return Response.json({
      full_name: url.pathname.split("/").slice(2).join("/"),
      private: false,
      visibility: "public",
    });
  });

  return {
    db,
    apis,
    stores,
    submit,
    rerun,
    get,
    auth,
    repositoryUrl,
    upstream,
    moveTip: (sha: string) => {
      tip = sha;
    },
    setLatency: (ms: number) => {
      latency = ms;
    },
    async finish(id: string, result = { reportJson: '{"historical":true}' }) {
      const now = new Date();
      await db.analysisJob.update({
        where: { id },
        data: {
          status: "completed",
          result,
          attempts: 1,
          startedAt: now,
          finishedAt: now,
          deliverySettled: true,
        },
      });
    },
    async cleanup() {
      await db.analysisJob.deleteMany({ where: { repositoryUrl: { startsWith: repositoryUrl } } });
      await db.user.deleteMany({ where: { clerkIssuer: issuer, clerkSubject: { in: subjects } } });
      await Promise.all([db.$disconnect(), other.$disconnect()]);
    },
  };
}

function id(response: { body: unknown }) {
  return (response.body as { id: string }).id;
}

describe.skipIf(!databaseUrl)("Day 37 API with PostgreSQL", () => {
  it("atomically caps each owner and the installation across API instances while returning duplicates", async () => {
    const f = fixture();
    try {
      const own = await Promise.all(Array.from({ length: 4 }, (_, i) => f.submit(i % 2, 0, i)));
      expect(own.filter(({ status }) => status === 202)).toHaveLength(1);
      expect(
        own.filter(({ status, text }) => status === 429 && text.includes("USER_ANALYSIS_CAPACITY")),
      ).toHaveLength(3);
      const acceptedIndex = own.findIndex(({ status }) => status === 202);
      const accepted = id(own[acceptedIndex]);

      const other = await Promise.all([f.submit(0, 1, 10), f.submit(1, 2, 11), f.submit(0, 3, 12)]);
      expect(other.filter(({ status }) => status === 202)).toHaveLength(1);
      expect(
        other.filter(
          ({ status, text }) => status === 429 && text.includes("GLOBAL_ANALYSIS_CAPACITY"),
        ),
      ).toHaveLength(2);
      const duplicate = await f.submit(1, 0, acceptedIndex).expect(202);
      expect(id(duplicate)).toBe(accepted);
      expect(
        await f.db.analysisJob.count({ where: { repositoryUrl: { startsWith: f.repositoryUrl } } }),
      ).toBe(2);

      await f.finish(accepted);
      await f.submit(0, 0, 20).expect(202);
      await f
        .rerun(0, 0, accepted)
        .expect(429)
        .expect(/USER_ANALYSIS_CAPACITY/);
      await f.rerun(1, 1, accepted).expect(404);
    } finally {
      await f.cleanup();
    }
  });

  it("shares the per-user request budget and the installation's new-execution budget", async () => {
    const f = fixture({ perUser: 2, global: 4, perMinute: 3, globalCreations: 2 });
    try {
      const first = await f.submit(0, 0, 0).expect(202);
      const writes = await Promise.all(Array.from({ length: 4 }, (_, i) => f.submit(i % 2, 0, 0)));
      expect(writes.filter(({ status }) => status === 202)).toHaveLength(2);
      expect(
        writes.filter(
          ({ status, text }) => status === 429 && text.includes("ANALYSIS_RATE_LIMITED"),
        ),
      ).toHaveLength(2);
      await f.submit(1, 1, 1).expect(202);
      await f.finish(id(first));
      await f
        .rerun(1, 0, id(first))
        .expect(429)
        .expect(/ANALYSIS_RATE_LIMITED/);
      await f
        .submit(0, 2, 2)
        .expect(429)
        .expect(/GLOBAL_ANALYSIS_RATE_LIMITED/);
      await f.submit(0, 1, 1).expect(202);
    } finally {
      await f.cleanup();
    }
  });

  it("admits one owned rerun and deduplicates concurrent successors while full", async () => {
    const f = fixture({ perUser: 1, global: 1, perMinute: 12, globalCreations: 60 });
    try {
      const original = id(await f.submit(0, 0, 0).expect(202));
      await f.finish(original);
      await f.rerun(0, 1, original).expect(404);
      const runs = await Promise.all(
        Array.from({ length: 6 }, (_, i) => f.rerun(i % 2, 0, original).expect(202)),
      );
      expect(new Set(runs.map(id)).size).toBe(1);
      expect(runs[0].body).toMatchObject({ generation: 2, previousRunId: original, headSha });
      await f
        .submit(1, 1, 1)
        .expect(429)
        .expect(/GLOBAL_ANALYSIS_CAPACITY/);
    } finally {
      await f.cleanup();
    }
  });

  it("reduces equivalent GitHub calls and always resolves a moving branch freshly", async () => {
    const f = fixture({ perUser: 3, global: 5, perMinute: 12, globalCreations: 60 });
    try {
      const repositoryUrl = `${f.repositoryUrl}-0`;
      await f.apis[0]
        .post(endpoint + "/repository")
        .set("Authorization", f.auth[0])
        .send({ repositoryUrl })
        .expect(200);
      f.setLatency(60);
      const previous = await Promise.all(
        Array.from({ length: 4 }, () => f.submit(0, 0, 0).expect(202)),
      );
      expect(new Set(previous.map(id)).size).toBe(1);
      expect(f.upstream).toHaveBeenCalledTimes(3);
      f.moveTip("c".repeat(40));
      const newer = await f.submit(0, 0, 0).expect(202);
      expect(newer.body).toMatchObject({ headSha: "c".repeat(40) });
      expect(id(newer)).not.toBe(id(previous[0]));
      expect(f.upstream).toHaveBeenCalledTimes(5);
    } finally {
      await f.cleanup();
    }
  });

  it("retrieves status without selecting result and bounds authorized detail for large historical reports", async () => {
    const f = fixture();
    try {
      const run = id(await f.submit(0, 0, 0).expect(202));
      const report = { text: "x".repeat(4 * 1024 * 1024) };
      await f.finish(run, { reportJson: JSON.stringify(report) });
      const select = vi.spyOn(f.db.analysisJob, "findUnique");
      const query = vi.spyOn(f.db, "$queryRaw");
      const sample = async (suffix: string) => {
        const durations = [];
        let response;
        for (let i = 0; i < 6; i++) {
          const start = performance.now();
          response = await f.get(0, run, suffix).expect(200);
          durations.push(performance.now() - start);
        }
        if (!response) throw new Error("No response sampled");
        return {
          bytes: Buffer.byteLength(response.text),
          durations,
          body: response.body as unknown,
        };
      };
      const status = await sample("/status");
      expect(status.bytes).toBeLessThan(1024);
      expect(status.body).toMatchObject({ status: "completed" });
      expect(status.body).not.toHaveProperty("result");
      expect(select).toHaveBeenCalledTimes(6);
      expect(select.mock.calls.every(([args]) => !args.select?.result)).toBe(true);
      expect(query).not.toHaveBeenCalled();

      const detail = await sample("");
      expect(detail.bytes - status.bytes).toBeGreaterThan(4_000_000);
      expect(detail.body).toHaveProperty("result", report);
      expect(query).toHaveBeenCalledTimes(6);
      console.info(
        JSON.stringify({
          statusBytes: status.bytes,
          statusMs: status.durations,
          detailBytes: detail.bytes,
          detailMs: detail.durations,
        }),
      );

      await f.get(1, run, "/status").expect(404);
      await f.get(1, run).expect(404);
      await f.db.$executeRaw`UPDATE analysis_jobs SET result = jsonb_build_object(
        'reportJson', repeat('x', 33554433)) WHERE id = ${run}`;
      await f.get(0, run, "/status").expect(200);
      await f
        .get(0, run)
        .expect(413)
        .expect(/REPORT_LIMIT/);
    } finally {
      await f.cleanup();
    }
  });
});
