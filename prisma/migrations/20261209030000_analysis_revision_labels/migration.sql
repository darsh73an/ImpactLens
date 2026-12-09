CREATE TYPE "RevisionKind" AS ENUM ('branch', 'tag', 'commit');

ALTER TABLE "analysis_jobs"
    ADD COLUMN "base_label" TEXT,
    ADD COLUMN "base_kind" "RevisionKind",
    ADD COLUMN "head_label" TEXT,
    ADD COLUMN "head_kind" "RevisionKind";
