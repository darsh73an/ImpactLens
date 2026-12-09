import { once } from "node:events";
import { request as httpRequest } from "node:http";

import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import { app, createAuthenticatedApp } from "./fixtures/authenticated-app.js";

describe("API routes", () => {
  it("returns the health status as JSON", async () => {
    await request(app)
      .get("/health")
      .expect(200)
      .expect("Content-Type", /application\/json/)
      .expect({
        status: "ok",
      });
  });

  it("does not report readiness for an app without analysis dependencies", async () => {
    await request(app)
      .get("/ready")
      .expect(503)
      .expect({
        service: "api",
        status: "unavailable",
        unavailable: ["postgresql", "redis"],
      });
  });

  it("returns a structured 404 for unknown routes", async () => {
    await request(app)
      .get("/missing")
      .expect(404)
      .expect("Content-Type", /application\/json/)
      .expect({
        error: { code: "NOT_FOUND", message: "Route not found" },
      });
  });

  it("does not expose the health check on POST", async () => {
    await request(app)
      .post("/health")
      .expect(404)
      .expect({
        error: { code: "NOT_FOUND", message: "Route not found" },
      });
  });

  it.each([
    { Host: "foreign.example" },
    { Origin: "http://localhost:3300" },
    { Origin: "null" },
    { "Sec-Fetch-Site": "cross-site" },
    { "Sec-Fetch-Site": "same-site" },
  ])("rejects a foreign browser request before a handler runs", async (headers) => {
    const upstream = vi.spyOn(globalThis, "fetch");
    const response = await request(app)
      .post("/api/v1/analyses/validate")
      .set(Object.fromEntries(Object.entries(headers).filter(([, value]) => value !== undefined)))
      .send({ repositoryUrl: "https://github.com/owner/repo", base: "main", head: "next" })
      .expect(403)
      .expect("Cache-Control", "no-store")
      .expect("X-Content-Type-Options", "nosniff");
    expect(response.headers).not.toHaveProperty("access-control-allow-origin");
    expect(upstream).not.toHaveBeenCalled();
  });

  it("sets defensive headers on success, validation errors and unknown routes", async () => {
    for (const [path, status] of [
      ["/health", 200],
      ["/api/v1/analyses/%FF", 400],
      ["/missing", 404],
    ] as const) {
      const response = await request(app)
        .get(path)
        .set("Host", "localhost:3001")
        .set("Origin", "http://localhost:3001")
        .set("Sec-Fetch-Site", "same-origin")
        .expect(status)
        .expect("Cache-Control", "no-store")
        .expect("Content-Security-Policy", /frame-ancestors 'none'/)
        .expect("X-Frame-Options", "DENY");
      expect(response.headers).not.toHaveProperty("x-powered-by");
      expect(response.headers).not.toHaveProperty("access-control-allow-origin");
      expect(response.text).not.toContain("%FF");
    }
  });
});

describe("analysis status routes", () => {
  it("cancels an in-flight GitHub request when the HTTP client disconnects", async () => {
    const instance = createAuthenticatedApp();
    const server = instance.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No local test listener");
    const abortNotice = vi.fn();
    const upstream = vi.spyOn(globalThis, "fetch").mockImplementation((_url, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => {
            abortNotice();
            reject(new Error("volatile upstream diagnostic"));
          },
          { once: true },
        );
      });
    });
    const body = JSON.stringify({
      repositoryUrl: "https://github.com/owner/repo",
      base: "main",
      head: "next",
    });
    const client = httpRequest({
      hostname: "127.0.0.1",
      port: address.port,
      path: "/api/v1/analyses/resolve",
      method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
    });
    client.on("error", () => {});
    client.end(body);
    try {
      await vi.waitFor(() => {
        expect(upstream).toHaveBeenCalledTimes(1);
      });
      client.destroy();
      await vi.waitFor(() => {
        expect(abortNotice).toHaveBeenCalledTimes(1);
      });
    } finally {
      client.destroy();
      server.close();
      await once(server, "close");
    }
  });

  it("limits analysis submissions independently from status reads and health", async () => {
    const instance = createAuthenticatedApp();
    const upstream = vi.spyOn(globalThis, "fetch");
    for (let index = 0; index < 60; index++) {
      await request(instance).post("/api/v1/analyses/validate").send({}).expect(400);
    }
    await request(instance)
      .post("/api/v1/analyses/resolve")
      .send({})
      .expect(429)
      .expect("Retry-After", /\d+/);
    await request(instance).get("/api/v1/analyses").expect(503);
    await request(instance).get("/health").expect(200);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("returns a sanitized 503 when analysis services are unconfigured", async () => {
    await request(app)
      .post("/api/v1/analyses")
      .send({})
      .expect(503)
      .expect({
        error: {
          code: "ANALYSIS_UNAVAILABLE",
          message: "Local analysis is temporarily unavailable.",
        },
      });
  });

  it("rejects invalid history cursors and handles an unconfigured history store", async () => {
    await request(app)
      .get("/api/v1/analyses?cursor=invalid&cursor=other")
      .expect(400)
      .expect("Cache-Control", "no-store")
      .expect({
        error: {
          code: "INVALID_HISTORY_CURSOR",
          message: "Use the cursor returned by the history endpoint.",
        },
      });

    await request(app).get("/api/v1/analyses").expect(503).expect("Cache-Control", "no-store");
  });

  it("validates the analysis ID before looking it up", async () => {
    await request(app)
      .get("/api/v1/analyses/invalid")
      .expect(400)
      .expect("Cache-Control", "no-store")
      .expect({
        error: {
          code: "INVALID_ANALYSIS_ID",
          message: "Use the analysis ID returned at submission.",
        },
      });
  });

  it("rejects SQL punctuation in history cursors and analysis IDs", async () => {
    const id = encodeURIComponent(`analysis-${"a".repeat(63)}'`);
    await request(app).get(`/api/v1/analyses?cursor=${id}`).expect(400);
    await request(app).get(`/api/v1/analyses/${id}`).expect(400);
  });
});
