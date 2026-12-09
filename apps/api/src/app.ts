import express from "express";
import type { ErrorRequestHandler, Response } from "express";

import type { HealthResponse } from "@impactlens/shared";

import type { AnalysisStore } from "@impactlens/shared/analysis-store";
import type { AnalysisQueue } from "@impactlens/shared/analysis";
import { isLocalRequest } from "@impactlens/shared/local-http";
import { createReadinessCheck } from "@impactlens/shared/readiness";

import type { VerifySession } from "./authentication.js";
import { createComparisonRouter } from "./comparison-validation.js";

export function createApp(
  store?: AnalysisStore,
  queue?: AnalysisQueue,
  verifySession?: VerifySession,
  githubToken?: string,
) {
  const app = express();
  const readiness = createReadinessCheck("api", store?.checkConnection, queue?.checkConnection);
  app.disable("x-powered-by");

  app.use((request, response, next) => {
    response.set({
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
    });
    if (
      !isLocalRequest(request.get("host"), request.get("origin"), request.get("sec-fetch-site"))
    ) {
      response.status(403).json({
        error: { code: "LOCAL_ACCESS_ONLY", message: "Open ImpactLens on the local machine." },
      });
      return;
    }
    next();
  });

  app.get("/health", (_request, response: Response<HealthResponse>) => {
    response.json({ status: "ok" });
  });

  app.get("/ready", async (_request, response) => {
    const state = await readiness();
    response.status(state.status === "ready" ? 200 : 503).json(state);
  });

  app.use(createComparisonRouter(store, queue, verifySession, githubToken));

  app.use((_request, response) => {
    response.status(404).json({ error: { code: "NOT_FOUND", message: "Route not found" } });
  });

  const handleError: ErrorRequestHandler = (error: unknown, request, response, next) => {
    if (response.headersSent) {
      next(new Error("The request could not be completed."));
      return;
    }
    if (error instanceof URIError && "status" in error && error.status === 400) {
      response.status(400).json({
        error: { code: "INVALID_REQUEST_PATH", message: "Use a valid request path." },
      });
      return;
    }
    console.error(
      JSON.stringify({
        level: "error",
        service: "api",
        event: "request_failed",
        method: request.method,
      }),
    );

    response.status(500).json({
      error: { code: "INTERNAL_ERROR", message: "Internal server error" },
    });
  };

  app.use(handleError);
  return app;
}
