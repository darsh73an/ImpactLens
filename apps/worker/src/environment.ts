import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

import { z } from "zod";

import { maxCoordinatedCompilerRequests } from "@impactlens/code-analyzer";
import { parseQueueNamespace, redisEndpointHash } from "@impactlens/shared/analysis";

export class WorkerStartupError extends Error {}

const redisUrlSchema = z.url({ protocol: /^rediss?$/, hostname: /./ }).refine((value) => {
  try {
    redisEndpointHash(value);
    return true;
  } catch {
    return false;
  }
});

export function parseRedisUrl(value: string | undefined) {
  const result = redisUrlSchema.safeParse(value);
  if (!result.success) {
    throw new WorkerStartupError("Set a valid REDIS_URL for the worker.");
  }
  return result.data;
}

const databaseUrlSchema = z.url({ protocol: /^postgres(ql)?$/, hostname: /./ });

export function parseWorkerDatabaseUrl(value: string | undefined) {
  const result = databaseUrlSchema.safeParse(value);
  if (!result.success) {
    throw new WorkerStartupError("Set a valid DATABASE_URL for the worker.");
  }
  return result.data;
}

const portSchema = z
  .string()
  .regex(/^\d+$/)
  .default("3003")
  .transform(Number)
  .pipe(z.number().int().min(0).max(65_535));

export function parseWorkerHealthPort(value: string | undefined) {
  const result = portSchema.safeParse(value);
  if (!result.success)
    throw new WorkerStartupError("Set a valid WORKER_HEALTH_PORT for the worker.");
  return result.data;
}

function integer(env: NodeJS.ProcessEnv, key: string, fallback: number, min: number, max: number) {
  const value = env[key] ?? String(fallback);
  const parsed = Number(value);
  if (!/^\d+$/.test(value) || !Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new WorkerStartupError(`Set a valid ${key} (${String(min)}–${String(max)}).`);
  }
  return parsed;
}

export function parseWorkerResources(env: NodeJS.ProcessEnv) {
  let namespace;
  try {
    namespace = parseQueueNamespace(env.ANALYSIS_QUEUE_NAMESPACE);
  } catch (error) {
    throw new WorkerStartupError(
      error instanceof Error ? error.message : "Invalid queue namespace",
    );
  }
  const root =
    env.WORKER_GIT_SCRATCH_DIR ??
    join(tmpdir(), `impactlens-worker-${String(process.getuid?.() ?? "unknown")}`);
  if (!isAbsolute(root) || resolve(root) === "/") {
    throw new WorkerStartupError("Set an absolute WORKER_GIT_SCRATCH_DIR in a private directory.");
  }
  return {
    namespace,
    concurrency: integer(env, "WORKER_CONCURRENCY", 1, 1, maxCoordinatedCompilerRequests),
    scratchRoot: resolve(root),
    gitCpu: integer(env, "WORKER_GIT_CPU_SECONDS", 10, 1, 10),
    gitAddressBytes: integer(env, "WORKER_GIT_ADDRESS_MIB", 384, 64, 384) * 1024 * 1024,
    scratchBytes: integer(env, "WORKER_GIT_SCRATCH_MIB", 96, 1, 256) * 1024 * 1024,
  };
}

export function parseRetention(env: NodeJS.ProcessEnv) {
  return {
    reportDays: integer(env, "ANALYSIS_REPORT_RETENTION_DAYS", 0, 0, 36_500),
    orphanDays: integer(env, "ANALYSIS_ORPHAN_RETENTION_DAYS", 0, 0, 36_500),
    batchSize: integer(env, "ANALYSIS_RETENTION_BATCH_SIZE", 100, 1, 500),
  };
}
