ALTER TABLE "users" ADD COLUMN "revoked_at" TIMESTAMPTZ(3);

ALTER TABLE "analysis_jobs" ADD COLUMN "deleted_at" TIMESTAMPTZ(3);

-- A terminal tombstone reserves its run ID and generation without retaining report content.
ALTER TABLE "analysis_jobs" ADD CONSTRAINT "analysis_jobs_deleted_state" CHECK (
    "deleted_at" IS NULL OR (
        "owner_id" IS NOT NULL AND "delivery_settled" AND (
            ("status" = 'completed' AND "result" = '{}'::jsonb)
            OR ("status" = 'failed' AND "error_code" = 'ANALYSIS_UNAVAILABLE')
        )
    )
);
