import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { loadEnvFile } from "node:process";

import { QueueNamespaceMismatch } from "@impactlens/shared/analysis";
import { createAnalysisStore } from "@impactlens/shared/analysis-store";
import { createDatabase } from "@impactlens/shared/database";
import { isLocalRequest } from "@impactlens/shared/local-http";
import { createReadinessCheck } from "@impactlens/shared/readiness";

import { startInstalledAnalysisWorker } from "./analysis-worker.js";
import {
  parseRedisUrl,
  parseRetention,
  parseWorkerResources,
  parseWorkerDatabaseUrl,
  parseWorkerHealthPort,
  WorkerStartupError,
} from "./environment.js";
import { gitLimits } from "./diff-git.js";
import { createGitScratch } from "./git-scratch.js";
import { runRetention } from "./retention.js";
import { verifyQueueConnection } from "./queue.js";
import { createRevisionSnapshotStore } from "./revision-snapshot-store.js";

async function runWorker(
  redisUrl: string,
  databaseUrl: string,
  port: number,
  resources: ReturnType<typeof parseWorkerResources>,
) {
  const scratch = await createGitScratch(resources.scratchRoot, resources.scratchBytes, {
    ...gitLimits,
    cpuSeconds: resources.gitCpu,
    addressSpaceBytes: resources.gitAddressBytes,
  }).catch(() => {
    throw new WorkerStartupError(
      "Set WORKER_GIT_SCRATCH_DIR to a private, worker-owned scratch directory.",
    );
  });
  let sweep: Promise<unknown> | undefined;
  function cleanScratch() {
    sweep ??= scratch
      .cleanup()
      .catch(() => {
        console.warn(JSON.stringify({ service: "worker", event: "git_scratch_cleanup_failed" }));
      })
      .finally(() => {
        sweep = undefined;
      });
  }
  cleanScratch();
  const sweepTimer = setInterval(cleanScratch, 60_000).unref();
  const database = createDatabase(databaseUrl);
  const store = createAnalysisStore(database, {
    queue: { namespace: resources.namespace, redisUrl },
  });
  const worker = startInstalledAnalysisWorker({
    redisUrl,
    store,
    snapshots: createRevisionSnapshotStore(database),
    concurrency: resources.concurrency,
    workspace: scratch.workspace,
  });
  const readiness = createReadinessCheck(
    "worker",
    store.checkConnection,
    () => worker.checkQueue(),
    worker.isConsuming,
  );
  const server = createServer({ headersTimeout: 5_000, requestTimeout: 10_000 }, (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "application/json");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const fetchSite = req.headers["sec-fetch-site"];
    if (
      Array.isArray(fetchSite) ||
      !isLocalRequest(req.headers.host, req.headers.origin, fetchSite)
    ) {
      res.writeHead(403).end(JSON.stringify({ error: "LOCAL_ACCESS_ONLY" }));
    } else if (req.method === "GET" && req.url === "/health") {
      res.end(JSON.stringify({ service: "worker", status: "ok" }));
    } else if (req.method === "GET" && req.url === "/ready") {
      void readiness().then((state) => {
        res.writeHead(state.status === "ready" ? 200 : 503).end(JSON.stringify(state));
      });
    } else {
      res.writeHead(404).end(JSON.stringify({ error: "NOT_FOUND" }));
    }
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  function shutdown() {
    timer ??= setTimeout(() => {
      console.error(JSON.stringify({ service: "worker", event: "shutdown_timed_out" }));
      process.exit(1);
    }, 45_000).unref();
    if (server.listening) server.close();
    void worker.close().catch(() => {
      console.error(JSON.stringify({ service: "worker", event: "shutdown_failed" }));
      process.exitCode = 1;
    });
  }
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  try {
    const listening = once(server, "listening");
    server.listen(port, "127.0.0.1");
    await Promise.all([
      listening.then(() => {
        const address = server.address();
        const healthPort = address && typeof address === "object" ? address.port : port;
        console.log(
          JSON.stringify({
            level: "info",
            service: "worker",
            event: "listening",
            port: healthPort,
          }),
        );
      }),
      worker.done,
    ]);
    if (!timer) throw new Error("Worker stopped unexpectedly");
  } catch (error) {
    if (error instanceof Error && "syscall" in error && error.syscall === "listen") {
      throw new WorkerStartupError(
        "Could not bind the worker probe listener. Check WORKER_HEALTH_PORT.",
        { cause: error },
      );
    }
    throw error;
  } finally {
    if (server.listening) server.close();
    clearInterval(sweepTimer);
    await sweep;
    try {
      await worker.close();
    } finally {
      await database.$disconnect().catch(() => {
        console.error(JSON.stringify({ service: "worker", event: "database_disconnect_failed" }));
        process.exitCode = 1;
      });
      clearTimeout(timer);
      process.off("SIGINT", shutdown);
      process.off("SIGTERM", shutdown);
    }
  }
}

async function start() {
  const envFile = new URL("../../../.env", import.meta.url);
  if (existsSync(envFile)) loadEnvFile(envFile);

  const options = process.argv.slice(2);
  if (options.length === 1 && options[0] === "--probe-redis") {
    const redisUrl = parseRedisUrl(process.env.REDIS_URL);
    await verifyQueueConnection(redisUrl).catch((cause: unknown) => {
      throw new WorkerStartupError("Redis probe failed. Check REDIS_URL and the Redis service.", {
        cause,
      });
    });
    console.log(
      JSON.stringify({ level: "info", service: "worker", event: "redis_probe_succeeded" }),
    );
    return;
  }
  if (
    options[0] === "--retention" &&
    (options.length === 1 || (options.length === 2 && options[1] === "--apply"))
  ) {
    const database = createDatabase(parseWorkerDatabaseUrl(process.env.DATABASE_URL));
    try {
      const optionsForRetention = {
        ...parseRetention(process.env),
        apply: options[1] === "--apply",
      };
      const result = await runRetention(database, optionsForRetention);
      console.log(JSON.stringify({ service: "worker", event: "retention_batch", ...result }));
    } finally {
      await database.$disconnect();
    }
    return;
  }
  if (options.length) {
    throw new WorkerStartupError("Use --probe-redis or --retention [--apply].");
  }

  const redisUrl = parseRedisUrl(process.env.REDIS_URL);
  const databaseUrl = parseWorkerDatabaseUrl(process.env.DATABASE_URL);
  const healthPort = parseWorkerHealthPort(process.env.WORKER_HEALTH_PORT);
  await runWorker(redisUrl, databaseUrl, healthPort, parseWorkerResources(process.env));
}

void start().catch((error: unknown) => {
  console.error(
    JSON.stringify({
      level: "error",
      service: "worker",
      event: process.argv[2] === "--probe-redis" ? "redis_probe_failed" : "startup_failed",
      message:
        error instanceof WorkerStartupError || error instanceof QueueNamespaceMismatch
          ? error.message
          : "Analysis worker could not run.",
    }),
  );
  process.exitCode = 1;
});
