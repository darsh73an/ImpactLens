import { z } from "zod";

export class WorkerStartupError extends Error {}

const redisUrlSchema = z.url({ protocol: /^rediss?$/, hostname: /./ });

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
