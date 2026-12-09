import { randomUUID } from "node:crypto";
import { once } from "node:events";

import { createAnalysisStore } from "@impactlens/shared/analysis-store";
import { createDatabase } from "@impactlens/shared/database";
import { expect, it, vi } from "vitest";

import {
  createAuthenticatedApp,
  fixtureIssuer,
} from "../../../api/test/fixtures/authenticated-app";
import { buildImpactReport } from "../../../worker/src/impact-report";
import { emptyReportRevision } from "../../../worker/test/impact-report-fixture";
import { getAnalysis } from "./analysis-client";
import { proxyAnalysis } from "./analysis-proxy";
import { readSavedReport } from "./impact-report";

const databaseUrl = process.env.IMPACTLENS_TEST_DATABASE_URL;

it.skipIf(!databaseUrl)(
  "reads a stored worker report through Express and the dashboard bridge",
  async () => {
    if (!databaseUrl) throw new Error("Missing integration database");
    const database = createDatabase(databaseUrl);
    const store = createAnalysisStore(database);
    const repositoryUrl = `https://github.com/impactlens-fixture/dashboard-${randomUUID()}`;
    const baseSha = "a".repeat(40);
    const headSha = "b".repeat(40);
    const pins = { repositoryUrl, baseSha, headSha };
    const report = buildImpactReport(
      { ...pins, files: [], complete: true },
      {
        base: emptyReportRevision(repositoryUrl, baseSha),
        head: emptyReportRevision(repositoryUrl, headSha),
      },
    );
    const { id: ownerId } = await store.provisionUser(fixtureIssuer, repositoryUrl);
    const { id: runId } = await store.submit(pins, ownerId);
    report.runId = runId;
    const server = createAuthenticatedApp(store, undefined, repositoryUrl).listen(0, "127.0.0.1");

    try {
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing listener address");

      const pending = await store.readDelivery(report.runId);
      if (!pending) throw new Error("Missing persisted run");
      const token = await store.claim(pending);
      if (!token) throw new Error("The test worker could not claim this run");
      expect(
        await store.complete(report.runId, token, { reportJson: JSON.stringify(report) }),
      ).toBe(true);

      const fetchUpstream = globalThis.fetch;
      const origin = "http://127.0.0.1:3326";
      vi.stubEnv("IMPACTLENS_API_PORT", String(address.port));
      vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
        if (typeof input !== "string" || !input.startsWith("/")) return fetchUpstream(input, init);
        const request = new Request(`${origin}${input}`, {
          ...init,
          headers: { Host: new URL(origin).host },
        });
        return proxyAnalysis(request, [report.runId], () => Promise.resolve("fixture-session"));
      });

      const job = await getAnalysis(report.runId, AbortSignal.timeout(5_000));
      expect(job).toMatchObject({ status: "completed", attempts: 1, ...pins });
      expect(job.result).toEqual(JSON.parse(JSON.stringify(report)));
      const saved = readSavedReport(job);
      expect(saved?.kind).toBe("impact");
      if (saved?.kind !== "impact") throw new Error("Missing dashboard report");
      expect(saved.data.revisions.base.commitSha).toBe(baseSha);
      expect(saved.data.revisions.head.commitSha).toBe(headSha);
      expect(saved.data.testRecommendations?.status).toBe("no-tests-found");
      expect(saved.data.riskAssessment?.score).toBe(0);
    } finally {
      vi.unstubAllEnvs();
      await new Promise<void>((resolve) =>
        server.close(() => {
          resolve();
        }),
      );
      try {
        await database.analysisJob.deleteMany({ where: { repositoryUrl } });
        await database.user.delete({ where: { id: ownerId } });
      } finally {
        await database.$disconnect();
      }
    }
  },
);
