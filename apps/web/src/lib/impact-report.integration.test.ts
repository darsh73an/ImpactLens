import { randomUUID } from "node:crypto";
import { once } from "node:events";

import { createAnalysisStore } from "@impactlens/shared/analysis-store";
import { createDatabase } from "@impactlens/shared/database";
import { expect, it, vi } from "vitest";

import { createApp } from "../../../api/src/app";
import { issuer, token, verify } from "../../../api/test/fixtures/clerk-session";
import { buildImpactReport } from "../../../worker/src/impact-report";
import { emptyReportRevision } from "../../../worker/test/impact-report-fixture";
import { DELETE, GET } from "../app/api/v1/analyses/[[...segments]]/route";
import { deleteAnalysis, getAnalysis } from "./analysis-client";
import { readSavedReport } from "./impact-report";

const databaseUrl = process.env.IMPACTLENS_TEST_DATABASE_URL;
const clerkAuth = vi.hoisted(() => vi.fn());
vi.mock("@clerk/nextjs/server", () => ({ auth: clerkAuth }));

it.skipIf(!databaseUrl)(
  "authorizes signed test sessions through the Next.js route and Express",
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
    const owner = `user_${randomUUID()}`;
    const other = `user_${randomUUID()}`;
    const { id: ownerId } = await store.provisionUser(issuer, owner);
    const { id: runId } = await store.submit(pins, ownerId);
    report.runId = runId;
    const server = createApp(store, undefined, verify).listen(0, "127.0.0.1");

    try {
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing listener address");

      const pending = await store.readDelivery(report.runId);
      if (!pending) throw new Error("Missing persisted run");
      const attempt = await store.claim(pending);
      if (!attempt) throw new Error("The test worker could not claim this run");
      expect(
        await store.complete(report.runId, attempt, { reportJson: JSON.stringify(report) }),
      ).toBe(true);

      const fetchUpstream = globalThis.fetch;
      const origin = "http://127.0.0.1:3326";
      vi.stubEnv("IMPACTLENS_API_PORT", String(address.port));
      vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
        if (typeof input !== "string" || !input.startsWith("/")) return fetchUpstream(input, init);
        const headers = new Headers(init?.headers);
        headers.set("Host", new URL(origin).host);
        headers.set("X-User-Id", owner);
        const request = new Request(`${origin}${input}`, {
          ...init,
          headers,
        });
        const context = { params: Promise.resolve({ segments: [report.runId] }) };
        return request.method === "DELETE" ? DELETE(request, context) : GET(request, context);
      });
      const asSession = (subject: string, claims: Record<string, unknown> = {}) => {
        const sid = `sess_${subject}`;
        const signed = token({ sub: subject, sid, ...claims }).slice(7);
        clerkAuth.mockResolvedValue({
          userId: subject,
          sessionId: sid,
          getToken: () => Promise.resolve(signed),
        });
      };

      const signal = AbortSignal.timeout(5_000);
      asSession(owner);
      const job = await getAnalysis(report.runId, signal);
      expect(job).toMatchObject({ status: "completed", attempts: 1, ...pins });
      expect(job.result).toEqual(JSON.parse(JSON.stringify(report)));
      const saved = readSavedReport(job);
      expect(saved?.kind).toBe("impact");
      if (saved?.kind !== "impact") throw new Error("Missing dashboard report");
      expect(saved.data.revisions.base.commitSha).toBe(baseSha);
      expect(saved.data.revisions.head.commitSha).toBe(headSha);
      expect(saved.data.testRecommendations?.status).toBe("no-tests-found");
      expect(saved.data.riskAssessment?.score).toBe(0);
      asSession(other);
      await expect(getAnalysis(report.runId, signal)).rejects.toMatchObject({
        code: "ANALYSIS_NOT_FOUND",
      });
      await expect(deleteAnalysis(report.runId, signal)).rejects.toMatchObject({
        code: "ANALYSIS_NOT_FOUND",
      });
      asSession(owner, { exp: Math.floor(Date.now() / 1000) - 1 });
      await expect(getAnalysis(report.runId, signal)).rejects.toMatchObject({
        code: "SIGN_IN_REQUIRED",
      });
      await expect(deleteAnalysis(report.runId, signal)).rejects.toMatchObject({
        code: "SIGN_IN_REQUIRED",
      });
      asSession(owner);
      await expect(deleteAnalysis(report.runId, signal)).resolves.toBeUndefined();
      await expect(getAnalysis(report.runId, signal)).rejects.toMatchObject({
        code: "ANALYSIS_NOT_FOUND",
      });
    } finally {
      vi.unstubAllEnvs();
      await new Promise<void>((resolve) =>
        server.close(() => {
          resolve();
        }),
      );
      try {
        await database.analysisJob.deleteMany({ where: { repositoryUrl } });
        await database.user.deleteMany({ where: { clerkSubject: { in: [owner, other] } } });
      } finally {
        await database.$disconnect();
      }
    }
  },
);
