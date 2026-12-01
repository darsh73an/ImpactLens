import { randomUUID } from "node:crypto";

import {
  analysisAttempts,
  analysisErrors,
  analysisIdentity,
  isAnalysisErrorCode,
} from "./analysis.js";
import type { AnalysisErrorCode, PinnedComparison } from "./analysis.js";
import type { Prisma, PrismaClient } from "./generated/prisma/client.js";
import type { AnalysisJobResponse } from "./index.js";

const jobSummary = {
  id: true,
  repositoryUrl: true,
  baseSha: true,
  headSha: true,
  analyzerVersion: true,
  configHash: true,
  status: true,
  attempts: true,
  errorCode: true,
  createdAt: true,
  updatedAt: true,
  startedAt: true,
  finishedAt: true,
} satisfies Prisma.AnalysisJobSelect;

type JobSummary = Prisma.AnalysisJobGetPayload<{ select: typeof jobSummary }>;

const nonterminal = { in: ["queued", "processing"] } satisfies Prisma.EnumAnalysisStatusFilter;
const deliveryState = { ...jobSummary, attemptToken: true } satisfies Prisma.AnalysisJobSelect;

type JobSnapshot = Prisma.AnalysisJobGetPayload<{ select: typeof deliveryState }>;

function unchanged(job: JobSnapshot): Prisma.AnalysisJobWhereInput {
  return {
    id: job.id,
    status: job.status,
    attempts: job.attempts,
    attemptToken: job.attemptToken,
  };
}

export function publicJob({
  errorCode,
  ...job
}: JobSummary & { result?: Prisma.JsonValue }): AnalysisJobResponse {
  const code = errorCode && isAnalysisErrorCode(errorCode) ? errorCode : "ANALYSIS_UNAVAILABLE";
  const stored = job.result;
  const report: unknown =
    stored &&
    typeof stored === "object" &&
    !Array.isArray(stored) &&
    typeof stored.reportJson === "string"
      ? JSON.parse(stored.reportJson)
      : stored;
  return {
    ...job,
    createdAt: job.createdAt.toISOString(),
    updatedAt: job.updatedAt.toISOString(),
    startedAt: job.startedAt?.toISOString() ?? null,
    finishedAt: job.finishedAt?.toISOString() ?? null,
    ...(report !== undefined && { result: report }),
    error: job.status === "failed" ? { code, message: analysisErrors[code] } : null,
  };
}

export function createAnalysisStore(database: PrismaClient) {
  return {
    list(cursor?: string) {
      return database.analysisJob.findMany({
        ...(cursor === undefined ? {} : { cursor: { id: cursor }, skip: 1 }),
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: analysisHistoryPageSize + 1,
        select: jobSummary,
      });
    },

    async submit(comparison: PinnedComparison) {
      const identity = analysisIdentity(comparison);
      // INSERT ... ON CONFLICT DO NOTHING lets concurrent API processes reuse one durable run.
      await database.analysisJob.createMany({ data: identity, skipDuplicates: true });
      return database.analysisJob.findUniqueOrThrow({
        where: { id: identity.id },
        select: jobSummary,
      });
    },

    get(id: string) {
      return database.analysisJob.findUnique({
        where: { id },
        select: { ...jobSummary, result: true },
      });
    },

    readDelivery(id: string) {
      return database.analysisJob.findUnique({ where: { id }, select: deliveryState });
    },

    unsettled(after: string | undefined) {
      return database.analysisJob.findMany({
        where: { deliverySettled: false, id: after ? { gt: after } : undefined },
        orderBy: { id: "asc" },
        take: 50,
        select: deliveryState,
      });
    },

    async claim(job: JobSnapshot) {
      const token = randomUUID();
      // A stalled delivery may reclaim processing. Older deliveries lose the right to write.
      const changed = await database.analysisJob.updateMany({
        where: {
          AND: [unchanged(job), { status: nonterminal, attempts: { lt: analysisAttempts } }],
        },
        data: {
          status: "processing",
          attemptToken: token,
          attempts: { increment: 1 },
          startedAt: job.startedAt ?? new Date(),
        },
      });
      return changed.count === 1 ? token : undefined;
    },

    async complete(
      id: string,
      token: string,
      result: Prisma.InputJsonObject,
      writeEvidence?: (tx: Prisma.TransactionClient) => Promise<void>,
    ) {
      async function publish(tx: Prisma.TransactionClient) {
        const changed = await tx.analysisJob.updateMany({
          where: { id, status: "processing", attemptToken: token },
          data: { status: "completed", attemptToken: null, result, finishedAt: new Date() },
        });
        if (!changed.count) return false;
        if (writeEvidence) await writeEvidence(tx);
        return true;
      }
      if (!writeEvidence) return publish(database);
      return database.$transaction(
        async (tx) => {
          await tx.$executeRaw`SET LOCAL statement_timeout = '4500ms'`;
          return publish(tx);
        },
        { isolationLevel: "ReadCommitted", timeout: 30_000 },
      );
    },

    async recordAttemptFailure(id: string, token: string, terminalError?: AnalysisErrorCode) {
      const changed = await database.analysisJob.updateMany({
        where: { id, status: "processing", attemptToken: token },
        data: terminalError
          ? {
              status: "failed",
              attemptToken: null,
              errorCode: terminalError,
              finishedAt: new Date(),
            }
          : { status: "queued", attemptToken: null },
      });
      return changed.count === 1;
    },

    settleDelivery(job: JobSnapshot) {
      return database.analysisJob.updateMany({
        where: {
          AND: [
            unchanged(job),
            { status: { in: ["completed", "failed"] }, deliverySettled: false },
          ],
        },
        data: { deliverySettled: true, updatedAt: job.updatedAt },
      });
    },

    async failPending(job: JobSnapshot, code: AnalysisErrorCode) {
      const changed = await database.analysisJob.updateMany({
        where: { AND: [unchanged(job), { status: nonterminal }] },
        data: { status: "failed", attemptToken: null, errorCode: code, finishedAt: new Date() },
      });
      return changed.count === 1;
    },
  };
}

export type AnalysisStore = ReturnType<typeof createAnalysisStore>;
export const analysisHistoryPageSize = 25;
