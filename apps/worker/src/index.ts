import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";

import { parseRedisUrl } from "./environment.js";
import { verifyQueueConnection } from "./queue.js";

async function start() {
  const envFile = new URL("../../../.env", import.meta.url);
  if (existsSync(envFile)) {
    loadEnvFile(envFile);
  }

  const redisUrl = parseRedisUrl(process.env.REDIS_URL);
  if (redisUrl) {
    await verifyQueueConnection(redisUrl);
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
