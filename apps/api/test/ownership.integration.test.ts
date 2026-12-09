import { randomUUID } from "node:crypto";

import { analysisIdentity } from "@impactlens/shared/analysis";
import type { AnalysisQueue } from "@impactlens/shared/analysis";
import { createAnalysisStore, publicJob } from "@impactlens/shared/analysis-store";
import { createDatabase } from "@impactlens/shared/database";
import request from "supertest";
import { expect, it, vi } from "vitest";

import { createApp } from "../src/app.js";
import { issuer, token, verify } from "./fixtures/clerk-session.js";

const databaseUrl = process.env.IMPACTLENS_TEST_DATABASE_URL;
const endpoint = "/api/v1/analyses";
type PublicJob = ReturnType<typeof publicJob>;

it.skipIf(!databaseUrl)("provisions one owner across connections and issuers", async () => {
  if (!databaseUrl) throw new Error("Missing integration database");
  const primary = createDatabase(databaseUrl);
  const secondary = createDatabase(databaseUrl);
  const stores = [createAnalysisStore(primary), createAnalysisStore(secondary)];
  const subject = `user_${randomUUID()}`;
  try {
    const users = await Promise.all(
      Array.from({ length: 12 }, (_, index) => stores[index % 2].provisionUser(issuer, subject)),
    );
    expect(new Set(users.map(({ id }) => id)).size).toBe(1);
    const other = await stores[0].provisionUser("https://other-instance.example", subject);
    expect(other.id).not.toBe(users[0].id);
    expect(await primary.user.count({ where: { clerkSubject: subject } })).toBe(2);
  } finally {
    await primary.user.deleteMany({ where: { clerkSubject: subject } });
    await Promise.all([primary.$disconnect(), secondary.$disconnect()]);
  }
});

it.skipIf(!databaseUrl)(
  "isolates submissions, histories, cursors, reports and reruns across users and legacy rows",
  async () => {
    if (!databaseUrl) throw new Error("Missing integration database");
    const database = createDatabase(databaseUrl);
    const store = createAnalysisStore(database);
    const queue = { enqueue: vi.fn().mockResolvedValue(undefined) } as unknown as AnalysisQueue;
    const app = request(createApp(store, queue, verify));
    const subjects = [`user_a_${randomUUID()}`, `user_b_${randomUUID()}`];
    const [alice, bob] = subjects.map((sub) => token({ sub }));
    const repositoryUrl = `https://github.com/impactlens-fixture/ownership-${randomUUID()}`;
    const pins = { repositoryUrl, baseSha: "a".repeat(40), headSha: "b".repeat(40) };
    const legacy = analysisIdentity(pins);
    const legacyResult = { reportJson: '{"historical":true}' };
    const finishedAt = new Date();
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = input instanceof Request ? new URL(input.url) : new URL(input);
      expect(url.hostname).toBe("api.github.com");
      if (url.pathname.endsWith("/base") || url.pathname.endsWith("/head")) {
        const branch = url.pathname.endsWith("/base") ? "base" : "head";
        return Promise.resolve(
          Response.json({
            ref: `refs/heads/${branch}`,
            object: { type: "commit", sha: branch === "base" ? pins.baseSha : pins.headSha },
          }),
        );
      }
      return Promise.resolve(
        Response.json({
          full_name: new URL(repositoryUrl).pathname.slice(1),
          private: false,
          visibility: "public",
          default_branch: "base",
        }),
      );
    });

    try {
      await database.analysisJob.create({
        data: {
          ...legacy,
          status: "completed",
          result: legacyResult,
          attempts: 1,
          startedAt: finishedAt,
          finishedAt,
          deliverySettled: true,
        },
      });
      await app
        .post(endpoint)
        .set("Authorization", alice)
        .send({ repositoryUrl, base: "base", head: "head", ownerId: "forged" })
        .expect(400);
      const submit = (authorization: string) =>
        app
          .post(endpoint)
          .set("Authorization", authorization)
          .set("X-User-Id", subjects[1])
          .send({ repositoryUrl, base: "refs/heads/base", head: "refs/heads/head" })
          .expect(202);
      const [first, duplicate, other] = await Promise.all([
        submit(alice),
        submit(alice),
        submit(bob),
      ]);
      const { id: a } = first.body as PublicJob;
      const { id: b } = other.body as PublicJob;
      expect(duplicate.body).toHaveProperty("id", a);
      expect(new Set([a, b, legacy.id]).size).toBe(3);
      expect(first.body).not.toHaveProperty("ownerId");
      const rows = await database.analysisJob.findMany({
        where: { repositoryUrl },
        include: { owner: true },
      });
      expect(rows.find(({ id }) => id === a)?.owner?.clerkSubject).toBe(subjects[0]);
      expect(rows.find(({ id }) => id === b)?.owner?.clerkSubject).toBe(subjects[1]);
      expect(rows.find(({ id }) => id === legacy.id)?.owner).toBeNull();
      const historical = await store.get(legacy.id);
      expect(historical && publicJob(historical)).toMatchObject({
        id: legacy.id,
        result: { historical: true },
      });

      await database.analysisJob.update({
        where: { id: a },
        data: {
          status: "completed",
          attempts: 1,
          startedAt: finishedAt,
          finishedAt,
          result: { example: true },
        },
      });
      const history = (authorization: string, cursor?: string) =>
        app
          .get(endpoint)
          .set("Authorization", authorization)
          .query(cursor ? { cursor } : {})
          .expect(200);
      const aliceHistory = (await history(alice)).body as { analyses: PublicJob[] };
      const bobHistory = (await history(bob)).body as { analyses: PublicJob[] };
      expect(aliceHistory.analyses.map(({ id }) => id)).toEqual([a]);
      expect(bobHistory.analyses.map(({ id }) => id)).toEqual([b]);
      for (const id of [a, legacy.id, `analysis-${"f".repeat(64)}`]) {
        await app.get(`${endpoint}/${id}`).set("Authorization", bob).expect(404);
        await app.post(`${endpoint}/${id}/rerun`).set("Authorization", bob).send({}).expect(404);
        expect((await history(bob, id)).body).toEqual({ analyses: [], nextCursor: null });
      }

      const detail = await app.get(`${endpoint}/${a}`).set("Authorization", alice).expect(200);
      expect(detail.body).toHaveProperty("result", { example: true });
      const rerun = await app
        .post(`${endpoint}/${a}/rerun`)
        .set("Authorization", alice)
        .send({})
        .expect(202);
      expect(rerun.body).toMatchObject({ previousRunId: a, generation: 2 });
      const { id: rerunId } = rerun.body as PublicJob;
      await app.get(`${endpoint}/${rerunId}`).set("Authorization", bob).expect(404);
      await app.get(`${endpoint}/${legacy.id}`).set("Authorization", alice).expect(404);
    } finally {
      await database.analysisJob.deleteMany({ where: { repositoryUrl } });
      await database.user.deleteMany({ where: { clerkSubject: { in: subjects } } });
      await database.$disconnect();
    }
  },
);
