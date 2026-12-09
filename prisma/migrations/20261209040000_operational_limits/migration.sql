ALTER TABLE "users" ADD COLUMN "analysis_window_at" TIMESTAMPTZ(3),
                    ADD COLUMN "analysis_window_count" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "queue_installation" (
    "id" INTEGER NOT NULL DEFAULT 1 CHECK ("id" = 1),
    "namespace" TEXT NOT NULL,
    "instance_id" UUID NOT NULL,
    "redis_endpoint_hash" CHAR(64),
    CONSTRAINT "queue_installation_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "dependency_graph_revisions" ADD COLUMN "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "revision_snapshots" ADD COLUMN "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE INDEX "analysis_jobs_created_at_idx" ON "analysis_jobs"("created_at");
CREATE INDEX "analysis_jobs_owner_id_status_idx" ON "analysis_jobs"("owner_id", "status");
CREATE INDEX "analysis_jobs_deleted_at_finished_at_id_idx" ON "analysis_jobs"("deleted_at", "finished_at", "id");
CREATE INDEX "analysis_jobs_base_evidence_idx" ON "analysis_jobs"("repository_url", "base_sha", "config_hash", "deleted_at");
CREATE INDEX "analysis_jobs_head_evidence_idx" ON "analysis_jobs"("repository_url", "head_sha", "config_hash", "deleted_at");
CREATE INDEX "dependency_graph_revisions_created_at_id_idx" ON "dependency_graph_revisions"("created_at", "id");
CREATE INDEX "revision_snapshots_created_at_idx" ON "revision_snapshots"("created_at");
