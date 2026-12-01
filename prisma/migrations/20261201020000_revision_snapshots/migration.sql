CREATE TABLE "revision_snapshots" (
    "repository_id" TEXT NOT NULL,
    "commit_sha" CHAR(40) NOT NULL,
    "analyzer_version" TEXT NOT NULL,
    "config_hash" CHAR(64) NOT NULL,
    "graph_id" CHAR(64) NOT NULL,
    "content_hash" CHAR(64) NOT NULL,
    "metadata" TEXT NOT NULL,

    CONSTRAINT "revision_snapshots_pkey"
        PRIMARY KEY ("repository_id", "commit_sha", "analyzer_version", "config_hash"),
    CONSTRAINT "revision_snapshots_graph_id_fkey"
        FOREIGN KEY ("graph_id") REFERENCES "dependency_graph_revisions"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "revision_snapshots_metadata_size"
        CHECK (octet_length("metadata") <= 8388608),
    CONSTRAINT "revision_snapshots_content_hash"
        CHECK ("content_hash" ~ '^[0-9a-f]{64}$')
);

CREATE INDEX "revision_snapshots_graph_id_idx" ON "revision_snapshots"("graph_id");
