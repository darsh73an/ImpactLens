import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { loadEnvFile } from "node:process";

import { createInstallationQueue } from "@impactlens/shared/analysis";
import { createAnalysisStore } from "@impactlens/shared/analysis-store";
import { createDatabase } from "@impactlens/shared/database";

import { createSessionVerifier } from "./authentication.js";
import { createApp } from "./app.js";
import { parseApiEnvironment } from "./environment.js";

function reportStartupError(error: unknown, configurationMessage?: string) {
  const isListenError = error instanceof Error && "syscall" in error && error.syscall === "listen";
  console.error(
    JSON.stringify({
      level: "error",
      service: "api",
      event: isListenError ? "listen_failed" : "startup_failed",
      message: configurationMessage ?? "Could not start the API",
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
  const publishableKey = configuration.CLERK_PUBLISHABLE_KEY;
  const frontendHost = Buffer.from(publishableKey.slice(8), "base64").toString("utf8").slice(0, -1);
  const verifySession = createSessionVerifier(
    publishableKey,
    configuration.CLERK_SECRET_KEY,
    `https://${frontendHost}`,
  );
  const database = createDatabase(databaseUrl);
  const store = createAnalysisStore(database, {
    queue: { namespace: configuration.ANALYSIS_QUEUE_NAMESPACE, redisUrl },
    admission: {
      perUser: configuration.ANALYSIS_USER_OUTSTANDING,
      global: configuration.ANALYSIS_GLOBAL_OUTSTANDING,
      perMinute: configuration.ANALYSIS_USER_WRITES_PER_MINUTE,
      globalCreations: configuration.ANALYSIS_GLOBAL_CREATIONS_PER_MINUTE,
    },
  });
  const queue = createInstallationQueue(redisUrl, store.queuePrefix);
  const server = createServer(
    { headersTimeout: 10_000, requestTimeout: 15_000, connectionsCheckingInterval: 1_000 },
    createApp(store, queue, verifySession, configuration.GITHUB_METADATA_TOKEN),
  );
  server.setTimeout(15_000);
  const closeServices = () => Promise.all([database.$disconnect(), queue.close()]);

  try {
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
