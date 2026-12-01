import { afterEach, describe, expect, it, vi } from "vitest";

import { proxyAnalysis } from "./analysis-proxy";

const host = "127.0.0.1:3300";
const path = "/api/v1/analyses";
const id = `analysis-${"a".repeat(64)}`;

function localRequest({ headers, ...init }: RequestInit = {}, query = "") {
  const requestHeaders = new Headers(headers);
  if (!requestHeaders.has("host")) requestHeaders.set("host", host);
  return new Request(`http://${host}${path}${query}`, { ...init, headers: requestHeaders });
}

afterEach(() => vi.unstubAllEnvs());

describe("local analysis bridge", () => {
  it("forwards validation and submission with only the required headers", async () => {
    vi.stubEnv("IMPACTLENS_API_PORT", "3301");
    const fetchUpstream = vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(
        new Response('{"status":"queued"}', {
          status: 202,
          headers: { Location: `${path}/${id}` },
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
          authorization: "unused",
          cookie: "unused",
        },
        body: input,
      });
      const response = await proxyAnalysis(request, segments);
      expect(response.status).toBe(202);
      expect(response.headers.get("location")).toBe(`${path}/${id}`);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({ status: "queued" });
      const call = fetchUpstream.mock.lastCall;
      expect(call?.[0]).toBe(`http://127.0.0.1:3301${path}${segments.length ? "/validate" : ""}`);
      expect(call?.[1]).toMatchObject({
        method: "POST",
        redirect: "error",
        body: new TextEncoder().encode(input),
      });
      expect([...new Headers(call?.[1]?.headers).keys()]).toEqual(["accept", "content-type"]);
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

  it("blocks foreign hosts, cross-site requests, and non-dashboard routes", async () => {
    const fetchUpstream = vi.spyOn(globalThis, "fetch");
    for (const headers of [
      new Headers({ host: "public.example" }),
      new Headers({ origin: "https://public.example" }),
      new Headers({ "sec-fetch-site": "cross-site" }),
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
    expect((await proxyAnalysis(oversized)).status).toBe(413);
    expect(fetchUpstream).not.toHaveBeenCalled();
  });

  it("returns a sanitized error if the loopback API is down", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("private details"));
    const response = await proxyAnalysis(localRequest());
    expect(response.status).toBe(503);
    expect(await response.text()).toContain("API_UNAVAILABLE");
  });
});
