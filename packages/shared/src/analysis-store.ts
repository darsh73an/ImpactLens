import { randomUUID } from "node:crypto";

import {
  analysisAttempts,
  analysisExecution,
  analysisErrors,
  analysisConfigHash,
  analysisVersion,
  isAnalysisErrorCode,
} from "./analysis.js";
import type { AnalysisErrorCode, PinnedComparison } from "./analysis.js";
import type { Prisma, PrismaClient } from "./generated/prisma/client.js";
import type { AnalysisJobResponse } from "./index.js";

const jobSummary = {
  id: true,
  ownerId: true,
  repositoryUrl: true,
  baseSha: true,
  headSha: true,
  analyzerVersion: true,
  configHash: true,
  generation: true,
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
const deliveryState = {
  ...jobSummary,
  attemptToken: true,
  deliveryToken: true,
} satisfies Prisma.AnalysisJobSelect;

type JobSnapshot = Prisma.AnalysisJobGetPayload<{ select: typeof deliveryState }>;

function unchanged(job: JobSnapshot): Prisma.AnalysisJobWhereInput {
  return {
    id: job.id,
    status: job.status,
    attempts: job.attempts,
    attemptToken: job.attemptToken,
    deliveryToken: job.deliveryToken,
  };
}

export function publicJob({
  errorCode,
  ownerId,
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
    previousRunId:
      job.generation > 1
        ? analysisExecution(job, job.analyzerVersion, job.configHash, job.generation - 1, ownerId)
            .id
        : null,
    createdAt: job.createdAt.toISOString(),
    updatedAt: job.updatedAt.toISOString(),
    startedAt: job.startedAt?.toISOString() ?? null,
    finishedAt: job.finishedAt?.toISOString() ?? null,
    ...(report !== undefined && { result: report }),
    error: job.status === "failed" ? { code, message: analysisErrors[code] } : null,
  };
}

export function createAnalysisStore(database: PrismaClient) {
  async function insertExecution(
    execution: ReturnType<typeof analysisExecution>,
    ownerId: string | null,
  ) {
    // INSERT ... ON CONFLICT DO NOTHING lets concurrent callers reuse one durable execution.
    await database.analysisJob.createMany({
      data: { ...execution, ownerId },
      skipDuplicates: true,
    });
    return database.analysisJob.findUniqueOrThrow({
      where: { id: execution.id, ownerId },
      select: { ...jobSummary, deliveryToken: true },
    });
  }

  return {
    checkConnection: async () => {
      // Check that the operational schema is accessible, including the execution migration.
      await database.$queryRaw`SELECT generation, delivery_token, owner_id FROM analysis_jobs LIMIT 1`;
      await database.$queryRaw`SELECT clerk_issuer, clerk_subject FROM users LIMIT 1`;
    },
    provisionUser(issuer: string, subject: string) {
      const identity = { clerkIssuer: issuer, clerkSubject: subject };
      return database.user.upsert({
        where: { clerkIssuer_clerkSubject: identity },
        create: identity,
        update: identity,
        select: { id: true },
      });
    },

    async list(cursor?: string, ownerId: string | null = null) {
      const anchor = cursor
        ? await database.analysisJob.findUnique({
            where: { id: cursor, ownerId },
            select: { id: true, createdAt: true },
          })
        : undefined;
      if (anchor === null) return [];

      return database.analysisJob.findMany({
        where: {
          ownerId,
          ...(anchor && {
            OR: [
              { createdAt: { lt: anchor.createdAt } },
              { createdAt: anchor.createdAt, id: { lt: anchor.id } },
            ],
          }),
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: analysisHistoryPageSize + 1,
        select: jobSummary,
      });
    },

    submit(comparison: PinnedComparison, ownerId: string | null = null) {
      return insertExecution(
        analysisExecution(comparison, analysisVersion, analysisConfigHash, 1, ownerId),
        ownerId,
      );
    },

    async rerun(id: string, ownerId: string | null = null) {
      const source = await database.analysisJob.findUnique({
        where: { id, ownerId },
        select: jobSummary,
      });
      if (!source) return { status: "missing" } as const;
      if (source.status !== "completed" && source.status !== "failed")
        return { status: "pending" } as const;

      // A terminal execution is immutable. Its ID identifies one successor, even after
      // that successor completes. An intentional next rerun targets the successor itself.
      const execution = analysisExecution(
        source,
        source.analyzerVersion,
        source.configHash,
        source.generation + 1,
        ownerId,
      );
      return { status: "accepted", job: await insertExecution(execution, ownerId) } as const;
    },

    get(id: string, ownerId: string | null = null) {
      return database.analysisJob.findUnique({
        where: { id, ownerId },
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

    async replaceCompletedDelivery(job: JobSnapshot) {
      const deliveryToken = randomUUID();
      const changed = await database.analysisJob.updateMany({
        where: { AND: [unchanged(job), { status: nonterminal }] },
        data: { deliveryToken, status: "queued", attemptToken: null },
      });
      return changed.count === 1 ? deliveryToken : undefined;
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
