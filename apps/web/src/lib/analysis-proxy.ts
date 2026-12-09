import { isLocalRequest } from "@impactlens/shared/local-http";

import { runIdPattern } from "./analysis-client";

const endpoint = "/api/v1/analyses";
const inputLimit = 4096;
const jsonMediaType = /^application\/json(?:\s*;|$)/i;
let activeInputs = 0;

function errorResponse(status: number, code: string, message: string) {
  const headers = new Headers({ "Cache-Control": "no-store" });
  if (status === 408 || status === 413 || status === 415 || status === 429) {
    // An early rejection may leave unread upload bytes on the connection.
    headers.set("Connection", "close");
  }
  return Response.json(
    { error: { code, message } },
    {
      status,
      headers,
    },
  );
}

async function readInput(request: Request, signal: AbortSignal, limit: number) {
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const input = new Uint8Array(limit);
  let size = 0;
  const cancel = () => void reader.cancel().catch(() => undefined);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    if (signal.aborted) cancel();
    signal.throwIfAborted();
    for (;;) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) return input.slice(0, size);
      if (size + value.length > limit) {
        cancel();
        return null;
      }
      input.set(value, size);
      size += value.length;
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

export async function proxyAnalysis(
  request: Request,
  segments: string[] = [],
  getSessionToken?: () => Promise<string | null>,
) {
  if (
    !isLocalRequest(
      request.headers.get("host"),
      request.headers.get("origin"),
      request.headers.get("sec-fetch-site"),
    )
  ) {
    return errorResponse(403, "LOCAL_ACCESS_ONLY", "Open ImpactLens on the local machine.");
  }

  const { method } = request;
  const [segment] = segments;
  const history = method === "GET" && !segments.length;
  const detail = method === "GET" && segments.length === 1 && runIdPattern.test(segment);
  const status =
    method === "GET" &&
    segments.length === 2 &&
    runIdPattern.test(segment) &&
    segments[1] === "status";
  const deletion = method === "DELETE" && segments.length === 1 && runIdPattern.test(segment);
  const submission = method === "POST" && !segments.length;
  const validation = method === "POST" && segments.length === 1 && segment === "validate";
  const rerun =
    method === "POST" &&
    segments.length === 2 &&
    runIdPattern.test(segment) &&
    segments[1] === "rerun";
  const resolution = method === "POST" && segments.length === 1 && segment === "resolve";
  const discovery =
    method === "POST" &&
    segments.length === 1 &&
    (segment === "repository" || segment === "revisions");
  const repositories = method === "GET" && segments.length === 1 && segment === "repositories";
  if (
    !history &&
    !detail &&
    !status &&
    !deletion &&
    !submission &&
    !validation &&
    !resolution &&
    !rerun &&
    !discovery &&
    !repositories
  ) {
    return errorResponse(404, "NOT_FOUND", "Analysis route not found.");
  }

  const token = request.headers.has("authorization")
    ? null
    : await getSessionToken?.().catch(() => null);
  if (!token) {
    return errorResponse(401, "SIGN_IN_REQUIRED", "Sign in to ImpactLens to continue.");
  }

  const port = process.env.IMPACTLENS_API_PORT ?? "3001";
  if (!/^[0-9]{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    return errorResponse(503, "API_UNAVAILABLE", "Set IMPACTLENS_API_PORT to the local API port.");
  }

  const headers = new Headers({ Accept: "application/json", Authorization: `Bearer ${token}` });
  if (deletion) {
    if (request.headers.get("x-confirm-delete") !== "true") {
      return errorResponse(400, "CONFIRM_DELETE_REQUIRED", "Confirm deletion of this analysis.");
    }
    headers.set("X-Confirm-Delete", "true");
  }
  let body: Uint8Array<ArrayBuffer> | undefined;
  if (method === "POST") {
    const contentType = request.headers.get("content-type") ?? "";
    const contentEncoding = request.headers.get("content-encoding");
    if (!jsonMediaType.test(contentType) || (contentEncoding && contentEncoding !== "identity")) {
      return errorResponse(415, "UNSUPPORTED_MEDIA_TYPE", "Send an uncompressed JSON request.");
    }
    headers.set("Content-Type", contentType);
  }
  if (method === "POST" || deletion) {
    if (activeInputs >= 16) {
      const response = errorResponse(
        429,
        "LOCAL_RATE_LIMITED",
        "Too many local analysis requests. Try again shortly.",
      );
      response.headers.set("Retry-After", "1");
      return response;
    }
    const deadline = AbortSignal.timeout(5_000);
    activeInputs++;
    // Next.js represents even a bodyless DELETE with an empty request stream.
    const input = await readInput(
      request,
      AbortSignal.any([request.signal, deadline]),
      deletion ? 0 : inputLimit,
    )
      .catch(() => undefined)
      .finally(() => {
        activeInputs--;
      });
    if (deadline.aborted) {
      return errorResponse(408, "REQUEST_TIMEOUT", "The request body took too long to read.");
    }
    if (deletion && !input) {
      return errorResponse(
        400,
        "CONFIRM_DELETE_REQUIRED",
        "Send a confirmed deletion without a body.",
      );
    }
    if (input === null) {
      return errorResponse(413, "REQUEST_TOO_LARGE", "The JSON request must be at most 4 KiB.");
    }
    if (input === undefined) {
      return errorResponse(400, "INVALID_JSON", "Send a valid JSON object.");
    }
    if (!deletion) body = input;
  }

  const path =
    rerun || status
      ? `${endpoint}/${segment}/${segments[1]}`
      : segment
        ? `${endpoint}/${segment}`
        : endpoint;
  const query = history ? new URL(request.url).search : "";
  try {
    const upstream = await fetch(`http://127.0.0.1:${port}${path}${query}`, {
      method,
      headers,
      body,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]),
    });
    if (deletion && upstream.status === 204) {
      return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
    }
    if (!upstream.body || !jsonMediaType.test(upstream.headers.get("content-type") ?? "")) {
      void upstream.body?.cancel().catch(() => undefined);
      return errorResponse(
        502,
        "INVALID_API_RESPONSE",
        "The local ImpactLens API returned an unexpected response.",
      );
    }
    const responseHeaders = new Headers({
      "Cache-Control": "no-store",
      "Content-Type": "application/json",
    });
    const location = upstream.headers.get("location");
    if (
      (submission || rerun) &&
      upstream.ok &&
      location?.startsWith(`${endpoint}/`) &&
      runIdPattern.test(location.slice(endpoint.length + 1))
    ) {
      responseHeaders.set("Location", location);
    }
    const retryAfter = upstream.headers.get("retry-after");
    if (
      (upstream.status === 429 || upstream.status === 503) &&
      retryAfter &&
      /^[1-9]\d{0,4}$/.test(retryAfter) &&
      Number(retryAfter) <= 86_400
    ) {
      responseHeaders.set("Retry-After", retryAfter);
    }
    return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
  } catch {
    return errorResponse(
      503,
      "API_UNAVAILABLE",
      "Could not reach the local ImpactLens API. Check that it is running and try again.",
    );
  }
}
