CREATE TYPE "AnalysisStatus" AS ENUM ('queued', 'processing', 'completed', 'failed');

CREATE TABLE "analysis_jobs" (
    "id" TEXT NOT NULL,
    "repository_url" TEXT NOT NULL,
    "base_sha" CHAR(40) NOT NULL,
    "head_sha" CHAR(40) NOT NULL,
    "analyzer_version" TEXT NOT NULL,
    "config_hash" CHAR(64) NOT NULL,
    "status" "AnalysisStatus" NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "attempt_token" UUID,
    "delivery_settled" BOOLEAN NOT NULL DEFAULT FALSE,
    "result" JSONB,
    "error_code" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "started_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),

    CONSTRAINT "analysis_jobs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "analysis_jobs_identity_format" CHECK (
        "id" ~ '^analysis-[0-9a-f]{64}$' AND "base_sha" ~ '^[0-9a-f]{40}$'
        AND "head_sha" ~ '^[0-9a-f]{40}$' AND "config_hash" ~ '^[0-9a-f]{64}$'
    ),
    CONSTRAINT "analysis_jobs_attempts" CHECK (
        ("attempts" = 0 AND "started_at" IS NULL) OR ("attempts" > 0 AND "started_at" IS NOT NULL)
    ),
    CONSTRAINT "analysis_jobs_state" CHECK (
        CASE "status"
            WHEN 'queued' THEN NOT "delivery_settled" AND "attempt_token" IS NULL AND "finished_at" IS NULL
                AND "result" IS NULL AND "error_code" IS NULL
            WHEN 'processing' THEN NOT "delivery_settled" AND "attempt_token" IS NOT NULL AND "finished_at" IS NULL
                AND "result" IS NULL AND "error_code" IS NULL AND "attempts" > 0
            WHEN 'completed' THEN "attempt_token" IS NULL AND "finished_at" IS NOT NULL
                AND "result" IS NOT NULL AND jsonb_typeof("result") = 'object'
                AND "error_code" IS NULL AND "attempts" > 0
            WHEN 'failed' THEN "attempt_token" IS NULL AND "finished_at" IS NOT NULL
                AND "result" IS NULL AND "error_code" IS NOT NULL
        END
    )
);

CREATE UNIQUE INDEX "analysis_jobs_identity_key"
    ON "analysis_jobs"("repository_url", "base_sha", "head_sha", "analyzer_version", "config_hash");
CREATE INDEX "analysis_jobs_status_id_idx" ON "analysis_jobs"("status", "id");
CREATE INDEX "analysis_jobs_delivery_settled_id_idx" ON "analysis_jobs"("delivery_settled", "id");
