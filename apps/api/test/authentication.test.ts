import request from "supertest";
import { describe, expect, it } from "vitest";

import { createApp } from "../src/app.js";
import { issuer, token, verify } from "./fixtures/clerk-session.js";

const invalidTokens: [string, () => string][] = [
  ["malformed", () => "Bearer invalid"],
  ["bad signature", () => token().replace(/\.[^.]+$/, ".invalid")],
  ["expired", () => token({ exp: Math.floor(Date.now() / 1000) - 1 })],
  ["wrong issuer", () => token({ iss: "https://other.accounts.dev" })],
  ["wrong authorized party", () => token({ azp: "https://foreign.example" })],
  ["missing authorized party", () => token({ azp: undefined })],
  ["missing session", () => token({ sid: undefined })],
];

describe("Clerk session authentication", () => {
  it("accepts the verified subject and issuer from a signed session", async () => {
    await expect(verify(token())).resolves.toEqual({ subject: "user_fixture", issuer });
  });

  it.each(invalidTokens)("rejects a %s token at the direct API", async (_reason, authorization) => {
    await request(createApp(undefined, undefined, verify))
      .get("/api/v1/analyses")
      .set("Authorization", authorization())
      .expect(401)
      .expect("Cache-Control", "no-store")
      .expect("WWW-Authenticate", "Bearer");
  });

  it.each([
    ["get", ""],
    ["get", "/repositories"],
    ["post", "/repository"],
    ["post", "/revisions"],
    ["get", `/analysis-${"a".repeat(64)}`],
    ["post", ""],
    ["post", "/validate"],
    ["post", "/resolve"],
    ["post", `/analysis-${"a".repeat(64)}/rerun`],
    ["delete", `/analysis-${"a".repeat(64)}`],
  ] as const)("requires a verified session for %s %s", async (method, route) => {
    const app = request(createApp(undefined, undefined, verify));
    await app[method](`/api/v1/analyses${route}`)
      .set("X-User-Id", "user_fixture")
      .set("Cookie", `__session=${token().slice(7)}`)
      .expect(401);
  });
});
