import { Queue } from "bullmq";
import { Redis } from "ioredis";
import type { RedisOptions } from "ioredis";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { verifyQueueConnection } from "../src/queue.js";

const { close, disconnect, on, ping, waitUntilReady } = vi.hoisted(() => ({
  close: vi.fn<() => Promise<void>>(),
  disconnect: vi.fn(),
  on: vi.fn(),
  ping: vi.fn<() => Promise<string>>(),
  waitUntilReady: vi.fn<() => Promise<void>>(),
}));

vi.mock("ioredis", () => ({
  Redis: vi.fn(
    class {
      disconnect = disconnect;
      ping = ping;
    },
  ),
}));

vi.mock("bullmq", () => ({
  Queue: vi.fn(
    class {
      close = close;
      on = on;
      waitUntilReady = waitUntilReady;
    },
  ),
}));

const redisUrl = "redis://localhost:6379";
const redisConstructor = vi.mocked<new (url: string, options: RedisOptions) => Redis>(Redis);

beforeEach(() => {
  vi.clearAllMocks();
  close.mockResolvedValue(undefined);
  ping.mockResolvedValue("PONG");
  waitUntilReady.mockResolvedValue(undefined);
});

describe("queue connection probe", () => {
  it("uses the analysis queue with bounded Redis timeouts and no retries or metadata writes", async () => {
    await verifyQueueConnection(redisUrl);

    expect(redisConstructor).toHaveBeenCalledTimes(1);
    const [url, options] = redisConstructor.mock.calls[0];
    expect(url).toBe(redisUrl);
    expect(options.connectTimeout).toBe(5_000);
    expect(options.commandTimeout).toBe(5_000);
    expect(options.retryStrategy?.(1)).toBeNull();
    expect(Queue).toHaveBeenCalledExactlyOnceWith("analysis", {
      connection: redisConstructor.mock.instances[0],
      skipMetasUpdate: true,
    });
    expect(waitUntilReady).toHaveBeenCalledTimes(1);
    expect(ping).toHaveBeenCalledTimes(1);
    expect(waitUntilReady).toHaveBeenCalledBefore(ping);
    expect(close).toHaveBeenCalledTimes(1);
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledBefore(disconnect);
  });

  it.each([
    ["wait for readiness", waitUntilReady, 0],
    ["ping Redis", ping, 1],
    ["close the queue", close, 1],
  ] as const)(
    "sanitizes errors and disconnects when it fails to %s",
    async (_step, operation, pings) => {
      operation.mockRejectedValueOnce(new Error("driver error containing a password"));

      await expect(verifyQueueConnection(redisUrl)).rejects.toThrow(
        /^Redis connection check failed$/,
      );
      expect(close).toHaveBeenCalledTimes(1);
      expect(disconnect).toHaveBeenCalledTimes(1);
      expect(ping).toHaveBeenCalledTimes(pings);
    },
  );

  it("sanitizes errors raised while creating the Redis client", async () => {
    redisConstructor.mockImplementationOnce(function () {
      throw new URIError("URI malformed");
    });

    await expect(verifyQueueConnection(redisUrl)).rejects.toThrow(
      /^Redis connection check failed$/,
    );
    expect(Queue).not.toHaveBeenCalled();
    expect(disconnect).not.toHaveBeenCalled();
  });
});
