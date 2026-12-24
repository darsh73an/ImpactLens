import { randomUUID } from "node:crypto";

import { analysisExecution, analysisIdentity } from "@impactlens/shared/analysis";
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
        await app
          .delete(`${endpoint}/${id}`)
          .set("Authorization", bob)
          .set("X-Confirm-Delete", "true")
          .set("X-User-Id", subjects[0])
          .expect(404);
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

it.skipIf(!databaseUrl)(
  "serializes deletion and reruns and fences an obsolete worker attempt",
  async () => {
    if (!databaseUrl) throw new Error("Missing integration database");
    const database = createDatabase(databaseUrl);
    const secondDatabase = createDatabase(databaseUrl);
    const store = createAnalysisStore(database);
    const secondStore = createAnalysisStore(secondDatabase);
    const queue = { enqueue: vi.fn().mockResolvedValue(undefined) } as unknown as AnalysisQueue;
    const removeApi = request(createApp(store, queue, verify));
    const rerunApi = request(createApp(secondStore, queue, verify));
    const subject = `user_${randomUUID()}`;
    const authorization = token({ sub: subject });
    const repositoryUrl = `https://github.com/impactlens-fixture/delete-${randomUUID()}`;
    const pins = { repositoryUrl, baseSha: "a".repeat(40), headSha: "b".repeat(40) };
    const { id: ownerId } = await store.provisionUser(issuer, subject);

    const remove = (id: string) =>
      removeApi
        .delete(`${endpoint}/${id}`)
        .set("Authorization", authorization)
        .set("X-Confirm-Delete", "true");
    const rerun = (id: string) =>
      rerunApi.post(`${endpoint}/${id}/rerun`).set("Authorization", authorization).send({});

    async function claim(id: string) {
      const snapshot = await store.readDelivery(id);
      if (!snapshot) throw new Error("Missing delivery fixture");
      const attempt = await store.claim(snapshot);
      if (!attempt) throw new Error("Could not claim fixture");
      return { snapshot, attempt };
    }

    try {
      const first = await store.submit(pins, ownerId);
      await remove(first.id).expect(409);
      const { snapshot, attempt } = await claim(first.id);
      await remove(first.id).expect(409);
      await expect(store.complete(first.id, attempt, { privateResult: true })).resolves.toBe(true);
      await removeApi
        .delete(`${endpoint}/${first.id}`)
        .set("Authorization", authorization)
        .expect(400);
      await database.analysisJob.findUniqueOrThrow({ where: { id: first.id, deletedAt: null } });

      const [removed, retried] = await Promise.all([remove(first.id).expect(204), rerun(first.id)]);
      expect(removed.headers["cache-control"]).toBe("no-store");
      const successor = analysisExecution(
        pins,
        first.analyzerVersion,
        first.configHash,
        2,
        ownerId,
      );
      if (retried.status === 202) {
        expect(retried.body).toHaveProperty("id", successor.id);
        expect(await store.get(successor.id, ownerId)).toMatchObject({ status: "queued" });
      } else {
        expect(retried.status).toBe(404);
        expect(await store.get(successor.id, ownerId)).toBeNull();
      }
      await rerun(first.id).expect(404);
      await remove(first.id).expect(404);
      await expect(store.get(first.id, ownerId)).resolves.toBeNull();
      await expect(store.readDelivery(first.id)).resolves.toBeNull();
      const writeEvidence = vi.fn();
      await expect(
        store.complete(first.id, attempt, { resurrected: true }, writeEvidence),
      ).resolves.toBe(false);
      expect(writeEvidence).not.toHaveBeenCalled();
      await expect(store.claim(snapshot)).resolves.toBeUndefined();
      const tombstone = await database.analysisJob.findUniqueOrThrow({ where: { id: first.id } });
      expect(tombstone).toMatchObject({
        result: {},
        deliverySettled: true,
      });
      expect(tombstone.deletedAt).toBeInstanceOf(Date);
      const replacement = await secondStore.submit(pins, ownerId);
      expect(replacement.id).toBe(successor.id);
      const laterAttempt = await claim(replacement.id);
      await expect(
        store.recordAttemptFailure(replacement.id, laterAttempt.attempt, "GIT_FAILED"),
      ).resolves.toBe(true);
      const next = await rerun(replacement.id).expect(202);
      const { id: nextId } = next.body as PublicJob;
      await remove(replacement.id).expect(204);
      expect(await store.get(nextId, ownerId)).toMatchObject({
        previousRunId: null,
      });
      expect(await store.submit(pins, ownerId)).toMatchObject({ id: nextId, generation: 3 });
      const history = await removeApi.get(endpoint).set("Authorization", authorization).expect(200);
      const { analyses } = history.body as { analyses: PublicJob[] };
      expect(analyses.map(({ id }) => id)).toEqual([nextId]);
      expect(analyses[0].previousRunId).toBeNull();
    } finally {
      await database.analysisJob.deleteMany({ where: { repositoryUrl } });
      await database.user.delete({ where: { id: ownerId } });
      await Promise.all([database.$disconnect(), secondDatabase.$disconnect()]);
    }
  },
);

it.skipIf(!databaseUrl)(
  "uses the nearest surviving generation in history, status and report detail",
  async () => {
    if (!databaseUrl) throw new Error("Missing integration database");
    const database = createDatabase(databaseUrl);
    const store = createAnalysisStore(database);
    const queue = { enqueue: vi.fn().mockResolvedValue(undefined) } as unknown as AnalysisQueue;
    const app = request(createApp(store, queue, verify));
    const subjects = [`user_${randomUUID()}`, `user_${randomUUID()}`];
    const [owner, other] = await Promise.all(
      subjects.map((sub) => store.provisionUser(issuer, sub)),
    );
    const authorization = token({ sub: subjects[0] });
    const repositoryUrl = `https://github.com/impactlens-fixture/lineage-${randomUUID()}`;
    const pins = { repositoryUrl, baseSha: "a".repeat(40), headSha: "b".repeat(40) };
    const detail = (id: string, suffix = "") =>
      app.get(`${endpoint}/${id}${suffix}`).set("Authorization", authorization);
    const remove = (id: string) =>
      app
        .delete(`${endpoint}/${id}`)
        .set("Authorization", authorization)
        .set("X-Confirm-Delete", "true")
        .expect(204);
    const history = (status: string) =>
      app
        .get(endpoint)
        .query({ repositoryUrl, status })
        .set("Authorization", authorization)
        .expect(200);

    async function complete(id: string) {
      const snapshot = await store.readDelivery(id);
      if (!snapshot) throw new Error("Missing delivery fixture");
      const attempt = await store.claim(snapshot);
      if (!attempt) throw new Error("Could not claim fixture");
      expect(await store.complete(id, attempt, { generation: snapshot.generation })).toBe(true);
    }

    try {
      const first = await store.submit(pins, owner.id);
      await complete(first.id);
      let last = { id: first.id };
      const intermediates = [];
      for (const generation of [2, 3, 4]) {
        const rerun = await app
          .post(`${endpoint}/${last.id}/rerun`)
          .set("Authorization", authorization)
          .send({})
          .expect(202);
        const next = rerun.body as PublicJob;
        expect(next).toMatchObject({ generation, previousRunId: last.id });
        if (generation < 4) {
          intermediates.push(next.id);
          await complete(next.id);
        }
        last = next;
      }
      const otherRun = await store.submit(pins, other.id);
      await database.analysisJob.createMany({
        data: [
          {
            ...analysisExecution(pins, first.analyzerVersion, first.configHash, 3, other.id),
            ownerId: other.id,
          },
          {
            ...analysisExecution(pins, first.analyzerVersion, "f".repeat(64), 3, owner.id),
            ownerId: owner.id,
            status: "failed",
            errorCode: "GIT_FAILED",
            finishedAt: new Date(),
          },
        ],
      });
      for (const id of intermediates) {
        await remove(id);
        await detail(id).expect(404);
      }
      await detail(otherRun.id).expect(404);

      await detail(last.id, "/status")
        .expect(200)
        .expect(({ body }) => {
          expect(body).toMatchObject({ generation: 4, previousRunId: first.id });
        });
      expect((await history("queued")).body).toMatchObject({
        analyses: [{ id: last.id, generation: 4, previousRunId: first.id }],
      });
      await complete(last.id);
      await detail(last.id)
        .expect(200)
        .expect(({ body }) => {
          expect(body).toMatchObject({
            generation: 4,
            previousRunId: first.id,
            result: { generation: 4 },
          });
        });
      await remove(first.id);
      expect((await history("completed")).body).toMatchObject({
        analyses: [{ id: last.id, generation: 4, previousRunId: null }],
      });
      await detail(last.id, "/status")
        .expect(200)
        .expect(({ body }) => {
          expect(body).toMatchObject({ generation: 4, previousRunId: null });
        });
      await detail(last.id)
        .expect(200)
        .expect(({ body }) => {
          expect(body).toMatchObject({ generation: 4, previousRunId: null });
        });
    } finally {
      await database.analysisJob.deleteMany({ where: { repositoryUrl } });
      await database.user.deleteMany({ where: { id: { in: [owner.id, other.id] } } });
      await database.$disconnect();
    }
  },
);

it.skipIf(!databaseUrl)(
  "retains revoked ownership and isolates replacement Clerk identities",
  async () => {
    if (!databaseUrl) throw new Error("Missing integration database");
    const database = createDatabase(databaseUrl);
    const store = createAnalysisStore(database);
    const app = request(createApp(store, undefined, verify));
    const subject = `user_${randomUUID()}`;
    const replacement = `user_${randomUUID()}`;
    const email = `${subject}@example.test`;
    const { id: ownerId } = await store.provisionUser(issuer, subject);
    const pins = {
      repositoryUrl: `https://github.com/impactlens-fixture/revoked-${randomUUID()}`,
      baseSha: "a".repeat(40),
      headSha: "b".repeat(40),
    };
    const run = await store.submit(pins, ownerId);
    try {
      const original = token({ sub: subject, email, sid: "sess_original" });
      await app.get(endpoint).set("Authorization", original).expect(200);
      const revokedAt = new Date();
      await database.user.update({ where: { id: ownerId }, data: { revokedAt } });
      for (const auth of [original, token({ sub: subject, sid: "sess_other" })]) {
        await app
          .get(endpoint)
          .set("Authorization", auth)
          .expect(403, {
            error: {
              code: "ACCOUNT_DISABLED",
              message: "This account no longer has access to ImpactLens.",
            },
          });
        await app
          .delete(`${endpoint}/${run.id}`)
          .set("Authorization", auth)
          .set("X-Confirm-Delete", "true")
          .expect(403);
      }
      const replacementToken = token({ sub: replacement, email, sid: "sess_replacement" });
      await app.get(endpoint).set("Authorization", replacementToken).expect(200, {
        analyses: [],
        nextCursor: null,
      });
      await app.get(`${endpoint}/${run.id}`).set("Authorization", replacementToken).expect(404);
      expect(await store.provisionUser(issuer, subject)).toEqual({ id: ownerId, revokedAt });
      expect(await database.analysisJob.findUnique({ where: { id: run.id } })).toMatchObject({
        ownerId,
      });
    } finally {
      await database.analysisJob.deleteMany({ where: { ownerId } });
      await database.user.deleteMany({ where: { clerkSubject: { in: [subject, replacement] } } });
      await database.$disconnect();
    }
  },
);

it.skipIf(!databaseUrl)(
  "keeps revision labels and pins stable across ref movement, deduplication and reruns",
  async () => {
    if (!databaseUrl) throw new Error("Missing integration database");
    const database = createDatabase(databaseUrl);
    const store = createAnalysisStore(database);
    const queue = { enqueue: vi.fn().mockResolvedValue(undefined) } as unknown as AnalysisQueue;
    const app = request(createApp(store, queue, verify));
    const [alice, bob] = [`user_${randomUUID()}`, `user_${randomUUID()}`];
    const repositoryUrl = `https://github.com/impactlens-fixture/refs-${randomUUID()}`;
    const baseSha = "a".repeat(40);
    const headSha = "b".repeat(40);
    const movedSha = "c".repeat(40);
    let moved = false;
    const upstream = vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const path = url.pathname.slice(new URL(repositoryUrl).pathname.length + "/repos".length);
      if (path === "")
        return Promise.resolve(
          Response.json({
            full_name: new URL(repositoryUrl).pathname.slice(1),
            private: false,
            visibility: "public",
          }),
        );
      if (path === `/git/commits/${baseSha}`)
        return Promise.resolve(Response.json({ sha: baseSha }));
      if (path === "/branches") {
        return Promise.resolve(Response.json([{ name: "release", commit: { sha: baseSha } }]));
      }
      const refs: Partial<Record<string, { ref: string; sha: string }>> = {
        "/git/ref/heads/release": { ref: "refs/heads/release", sha: moved ? movedSha : baseSha },
        "/git/ref/tags/release": { ref: "refs/tags/release", sha: moved ? movedSha : headSha },
        "/git/ref/tags/alias": { ref: "refs/tags/alias", sha: headSha },
      };
      const entry = refs[path];
      return Promise.resolve(
        entry
          ? Response.json({ ref: entry.ref, object: { type: "commit", sha: entry.sha } })
          : new Response(null, { status: 404 }),
      );
    });

    try {
      const submit = (base: string, head: string, status = 202) =>
        app
          .post(endpoint)
          .set("Authorization", token({ sub: alice }))
          .send({ repositoryUrl, base, head })
          .expect(status);
      const first = (await submit("refs/heads/release", "refs/tags/release")).body as PublicJob;
      const metadata = {
        baseSha,
        headSha,
        baseRevision: { kind: "branch", label: "release" },
        headRevision: { kind: "tag", label: "release" },
      };
      expect(first).toMatchObject(metadata);
      expect((await submit(baseSha.toUpperCase(), "alias")).body).toMatchObject({
        id: first.id,
        ...metadata,
      });

      const explicit = (await submit(baseSha.toUpperCase(), "refs/heads/release"))
        .body as PublicJob;
      expect(explicit.baseRevision).toEqual({ kind: "commit", label: baseSha.toUpperCase() });
      expect(explicit.headSha).toBe(baseSha);
      const owner = await store.provisionUser(issuer, alice);
      const bobOwner = await store.provisionUser(issuer, bob);
      const otherRepo = `${repositoryUrl}-other-owner`;
      await store.submit({ repositoryUrl: otherRepo, baseSha, headSha }, bobOwner.id);
      // Include a run with no revision labels, as produced by earlier versions.
      const legacyRepo = `${repositoryUrl}-legacy`;
      const legacy = await store.submit({ repositoryUrl: legacyRepo, baseSha, headSha }, owner.id);
      expect(publicJob(legacy)).not.toHaveProperty("baseRevision");

      const saved = { historical: true };
      await database.analysisJob.update({
        where: { id: first.id },
        data: {
          status: "completed",
          result: saved,
          finishedAt: new Date(),
          startedAt: new Date(),
          attempts: 1,
        },
      });
      moved = true;
      const fresh = (await submit("refs/heads/release", "refs/tags/release")).body as PublicJob;
      expect(fresh).toMatchObject({ baseSha: movedSha, headSha: movedSha, generation: 1 });
      expect(fresh.id).not.toBe(first.id);
      const fetchCount = upstream.mock.calls.length;
      const rerun = await app
        .post(`${endpoint}/${first.id}/rerun`)
        .set("Authorization", token({ sub: alice }))
        .send({})
        .expect(202);
      expect(rerun.body).toMatchObject({ ...metadata, generation: 2, previousRunId: first.id });
      expect(upstream).toHaveBeenCalledTimes(fetchCount);
      const detail = await app
        .get(`${endpoint}/${first.id}`)
        .set("Authorization", token({ sub: alice }))
        .expect(200);
      expect(detail.body).toMatchObject({ ...metadata, result: saved });

      await app
        .get(`${endpoint}/repositories`)
        .set("Authorization", token({ sub: alice }))
        .expect(200)
        .expect(({ body }) => {
          expect((body as { repositories: string[] }).repositories.sort()).toEqual(
            [repositoryUrl, legacyRepo].sort(),
          );
        });
      await app
        .get(`${endpoint}/repositories`)
        .set("Authorization", token({ sub: bob }))
        .expect(200, { repositories: [otherRepo] });
      await app
        .get(endpoint)
        .set("Authorization", token({ sub: alice }))
        .query({ repositoryUrl, status: "completed" })
        .expect(200)
        .expect(({ body }) => {
          expect((body as { analyses: PublicJob[] }).analyses).toMatchObject([
            { id: first.id, ...metadata },
          ]);
        });
      await app
        .get(endpoint)
        .set("Authorization", token({ sub: bob }))
        .query({ repositoryUrl, status: "completed", cursor: first.id })
        .expect(200, { analyses: [], nextCursor: null });
      await app
        .get(endpoint)
        .set("Authorization", token({ sub: alice }))
        .query({ status: "unknown" })
        .expect(400)
        .expect(/INVALID_HISTORY_FILTER/);
    } finally {
      await database.analysisJob.deleteMany({
        where: { repositoryUrl: { startsWith: repositoryUrl } },
      });
      await database.user.deleteMany({ where: { clerkSubject: { in: [alice, bob] } } });
      await database.$disconnect();
    }
  },
);
