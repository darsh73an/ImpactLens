import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { loadEnvFile } from "node:process";

import { app } from "./app.js";

const server = createServer(app);

function reportStartupError(error: unknown) {
  console.error(
    JSON.stringify({
      level: "error",
      service: "api",
      event: "listen_failed",
      message: error instanceof Error ? error.message : "Unknown error",
    }),
  );
  process.exitCode = 1;
}

server.on("error", reportStartupError);

try {
  const envFile = new URL("../.env", import.meta.url);
  if (existsSync(envFile)) {
    loadEnvFile(envFile);
  }

  const port = Number(process.env.PORT ?? 3001);
  server.listen(port, () => {
    const address = server.address();
    console.log(
      JSON.stringify({
        level: "info",
        service: "api",
        event: "listening",
        port: typeof address === "object" && address ? address.port : port,
      }),
    );
  });
} catch (error) {
  reportStartupError(error);
}
