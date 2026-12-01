import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { loadEnvFile } from "node:process";

import { createAnalysisQueue } from "@impactlens/shared/analysis";
import { createAnalysisStore } from "@impactlens/shared/analysis-store";
import { createDatabase } from "@impactlens/shared/database";

import { createApp } from "./app.js";
import { parseApiEnvironment } from "./environment.js";

function reportStartupError(error: unknown, configurationMessage?: string) {
  const isListenError = error instanceof Error && "syscall" in error && error.syscall === "listen";
  const databaseUnavailable =
    error instanceof Error && error.message === "PostgreSQL connection check failed";
  console.error(
    JSON.stringify({
      level: "error",
      service: "api",
      event: isListenError ? "listen_failed" : "startup_failed",
      message:
        configurationMessage ??
        (databaseUnavailable ? "PostgreSQL connection check failed" : "Could not start the API"),
    }),
  );
  process.exitCode = 1;
}

async function start() {
  for (const path of ["../.env", "../../../.env"]) {
    const envFile = new URL(path, import.meta.url);
    if (existsSync(envFile)) {
      loadEnvFile(envFile);
    }
  }

  let configuration: ReturnType<typeof parseApiEnvironment>;
  try {
    configuration = parseApiEnvironment(process.env);
  } catch (error) {
    reportStartupError(error, error instanceof Error ? error.message : "Invalid API configuration");
    return;
  }
  const { PORT: port, DATABASE_URL: databaseUrl, REDIS_URL: redisUrl } = configuration;
  const database = databaseUrl ? createDatabase(databaseUrl) : undefined;
  const queue = database && redisUrl ? createAnalysisQueue(redisUrl) : undefined;
  const server = createServer(
    { headersTimeout: 10_000, requestTimeout: 15_000, connectionsCheckingInterval: 1_000 },
    createApp(database && createAnalysisStore(database), queue),
  );
  const closeServices = () => Promise.all([database?.$disconnect(), queue?.close()]);

  try {
    if (database) {
      try {
        await database.$queryRaw`SELECT 1`;
      } catch {
        throw new Error("PostgreSQL connection check failed");
      }
      console.log(JSON.stringify({ level: "info", service: "api", event: "database_connected" }));
    }

    const listening = once(server, "listening");
    server.listen(port, "127.0.0.1");
    await listening;
  } catch (error) {
    await closeServices();
    throw error;
  }

  function shutdown() {
    if (server.listening) {
      server.close();
    }
  }

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, shutdown);
  }
  server.once("close", () => {
    process.off("SIGINT", shutdown);
    process.off("SIGTERM", shutdown);
    void closeServices().catch(() => {
      console.error(
        JSON.stringify({ level: "error", service: "api", event: "service_disconnect_failed" }),
      );
      process.exitCode = 1;
    });
  });

  const address = server.address();
  console.log(
    JSON.stringify({
      level: "info",
      service: "api",
      event: "listening",
      port: typeof address === "object" && address ? address.port : port,
    }),
  );
}

void start().catch(reportStartupError);
