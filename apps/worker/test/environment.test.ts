import { describe, expect, it } from "vitest";

import { parseRedisUrl } from "../src/environment.js";

describe("worker environment", () => {
  it("allows standalone startup without Redis", () => {
    expect(parseRedisUrl(undefined)).toBeUndefined();
  });

  it.each(["redis", "rediss"])("accepts the %s protocol", (protocol) => {
    const url = `${protocol}://user:encoded%40password@localhost:6379/1`;
    expect(parseRedisUrl(url)).toBe(url);
  });

  it.each(["", "redis:///1", "https://user:example-password@localhost/1"])(
    "rejects invalid Redis URL %j without echoing the value",
    (url) => {
      expect(() => parseRedisUrl(url)).toThrow(/^Invalid worker configuration: REDIS_URL$/);
    },
  );
});
