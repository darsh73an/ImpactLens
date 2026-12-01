import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig([
  globalIgnores([
    "**/dist/",
    "**/.next/",
    "**/out/",
    "**/coverage/",
    "**/next-env.d.ts",
    "packages/shared/src/generated/prisma/",
  ]),
  js.configs.recommended,
  {
    files: ["{apps,packages}/**/*.{ts,tsx,mts,cts}"],
    extends: [tseslint.configs.strictTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
]);
