BEGIN;

ALTER TABLE "users"
    ALTER COLUMN "email" DROP NOT NULL,
    ADD COLUMN "clerk_issuer" TEXT,
    ADD COLUMN "clerk_subject" TEXT;

CREATE UNIQUE INDEX "users_clerk_issuer_clerk_subject_key"
    ON "users"("clerk_issuer", "clerk_subject");

ALTER TABLE "analysis_jobs" ADD COLUMN "owner_id" UUID;
ALTER TABLE "analysis_jobs" ADD CONSTRAINT "analysis_jobs_owner_id_fkey"
    FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "analysis_jobs_owner_execution_key"
    ON "analysis_jobs"("owner_id", "repository_url", "base_sha", "head_sha", "analyzer_version", "config_hash", "generation");
CREATE INDEX "analysis_jobs_owner_id_created_at_id_idx" ON "analysis_jobs"("owner_id", "created_at", "id");

-- Keep the existing uniqueness rule for historical and internal unowned executions.
DROP INDEX "analysis_jobs_execution_key";
CREATE UNIQUE INDEX "analysis_jobs_execution_key"
    ON "analysis_jobs"("repository_url", "base_sha", "head_sha", "analyzer_version", "config_hash", "generation")
    WHERE "owner_id" IS NULL;

COMMIT;
