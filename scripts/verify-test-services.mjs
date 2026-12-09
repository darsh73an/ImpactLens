import { env } from "node:process";

import { createDatabase } from "@impactlens/shared/database";

import { verifyDatabase, verifyRedis } from "./verification-services.mjs";

export default async function setup() {
  for (const name of [
    "IMPACTLENS_TEST_DATABASE_URL",
    "IMPACTLENS_TEST_SECOND_DATABASE_URL",
    "IMPACTLENS_TEST_BACKUP_DATABASE_URL",
  ]) {
    if (env[name] !== undefined) await verifyDatabase(createDatabase, name, env[name]);
  }
  const redis = "IMPACTLENS_TEST_REDIS_URL";
  if (env[redis] !== undefined) await verifyRedis(redis, env[redis]);
}
