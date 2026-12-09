-- Keep the existing endpoint invariant and accept the new unresolved reasons.
ALTER TABLE "dependency_edges"
    DROP CONSTRAINT "dependency_edges_resolution",
    ADD CONSTRAINT "dependency_edges_resolution" CHECK (
        ("status" = 'resolved' AND "target_id" IS NOT NULL AND "reason" IS NULL)
        OR ("target_id" IS NULL AND "reason" IS NOT NULL AND CASE "status"
            WHEN 'unresolved' THEN "reason" IN ('missing-module', 'missing-symbol', 'unindexed-target',
                'type-only-binding', 'incompatible-call-target', 'unsupported-syntax',
                'outside-repository', 'unsupported-resolution')
            WHEN 'external' THEN "reason" = 'external-module'
            WHEN 'dynamic' THEN "reason" = 'runtime-expression'
            WHEN 'ambiguous' THEN "reason" = 'multiple-targets'
            ELSE false
        END)
    );
