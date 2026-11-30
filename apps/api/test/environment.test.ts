import { describe, expect, it } from "vitest";

import { parseApiEnvironment } from "../src/environment.js";

describe("API environment", () => {
  it("defaults to port 3001 and allows standalone startup without a database", () => {
    expect(parseApiEnvironment({ UNRELATED: "ignored" })).toEqual({ PORT: 3001 });
  });

  it.each([0, 3002, 65_535])("parses port %i as a number", (port) => {
    expect(parseApiEnvironment({ PORT: String(port) }).PORT).toBe(port);
  });

  it.each(["", "-1", "1.5", "1e3", "65536"])("rejects invalid port %j", (port) => {
    expect(() => parseApiEnvironment({ PORT: port })).toThrow(/^Invalid API configuration: PORT$/);
  });

  it.each(["postgres", "postgresql"])("accepts the %s protocol", (protocol) => {
    const url = `${protocol}://user:encoded%40password@localhost:5432/impactlens`;
    expect(parseApiEnvironment({ DATABASE_URL: url }).DATABASE_URL).toBe(url);
  });

  it.each(["", "postgresql:///impactlens", "mysql://user:example-password@localhost/impactlens"])(
    "rejects invalid database URL %j without echoing the value",
    (url) => {
      expect(() => parseApiEnvironment({ DATABASE_URL: url })).toThrow(
        /^Invalid API configuration: DATABASE_URL$/,
      );
    },
  );

  it("reports both invalid fields", () => {
    expect(() => parseApiEnvironment({ PORT: "invalid", DATABASE_URL: "invalid" })).toThrow(
      /^Invalid API configuration: PORT, DATABASE_URL$/,
    );
  });
});
