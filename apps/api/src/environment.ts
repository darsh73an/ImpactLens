import { z } from "zod";

import { defaultAdmission } from "@impactlens/shared/analysis-store";
import { parseQueueNamespace, redisEndpointHash } from "@impactlens/shared/analysis";

function positiveInteger(fallback: number, max: number) {
  return z
    .string()
    .regex(/^\d+$/)
    .default(String(fallback))
    .transform(Number)
    .pipe(z.number().int().min(1).max(max));
}

const environmentSchema = z.object({
  PORT: z
    .string()
    .regex(/^\d+$/)
    .default("3001")
    .transform(Number)
    .pipe(z.number().int().min(0).max(65_535)),
  CLERK_PUBLISHABLE_KEY: z
    .string()
    .regex(/^pk_(test|live)_[A-Za-z0-9+/]+={0,2}$/)
    .refine((key) =>
      /^[a-z0-9]+(?:[.-][a-z0-9]+)+\$$/i.test(Buffer.from(key.slice(8), "base64").toString("utf8")),
    ),
  CLERK_SECRET_KEY: z.string().regex(/^sk_(test|live)_[A-Za-z0-9_-]+$/),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/, hostname: /./ }),
  REDIS_URL: z.url({ protocol: /^rediss?$/, hostname: /./ }).refine((value) => {
    try {
      redisEndpointHash(value);
      return true;
    } catch {
      return false;
    }
  }),
  ANALYSIS_QUEUE_NAMESPACE: z.string().refine((value) => {
    try {
      parseQueueNamespace(value);
      return true;
    } catch {
      return false;
    }
  }),
  ANALYSIS_USER_OUTSTANDING: positiveInteger(defaultAdmission.perUser, 100),
  ANALYSIS_GLOBAL_OUTSTANDING: positiveInteger(defaultAdmission.global, 10_000),
  ANALYSIS_GLOBAL_CREATIONS_PER_MINUTE: positiveInteger(defaultAdmission.globalCreations, 10_000),
  ANALYSIS_USER_WRITES_PER_MINUTE: positiveInteger(defaultAdmission.perMinute, 60),
  GITHUB_METADATA_TOKEN: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,255}$/)
    .optional(),
});

export function parseApiEnvironment(env: NodeJS.ProcessEnv) {
  const result = environmentSchema.safeParse(env);
  if (!result.success) {
    const fields = [...new Set(result.error.issues.map((issue) => issue.path.join(".")))];
    throw new Error(`Set valid API configuration for: ${fields.join(", ")}`);
  }
  const { CLERK_PUBLISHABLE_KEY, CLERK_SECRET_KEY } = result.data;
  if (CLERK_PUBLISHABLE_KEY.slice(3, 7) !== CLERK_SECRET_KEY.slice(3, 7)) {
    throw new Error("Use Clerk keys from the same instance type.");
  }
  return result.data;
}
