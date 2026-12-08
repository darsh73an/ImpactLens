BEGIN;

ALTER TABLE "analysis_jobs"
    ADD COLUMN "generation" INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN "delivery_token" UUID,
    ADD CONSTRAINT "analysis_jobs_generation_positive" CHECK ("generation" > 0);

CREATE UNIQUE INDEX "analysis_jobs_execution_key"
    ON "analysis_jobs"("repository_url", "base_sha", "head_sha", "analyzer_version", "config_hash", "generation");
DROP INDEX "analysis_jobs_identity_key";

COMMIT;
