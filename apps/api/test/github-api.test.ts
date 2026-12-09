import request from "supertest";
import { expect, it, vi } from "vitest";

import { createApp } from "../src/app.js";
import { createGitHubClient } from "../src/github-api.js";
import { repositoryUrlSchema } from "../src/comparison-input.js";
import { createRevisionResolver } from "../src/revision-resolution.js";

const repo = repositoryUrlSchema.parse("https://github.com/fixture/public");
const metadata = { full_name: repo.fullName, private: false, visibility: "public" };
const base = "a".repeat(40);
const head = "b".repeat(40);
const moving = "c".repeat(40);
const endpoint = "/api/v1/analyses";
const signal = () => new AbortController().signal;
const href = (input: Parameters<typeof fetch>[0]) => (input instanceof Request ? input.url : input);

it("coalesces equivalent requests and caches discovery for 30 seconds", async () => {
  let now = 1;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(() => Promise.resolve(Response.json(metadata)));
  const read = createGitHubClient();
  const replies = await Promise.all(
    Array.from({ length: 8 }, () => read(repo, signal(), [], undefined, "discovery")),
  );
  expect(replies.every(({ status }) => status === "ok")).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(1);
  await read(repo, signal(), [], undefined, "discovery");
  expect(fetch).toHaveBeenCalledTimes(1);
  now += 30_001;
  await read(repo, signal(), [], undefined, "discovery");
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("lets one waiter disconnect without cancelling the shared GitHub request", async () => {
  let finish!: (response: Response) => void;
  const fetch = vi.spyOn(globalThis, "fetch").mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const read = createGitHubClient();
  const early = new AbortController();
  const a = read(repo, early.signal);
  const b = read(repo, signal());
  early.abort();
  expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(false);
  finish(Response.json(metadata));
  await expect(a).resolves.toMatchObject({ status: "timeout" });
  await expect(b).resolves.toMatchObject({ status: "ok" });
  expect(fetch).toHaveBeenCalledOnce();
});

it("reports rate-limit reset guidance and cools down without retrying GitHub", async () => {
  const epoch = 1_800_000_000;
  vi.spyOn(Date, "now").mockReturnValue(epoch * 1000);
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
    new Response(null, {
      status: 403,
      headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(epoch + 180) },
    }),
  );
  const api = request(
    createApp(undefined, undefined, () =>
      Promise.resolve({ issuer: "fixture", subject: "fixture" }),
    ),
  );
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await api
      .post(endpoint + "/repository")
      .send({ repositoryUrl: repo.url })
      .expect(503);
    expect(Number(response.headers["retry-after"])).toBeGreaterThanOrEqual(179);
    expect(response.text).toContain("GITHUB_RATE_LIMITED");
  }
  expect(fetch).toHaveBeenCalledOnce();
});

it("retries one transient GitHub response, uses metadata-only auth and does not cache private metadata", async () => {
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ ...metadata, visibility: "private", private: true }))
    .mockResolvedValueOnce(Response.json(metadata))
    .mockResolvedValueOnce(Response.json([]));
  const api = request(
    createApp(
      undefined,
      undefined,
      () => Promise.resolve({ issuer: "fixture", subject: "fixture" }),
      "fixture-server-token",
    ),
  );
  await api
    .post(endpoint + "/repository")
    .send({ repositoryUrl: repo.url })
    .expect(404);
  await api
    .post(endpoint + "/revisions")
    .send({ repositoryUrl: repo.url, namespace: "branches", page: 1 })
    .expect(200);
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(
    fetch.mock.calls
      .slice(0, 3)
      .every(
        ([, opts]) =>
          new Headers(opts?.headers).get("authorization") === "Bearer fixture-server-token",
      ),
  ).toBe(true);
  expect(new Headers(fetch.mock.calls[3][1]?.headers).has("authorization")).toBe(false);
});

it("reuses immutable metadata while rechecking reachability against fresh public tips", async () => {
  const read = createGitHubClient();
  let tip = base;
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
    const path = new URL(href(input)).pathname;
    if (path.endsWith("/branches"))
      return Promise.resolve(Response.json([{ name: "main", commit: { sha: tip } }]));
    if (path.endsWith("/tags")) return Promise.resolve(Response.json([]));
    if (path.includes("/compare/")) {
      return Promise.resolve(
        Response.json({
          status: "diverged",
          base_commit: { sha: base },
          merge_base_commit: { sha: head },
        }),
      );
    }
    return Promise.resolve(Response.json({ sha: base }));
  });
  const revision = { kind: "commit", value: base } as const;
  await expect(
    createRevisionResolver(read, repo, signal(), "main")(revision),
  ).resolves.toMatchObject({ status: "resolved", sha: base });
  tip = moving;
  await expect(
    createRevisionResolver(read, repo, signal(), "main")(revision),
  ).resolves.toMatchObject({ status: "missing" });
  expect(
    fetch.mock.calls.filter(([url]) => new URL(href(url)).href.includes("/git/commits/")),
  ).toHaveLength(1);
  expect(
    fetch.mock.calls.filter(([url]) => new URL(href(url)).href.includes("/branches?")),
  ).toHaveLength(2);
});

it("stops after one retry for a repeatedly failing GitHub gateway", async () => {
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(() => Promise.resolve(new Response(null, { status: 502 })));
  await expect(createGitHubClient()(repo, signal())).resolves.toEqual({ status: "bad_gateway" });
  expect(fetch).toHaveBeenCalledTimes(2);
});
