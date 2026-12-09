import { fileURLToPath, URL } from "node:url";

import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@impactlens\/shared\/(analysis|analysis-store|database|local-http|readiness)$/,
        replacement: fileURLToPath(new URL("./packages/shared/src/$1.ts", import.meta.url)),
      },
      {
        find: "@impactlens/code-analyzer",
        replacement: fileURLToPath(
          new URL("./packages/code-analyzer/src/index.ts", import.meta.url),
        ),
      },
      {
        find: "@impactlens/graph-engine",
        replacement: fileURLToPath(
          new URL("./packages/graph-engine/src/index.ts", import.meta.url),
        ),
      },
    ],
  },
  test: {
    environment: "node",
    restoreMocks: true,
    projects: [
      {
        extends: true,
        test: {
          name: "workspace",
          globalSetup: ["scripts/verify-test-services.mjs"],
          include: ["{apps,packages}/**/*.{test,spec}.ts"],
          exclude: [
            ...configDefaults.exclude,
            "packages/code-analyzer/**",
            "packages/graph-engine/test/analyzer-graph.test.ts",
            "apps/worker/test/comparison-route-impact.test.ts",
            "apps/worker/test/impact-report.test.ts",
            "apps/worker/test/test-recommendations.test.ts",
            "apps/worker/test/analysis-jobs.integration.test.ts",
          ],
        },
      },
      {
        extends: true,
        test: {
          name: "code-analyzer",
          include: [
            "packages/code-analyzer/**/*.{test,spec}.ts",
            "packages/graph-engine/test/analyzer-graph.test.ts",
            "apps/worker/test/comparison-route-impact.test.ts",
            "apps/worker/test/impact-report.test.ts",
            "apps/worker/test/test-recommendations.test.ts",
            "apps/worker/test/analysis-jobs.integration.test.ts",
          ],
          globalSetup: [
            "scripts/verify-test-services.mjs",
            "packages/code-analyzer/test/build-analyzer.mjs",
          ],
          // Near-limit fixtures share the production compiler's fixed wall deadline.
          fileParallelism: false,
          sequence: { groupOrder: 1 },
        },
      },
    ],
  },
});
