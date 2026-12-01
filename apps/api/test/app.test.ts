import request from "supertest";
import { describe, it } from "vitest";

import { app } from "../src/app.js";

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
});

describe("analysis status routes", () => {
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
});
