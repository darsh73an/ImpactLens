import { afterEach, describe, expect, it, vi } from "vitest";

import { proxyAnalysis as proxyWithAuth } from "./analysis-proxy";

const host = "127.0.0.1:3300";
const path = "/api/v1/analyses";
const id = `analysis-${"a".repeat(64)}`;

function localRequest({ headers, ...init }: RequestInit = {}, query = "") {
  const requestHeaders = new Headers(headers);
  if (!requestHeaders.has("host")) requestHeaders.set("host", host);
  return new Request(`http://${host}${path}${query}`, { ...init, headers: requestHeaders });
}

function proxyAnalysis(request: Request, segments?: string[]) {
  return proxyWithAuth(request, segments, () => Promise.resolve("server-session"));
}

afterEach(() => vi.unstubAllEnvs());

describe("local analysis bridge", () => {
  it("forwards validation and submission with only the required headers", async () => {
    vi.stubEnv("IMPACTLENS_API_PORT", "3301");
    const fetchUpstream = vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(
        new Response('{"status":"queued"}', {
          status: 202,
          headers: { "Content-Type": "application/json", Location: `${path}/${id}` },
        }),
      ),
    );
    const input = JSON.stringify({
      repositoryUrl: "https://github.com/owner/repo",
      base: "main",
      head: "next",
    });
    for (const segments of [["validate"], []]) {
      const request = localRequest({
        method: "POST",
        headers: {
          origin: `http://${host}`,
          "content-type": "application/json",
          "x-user-id": "unused",
          cookie: "unused",
        },
        body: input,
      });
      const response = await proxyAnalysis(request, segments);
      expect(response.status).toBe(202);
      expect(response.headers.get("location")).toBe(segments.length ? null : `${path}/${id}`);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({ status: "queued" });
      const call = fetchUpstream.mock.lastCall;
      expect(call?.[0]).toBe(`http://127.0.0.1:3301${path}${segments.length ? "/validate" : ""}`);
      expect(call?.[1]).toMatchObject({
        method: "POST",
        redirect: "error",
        body: new TextEncoder().encode(input),
      });
      expect([...new Headers(call?.[1]?.headers).keys()]).toEqual([
        "accept",
        "authorization",
        "content-type",
      ]);
      expect(new Headers(call?.[1]?.headers).get("authorization")).toBe("Bearer server-session");
    }
  });

  it("forwards cursors only on history and streams detail responses", async () => {
    vi.stubEnv("IMPACTLENS_API_PORT", "3301");
    const fetchUpstream = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(() => Promise.resolve(Response.json({})));
    expect((await proxyAnalysis(localRequest({}, `?cursor=${id}`))).ok).toBe(true);
    expect((await proxyAnalysis(localRequest({}, "?ignored=value"), [id])).ok).toBe(true);
    expect(fetchUpstream.mock.calls.map(([url]) => url)).toEqual([
      `http://127.0.0.1:3301${path}?cursor=${id}`,
      `http://127.0.0.1:3301${path}/${id}`,
    ]);
  });

  it("forwards a same-origin rerun with a sanitized execution location", async () => {
    vi.stubEnv("IMPACTLENS_API_PORT", "3301");
    const next = `analysis-${"b".repeat(64)}`;
    const upstream = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        Response.json({}, { status: 202, headers: { Location: `${path}/${next}` } }),
      );
    const response = await proxyAnalysis(
      localRequest({ method: "POST", headers: { "content-type": "application/json" }, body: "{}" }),
      [id, "rerun"],
    );
    expect(upstream).toHaveBeenCalledExactlyOnceWith(
      `http://127.0.0.1:3301${path}/${id}/rerun`,
      expect.objectContaining({ method: "POST" }),
    );
    expect(response.status).toBe(202);
    expect(response.headers.get("location")).toBe(`${path}/${next}`);
    expect((await proxyAnalysis(localRequest(), [id, "rerun"])).status).toBe(404);
  });

  it("forwards confirmed deletion with an empty Next.js request stream only", async () => {
    vi.stubEnv("IMPACTLENS_API_PORT", "3301");
    const upstream = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 204 }));
    const headers = { "x-confirm-delete": "true" };
    const empty = new ReadableStream({
      start(controller) {
        controller.close();
      },
    });
    const init = { method: "DELETE", headers, body: empty, duplex: "half" as const };
    expect((await proxyAnalysis(localRequest(init), [id])).status).toBe(204);
    expect(
      (await proxyAnalysis(localRequest({ method: "DELETE", headers, body: "{}" }), [id])).status,
    ).toBe(400);
    expect((await proxyAnalysis(localRequest({ method: "DELETE" }), [id])).status).toBe(400);
    expect(upstream).toHaveBeenCalledExactlyOnceWith(
      `http://127.0.0.1:3301${path}/${id}`,
      expect.objectContaining({ method: "DELETE", body: undefined }),
    );
    const forwarded = new Headers(upstream.mock.lastCall?.[1]?.headers);
    expect(forwarded.get("x-confirm-delete")).toBe("true");
    expect(forwarded.get("authorization")).toBe("Bearer server-session");
  });

  it("blocks foreign hosts, cross-site requests, and non-dashboard routes", async () => {
    const fetchUpstream = vi.spyOn(globalThis, "fetch");
    for (const headers of [
      new Headers({ host: "public.example" }),
      new Headers({ origin: "https://public.example" }),
      new Headers({ "sec-fetch-site": "cross-site" }),
      new Headers({ "sec-fetch-site": "same-site" }),
    ]) {
      expect((await proxyAnalysis(localRequest({ headers }))).status).toBe(403);
    }
    expect((await proxyAnalysis(localRequest(), [id, "graph"])).status).toBe(404);
    expect((await proxyAnalysis(localRequest(), ["../health"])).status).toBe(404);
    expect(fetchUpstream).not.toHaveBeenCalled();
  });

  it("rejects unsupported media and oversized input without contacting the API", async () => {
    const fetchUpstream = vi.spyOn(globalThis, "fetch");
    expect((await proxyAnalysis(localRequest({ method: "POST", body: "{}" }))).status).toBe(415);
    const oversized = localRequest({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "x".repeat(4097),
    });
    const response = await proxyAnalysis(oversized);
    expect(response.status).toBe(413);
    expect(response.headers.get("connection")).toBe("close");
    expect(fetchUpstream).not.toHaveBeenCalled();
  });

  it("returns a sanitized error if the loopback API is down", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("private details"));
    const response = await proxyAnalysis(localRequest());
    expect(response.status).toBe(503);
    const body = await response.text();
    expect(body).toContain("API_UNAVAILABLE");
    expect(body).not.toContain("private details");
  });

  it("rejects an unexpected upstream document and never promotes a foreign location", async () => {
    const fetchUpstream = vi.spyOn(globalThis, "fetch");
    fetchUpstream.mockResolvedValueOnce(
      new Response("private document", {
        headers: { "content-type": "text/html" },
      }),
    );
    const unexpected = await proxyAnalysis(localRequest());
    expect(unexpected.status).toBe(502);
    expect(await unexpected.text()).not.toContain("private document");

    fetchUpstream.mockResolvedValueOnce(
      Response.json(
        {},
        {
          status: 202,
          headers: { Location: `https://remote.example${path}/${id}` },
        },
      ),
    );
    const submission = await proxyAnalysis(
      localRequest({
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(submission.headers.get("location")).toBeNull();
  });

  it("streams owner-scoped status and preserves GitHub retry advice", async () => {
    const fetchUpstream = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json(
        { error: { code: "GITHUB_RATE_LIMITED" } },
        {
          status: 503,
          headers: { "Retry-After": "3600" },
        },
      ),
    );
    const response = await proxyAnalysis(localRequest(), [id, "status"]);
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("3600");
    expect(await response.json()).toEqual({ error: { code: "GITHUB_RATE_LIMITED" } });
    expect(fetchUpstream.mock.calls[0][0]).toContain(`${path}/${id}/status`);
    expect(new Headers(fetchUpstream.mock.calls[0][1]?.headers).get("Authorization")).toBe(
      "Bearer server-session",
    );
  });

  it("preserves valid retry advice from the local request limiter", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json(
        {},
        {
          status: 429,
          headers: { "Retry-After": "12" },
        },
      ),
    );
    const response = await proxyAnalysis(localRequest());
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("12");
  });

  it("cancels slow uploads, bounds concurrent body readers and releases them", async () => {
    const deadline = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockImplementation(() => deadline.signal);
    const fetchUpstream = vi.spyOn(globalThis, "fetch");
    const cancel = vi.fn();
    function upload() {
      const body = new ReadableStream({ cancel });
      const request = localRequest({
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        ...{ duplex: "half" },
      });
      return proxyAnalysis(request);
    }
    const pending = Array.from({ length: 16 }, upload);
    const rejected = await upload();
    expect(rejected.status).toBe(429);
    expect(rejected.headers.get("connection")).toBe("close");
    deadline.abort();
    for (const response of await Promise.all(pending)) {
      expect(response.status).toBe(408);
      expect(response.headers.get("connection")).toBe("close");
    }
    expect(cancel).toHaveBeenCalledTimes(16);
    expect((await upload()).status).toBe(408);
    expect(fetchUpstream).not.toHaveBeenCalled();
  });
});
