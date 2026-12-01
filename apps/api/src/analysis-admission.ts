import { performance } from "node:perf_hooks";

import type { RequestHandler } from "express";

const windowMs = 60_000;

export function limitAnalysisRequests(perMinute: number, maxActive: number): RequestHandler {
  // This loopback service shares a fixed budget across clients, with no per-client state.
  let windowStart = performance.now();
  let accepted = 0;
  let active = 0;

  return (_request, response, next) => {
    const now = performance.now();
    if (now - windowStart >= windowMs) {
      windowStart = now;
      accepted = 0;
    }
    if (accepted >= perMinute || active >= maxActive) {
      const delay = accepted >= perMinute ? Math.ceil((windowMs - now + windowStart) / 1000) : 1;
      response
        .set("Retry-After", String(delay))
        .status(429)
        .json({
          error: {
            code: "LOCAL_RATE_LIMITED",
            message: "Too many local analysis requests. Wait a moment and try again.",
          },
        });
      return;
    }

    accepted++;
    active++;
    function release() {
      response.off("finish", release);
      response.off("close", release);
      active--;
    }
    response.once("finish", release);
    response.once("close", release);
    next();
  };
}
