import express from "express";
import type { ErrorRequestHandler, Response } from "express";

import type { HealthResponse } from "@impactlens/shared";

import { comparisonValidation } from "./comparison-validation.js";

export const app = express();

app.get("/health", (_request, response: Response<HealthResponse>) => {
  response.json({ status: "ok" });
});

app.use(comparisonValidation);

app.use((_request, response) => {
  response.status(404).json({ error: { code: "NOT_FOUND", message: "Route not found" } });
});

const handleError: ErrorRequestHandler = (error: unknown, request, response, next) => {
  console.error(
    JSON.stringify({
      level: "error",
      service: "api",
      event: "request_failed",
      method: request.method,
      message: error instanceof Error ? error.message : "Unknown error",
    }),
  );

  if (response.headersSent) {
    next(error);
    return;
  }

  response.status(500).json({
    error: { code: "INTERNAL_ERROR", message: "Internal server error" },
  });
};

app.use(handleError);
