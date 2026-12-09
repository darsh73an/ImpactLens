import type { createDatabase } from "@impactlens/shared/database";

type RetentionOptions = {
  reportDays: number;
  orphanDays: number;
  batchSize: number;
  apply: boolean;
};

export async function runRetention(
  database: ReturnType<typeof createDatabase>,
  options: RetentionOptions,
) {
  const { reportDays, orphanDays, batchSize, apply } = options;
  return database.$transaction(
    async (tx) => {
      // Admission, rerun and evidence publication take a shared lock.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(3715, 0)`;
      const jobs = reportDays
        ? await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM analysis_jobs
      WHERE owner_id IS NOT NULL AND deleted_at IS NULL
        AND status IN ('completed', 'failed')
        AND finished_at < transaction_timestamp() - ${reportDays}::int * interval '1 day'
      ORDER BY finished_at, id LIMIT ${batchSize}
      FOR UPDATE
    `
        : [];
      const snapshots = orphanDays
        ? await tx.$queryRaw<
            {
              repositoryId: string;
              commitSha: string;
              analyzerVersion: string;
              configHash: string;
            }[]
          >`
      SELECT repository_id AS "repositoryId", commit_sha AS "commitSha",
        analyzer_version AS "analyzerVersion", config_hash AS "configHash"
      FROM revision_snapshots AS snapshot
      WHERE created_at < transaction_timestamp() - ${orphanDays}::int * interval '1 day'
        AND NOT EXISTS (
          SELECT FROM analysis_jobs AS job WHERE job.deleted_at IS NULL
            AND job.repository_url = snapshot.repository_id AND job.config_hash = snapshot.config_hash
            AND (job.base_sha = snapshot.commit_sha OR job.head_sha = snapshot.commit_sha)
        )
      ORDER BY created_at, repository_id, commit_sha, analyzer_version, config_hash LIMIT ${batchSize}
    `
        : [];
      const graphs = orphanDays
        ? await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM dependency_graph_revisions AS graph
      WHERE created_at < transaction_timestamp() - ${orphanDays}::int * interval '1 day'
        AND NOT EXISTS (SELECT FROM revision_snapshots WHERE graph_id = graph.id)
        AND NOT EXISTS (
          SELECT FROM analysis_jobs AS job WHERE job.deleted_at IS NULL
            AND job.repository_url = graph.repository_id AND job.config_hash = graph.config_hash
            AND (job.base_sha = graph.commit_sha OR job.head_sha = graph.commit_sha)
        )
      ORDER BY created_at, id LIMIT ${batchSize}
    `
        : [];
      if (apply && jobs.length) {
        const ids = jobs.map(({ id }) => id);
        const deletion = { deletedAt: new Date(), deliverySettled: true };
        await tx.analysisJob.updateMany({
          where: { id: { in: ids }, status: "completed", deletedAt: null },
          data: { ...deletion, result: {} },
        });
        await tx.analysisJob.updateMany({
          where: { id: { in: ids }, status: "failed", deletedAt: null },
          data: { ...deletion, errorCode: "ANALYSIS_UNAVAILABLE" },
        });
      }

      if (apply && snapshots.length) {
        await tx.revisionSnapshot.deleteMany({ where: { OR: snapshots } });
      }

      if (apply && graphs.length) {
        await tx.dependencyGraphRevision.deleteMany({
          where: { id: { in: graphs.map(({ id }) => id) } },
        });
      }
      return {
        dryRun: !apply,
        executions: jobs.length,
        snapshots: snapshots.length,
        graphs: graphs.length,
      };
    },
    { timeout: 30_000, isolationLevel: "ReadCommitted" },
  );
}
