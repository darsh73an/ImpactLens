import { randomUUID } from "node:crypto";

import { analysisConfigHash, analysisVersion } from "@impactlens/shared/analysis";
import { createAnalysisStore } from "@impactlens/shared/analysis-store";
import { createDatabase } from "@impactlens/shared/database";
import { expect, it } from "vitest";

import { runRetention } from "../src/retention.js";

const databaseUrl = process.env.IMPACTLENS_TEST_DATABASE_URL;
const old = new Date("2000-01-01T00:00:00Z");
const policy = { reportDays: 1, orphanDays: 1, batchSize: 1 };
const base = "a".repeat(40);
const head = "b".repeat(40);
const orphan = "c".repeat(40);

it.skipIf(!databaseUrl)(
  "previews bounded retention, preserves reservations and protects shared and active evidence",
  async () => {
    if (!databaseUrl) throw new Error("Missing integration database");
    const db = createDatabase(databaseUrl);
    const store = createAnalysisStore(db);
    const repo = `https://github.com/fixture/retention-${randomUUID()}`;
    const issuer = "https://retention.fixture.example";
    const alice = await store.provisionUser(issuer, randomUUID());
    const bob = await store.provisionUser(issuer, randomUUID());
    const pins = { repositoryUrl: repo, baseSha: base, headSha: head };
    try {
      const historical = await store.submit(pins, alice.id);
      const shared = await store.submit(pins, bob.id);
      const active = await store.submit({ ...pins, headSha: "d".repeat(40) }, alice.id);
      const standalone = await store.submit(
        { ...pins, baseSha: orphan, headSha: orphan },
        alice.id,
      );
      const dates = { startedAt: old, finishedAt: old, attempts: 1, deliverySettled: true };
      const terminal = { status: "completed" as const, result: { reportJson: '{"legacy":true}' } };
      await db.analysisJob.update({
        where: { id: historical.id },
        data: { ...terminal, ...dates },
      });
      await db.analysisJob.update({
        where: { id: shared.id },
        data: { ...terminal, ...dates, finishedAt: new Date() },
      });
      await db.analysisJob.update({
        where: { id: standalone.id },
        data: { ...terminal, ...dates },
      });
      await expect(store.delete(standalone.id, alice.id)).resolves.toBe("deleted");

      for (const [index, sha] of [base, head, orphan].entries()) {
        const graphId = String(index + 1).repeat(64);
        await db.dependencyGraphRevision.create({
          data: {
            id: graphId,
            repositoryId: repo,
            commitSha: sha,
            symbolAnalyzerVersion: "fixture",
            dependencyAnalyzerVersion: "fixture",
            configHash: analysisConfigHash,
            contentHash: "e".repeat(64),
            createdAt: old,
            snapshots: {
              create: {
                repositoryId: repo,
                commitSha: sha,
                analyzerVersion: analysisVersion,
                configHash: analysisConfigHash,
                contentHash: "e".repeat(64),
                metadata: "fixture",
                createdAt: old,
              },
            },
          },
        });
      }

      const preview = await runRetention(db, { ...policy, apply: false });
      expect(preview).toEqual({ dryRun: true, executions: 1, snapshots: 1, graphs: 0 });
      expect(await store.get(historical.id, alice.id)).not.toBeNull();
      expect(await db.revisionSnapshot.count({ where: { repositoryId: repo } })).toBe(3);
      expect(await runRetention(db, { ...policy, apply: true })).toEqual({
        ...preview,
        dryRun: false,
      });
      expect(await runRetention(db, { ...policy, apply: true })).toEqual({
        dryRun: false,
        executions: 0,
        snapshots: 0,
        graphs: 1,
      });
      expect(await runRetention(db, { ...policy, apply: true })).toEqual({
        dryRun: false,
        executions: 0,
        snapshots: 0,
        graphs: 0,
      });

      expect(await store.get(historical.id, alice.id)).toBeNull();
      expect(await store.get(shared.id, bob.id)).not.toBeNull();
      expect(await store.readDelivery(active.id)).toMatchObject({ status: "queued" });
      expect(await db.revisionSnapshot.count({ where: { repositoryId: repo } })).toBe(2);
      expect(await db.dependencyGraphRevision.count({ where: { repositoryId: repo } })).toBe(2);
      const tombstone = await db.analysisJob.findUnique({ where: { id: historical.id } });
      expect(tombstone).toMatchObject({ generation: 1, result: {}, deliverySettled: true });
      const next = await store.submit(pins, alice.id);
      expect(next.generation).toBe(2);
      expect(next.id).not.toBe(historical.id);
    } finally {
      await db.dependencyGraphRevision.deleteMany({ where: { repositoryId: repo } });
      await db.analysisJob.deleteMany({ where: { repositoryUrl: repo } });
      await db.user.deleteMany({ where: { id: { in: [alice.id, bob.id] } } });
      await db.$disconnect();
    }
  },
);

it.skipIf(!databaseUrl)(
  "serializes cleanup with analysis publication and rerun of an expiring source",
  async () => {
    if (!databaseUrl) throw new Error("Missing integration database");
    const db = createDatabase(databaseUrl);
    const cleanup = createDatabase(databaseUrl);
    const store = createAnalysisStore(db);
    const owner = await store.provisionUser("https://retention.fixture.example", randomUUID());
    const repositoryUrl = `https://github.com/fixture/concurrent-${randomUUID()}`;
    const pins = { repositoryUrl, baseSha: base, headSha: head };
    try {
      const source = await store.submit(pins, owner.id);
      const delivery = await store.readDelivery(source.id);
      if (!delivery) throw new Error("Missing delivery");
      const attempt = await store.claim(delivery);
      if (!attempt) throw new Error("Missing attempt");
      let entered!: () => void;
      let release!: () => void;
      const publishing = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const graphId = "f".repeat(64);
      const publish = store.complete(source.id, attempt, { historical: true }, async (tx) => {
        await tx.dependencyGraphRevision.create({
          data: {
            id: graphId,
            repositoryId: repositoryUrl,
            commitSha: base,
            symbolAnalyzerVersion: "fixture",
            dependencyAnalyzerVersion: "fixture",
            configHash: analysisConfigHash,
            contentHash: "e".repeat(64),
            createdAt: old,
          },
        });
        entered();
        await gate;
      });
      await publishing;
      const sweep = runRetention(cleanup, { ...policy, apply: true });
      release();
      await expect(publish).resolves.toBe(true);
      await expect(sweep).resolves.toMatchObject({ graphs: 0, executions: 0 });
      await db.analysisJob.update({ where: { id: source.id }, data: { finishedAt: old } });
      const [rerun] = await Promise.all([
        store.rerun(source.id, owner.id),
        runRetention(cleanup, { ...policy, apply: true }),
      ]);
      expect(await store.get(source.id, owner.id)).toBeNull();
      if (rerun.status === "accepted") {
        expect(await store.readDelivery(rerun.job.id)).toMatchObject({
          generation: 2,
          status: "queued",
        });
      } else {
        expect(rerun.status).toBe("missing");
      }
      await expect(store.complete(source.id, attempt, { stale: true })).resolves.toBe(false);
    } finally {
      await db.dependencyGraphRevision.deleteMany({ where: { repositoryId: repositoryUrl } });
      await db.analysisJob.deleteMany({ where: { repositoryUrl } });
      await db.user.delete({ where: { id: owner.id } });
      await Promise.all([db.$disconnect(), cleanup.$disconnect()]);
    }
  },
);
