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
import type { AnalysisJobResponse, HistoryFilters, RevisionLabel } from "./index.js";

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

const revisionLabels = {
  baseKind: true,
  baseLabel: true,
  headKind: true,
  headLabel: true,
} satisfies Prisma.AnalysisJobSelect;

type StoredRevisions = Prisma.AnalysisJobGetPayload<{ select: typeof revisionLabels }>;
type ComparisonSubmission = PinnedComparison & {
  baseRevision?: RevisionLabel;
  headRevision?: RevisionLabel;
};

type JobSummary = Prisma.AnalysisJobGetPayload<{ select: typeof jobSummary }>;

function previousExecutionId(job: JobSummary) {
  if (job.generation === 1) return null;
  return analysisExecution(
    job,
    job.analyzerVersion,
    job.configHash,
    job.generation - 1,
    job.ownerId,
  ).id;
}

const nonterminal = { in: ["queued", "processing"] } satisfies Prisma.EnumAnalysisStatusFilter;
const terminal = { in: ["completed", "failed"] } satisfies Prisma.EnumAnalysisStatusFilter;
const deliveryState = {
  ...jobSummary,
  attemptToken: true,
  deliveryToken: true,
} satisfies Prisma.AnalysisJobSelect;

type JobSnapshot = Prisma.AnalysisJobGetPayload<{ select: typeof deliveryState }>;

function unchanged(job: JobSnapshot): Prisma.AnalysisJobWhereInput {
  return {
    id: job.id,
    deletedAt: null,
    status: job.status,
    attempts: job.attempts,
    attemptToken: job.attemptToken,
    deliveryToken: job.deliveryToken,
  };
}

export function publicJob({
  errorCode,
  baseKind,
  baseLabel,
  headKind,
  headLabel,
  ownerId,
  previousRunId,
  ...job
}: JobSummary &
  Partial<StoredRevisions> & {
    result?: Prisma.JsonValue;
    previousRunId?: string | null;
  }): AnalysisJobResponse {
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
    ...(baseKind && baseLabel && { baseRevision: { kind: baseKind, label: baseLabel } }),
    ...(headKind && headLabel && { headRevision: { kind: headKind, label: headLabel } }),
    previousRunId:
      previousRunId === undefined
        ? previousExecutionId({ ...job, errorCode, ownerId })
        : previousRunId,
    createdAt: job.createdAt.toISOString(),
    updatedAt: job.updatedAt.toISOString(),
    startedAt: job.startedAt?.toISOString() ?? null,
    finishedAt: job.finishedAt?.toISOString() ?? null,
    ...(report !== undefined && { result: report }),
    error: job.status === "failed" ? { code, message: analysisErrors[code] } : null,
  };
}

export function createAnalysisStore(database: PrismaClient) {
  function comparisonScope(
    { repositoryUrl, baseSha, headSha }: PinnedComparison,
    analyzerVersion: string,
    configHash: string,
    ownerId: string | null,
  ) {
    return { repositoryUrl, baseSha, headSha, analyzerVersion, configHash, ownerId };
  }

  type ComparisonScope = ReturnType<typeof comparisonScope>;

  function withComparisonLock<T>(
    scope: ComparisonScope,
    operation: (tx: Prisma.TransactionClient) => Promise<T>,
  ) {
    const { analyzerVersion, configHash, ownerId } = scope;
    const { id } = analysisExecution(scope, analyzerVersion, configHash, 1, ownerId);
    // Submission, rerun and deletion serialize on the same owner-scoped comparison.
    return database.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 0))`;
        return operation(tx);
      },
      { isolationLevel: "ReadCommitted" },
    );
  }

  async function nextExecution(
    tx: Prisma.TransactionClient,
    scope: ComparisonScope,
    generation: number,
    labels: Partial<StoredRevisions>,
  ) {
    const select = { ...jobSummary, ...revisionLabels, deliveryToken: true };
    const existing = await tx.analysisJob.findFirst({
      where: { ...scope, generation: { gte: generation }, deletedAt: null },
      orderBy: { generation: "asc" },
      select,
    });
    if (existing) return existing;

    const last = await tx.analysisJob.findFirst({
      where: { ...scope, generation: { gte: generation } },
      orderBy: { generation: "desc" },
      select: { generation: true },
    });
    const { analyzerVersion, configHash, ownerId } = scope;
    const execution = analysisExecution(
      scope,
      analyzerVersion,
      configHash,
      last ? last.generation + 1 : generation,
      ownerId,
    );
    return tx.analysisJob.create({ data: { ...execution, ...labels, ownerId }, select });
  }

  return {
    checkConnection: async () => {
      // Check that the operational schema is accessible, including the execution migration.
      await database.$queryRaw`SELECT generation, delivery_token, owner_id, deleted_at, base_kind, base_label, head_kind, head_label FROM analysis_jobs LIMIT 1`;
      await database.$queryRaw`SELECT clerk_issuer, clerk_subject, revoked_at FROM users LIMIT 1`;
    },
    async provisionUser(issuer: string, subject: string) {
      const identity = { clerkIssuer: issuer, clerkSubject: subject };
      const where = { clerkIssuer_clerkSubject: identity };
      const select = { id: true, revokedAt: true };
      const existing = await database.user.findUnique({ where, select });
      if (existing) return existing;
      await database.user.createMany({ data: identity, skipDuplicates: true });
      return database.user.findUniqueOrThrow({ where, select });
    },

    async listRepositories(ownerId: string) {
      const repositories = await database.analysisJob.groupBy({
        by: ["repositoryUrl"],
        where: { ownerId, deletedAt: null },
        orderBy: [{ _max: { createdAt: "desc" } }, { repositoryUrl: "asc" }],
        take: 50,
      });
      return repositories.map(({ repositoryUrl }) => repositoryUrl);
    },

    async list(cursor?: string, ownerId: string | null = null, filters: HistoryFilters = {}) {
      const scope = { ...filters, ownerId, deletedAt: null };
      const anchor = cursor
        ? await database.analysisJob.findUnique({
            where: { id: cursor, ownerId, deletedAt: null, repositoryUrl: filters.repositoryUrl },
            select: { id: true, createdAt: true },
          })
        : undefined;
      if (anchor === null) return [];

      const jobs = await database.analysisJob.findMany({
        where: {
          ...scope,
          ...(anchor && {
            OR: [
              { createdAt: { lt: anchor.createdAt } },
              { createdAt: anchor.createdAt, id: { lt: anchor.id } },
            ],
          }),
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: analysisHistoryPageSize + 1,
        select: { ...jobSummary, ...revisionLabels },
      });
      const predecessors = jobs.map((job) => ({
        ...job,
        previousRunId: previousExecutionId(job),
      }));
      const ids = predecessors.flatMap(({ previousRunId }) =>
        previousRunId ? [previousRunId] : [],
      );
      if (!ids.length) return predecessors;
      const visible = await database.analysisJob.findMany({
        where: { id: { in: ids }, ownerId, deletedAt: null },
        select: { id: true },
      });
      const visibleIds = new Set(visible.map(({ id }) => id));
      return predecessors.map((job) => ({
        ...job,
        previousRunId:
          job.previousRunId && visibleIds.has(job.previousRunId) ? job.previousRunId : null,
      }));
    },

    submit(comparison: ComparisonSubmission, ownerId: string | null = null) {
      const scope = comparisonScope(comparison, analysisVersion, analysisConfigHash, ownerId);
      const { baseRevision, headRevision } = comparison;
      return withComparisonLock(scope, (tx) =>
        nextExecution(tx, scope, 1, {
          baseKind: baseRevision?.kind ?? null,
          baseLabel: baseRevision?.label ?? null,
          headKind: headRevision?.kind ?? null,
          headLabel: headRevision?.label ?? null,
        }),
      );
    },

    async rerun(id: string, ownerId: string | null = null) {
      const source = await database.analysisJob.findUnique({
        where: { id, ownerId, deletedAt: null },
        select: { ...jobSummary, ...revisionLabels },
      });
      if (!source) return { status: "missing" } as const;
      if (source.status !== "completed" && source.status !== "failed")
        return { status: "pending" } as const;

      const scope = comparisonScope(source, source.analyzerVersion, source.configHash, ownerId);
      return withComparisonLock(scope, async (tx) => {
        const live = await tx.analysisJob.findUnique({
          where: { id, ownerId, deletedAt: null },
          select: { id: true },
        });
        if (!live) return { status: "missing" } as const;
        const { baseKind, baseLabel, headKind, headLabel } = source;
        const job = await nextExecution(tx, scope, source.generation + 1, {
          baseKind,
          baseLabel,
          headKind,
          headLabel,
        });
        return { status: "accepted", job } as const;
      });
    },

    async delete(id: string, ownerId: string) {
      const where = { id, ownerId, deletedAt: null };
      const source = await database.analysisJob.findUnique({ where, select: jobSummary });
      if (!source) return "missing";
      const scope = comparisonScope(source, source.analyzerVersion, source.configHash, ownerId);
      return withComparisonLock(scope, async (tx) => {
        const job = await tx.analysisJob.findUnique({ where, select: { status: true } });
        if (!job) return "missing";
        if (job.status !== "completed" && job.status !== "failed") return "pending";
        const changed = await tx.analysisJob.updateMany({
          where: { ...where, status: terminal },
          data: {
            deletedAt: new Date(),
            deliverySettled: true,
            ...(job.status === "completed"
              ? { result: {} }
              : { errorCode: "ANALYSIS_UNAVAILABLE" }),
          },
        });
        return changed.count ? "deleted" : "missing";
      });
    },

    async get(id: string, ownerId: string | null = null) {
      const job = await database.analysisJob.findUnique({
        where: { id, ownerId, deletedAt: null },
        select: { ...jobSummary, ...revisionLabels, result: true },
      });
      if (!job || job.generation === 1) return job;
      const previous = await database.analysisJob.findFirst({
        where: {
          ...comparisonScope(job, job.analyzerVersion, job.configHash, ownerId),
          generation: { lt: job.generation },
          deletedAt: null,
        },
        orderBy: { generation: "desc" },
        select: { id: true },
      });
      return { ...job, previousRunId: previous?.id ?? null };
    },

    readDelivery(id: string) {
      return database.analysisJob.findUnique({
        where: { id, deletedAt: null },
        select: deliveryState,
      });
    },

    unsettled(after: string | undefined) {
      return database.analysisJob.findMany({
        where: { deliverySettled: false, deletedAt: null, id: after ? { gt: after } : undefined },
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
          where: { id, deletedAt: null, status: "processing", attemptToken: token },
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
        where: { id, deletedAt: null, status: "processing", attemptToken: token },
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
          AND: [unchanged(job), { status: terminal, deliverySettled: false }],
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
