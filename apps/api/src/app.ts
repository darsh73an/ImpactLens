import express from "express";
import type { ErrorRequestHandler, Response } from "express";

import type { HealthResponse } from "@impactlens/shared";

import type { AnalysisStore } from "@impactlens/shared/analysis-store";
import type { AnalysisQueue } from "@impactlens/shared/analysis";

import { createComparisonRouter } from "./comparison-validation.js";

export function createApp(store?: AnalysisStore, queue?: AnalysisQueue) {
  const app = express();

  app.get("/health", (_request, response: Response<HealthResponse>) => {
    response.json({ status: "ok" });
  });

  app.use(createComparisonRouter(store, queue));

  app.use((_request, response) => {
    response.status(404).json({ error: { code: "NOT_FOUND", message: "Route not found" } });
  });

  const handleError: ErrorRequestHandler = (_error: unknown, request, response, next) => {
    console.error(
      JSON.stringify({
        level: "error",
        service: "api",
        event: "request_failed",
        method: request.method,
      }),
    );

    if (response.headersSent) {
      next(new Error("The request could not be completed."));
      return;
    }

    response.status(500).json({
      error: { code: "INTERNAL_ERROR", message: "Internal server error" },
    });
  };

  app.use(handleError);
  return app;
}

export const app = createApp();
