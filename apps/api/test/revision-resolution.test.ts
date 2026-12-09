import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAuthenticatedApp } from "./fixtures/authenticated-app.js";

const endpoint = "/api/v1/analyses/resolve";
const repositoryUrl = "https://github.com/octocat/hello-world";
const apiUrl = "https://api.github.com/repos/octocat/hello-world";
const metadata = {
  full_name: "Octocat/Hello-World",
  private: false,
  visibility: "public",
  default_branch: "main",
};
const branchSha = "a".repeat(40);
const tagSha = "b".repeat(40);
const tagObjectSha = "c".repeat(40);
const nestedTagSha = "d".repeat(40);
const input = {
  repositoryUrl: "https://github.com/Octocat/Hello-World.git/",
  base: "main",
  head: "refs/tags/v1",
};
const upstream = vi.fn<typeof fetch>();
let app: ReturnType<typeof createAuthenticatedApp>;

function ref(name: string, sha: string, type = "commit") {
  return Response.json({ ref: name, object: { type, sha, url: "http://127.0.0.1/secret" } });
}

function annotatedTag(sha: string, target: string, type = "commit") {
  return Response.json({ sha, object: { type, sha: target, url: "file:///secret" } });
}

function tips(...entries: [string, string][]) {
  return Response.json(entries.map(([name, sha]) => ({ name, commit: { sha } })));
}

function ancestry(base: string, mergeBase: string, status = "ahead") {
  return Response.json({
    status,
    base_commit: { sha: base },
    merge_base_commit: { sha: mergeBase },
  });
}

function expectedPaths(...paths: string[]) {
  expect(upstream.mock.calls.map(([url]) => url)).toEqual([
    apiUrl,
    ...paths.map((path) => apiUrl + path),
  ]);
}

describe("POST /api/v1/analyses/resolve", () => {
  beforeEach(() => {
    app = createAuthenticatedApp();
    upstream.mockReset();
    upstream.mockResolvedValueOnce(Response.json(metadata));
    vi.stubGlobal("fetch", upstream);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("pins a bare branch and a qualified lightweight tag using exact refs and one deadline", async () => {
    upstream
      .mockResolvedValueOnce(ref("refs/heads/main", branchSha.toUpperCase()))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(ref("refs/tags/v1", tagSha));
    const timeout = vi.spyOn(AbortSignal, "timeout");

    await request(app)
      .post(endpoint)
      .set("Authorization", "Bearer secret")
      .set("Cookie", "key=secret")
      .send(input)
      .expect(200, { repositoryUrl, baseSha: branchSha, headSha: tagSha });

    expectedPaths("/git/ref/heads/main", "/git/ref/tags/main", "/git/ref/tags/v1");
    expect(timeout).toHaveBeenCalledExactlyOnceWith(5_000);
    for (const [, options] of upstream.mock.calls) {
      expect(options).toEqual({
        method: "GET",
        credentials: "omit",
        redirect: "manual",
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "ImpactLens",
          "X-GitHub-Api-Version": "2026-03-10",
        },
        signal: expect.any(AbortSignal) as AbortSignal,
      });
    }
  });

  it("preserves case and slash components in explicit refs and verifies a full SHA", async () => {
    upstream
      .mockResolvedValueOnce(ref("refs/heads/Release/2026.11", branchSha))
      .mockResolvedValueOnce(Response.json({ sha: tagSha }))
      .mockResolvedValueOnce(tips(["main", tagSha]));
    await request(app)
      .post(endpoint)
      .send({
        ...input,
        base: "refs/heads/Release/2026.11",
        head: tagSha.toUpperCase(),
      })
      .expect(200, { repositoryUrl, baseSha: branchSha, headSha: tagSha });
    expectedPaths(
      "/git/ref/heads/Release/2026.11",
      "/git/commits/" + tagSha,
      "/branches?per_page=100",
    );
  });

  it("verifies an older commit through the default branch without fetching a changed-file page", async () => {
    upstream
      .mockResolvedValueOnce(Response.json({ sha: tagSha }))
      .mockResolvedValueOnce(tips(["another", tagObjectSha], ["main", branchSha]))
      .mockResolvedValueOnce(ancestry(tagSha, tagSha))
      .mockResolvedValueOnce(ref("refs/tags/v1", tagSha));

    await request(app)
      .post(endpoint)
      .send({ ...input, base: tagSha })
      .expect(200, { repositoryUrl, baseSha: tagSha, headSha: tagSha });
    expectedPaths(
      "/git/commits/" + tagSha,
      "/branches?per_page=100",
      `/compare/${tagSha}...${branchSha}?per_page=1&page=2`,
      "/git/ref/tags/v1",
    );
  });

  it("accepts a commit reachable from a public tag when the branches diverge", async () => {
    upstream
      .mockResolvedValueOnce(Response.json({ sha: tagSha }))
      .mockResolvedValueOnce(tips(["main", branchSha]))
      .mockResolvedValueOnce(ancestry(tagSha, tagObjectSha, "diverged"))
      .mockResolvedValueOnce(tips(["release", nestedTagSha]))
      .mockResolvedValueOnce(ancestry(tagSha, tagSha));

    await request(app)
      .post(endpoint)
      .send({ ...input, base: tagSha, head: tagSha })
      .expect(200, { repositoryUrl, baseSha: tagSha, headSha: tagSha });
    expectedPaths(
      "/git/commits/" + tagSha,
      "/branches?per_page=100",
      `/compare/${tagSha}...${branchSha}?per_page=1&page=2`,
      "/tags?per_page=100",
      `/compare/${tagSha}...${nestedTagSha}?per_page=1&page=2`,
    );
  });

  it("rejects a fork-only commit even when the repository-scoped Git API serves the object", async () => {
    upstream
      .mockResolvedValueOnce(Response.json({ sha: tagSha }))
      .mockResolvedValueOnce(tips(["main", branchSha]))
      .mockResolvedValueOnce(ancestry(tagSha, tagObjectSha, "diverged"))
      .mockResolvedValueOnce(tips());
    const response = await request(app)
      .post(endpoint)
      .send({ ...input, base: tagSha })
      .expect(404);
    expect(response.text).toContain("REVISION_NOT_FOUND");
  });

  it("reports inconclusive reachability when the ancestry budget is exhausted", async () => {
    const branchTips = Array.from({ length: 13 }, (_, index): [string, string] => [
      `branch-${index.toString()}`,
      index.toString(16).padStart(40, "a"),
    ]);
    upstream
      .mockResolvedValueOnce(Response.json({ sha: tagSha }))
      .mockResolvedValueOnce(tips(...branchTips));
    for (let index = 0; index < 12; index++) {
      upstream.mockResolvedValueOnce(ancestry(tagSha, tagObjectSha, "diverged"));
    }
    upstream.mockResolvedValueOnce(tips());

    const response = await request(app)
      .post(endpoint)
      .send({ ...input, base: tagSha })
      .expect(422);
    expect(response.text).toContain("REVISION_VERIFICATION_LIMIT");
    expect(upstream).toHaveBeenCalledTimes(16);
  });

  it("rejects conflicting ancestry metadata", async () => {
    upstream
      .mockResolvedValueOnce(Response.json({ sha: tagSha }))
      .mockResolvedValueOnce(tips(["main", branchSha]))
      .mockResolvedValueOnce(ancestry(tagSha, tagSha, "diverged"));

    await request(app)
      .post(endpoint)
      .send({ ...input, base: tagSha })
      .expect(502);
  });

  it("peels a bare annotated tag through nested tag objects and resolves identical selections once", async () => {
    upstream
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(ref("refs/tags/v1", tagObjectSha, "tag"))
      .mockResolvedValueOnce(annotatedTag(tagObjectSha, nestedTagSha, "tag"))
      .mockResolvedValueOnce(annotatedTag(nestedTagSha, tagSha));

    await request(app)
      .post(endpoint)
      .send({ ...input, base: "v1", head: "v1" })
      .expect(200, { repositoryUrl, baseSha: tagSha, headSha: tagSha });
    expectedPaths(
      "/git/ref/heads/v1",
      "/git/ref/tags/v1",
      "/git/tags/" + tagObjectSha,
      "/git/tags/" + nestedTagSha,
    );
  });

  it("reports ambiguity even when both refs point to the same commit", async () => {
    upstream
      .mockResolvedValueOnce(ref("refs/heads/main", branchSha))
      .mockResolvedValueOnce(ref("refs/tags/main", branchSha));

    await request(app)
      .post(endpoint)
      .send(input)
      .expect(422, {
        error: {
          code: "AMBIGUOUS_REVISION",
          message:
            "Could not resolve base. Both a branch and a tag match. Use refs/heads/<name> or refs/tags/<name>.",
        },
      });
    expectedPaths("/git/ref/heads/main", "/git/ref/tags/main");
  });

  it.each(["main", "refs/heads/main", "refs/tags/main", tagSha])(
    "reports a missing %s",
    async (base) => {
      upstream.mockImplementation(() => Promise.resolve(new Response(null, { status: 404 })));
      await request(app)
        .post(endpoint)
        .send({ ...input, base })
        .expect(404, {
          error: {
            code: "REVISION_NOT_FOUND",
            message: "Could not resolve base. Check that it exists in the selected repository.",
          },
        });
      expect(upstream).toHaveBeenCalledTimes(base === "main" ? 3 : 2);
    },
  );

  it("identifies head failures and withholds the successful base SHA", async () => {
    upstream
      .mockResolvedValueOnce(ref("refs/heads/main", branchSha))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    await request(app)
      .post(endpoint)
      .send({ ...input, base: "refs/heads/main" })
      .expect(404, {
        error: {
          code: "REVISION_NOT_FOUND",
          message: "Could not resolve head. Check that it exists in the selected repository.",
        },
      });
  });

  it("handles an empty Git repository", async () => {
    upstream.mockResolvedValueOnce(
      Response.json({ message: "Git Repository is empty." }, { status: 409 }),
    );
    await request(app)
      .post(endpoint)
      .send({ ...input, base: "refs/heads/main" })
      .expect(404);
    expectedPaths("/git/ref/heads/main");
  });

  it.each(["tree", "blob"])("rejects an annotated tag targeting a %s", async (type) => {
    upstream
      .mockResolvedValueOnce(ref("refs/tags/v1", tagObjectSha, "tag"))
      .mockResolvedValueOnce(annotatedTag(tagObjectSha, tagSha, type));
    const response = await request(app)
      .post(endpoint)
      .send({ ...input, base: "refs/tags/v1" })
      .expect(422);
    expect(response.text).toContain("REVISION_NOT_A_COMMIT");
  });

  it.each([
    ["refs/heads/main", () => ref("refs/heads/main-new", branchSha)],
    ["refs/heads/main", () => ref("refs/heads/Main", branchSha)],
    ["refs/heads/main", () => ref("refs/heads/main", "../secret")],
    ["refs/heads/main", () => ref("refs/heads/main", tagObjectSha, "tag")],
    ["refs/heads/main", () => Response.json([{ ref: "refs/heads/main" }])],
    ["refs/heads/main", () => new Response("{secret")],
    ["refs/heads/main", () => new Response(Uint8Array.of(0xff))],
    ["refs/heads/main", () => Response.json({ message: "secret" }, { status: 409 })],
    [branchSha, () => Response.json({ sha: tagSha })],
  ] as const)("rejects an invalid GitHub response for %s", async (base, createResponse) => {
    upstream.mockResolvedValueOnce(createResponse());
    const response = await request(app)
      .post(endpoint)
      .send({ ...input, base })
      .expect(502);
    expect(response.text).toContain("GITHUB_UNAVAILABLE");
    expect(response.text).not.toContain("secret");
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it.each([
    () => annotatedTag(nestedTagSha, tagSha),
    () => annotatedTag(tagObjectSha, tagObjectSha, "tag"),
    () => new Response(null, { status: 404 }),
  ])("rejects an inconsistent annotated tag object", async (createResponse) => {
    upstream
      .mockResolvedValueOnce(ref("refs/tags/v1", tagObjectSha, "tag"))
      .mockResolvedValueOnce(createResponse());
    await request(app)
      .post(endpoint)
      .send({ ...input, base: "refs/tags/v1" })
      .expect(502);
    expectedPaths("/git/ref/tags/v1", "/git/tags/" + tagObjectSha);
  });

  it("limits the number of tag objects it follows", async () => {
    const objects = Array.from({ length: 9 }, (_, index) => index.toString(16).padStart(40, "a"));
    upstream.mockResolvedValueOnce(ref("refs/tags/v1", objects[0], "tag"));
    for (const [index, target] of objects.slice(1).entries()) {
      upstream.mockResolvedValueOnce(annotatedTag(objects[index], target, "tag"));
    }

    await request(app)
      .post(endpoint)
      .send({ ...input, base: "refs/tags/v1" })
      .expect(502);
    expectedPaths("/git/ref/tags/v1", ...objects.slice(0, 8).map((sha) => "/git/tags/" + sha));
  });

  it.each([
    [403, { "retry-after": "60" }, 503, "GITHUB_RATE_LIMITED"],
    [429, {}, 503, "GITHUB_RATE_LIMITED"],
    [403, {}, 404, "PUBLIC_REPOSITORY_UNAVAILABLE"],
    [302, { location: "http://127.0.0.1/secret" }, 422, "REPOSITORY_REDIRECTED"],
    [500, {}, 502, "GITHUB_UNAVAILABLE"],
  ] as const)(
    "fails closed when the other namespace returns %i",
    async (status, headers, expected, code) => {
      upstream
        .mockResolvedValueOnce(ref("refs/heads/main", branchSha))
        .mockResolvedValueOnce(new Response("secret", { status, headers: { ...headers } }));

      const response = await request(app).post(endpoint).send(input).expect(expected);
      expect(response.text).toContain(code);
      expect(response.text).not.toContain("secret");
      expectedPaths("/git/ref/heads/main", "/git/ref/tags/main");
    },
  );

  it("recognizes a headerless secondary rate limit from GitHub", async () => {
    upstream.mockResolvedValueOnce(
      Response.json(
        { message: "You have exceeded a secondary rate limit. secret" },
        { status: 403 },
      ),
    );
    const response = await request(app)
      .post(endpoint)
      .send({ ...input, base: "refs/heads/main" })
      .expect(503);
    expect(response.text).toContain("GITHUB_RATE_LIMITED");
    expect(response.text).not.toContain("secret");
  });

  it("sanitizes network errors", async () => {
    const log = vi.spyOn(console, "error");
    upstream.mockRejectedValueOnce(new Error("secret"));
    const response = await request(app)
      .post(endpoint)
      .send({ ...input, base: "refs/heads/main" })
      .expect(502);
    expect(response.text).not.toContain("secret");
    expect(log).not.toHaveBeenCalled();
  });

  it("cancels an oversized streaming response", async () => {
    const chunk = new Uint8Array(128 * 1024 + 1);
    const cancel = vi.fn();
    upstream.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(chunk);
            controller.enqueue(chunk);
          },
          cancel,
        }),
      ),
    );
    await request(app)
      .post(endpoint)
      .send({ ...input, base: "refs/heads/main" })
      .expect(502);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("returns a timeout if reading the response body exceeds the comparison deadline", async () => {
    const controller = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(controller.signal);
    upstream.mockImplementationOnce(() =>
      Promise.resolve(
        new Response(
          new ReadableStream({
            pull(stream) {
              const reason = new Error("secret");
              controller.abort(reason);
              stream.error(reason);
            },
          }),
        ),
      ),
    );

    const response = await request(app)
      .post(endpoint)
      .send({ ...input, base: "refs/heads/main" })
      .expect(504);
    expect(response.text).toContain("GITHUB_TIMEOUT");
    expect(response.text).not.toContain("secret");
    expectedPaths("/git/ref/heads/main");
  });

  it("stops at public repository verification", async () => {
    upstream
      .mockReset()
      .mockResolvedValueOnce(Response.json({ ...metadata, private: true, visibility: "private" }));
    const response = await request(app).post(endpoint).send(input).expect(404);
    expect(response.text).toContain("PUBLIC_REPOSITORY_UNAVAILABLE");
    expectedPaths();
  });

  it.each([
    { repositoryUrl: "https://github.com/octocat/%2e%2e" },
    { repositoryUrl: "https://127.0.0.1/owner/repo" },
    { base: "refs/heads/../../secret" },
    { head: "refs/tags/release%2Fsecret" },
  ])("rejects invalid input before any upstream requests", async (changes) => {
    await request(app)
      .post(endpoint)
      .send({ ...input, ...changes })
      .expect(400);
    expect(upstream).not.toHaveBeenCalled();
  });
});
