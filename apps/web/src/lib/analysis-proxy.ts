const endpoint = "/api/v1/analyses";
const localHost = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]{1,5})?$/i;
const inputLimit = 4096;

function errorResponse(status: number, code: string, message: string) {
  return Response.json(
    { error: { code, message } },
    {
      status,
      headers: { "Cache-Control": "no-store" },
    },
  );
}

async function readInput(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const input = new Uint8Array(inputLimit);
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return input.slice(0, size);
      if (size + value.length > inputLimit) {
        void reader.cancel().catch(() => undefined);
        return null;
      }
      input.set(value, size);
      size += value.length;
    }
  } finally {
    reader.releaseLock();
  }
}

export async function proxyAnalysis(request: Request, segments: string[] = []) {
  const host = request.headers.get("host");
  const origin = request.headers.get("origin");
  if (
    !host ||
    !localHost.test(host) ||
    request.headers.get("sec-fetch-site") === "cross-site" ||
    (origin !== null && origin !== `http://${host}` && origin !== `https://${host}`)
  ) {
    return errorResponse(403, "LOCAL_ACCESS_ONLY", "Open ImpactLens on the local machine.");
  }

  const { method } = request;
  const [segment] = segments;
  const history = method === "GET" && !segments.length;
  const detail =
    method === "GET" && segments.length === 1 && /^analysis-[0-9a-f]{64}(?![\s\S])/.test(segment);
  const submission = method === "POST" && !segments.length;
  const validation = method === "POST" && segments.length === 1 && segment === "validate";
  if (!history && !detail && !submission && !validation) {
    return errorResponse(404, "NOT_FOUND", "Analysis route not found.");
  }

  const port = process.env.IMPACTLENS_API_PORT ?? "3001";
  if (!/^[0-9]{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    return errorResponse(503, "API_UNAVAILABLE", "Set IMPACTLENS_API_PORT to the local API port.");
  }

  const headers = new Headers({ Accept: "application/json" });
  let body: Uint8Array<ArrayBuffer> | undefined;
  if (method === "POST") {
    const contentType = request.headers.get("content-type") ?? "";
    const contentEncoding = request.headers.get("content-encoding");
    if (
      !/^application\/json(?:\s*;|$)/i.test(contentType) ||
      (contentEncoding && contentEncoding !== "identity")
    ) {
      return errorResponse(415, "UNSUPPORTED_MEDIA_TYPE", "Send an uncompressed JSON request.");
    }
    const input = await readInput(request).catch(() => undefined);
    if (input === null) {
      return errorResponse(413, "REQUEST_TOO_LARGE", "The JSON request must be at most 4 KiB.");
    }
    if (input === undefined) {
      return errorResponse(400, "INVALID_JSON", "Send a valid JSON object.");
    }
    headers.set("Content-Type", contentType);
    body = input;
  }

  const path = segment ? `${endpoint}/${segment}` : endpoint;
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
    const responseHeaders = new Headers({
      "Cache-Control": "no-store",
      "Content-Type": "application/json",
    });
    const location = upstream.headers.get("location");
    if (location) responseHeaders.set("Location", location);
    return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
  } catch {
    return errorResponse(
      503,
      "API_UNAVAILABLE",
      "Could not reach the local ImpactLens API. Check that it is running and try again.",
    );
  }
}
