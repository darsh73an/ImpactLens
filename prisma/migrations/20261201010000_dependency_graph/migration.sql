BEGIN;

-- CreateTable
CREATE TABLE "dependency_graph_revisions" (
    "id" CHAR(64) NOT NULL,
    "repository_id" TEXT NOT NULL,
    "commit_sha" CHAR(40) NOT NULL,
    "symbol_analyzer_version" VARCHAR(128) NOT NULL,
    "dependency_analyzer_version" VARCHAR(128) NOT NULL,
    "config_hash" CHAR(64) NOT NULL,
    "content_hash" CHAR(64) NOT NULL,

    CONSTRAINT "dependency_graph_revisions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "dependency_graph_revisions_scope_format" CHECK (
        "id" ~ '^[0-9a-f]{64}$' AND octet_length("repository_id") BETWEEN 1 AND 1024
        AND "commit_sha" ~ '^[0-9a-f]{40}$' AND "config_hash" ~ '^[0-9a-f]{64}$'
        AND "content_hash" ~ '^[0-9a-f]{64}$'
        AND "symbol_analyzer_version" ~ '^[a-zA-Z0-9_.-]+$'
        AND "dependency_analyzer_version" ~ '^[a-zA-Z0-9_.-]+$'
    )
);

-- CreateTable
CREATE TABLE "source_symbols" (
    "graph_id" CHAR(64) NOT NULL,
    "id" CHAR(64) NOT NULL,
    "key" CHAR(64) NOT NULL,
    "kind" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "skipped" BOOLEAN NOT NULL DEFAULT false,
    "symbol_data" TEXT,

    CONSTRAINT "source_symbols_pkey" PRIMARY KEY ("graph_id","id"),
    CONSTRAINT "source_symbols_identity_format" CHECK (
        "id" ~ '^[0-9a-f]{64}$' AND "key" ~ '^[0-9a-f]{64}$'
        AND octet_length("path") BETWEEN 1 AND 1024 AND octet_length("language") BETWEEN 1 AND 1024
        AND "path" !~ '(^/|/$|//|(^|/)(\.{1,2}|\.git|node_modules)(/|$)|[:[:cntrl:]])'
        AND strpos("path", chr(92)) = 0
    ),
    CONSTRAINT "source_symbols_kind" CHECK (
        ("kind" = 'module' AND "symbol_data" IS NULL)
        OR ("kind" = 'symbol' AND NOT "skipped" AND "symbol_data" IS NOT NULL
            AND octet_length("symbol_data") <= 33554432 AND "symbol_data" IS JSON OBJECT)
    )
);

-- CreateTable
CREATE TABLE "dependency_edges" (
    "graph_id" CHAR(64) NOT NULL,
    "id" CHAR(64) NOT NULL,
    "source_id" CHAR(64) NOT NULL,
    "target_id" CHAR(64),
    "kind" TEXT NOT NULL,
    "usage" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "evidence_kind" TEXT NOT NULL,
    "start_offset" INTEGER NOT NULL,
    "start_line" INTEGER NOT NULL,
    "start_column" INTEGER NOT NULL,
    "end_offset" INTEGER NOT NULL,
    "end_line" INTEGER NOT NULL,
    "end_column" INTEGER NOT NULL,

    CONSTRAINT "dependency_edges_pkey" PRIMARY KEY ("graph_id","id"),
    CONSTRAINT "dependency_edges_type" CHECK (
        "id" ~ '^[0-9a-f]{64}$'
        AND "kind" IN ('IMPORTS', 'CALLS', 'REFERENCES', 'EXTENDS', 'IMPLEMENTS')
        AND "usage" IN ('runtime', 'type-only')
        AND "evidence_kind" IN ('import', 're-export', 'export', 'import-type', 'dynamic-import',
            'commonjs', 'reference', 'call', 'construct', 'jsx', 'heritage')
    ),
    CONSTRAINT "dependency_edges_resolution" CHECK (
        ("status" = 'resolved' AND "target_id" IS NOT NULL AND "reason" IS NULL)
        OR ("target_id" IS NULL AND "reason" IS NOT NULL AND CASE "status"
            WHEN 'unresolved' THEN "reason" IN ('missing-module', 'missing-symbol', 'unindexed-target',
                'type-only-binding', 'incompatible-call-target', 'unsupported-syntax')
            WHEN 'external' THEN "reason" = 'external-module'
            WHEN 'dynamic' THEN "reason" = 'runtime-expression'
            WHEN 'ambiguous' THEN "reason" = 'multiple-targets'
            ELSE false
        END)
    ),
    CONSTRAINT "dependency_edges_source_range" CHECK (
        "start_offset" >= 0 AND "end_offset" >= "start_offset" AND "start_line" >= 1
        AND "start_column" >= 1 AND "end_column" >= 1
        AND ("end_line", "end_column") >= ("start_line", "start_column")
    )
);

-- CreateIndex
CREATE UNIQUE INDEX "dependency_graph_revisions_scope_key" ON "dependency_graph_revisions"("repository_id", "commit_sha", "symbol_analyzer_version", "dependency_analyzer_version", "config_hash");

-- CreateIndex
CREATE INDEX "source_symbols_graph_id_path_idx" ON "source_symbols"("graph_id", "path");

-- CreateIndex
CREATE UNIQUE INDEX "source_symbols_graph_id_key_key" ON "source_symbols"("graph_id", "key");

CREATE UNIQUE INDEX "source_symbols_module_path_key" ON "source_symbols"("graph_id", "path")
    WHERE "kind" = 'module';

-- CreateIndex
CREATE INDEX "dependency_edges_graph_id_target_id_idx" ON "dependency_edges"("graph_id", "target_id");

-- CreateIndex
CREATE UNIQUE INDEX "dependency_edges_observation_key"
    ON "dependency_edges"("graph_id", "source_id", "target_id", "kind", "usage", "status", "reason", "evidence_kind", "start_offset", "end_offset")
    NULLS NOT DISTINCT;

-- AddForeignKey
ALTER TABLE "source_symbols" ADD CONSTRAINT "source_symbols_graph_id_fkey" FOREIGN KEY ("graph_id") REFERENCES "dependency_graph_revisions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dependency_edges" ADD CONSTRAINT "dependency_edges_graph_id_fkey" FOREIGN KEY ("graph_id") REFERENCES "dependency_graph_revisions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dependency_edges" ADD CONSTRAINT "dependency_edges_graph_id_source_id_fkey" FOREIGN KEY ("graph_id", "source_id") REFERENCES "source_symbols"("graph_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dependency_edges" ADD CONSTRAINT "dependency_edges_graph_id_target_id_fkey" FOREIGN KEY ("graph_id", "target_id") REFERENCES "source_symbols"("graph_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
