import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAuthenticatedApp } from "./fixtures/authenticated-app.js";

const endpoint = "/api/v1/analyses/validate";
const input = {
  repositoryUrl: "https://github.com/Octocat/Hello-World.git/",
  base: "main",
  head: "refs/tags/v1.0",
};
const publicMetadata = { full_name: "octocat/Hello-World", private: false, visibility: "public" };
const upstream = vi.fn<typeof fetch>();
let app: ReturnType<typeof createAuthenticatedApp>;

describe("POST /api/v1/analyses/validate", () => {
  beforeEach(() => {
    app = createAuthenticatedApp();
    upstream.mockReset();
    vi.stubGlobal("fetch", upstream);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("checks public visibility with a bounded, credential-free metadata request", async () => {
    upstream.mockResolvedValueOnce(Response.json(publicMetadata));
    const timeout = vi.spyOn(AbortSignal, "timeout");

    await request(app)
      .post(endpoint)
      .set("Authorization", "Bearer inbound-only")
      .set("Cookie", "session=inbound-only")
      .send(input)
      .expect(200, {
        repositoryUrl: "https://github.com/octocat/hello-world",
        base: { kind: "name", value: "main" },
        head: { kind: "tag", value: "v1.0" },
      });

    expect(timeout).toHaveBeenCalledWith(5_000);
    expect(upstream).toHaveBeenCalledExactlyOnceWith(
      "https://api.github.com/repos/octocat/hello-world",
      {
        method: "GET",
        credentials: "omit",
        redirect: "manual",
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "ImpactLens",
          "X-GitHub-Api-Version": "2026-03-10",
        },
        signal: expect.any(AbortSignal) as AbortSignal,
      },
    );
  });

  it.each([
    { repositoryUrl: input.repositoryUrl, base: input.base },
    { ...input, base: 42 },
    { ...input, head: "refs/heads/../secret" },
    { ...input, repositoryUrl: "https://username:secret@github.com/owner/repo" },
    { ...input, extra: true },
    [],
  ])("returns 400 for invalid request fields", async (body) => {
    const log = vi.spyOn(console, "error");
    const response = await request(app).post(endpoint).send(body).expect(400);
    expect(response.text).toContain("INVALID_COMPARISON_INPUT");
    expect(response.text).not.toContain("secret");
    expect(upstream).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it.each([
    [400, "INVALID_JSON", "application/json", '{"secret":', undefined],
    [413, "REQUEST_TOO_LARGE", "application/json", "a".repeat(4_097), undefined],
    [415, "UNSUPPORTED_MEDIA_TYPE", "text/plain", "secret", undefined],
    [415, "UNSUPPORTED_MEDIA_TYPE", "application/json; charset=ascii", "secret", undefined],
    [415, "UNSUPPORTED_MEDIA_TYPE", "application/json", "secret", "gzip"],
  ])("returns %i for invalid request bodies", async (status, code, type, body, encoding) => {
    const log = vi.spyOn(console, "error");
    const submission = request(app).post(endpoint).set("Content-Type", type);
    if (encoding) submission.set("Content-Encoding", encoding);
    const response = await submission.send(body).expect(status);
    expect(response.text).toContain(code);
    expect(response.text).not.toContain("secret");
    expect(upstream).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it.each([
    [404, "PUBLIC_REPOSITORY_UNAVAILABLE", 404, {}],
    [404, "PUBLIC_REPOSITORY_UNAVAILABLE", 403, {}],
    [422, "REPOSITORY_REDIRECTED", 301, { location: "https://api.github.com/repositories/1" }],
    [422, "REPOSITORY_REDIRECTED", 302, { location: "http://127.0.0.1:8080/secret" }],
    [503, "GITHUB_RATE_LIMITED", 403, { "x-ratelimit-remaining": "0" }],
    [503, "GITHUB_RATE_LIMITED", 429, {}],
    [502, "GITHUB_UNAVAILABLE", 500, {}],
  ] as const)("returns %i for %s", async (status, code, githubStatus, headers) => {
    const github = new Response("secret", { status: githubStatus, headers: { ...headers } });
    upstream.mockResolvedValueOnce(github);
    const response = await request(app).post(endpoint).send(input).expect(status);
    expect(response.text).toContain(code);
    expect(response.text).not.toContain("secret");
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(github.bodyUsed).toBe(true);
  });

  it.each([
    [{ ...publicMetadata, private: true, visibility: "private" }, 404],
    [{ ...publicMetadata, visibility: "internal" }, 404],
    [{ ...publicMetadata, disabled: true }, 404],
    [{ ...publicMetadata, full_name: "octocat/another-repo" }, 502],
    [{ private: false }, 502],
    [{ ...publicMetadata, padding: "x".repeat(256 * 1024) }, 502],
  ] as const)(
    "checks upstream metadata before accepting the repository",
    async (metadata, status) => {
      upstream.mockResolvedValueOnce(Response.json(metadata));
      await request(app).post(endpoint).send(input).expect(status);
    },
  );

  it("handles a network failure without exposing upstream details", async () => {
    upstream.mockRejectedValueOnce(new Error("secret"));
    const response = await request(app).post(endpoint).send(input).expect(502);
    expect(response.text).toContain("GITHUB_UNAVAILABLE");
    expect(response.text).not.toContain("secret");
  });

  it("returns 504 when the GitHub request times out", async () => {
    const expired = AbortSignal.abort(new Error("secret"));
    vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(expired);
    upstream.mockRejectedValueOnce(expired.reason as Error);
    const response = await request(app).post(endpoint).send(input).expect(504);
    expect(response.text).toContain("GITHUB_TIMEOUT");
    expect(response.text).not.toContain("secret");
  });
});

describe("repository and revision discovery", () => {
  beforeEach(() => {
    app = createAuthenticatedApp();
    upstream.mockReset();
    vi.stubGlobal("fetch", upstream);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const repository = "/api/v1/analyses/repository";
  const revisions = "/api/v1/analyses/revisions";

  it("returns public repository metadata and reuses it across bounded branch and tag pages", async () => {
    upstream.mockResolvedValueOnce(Response.json({ ...publicMetadata, default_branch: "main" }));
    upstream.mockResolvedValueOnce(
      Response.json([{ name: "release/current" }], {
        headers: { Link: '<https://example.invalid/ignored>; rel="next"' },
      }),
    );
    upstream.mockResolvedValueOnce(Response.json([{ name: "v1.0" }]));
    upstream.mockResolvedValueOnce(
      Response.json([{ name: "last" }], {
        headers: { Link: '<https://example.invalid/ignored>; rel="next"' },
      }),
    );

    const repositoryUrl = "https://github.com/octocat/hello-world";
    await request(app).post(repository).send({ repositoryUrl: input.repositoryUrl }).expect(200, {
      repositoryUrl,
      owner: "octocat",
      name: "Hello-World",
      defaultBranch: "main",
    });
    const list = (namespace: string, page: number) =>
      request(app).post(revisions).send({ repositoryUrl, page, namespace });
    for (let index = 0; index < 2; index++) {
      await list("branches", 1).expect(200, {
        names: ["release/current"],
        nextPage: 2,
        empty: false,
        limited: false,
      });
    }
    await list("tags", 1).expect(200, {
      names: ["v1.0"],
      nextPage: null,
      empty: false,
      limited: false,
    });
    await list("branches", 4).expect(200, {
      names: ["last"],
      nextPage: null,
      empty: false,
      limited: true,
    });
    await list("branches", 5).expect(400);
    await list("commits", 1).expect(400);
    expect(upstream.mock.calls.map(([url]) => url)).toEqual([
      "https://api.github.com/repos/octocat/hello-world",
      "https://api.github.com/repos/octocat/hello-world/branches?per_page=25&page=1",
      "https://api.github.com/repos/octocat/hello-world/tags?per_page=25&page=1",
      "https://api.github.com/repos/octocat/hello-world/branches?per_page=25&page=4",
    ]);
  });

  it("distinguishes invalid and unavailable repositories from empty repositories and rate limits", async () => {
    const repositoryUrl = "https://github.com/owner/empty";
    const list = (namespace: string) =>
      request(app).post(revisions).send({ repositoryUrl, namespace, page: 1 });
    await request(app)
      .post(repository)
      .send({ repositoryUrl: "https://example.invalid/owner/repo" })
      .expect(400)
      .expect(/INVALID_REPOSITORY_URL/);
    upstream.mockResolvedValueOnce(new Response(null, { status: 404 }));
    await request(app)
      .post(repository)
      .send({ repositoryUrl })
      .expect(404)
      .expect(/PUBLIC_REPOSITORY_UNAVAILABLE/);

    upstream.mockResolvedValueOnce(Response.json({ ...publicMetadata, full_name: "owner/empty" }));
    upstream.mockResolvedValueOnce(
      Response.json({ message: "Git Repository is empty." }, { status: 409 }),
    );
    await list("branches").expect(200, { names: [], nextPage: null, empty: true, limited: false });
    upstream.mockResolvedValueOnce(new Response(null, { status: 429 }));
    await list("tags")
      .expect(503)
      .expect(/GITHUB_RATE_LIMITED/);
    vi.spyOn(performance, "now").mockReturnValue(performance.now() + 61_000);
    upstream.mockResolvedValueOnce(Response.json({ ...publicMetadata, full_name: "owner/empty" }));
    upstream.mockResolvedValueOnce(Response.json([]));
    await list("tags").expect(200, { names: [], nextPage: null, empty: true, limited: false });
  });
});
