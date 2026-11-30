import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";

import { z } from "zod";

import { verifyQueueConnection } from "./queue.js";

const redisUrlSchema = z.url({ protocol: /^rediss?$/, hostname: /./ }).optional();

async function start() {
  const envFile = new URL("../../../.env", import.meta.url);
  if (existsSync(envFile)) {
    loadEnvFile(envFile);
  }

  const result = redisUrlSchema.safeParse(process.env.REDIS_URL);
  if (!result.success) {
    throw new Error("Invalid worker configuration: REDIS_URL");
  }

  if (result.data) {
    await verifyQueueConnection(result.data);
    console.log(JSON.stringify({ level: "info", service: "worker", event: "redis_connected" }));
  }

  console.log(JSON.stringify({ level: "info", service: "worker", event: "started" }));
}

void start().catch((error: unknown) => {
  console.error(
    JSON.stringify({
      level: "error",
      service: "worker",
      event: "startup_failed",
      message: error instanceof Error ? error.message : "Unknown error",
    }),
  );
  process.exitCode = 1;
});
