import { describe, expect, it } from "vitest";

import { parseApiEnvironment } from "../src/environment.js";

const services = {
  CLERK_PUBLISHABLE_KEY: `pk_test_${Buffer.from("fixture.accounts.dev$").toString("base64")}`,
  CLERK_SECRET_KEY: "sk_test_fixture",

  DATABASE_URL: "postgresql://localhost:5432/impactlens",
  REDIS_URL: "redis://localhost:6379",
  ANALYSIS_QUEUE_NAMESPACE: "impactlens-test",
};

describe("API environment", () => {
  it("defaults to port 3001 with valid service URLs", () => {
    expect(parseApiEnvironment({ ...services, UNRELATED: "ignored" })).toEqual({
      ...services,
      PORT: 3001,
      ANALYSIS_USER_OUTSTANDING: 3,
      ANALYSIS_GLOBAL_OUTSTANDING: 30,
      ANALYSIS_GLOBAL_CREATIONS_PER_MINUTE: 60,
      ANALYSIS_USER_WRITES_PER_MINUTE: 12,
    });
  });

  it.each([
    "DATABASE_URL",
    "REDIS_URL",
    "CLERK_PUBLISHABLE_KEY",
    "CLERK_SECRET_KEY",
    "ANALYSIS_QUEUE_NAMESPACE",
  ] as const)("requires %s for startup", (field) => {
    const env = { ...services };
    const missing = { ...env, [field]: undefined };
    expect(() => parseApiEnvironment(missing)).toThrow(
      new RegExp(`^Set valid API configuration for: ${field}$`),
    );
  });

  it.each([0, 3002, 65_535])("parses port %i as a number", (port) => {
    expect(parseApiEnvironment({ ...services, PORT: String(port) }).PORT).toBe(port);
  });

  it.each(["", "-1", "1.5", "1e3", "65536"])("rejects invalid port %j", (port) => {
    expect(() => parseApiEnvironment({ ...services, PORT: port })).toThrow(
      /^Set valid API configuration for: PORT$/,
    );
  });

  it.each(["postgres", "postgresql"])("accepts the %s protocol", (protocol) => {
    const url = `${protocol}://user:encoded%40password@localhost:5432/impactlens`;
    expect(parseApiEnvironment({ ...services, DATABASE_URL: url }).DATABASE_URL).toBe(url);
  });

  it.each(["", "postgresql:///impactlens", "mysql://user:example-password@localhost/impactlens"])(
    "rejects invalid database URL %j without echoing the value",
    (url) => {
      expect(() => parseApiEnvironment({ ...services, DATABASE_URL: url })).toThrow(
        /^Set valid API configuration for: DATABASE_URL$/,
      );
    },
  );

  it("reports all invalid fields without exposing their values", () => {
    expect(() =>
      parseApiEnvironment({ PORT: "invalid", DATABASE_URL: "invalid", REDIS_URL: "secret" }),
    ).toThrow(
      /^Set valid API configuration for: PORT, CLERK_PUBLISHABLE_KEY, CLERK_SECRET_KEY, DATABASE_URL, REDIS_URL, ANALYSIS_QUEUE_NAMESPACE$/,
    );
  });
});
