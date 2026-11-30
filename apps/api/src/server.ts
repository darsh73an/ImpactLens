import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { loadEnvFile } from "node:process";

import { app } from "./app.js";
import { createDatabase } from "./database.js";
import { parseApiEnvironment } from "./environment.js";

const server = createServer(app);

function reportStartupError(error: unknown) {
  const isListenError = error instanceof Error && "syscall" in error && error.syscall === "listen";
  console.error(
    JSON.stringify({
      level: "error",
      service: "api",
      event: isListenError ? "listen_failed" : "startup_failed",
      message: error instanceof Error ? error.message : "Unknown error",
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

  const { PORT: port, DATABASE_URL: databaseUrl } = parseApiEnvironment(process.env);
  const database = databaseUrl ? createDatabase(databaseUrl) : undefined;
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
    await database?.$disconnect();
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
    void database?.$disconnect().catch(() => {
      console.error(
        JSON.stringify({ level: "error", service: "api", event: "database_disconnect_failed" }),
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
