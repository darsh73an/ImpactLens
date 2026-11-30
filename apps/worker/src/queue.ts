import { Queue } from "bullmq";
import { Redis } from "ioredis";

export async function verifyQueueConnection(redisUrl: string) {
  try {
    const connection = new Redis(redisUrl, {
      connectTimeout: 5_000,
      commandTimeout: 5_000,
      retryStrategy: () => null,
    });
    try {
      const queue = new Queue("analysis", { connection, skipMetasUpdate: true });
      try {
        // BullMQ also emits connection errors. Report startup failures through the awaited probe.
        queue.on("error", () => {});
        await queue.waitUntilReady();
        await connection.ping();
      } finally {
        await queue.close();
      }
    } finally {
      connection.disconnect();
    }
  } catch {
    throw new Error("Redis connection check failed");
  }
}
