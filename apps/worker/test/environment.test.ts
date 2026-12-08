import { describe, expect, it } from "vitest";

import {
  parseRedisUrl,
  parseWorkerDatabaseUrl,
  parseWorkerHealthPort,
} from "../src/environment.js";

describe("worker environment", () => {
  it("requires Redis for startup", () => {
    expect(() => parseRedisUrl(undefined)).toThrow(/^Set a valid REDIS_URL for the worker\.$/);
  });

  it("requires PostgreSQL and sanitizes invalid URLs", () => {
    const message = /^Set a valid DATABASE_URL for the worker\.$/;
    expect(() => parseWorkerDatabaseUrl(undefined)).toThrow(message);
    expect(() => parseWorkerDatabaseUrl("mysql://user:secret@localhost/app")).toThrow(message);
    expect(parseWorkerDatabaseUrl("postgresql://localhost/impactlens")).toBe(
      "postgresql://localhost/impactlens",
    );
  });

  it("validates the worker probe port", () => {
    expect(parseWorkerHealthPort(undefined)).toBe(3003);
    expect(parseWorkerHealthPort("0")).toBe(0);
    expect(() => parseWorkerHealthPort("65536")).toThrow(/^Set a valid WORKER_HEALTH_PORT/);
  });

  it.each(["redis", "rediss"])("accepts the %s protocol", (protocol) => {
    const url = `${protocol}://user:encoded%40password@localhost:6379/1`;
    expect(parseRedisUrl(url)).toBe(url);
  });

  it.each(["", "redis:///1", "https://user:example-password@localhost/1"])(
    "rejects invalid Redis URL %j without echoing the value",
    (url) => {
      expect(() => parseRedisUrl(url)).toThrow(/^Set a valid REDIS_URL for the worker\.$/);
    },
  );
});
