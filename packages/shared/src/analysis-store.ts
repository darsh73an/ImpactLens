import { randomUUID } from "node:crypto";

import {
  analysisAttempts,
  analysisExecution,
  analysisErrors,
  analysisConfigHash,
  analysisVersion,
  isAnalysisErrorCode,
  maxReportBytes,
  parseQueueNamespace,
  QueueNamespaceMismatch,
  redisEndpointHash,
} from "./analysis.js";
import type { AnalysisErrorCode, PinnedComparison } from "./analysis.js";
import { Prisma } from "./generated/prisma/client.js";
import type { PrismaClient } from "./generated/prisma/client.js";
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

export const defaultAdmission = { perUser: 3, global: 30, perMinute: 12, globalCreations: 60 };

export class AdmissionLimit extends Error {
  constructor(
    readonly code:
      | "USER_ANALYSIS_CAPACITY"
      | "GLOBAL_ANALYSIS_CAPACITY"
      | "ANALYSIS_RATE_LIMITED"
      | "GLOBAL_ANALYSIS_RATE_LIMITED",
    readonly retryAfter: number,
  ) {
    super(code);
  }
}

export function createAnalysisStore(
  database: PrismaClient,
  options: {
    admission?: typeof defaultAdmission;
    queue?: { namespace: string; redisUrl: string };
  } = {},
) {
  const { admission, queue } = options;
  const configuredNamespace = queue && parseQueueNamespace(queue.namespace);
  const configuredEndpoint = queue && redisEndpointHash(queue.redisUrl);
  let binding: Promise<string> | undefined;
  async function queuePrefix() {
    if (!configuredNamespace || !configuredEndpoint)
      throw new Error("Missing analysis queue configuration.");
    binding ??= (async () => {
      await database.queueInstallation.createMany({
        data: {
          namespace: configuredNamespace,
          instanceId: randomUUID(),
          redisEndpointHash: configuredEndpoint,
        },
        skipDuplicates: true,
      });
      // An operator can clear only the endpoint binding during an offline Redis move.
      await database.queueInstallation.updateMany({
        where: { id: 1, namespace: configuredNamespace, redisEndpointHash: null },
        data: { redisEndpointHash: configuredEndpoint },
      });
      const installation = await database.queueInstallation.findUniqueOrThrow({ where: { id: 1 } });
      if (
        installation.namespace !== configuredNamespace ||
        installation.redisEndpointHash !== configuredEndpoint
      ) {
        throw new QueueNamespaceMismatch(
          "ANALYSIS_QUEUE_NAMESPACE or REDIS_URL differs from the PostgreSQL installation binding.",
        );
      }
      return `impactlens-${configuredNamespace}-${installation.instanceId}`;
    })().catch((error: unknown) => {
      binding = undefined;
      throw error;
    });
    return binding;
  }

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
        await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(3715, 0)`;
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

    if (admission) {
      // Serialize capacity checks and new inserts across processes in this database.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(3707, 0)`;
      const ownerCount = await tx.analysisJob.count({
        where: { ownerId: scope.ownerId, status: nonterminal },
      });
      if (ownerCount >= admission.perUser) throw new AdmissionLimit("USER_ANALYSIS_CAPACITY", 5);
      const globalCount = await tx.analysisJob.count({ where: { status: nonterminal } });
      if (globalCount >= admission.global) throw new AdmissionLimit("GLOBAL_ANALYSIS_CAPACITY", 5);
      const [recent] = await tx.$queryRaw<{ count: number; retry: number }[]>`
        SELECT count(*)::int AS count, GREATEST(1, CEIL(EXTRACT(EPOCH FROM
          (min(created_at) + interval '60 seconds' - statement_timestamp()))))::int AS retry
        FROM analysis_jobs WHERE created_at > statement_timestamp() - interval '60 seconds'
      `;
      if (recent.count >= admission.globalCreations) {
        throw new AdmissionLimit("GLOBAL_ANALYSIS_RATE_LIMITED", recent.retry);
      }
    }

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

  async function withPredecessors<T extends JobSummary>(jobs: T[], ownerId: string | null) {
    const ids = jobs.filter(({ generation }) => generation > 1).map(({ id }) => id);
    const owner =
      ownerId === null
        ? Prisma.sql`previous.owner_id IS NULL`
        : Prisma.sql`previous.owner_id = ${ownerId}::uuid`;
    // Resolve one indexed predecessor per candidate, independent of the history filters and cursor.
    const predecessors = ids.length
      ? await database.$queryRaw<{ id: string; previousRunId: string }[]>`
          SELECT run.id, predecessor.id AS "previousRunId"
          FROM analysis_jobs AS run
          CROSS JOIN LATERAL (
            SELECT previous.id
            FROM analysis_jobs AS previous
            WHERE ${owner}
              AND previous.repository_url = run.repository_url
              AND previous.base_sha = run.base_sha
              AND previous.head_sha = run.head_sha
              AND previous.analyzer_version = run.analyzer_version
              AND previous.config_hash = run.config_hash
              AND previous.generation < run.generation
              AND previous.deleted_at IS NULL
            ORDER BY previous.generation DESC
            LIMIT 1
          ) AS predecessor
          WHERE run.id = ANY(${ids}::text[])
        `
      : [];
    const byId = new Map(predecessors.map(({ id, previousRunId }) => [id, previousRunId]));
    return jobs.map((job) => ({ ...job, previousRunId: byId.get(job.id) ?? null }));
  }

  async function getJob(id: string, ownerId: string | null, full: boolean) {
    const job = await database.analysisJob.findUnique({
      where: { id, ownerId, deletedAt: null },
      select: { ...jobSummary, ...revisionLabels, ...(full && { result: true }) },
    });
    if (!job) return null;
    const [resolved] = await withPredecessors([job], ownerId);
    return resolved;
  }

  return {
    queuePrefix,
    async limitAnalysisWrite(ownerId: string) {
      if (configuredNamespace) await queuePrefix();
      if (!admission) return;
      // The user's row makes this one anchored window across all API processes.
      const spent = await database.$executeRaw`
        UPDATE users
        SET analysis_window_count = CASE
              WHEN analysis_window_at > statement_timestamp() - interval '60 seconds'
              THEN analysis_window_count + 1 ELSE 1 END,
            analysis_window_at = CASE
              WHEN analysis_window_at > statement_timestamp() - interval '60 seconds'
              THEN analysis_window_at ELSE statement_timestamp() END
        WHERE id = ${ownerId}::uuid AND (analysis_window_at IS NULL
          OR analysis_window_at <= statement_timestamp() - interval '60 seconds'
          OR analysis_window_count < ${admission.perMinute})
      `;
      if (spent) return;
      const windows = await database.$queryRaw<{ remaining: number }[]>`
        SELECT GREATEST(1, CEIL(EXTRACT(EPOCH FROM
          (analysis_window_at + interval '60 seconds' - statement_timestamp()))))::int AS remaining
        FROM users WHERE id = ${ownerId}::uuid
      `;
      throw new AdmissionLimit("ANALYSIS_RATE_LIMITED", windows.at(0)?.remaining ?? 1);
    },
    checkConnection: async () => {
      // Check that the operational schema is accessible, including the execution migration.
      await database.$queryRaw`SELECT generation, delivery_token, owner_id, deleted_at, base_kind, base_label, head_kind, head_label FROM analysis_jobs LIMIT 1`;
      await database.$queryRaw`SELECT clerk_issuer, clerk_subject, revoked_at, analysis_window_at FROM users LIMIT 1`;
      if (configuredNamespace) await queuePrefix();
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
      return withPredecessors(jobs, ownerId);
    },

    async submit(comparison: ComparisonSubmission, ownerId: string | null = null) {
      if (configuredNamespace) await queuePrefix();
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
      if (configuredNamespace) await queuePrefix();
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

    get(id: string, ownerId: string | null = null) {
      return getJob(id, ownerId, true);
    },

    getStatus(id: string, ownerId: string) {
      return getJob(id, ownerId, false);
    },

    async getReport(id: string, ownerId: string) {
      const job = await getJob(id, ownerId, false);
      if (!job) return null;
      if (job.status !== "completed") return { ...job, result: null };
      // Bound the transfer in PostgreSQL and recheck visibility in the same query.
      const reports = await database.$queryRaw<{ result: Prisma.JsonValue; oversized: boolean }[]>`
        SELECT CASE WHEN bytes <= ${maxReportBytes} THEN result END AS result,
          bytes > ${maxReportBytes} AS oversized
        FROM (
          SELECT result, octet_length(CASE WHEN jsonb_typeof(result -> 'reportJson') = 'string'
            THEN result ->> 'reportJson' ELSE result::text END) AS bytes
          FROM analysis_jobs WHERE id = ${id} AND owner_id = ${ownerId}::uuid AND deleted_at IS NULL
        ) AS report
      `;
      const report = reports.at(0);
      if (!report) return null;
      if (report.oversized) return "oversized" as const;
      return { ...job, result: report.result };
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
          await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(3715, 0)`;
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
