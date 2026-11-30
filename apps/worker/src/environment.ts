import { z } from "zod";

const redisUrlSchema = z.url({ protocol: /^rediss?$/, hostname: /./ }).optional();

export function parseRedisUrl(value: string | undefined) {
  const result = redisUrlSchema.safeParse(value);
  if (!result.success) {
    throw new Error("Invalid worker configuration: REDIS_URL");
  }
  return result.data;
}
