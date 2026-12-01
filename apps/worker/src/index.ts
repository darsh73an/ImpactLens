import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";

import { createAnalysisStore } from "@impactlens/shared/analysis-store";
import { createDatabase } from "@impactlens/shared/database";

import { startAnalysisWorker } from "./analysis-worker.js";
import { parseRedisUrl, parseWorkerDatabaseUrl } from "./environment.js";
import { verifyQueueConnection } from "./queue.js";
import { createRevisionSnapshotStore } from "./revision-snapshot-store.js";

async function start() {
  const envFile = new URL("../../../.env", import.meta.url);
  if (existsSync(envFile)) {
    loadEnvFile(envFile);
  }

  const redisUrl = parseRedisUrl(process.env.REDIS_URL);
  const databaseUrl = parseWorkerDatabaseUrl(process.env.DATABASE_URL);
  if (redisUrl && databaseUrl) {
    const database = createDatabase(databaseUrl);
    try {
      const worker = startAnalysisWorker({
        redisUrl,
        store: createAnalysisStore(database),
        snapshots: createRevisionSnapshotStore(database),
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      function shutdown() {
        timer ??= setTimeout(() => {
          console.error(JSON.stringify({ service: "worker", event: "shutdown_timed_out" }));
          process.exit(1);
        }, 45_000).unref();
        void worker.close().catch(() => {
          console.error(JSON.stringify({ service: "worker", event: "shutdown_failed" }));
          process.exitCode = 1;
        });
      }

      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);
      console.log(JSON.stringify({ level: "info", service: "worker", event: "started" }));
      try {
        await worker.done;
      } finally {
        try {
          await worker.close();
        } finally {
          clearTimeout(timer);
          process.off("SIGINT", shutdown);
          process.off("SIGTERM", shutdown);
        }
      }
    } catch {
      throw new Error("Analysis worker could not run");
    } finally {
      await database.$disconnect().catch(() => {
        throw new Error("PostgreSQL disconnect failed");
      });
    }
    return;
  }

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
