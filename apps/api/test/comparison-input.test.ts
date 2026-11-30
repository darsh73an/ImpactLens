import { describe, expect, it } from "vitest";

import { comparisonInputSchema } from "../src/comparison-input.js";

const validInput = {
  repositoryUrl: "https://github.com/Octo-Org/Example_Repo.git/",
  base: "refs/heads/Release/Current",
  head: "refs/tags/v1.2.3",
};

describe("comparison input", () => {
  it("normalizes a GitHub URL and keeps the case of branch and tag names", () => {
    expect(comparisonInputSchema.parse(validInput)).toEqual({
      repositoryUrl: {
        fullName: "octo-org/example_repo",
        url: "https://github.com/octo-org/example_repo",
      },
      base: { kind: "branch", value: "Release/Current" },
      head: { kind: "tag", value: "v1.2.3" },
    });
  });

  it("accepts a bare name and normalizes a full SHA", () => {
    expect(
      comparisonInputSchema.parse({
        repositoryUrl: "HTTPS://GITHUB.COM/Owner/.github",
        base: "feature/my-branch",
        head: "ABCDEF0123456789ABCDEF0123456789ABCDEF01",
      }),
    ).toEqual({
      repositoryUrl: { fullName: "owner/.github", url: "https://github.com/owner/.github" },
      base: { kind: "name", value: "feature/my-branch" },
      head: { kind: "commit", value: "abcdef0123456789abcdef0123456789abcdef01" },
    });
  });

  it.each([
    "http://github.com/owner/repo",
    "ssh://git@github.com/owner/repo",
    "git@github.com:owner/repo.git",
    "file:///owner/repo",
    "//github.com/owner/repo",
    "https://localhost/owner/repo",
    "https://169.254.169.254/owner/repo",
    "https://github.com.evil.example/owner/repo",
    "https://github.com./owner/repo",
    "https://%67ithub.com/owner/repo",
    "https://github.com:443/owner/repo",
    "https://github.com:8080/owner/repo",
    "https://github.com@localhost/owner/repo",
    "https://user:secret@github.com/owner/repo",
    "https://@github.com/owner/repo",
    "https://github.com/owner",
    "https://github.com/owner/repo/tree/main",
    "https://github.com/owner/repo?query",
    "https://github.com/owner/repo#fragment",
    "https://github.com/owner/repo//",
    "https://github.com/owner/..",
    "https://github.com/owner/..git",
    "https://github.com/owner/repo.git.git",
    "https://github.com/other/../owner/repo",
    "https://github.com/owner/%2e%2e",
    "https://github.com/owner/repo%2fextra",
    "https://github.com/owner/repo\\extra",
    "https://git\thub.com/owner/repo",
    "https://github.com/owner/repo\n",
    "https://github.com/owner/repo;command",
    `https://github.com/owner/${"r".repeat(101)}`,
  ])("rejects an unsupported repository URL (%j)", (repositoryUrl) => {
    expect(comparisonInputSchema.safeParse({ ...validInput, repositoryUrl }).success).toBe(false);
  });

  it.each([
    "",
    "HEAD",
    "deadbeef",
    `${"a".repeat(39)}\n`,
    `refs/heads/${"a".repeat(256)}`,
    "refs/pull/1/head",
    "refs/tags/",
    "main~2",
    "main^{commit}",
    "main@{1}",
    "main:package.json",
    "--help",
    "-tag",
    "../main",
    "release/../main",
    "release//main",
    "release/.hidden",
    "release/main.lock/child",
    "release/main.",
    "release/main/",
    "release%2fmain",
    "main;command",
    "main\ncommand",
    " main",
  ])("rejects malformed or unsafe revision input (%j)", (head) => {
    expect(comparisonInputSchema.safeParse({ ...validInput, head }).success).toBe(false);
  });

  it("allows a hexadecimal name when the caller qualifies it", () => {
    expect(comparisonInputSchema.parse({ ...validInput, head: "refs/tags/deadbeef" }).head).toEqual(
      {
        kind: "tag",
        value: "deadbeef",
      },
    );
  });
});
