import { existsSync } from "node:fs";
import { env, loadEnvFile } from "node:process";
import { URL } from "node:url";

import { defineConfig } from "prisma/config";

const envFile = new URL("./.env", import.meta.url);
if (existsSync(envFile)) {
  loadEnvFile(envFile);
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: { url: env.DATABASE_URL },
});
