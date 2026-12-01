import { fileURLToPath, URL } from "node:url";

import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@impactlens\/shared\/(analysis|analysis-store|database)$/,
        replacement: fileURLToPath(new URL("./packages/shared/src/$1.ts", import.meta.url)),
      },
    ],
  },
  test: {
    environment: "node",
    include: ["{apps,packages}/**/*.{test,spec}.ts"],
    restoreMocks: true,
  },
});
