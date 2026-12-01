import { z } from "zod";

const redisUrlSchema = z.url({ protocol: /^rediss?$/, hostname: /./ }).optional();

export function parseRedisUrl(value: string | undefined) {
  const result = redisUrlSchema.safeParse(value);
  if (!result.success) {
    throw new Error("Invalid worker configuration: REDIS_URL");
  }
  return result.data;
}

const databaseUrlSchema = z.url({ protocol: /^postgres(ql)?$/, hostname: /./ }).optional();

export function parseWorkerDatabaseUrl(value: string | undefined) {
  const result = databaseUrlSchema.safeParse(value);
  if (!result.success) {
    throw new Error("Invalid worker configuration: DATABASE_URL");
  }
  return result.data;
}
