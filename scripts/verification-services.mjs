import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { env } from "node:process";
import { URL } from "node:url";
import { parseEnv } from "node:util";

import { Redis } from "ioredis";

const marker = "impactlens-disposable-verification";
const rootEnv = new URL("../.env", import.meta.url);

function developmentConfig() {
  try {
    return parseEnv(readFileSync(rootEnv, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return {};
  }
}

function localUrl(name, value, protocols) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`Set ${name} to a dedicated loopback service with an explicit port.`);
  }
  assert(
    protocols.includes(url.protocol) &&
      url.hostname === "127.0.0.1" &&
      url.port &&
      !url.search &&
      !url.hash,
    `Use a dedicated loopback service with an explicit port for ${name}.`,
  );
  return url;
}

export async function verifyDatabase(createDatabase, name, value) {
  const url = localUrl(name, value, ["postgres:", "postgresql:"]);
  const prefix = name === "IMPACTLENS_BENCH_DATABASE_URL" ? "impactlens_bench" : "impactlens_test";
  assert(
    new RegExp(`^/${prefix}(_[a-z0-9]+)*$`).test(url.pathname),
    `Use an ${prefix} database name for ${name}.`,
  );
  const config = developmentConfig();
  for (const development of [env.DATABASE_URL, config.DATABASE_URL]) {
    if (!development) continue;
    const candidate = new URL(development);
    assert(
      candidate.pathname !== url.pathname || (candidate.port || "5432") !== url.port,
      `${name} matches a configured development database.`,
    );
  }
  const database = createDatabase(value);
  try {
    const [row] = await database.$queryRaw`
      SELECT shobj_description(oid, 'pg_database') AS marker
      FROM pg_database WHERE datname = current_database()
    `;
    assert.equal(row?.marker === marker, true, `Mark the disposable database for ${name}.`);
  } finally {
    await database.$disconnect();
  }
}

export async function verifyRedis(name, value) {
  const url = localUrl(name, value, ["redis:"]);
  const config = developmentConfig();
  for (const development of [env.REDIS_URL, config.REDIS_URL]) {
    if (!development) continue;
    assert(
      (new URL(development).port || "6379") !== url.port,
      `${name} matches a configured development Redis port.`,
    );
  }
  const redis = new Redis(value, {
    lazyConnect: true,
    connectTimeout: 2000,
    commandTimeout: 2000,
    retryStrategy: () => null,
  });
  try {
    assert.equal(
      (await redis.get(marker)) === marker,
      true,
      `Mark the disposable Redis service for ${name}.`,
    );
  } finally {
    redis.disconnect();
  }
}

export async function verifyBenchmarkServices(createDatabase) {
  await verifyDatabase(
    createDatabase,
    "IMPACTLENS_BENCH_DATABASE_URL",
    env.IMPACTLENS_BENCH_DATABASE_URL,
  );
  await verifyRedis("IMPACTLENS_BENCH_REDIS_URL", env.IMPACTLENS_BENCH_REDIS_URL);
}
