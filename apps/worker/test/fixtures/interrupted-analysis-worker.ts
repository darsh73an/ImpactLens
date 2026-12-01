import { createAnalysisStore } from "@impactlens/shared/analysis-store";
import { createDatabase } from "@impactlens/shared/database";

import { startAnalysisWorker } from "../../src/analysis-worker.js";

const databaseUrl = process.env.IMPACTLENS_TEST_DATABASE_URL;
const redisUrl = process.env.IMPACTLENS_TEST_REDIS_URL;
if (!databaseUrl || !redisUrl) throw new Error("Missing integration service URLs");

const database = createDatabase(databaseUrl);
const worker = startAnalysisWorker({
  redisUrl,
  prefix: process.env.IMPACTLENS_TEST_QUEUE_PREFIX,
  store: createAnalysisStore(database),
  lockDuration: 1_000,
  stalledInterval: 200,
  reconcileInterval: 100,
  compare: async () => {
    process.send?.("processing");
    return new Promise<never>(() => {});
  },
});

try {
  await worker.done;
} finally {
  await worker.close();
  await database.$disconnect();
}
