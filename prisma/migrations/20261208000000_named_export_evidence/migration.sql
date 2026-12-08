ALTER TABLE "dependency_edges"
    DROP CONSTRAINT "dependency_edges_type",
    ADD CONSTRAINT "dependency_edges_type" CHECK (
        "id" ~ '^[0-9a-f]{64}$'
        AND "kind" IN ('IMPORTS', 'CALLS', 'REFERENCES', 'EXTENDS', 'IMPLEMENTS')
        AND "usage" IN ('runtime', 'type-only')
        AND "evidence_kind" IN ('import', 're-export', 'export-binding', 'export', 'import-type',
            'dynamic-import', 'commonjs', 'reference', 'call', 'construct', 'jsx', 'heritage')
    );
