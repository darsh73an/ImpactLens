import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { loadEnvFile } from "node:process";

import { z } from "zod";

import { app } from "./app.js";
import { createDatabase } from "./database.js";

const server = createServer(app);
const environmentSchema = z.object({
  PORT: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(0).max(65_535)),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/, hostname: /./ }).optional(),
});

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

  const result = environmentSchema.safeParse({
    PORT: process.env.PORT ?? "3001",
    DATABASE_URL: process.env.DATABASE_URL,
  });
  if (!result.success) {
    const fields = result.error.issues.map((issue) => issue.path.join("."));
    throw new Error(`Invalid API configuration: ${fields.join(", ")}`);
  }

  const { PORT: port, DATABASE_URL: databaseUrl } = result.data;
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
    server.listen(port);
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
