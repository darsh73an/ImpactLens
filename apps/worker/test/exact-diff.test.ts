import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, mkdir, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import * as gitWorkspace from "../src/diff-git.js";
import { createGitRunner, gitLimits, withGitWorkspace } from "../src/diff-git.js";
import { parseLineDiff, readLineChanges } from "../src/diff-lines.js";
import { diffLimits, readTreeChanges } from "../src/diff-tree.js";
import { comparePinnedRevisions } from "../src/exact-diff.js";

const { blobBytes } = diffLimits;
const sha = "a".repeat(40);
const same = { status: "available", additions: 0, deletions: 0, hunks: [] };
const hunk = (oldStart: number, oldCount: number, newStart: number, newCount: number) => ({
  old: { start: oldStart, count: oldCount },
  new: { start: newStart, count: newCount },
});
const lineDiff = (additions: number, deletions: number, ...hunks: ReturnType<typeof hunk>[]) => ({
  status: "available",
  additions,
  deletions,
  hunks,
});
const oddPath = "- leading\tline\nbreak-é.ts";

let workspace: string;
let source: string;
let bare: string;
let root: string;
let base: string;
let head: string;
let sameTree: string;
let run: ReturnType<typeof createGitRunner>;

function git(directory: string, args: string[]) {
  return execFileSync("/usr/bin/git", args, {
    cwd: directory,
    encoding: "utf8",
    env: {
      PATH: "/usr/bin:/bin",
      HOME: workspace,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Diff Fixture",
      GIT_AUTHOR_EMAIL: "diff@example.test",
      GIT_COMMITTER_NAME: "Diff Fixture",
      GIT_COMMITTER_EMAIL: "diff@example.test",
    },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function put(path: string, value: string | Buffer) {
  return writeFile(join(source, path), value);
}

function commit(subject: string) {
  git(source, ["add", "-A", "--", "."]);
  git(source, ["commit", "--quiet", "-m", subject]);
  return git(source, ["rev-parse", "HEAD"]);
}

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), "impactlens-diff-test-"));
  source = join(workspace, "source");
  bare = join(workspace, "bare");
  await mkdir(source);
  await mkdir(bare);
  git(source, ["init", "--quiet", "--initial-branch=main", "--template="]);

  await mkdir(join(source, "file"));
  await Promise.all([
    put("edit.ts", "one\ntwo\nthree\nfour\nfive\n"),
    put("deleted.js", "old one\nold two\n"),
    put(
      "move.ts",
      Array.from({ length: 12 }, (_, i) => `export const item${String(i)} = ${String(i)};\n`).join(
        "",
      ),
    ),
    put("same-name.js", "export const same = 'exact rename';\n"),
    put("binary.ts", Buffer.concat([Buffer.alloc(9_000, 65), Buffer.from([0, 2])])),
    put("rename-binary.dat", Buffer.from([0, 4, 5])),
    put("oversized.js", Buffer.alloc(blobBytes + 1, 65)),
    put("mode.ts", "export const executable = true;\n"),
    put("crlf.ts", "\uFEFFfirst\r\nlast\r\n"),
    put("notes.md", "old documentation\n"),
    put("named.generated.ts", "export const generated = 1;\n"),
    put("header.js", "// @generated\nexport const generated = 1;\n"),
    put("typechange.ts", "export const gone = 1;\n"),
    put("start.ts", "anchor\nend\n"),
    put("file/old.ts", "const previous = 1234;\n"),
  ]);
  root = commit("fixture root");

  await put("base-only.ts", "export const divergent = true;\n");
  await put("edit.ts", "one\nbase edit\nthree\nfour\nfive\n");
  base = commit("base branch only");
  git(source, ["switch", "--quiet", "--detach", root]);

  await rename(join(source, "move.ts"), join(source, "moved.ts"));
  await rename(join(source, "same-name.js"), join(source, "new-name.js"));
  await rename(join(source, "rename-binary.dat"), join(source, "renamed.dat"));
  await rm(join(source, "deleted.js"));
  await rm(join(source, "typechange.ts"));
  await rm(join(source, "file"), { recursive: true });
  await Promise.all([
    put("added.tsx", "first\nsecond"),
    put("edit.ts", "one\nhead edit\nthree\nfour\nfive\nsix\n"),
    put(
      "moved.ts",
      Array.from(
        { length: 12 },
        (_, i) => `export const item${String(i)} = ${String(i === 6 ? 60 : i)};\n`,
      ).join(""),
    ),
    put("binary.ts", Buffer.from([0, 3])),
    put("oversized.js", "now small\n"),
    put("notes.md", "new documentation\n"),
    put("named.generated.ts", "export const generated = 2;\n"),
    put("header.js", "// @generated\nexport const generated = 2;\n"),
    put("crlf.ts", "\uFEFFfirst\r\nlast\n"),
    put("start.ts", "prepend\nanchor\nend\n"),
    put("empty.ts", ""),
    put("encoding.ts", Buffer.from([0xe9, 0x0a])),
    put(oddPath, "export {};\n"),
    put(".gitattributes", "*.ts -diff filter=fixture merge=fixture\n"),
    put("file", "a file at a directory path on the other side\n"),
    chmod(join(source, "mode.ts"), 0o755),
    symlink("/should-never-be-read", join(source, "typechange.ts")),
  ]);
  git(source, ["add", "-A", "--", "."]);
  git(source, ["update-index", "--add", "--cacheinfo", `160000,${root},submodule.ts`]);
  git(source, ["commit", "--quiet", "-m", "divergent head"]);
  head = git(source, ["rev-parse", "HEAD"]);
  git(source, ["commit", "--quiet", "--allow-empty", "-m", "same tree"]);
  sameTree = git(source, ["rev-parse", "HEAD"]);

  run = createGitRunner(bare, { ...gitLimits, wallTimeMs: 120_000 });
  await run(["init", "--quiet", "--bare", "--template="], 0);
  // Fixture setup uses a trusted local transport. Production only permits GitHub HTTPS.
  git(bare, ["fetch", "--quiet", "--depth=1", "--keep", source, base, head, sameTree]);
});

afterAll(async () => {
  await rm(workspace, { recursive: true, force: true });
});

describe("exact immutable tree comparison", () => {
  it("compares divergent shallow tips and preserves base-only changes", async () => {
    expect(git(source, ["merge-base", base, head])).toBe(root);
    const changes = await readTreeChanges(run, base, head, diffLimits);
    const files = await readLineChanges(run, changes, diffLimits);
    const byPath = new Map(files.map((file) => [file.new?.path ?? file.old?.path, file]));

    expect(files).toHaveLength(23);
    expect(byPath.get("base-only.ts")).toMatchObject({
      kind: "deleted",
      old: { path: "base-only.ts", mode: "100644", bytes: 31 },
      new: null,
      lines: lineDiff(0, 1, hunk(1, 1, 0, 0)),
    });
    expect(byPath.get("deleted.js")).toMatchObject({
      kind: "deleted",
      lines: lineDiff(0, 2, hunk(1, 2, 0, 0)),
    });
    expect(byPath.get("added.tsx")).toMatchObject({
      kind: "added",
      old: null,
      lines: lineDiff(2, 0, hunk(0, 0, 1, 2)),
      analysis: { status: "eligible" },
    });
    expect(byPath.get("edit.ts")).toMatchObject({
      kind: "modified",
      lines: lineDiff(2, 1, hunk(2, 1, 2, 1), hunk(5, 0, 6, 1)),
      analysis: { status: "eligible" },
    });
    expect(byPath.get("moved.ts")).toMatchObject({
      kind: "renamed",
      old: { path: "move.ts" },
      new: { path: "moved.ts" },
      lines: lineDiff(1, 1, hunk(7, 1, 7, 1)),
    });
    expect(byPath.get("moved.ts")).toHaveProperty("similarity", expect.any(Number));
    expect(byPath.get("new-name.js")).toMatchObject({
      kind: "renamed",
      old: { path: "same-name.js" },
      similarity: 100,
      lines: same,
    });
    expect(byPath.get("start.ts")?.lines).toEqual(lineDiff(1, 0, hunk(0, 0, 1, 1)));
    expect(byPath.get("crlf.ts")?.lines).toEqual(lineDiff(1, 1, hunk(2, 1, 2, 1)));
    expect(byPath.get(oddPath)?.new?.path).toBe(oddPath);
    expect(byPath.get("mode.ts")).toMatchObject({
      kind: "modified",
      old: { mode: "100644" },
      new: { mode: "100755" },
      lines: same,
    });
    expect(byPath.get("empty.ts")).toMatchObject({ kind: "added", lines: same });
    expect(byPath.get("file/old.ts")).toMatchObject({ kind: "deleted" });
    expect(byPath.get("file")).toMatchObject({ kind: "added" });
    expect(byPath.get("typechange.ts")).toMatchObject({
      kind: "modified",
      old: { mode: "100644" },
      new: { mode: "120000" },
    });
    expect(byPath.get("submodule.ts")).toMatchObject({
      kind: "added",
      new: { mode: "160000", bytes: null, objectId: root },
    });

    for (const [path, reason] of [
      ["binary.ts", "binary"],
      ["renamed.dat", "binary"],
      ["oversized.js", "oversized"],
      ["encoding.ts", "non_utf8"],
      ["typechange.ts", "non_regular_file"],
      ["submodule.ts", "non_regular_file"],
    ]) {
      expect(byPath.get(path)).toMatchObject({
        lines: { status: "omitted", reason },
        analysis: { status: "skipped", reason },
      });
    }
    for (const [path, reason] of [
      ["notes.md", "unsupported_extension"],
      ["header.js", "generated"],
      ["named.generated.ts", "generated"],
    ]) {
      expect(byPath.get(path)).toMatchObject({
        lines: lineDiff(
          1,
          1,
          hunk(path === "header.js" ? 2 : 1, 1, path === "header.js" ? 2 : 1, 1),
        ),
        analysis: { status: "skipped", reason },
      });
    }
  });

  it("reverses old and new ranges when the comparison direction is reversed", async () => {
    const files = await readLineChanges(
      run,
      await readTreeChanges(run, head, base, diffLimits),
      diffLimits,
    );
    expect(files.find((file) => file.new?.path === "edit.ts")?.lines).toEqual(
      lineDiff(1, 2, hunk(2, 1, 2, 1), hunk(6, 1, 5, 0)),
    );
  });

  it("returns an empty comparison for the same commit", async () => {
    expect(await readTreeChanges(run, head, head, diffLimits)).toEqual([]);
  });

  it("returns an empty comparison for different commits with identical trees", async () => {
    expect(head).not.toBe(sameTree);
    expect(await readTreeChanges(run, head, sameTree, diffLimits)).toEqual([]);
  });

  it("fails when an exact object is missing", async () => {
    await expect(readTreeChanges(run, base, sha, diffLimits)).rejects.toMatchObject({
      code: "GIT_FAILED",
    });
  });

  it("rejects a tree object in place of a pinned commit", async () => {
    const tree = git(source, ["rev-parse", `${head}^{tree}`]);
    await expect(readTreeChanges(run, head, tree, diffLimits)).rejects.toMatchObject({
      code: "INCOMPLETE_DIFF",
    });
  });

  it.each([
    [{ treeBytes: 1 }, "REPOSITORY_LIMIT"],
    [{ treeFiles: 1 }, "REPOSITORY_LIMIT"],
    [{ treeOutputBytes: 1 }, "REPOSITORY_LIMIT"],
    [{ changedPaths: 1 }, "DIFF_LIMIT"],
  ])("fails closed on tree limit %j", async (override, code) => {
    await expect(
      readTreeChanges(run, base, head, { ...diffLimits, ...override }),
    ).rejects.toMatchObject({ code });
  });

  it.each([{ patchBytes: 10 }, { hunks: 0 }])(
    "fails closed on patch limit %j",
    async (override) => {
      const changes = await readTreeChanges(run, base, head, diffLimits);
      await expect(
        readLineChanges(run, changes, { ...diffLimits, ...override }),
      ).rejects.toMatchObject({
        code: "DIFF_LIMIT",
      });
    },
  );

  it("detects an omitted file in a valid NUL-terminated raw diff prefix", async () => {
    const truncated: typeof run = async (args, ...limits) => {
      const result = await run(args, ...limits);
      if (args[0] !== "diff-tree") return result;
      return result.subarray(0, result.indexOf(0, result.indexOf(0) + 1) + 1);
    };
    await expect(readTreeChanges(truncated, base, head, diffLimits)).rejects.toMatchObject({
      code: "INCOMPLETE_DIFF",
    });
  });

  it("rejects a short blob before attempting to build its patch", async () => {
    const changes = await readTreeChanges(run, base, head, diffLimits);
    const added = changes.filter((file) => file.new?.path === "added.tsx");
    const truncated = vi.fn<typeof run>().mockResolvedValue(Buffer.alloc(0));
    await expect(readLineChanges(truncated, added, diffLimits)).rejects.toMatchObject({
      code: "INCOMPLETE_DIFF",
    });
    expect(truncated).toHaveBeenCalledTimes(1);
  });

  it.each(["../escape.ts", "/absolute.ts", "nested/../escape.ts", "nested/.git/config"])(
    "rejects unsafe Git paths such as %s",
    async (path) => {
      const mocked = vi.fn<typeof run>();
      mocked
        .mockResolvedValueOnce(Buffer.from("commit\n"))
        .mockResolvedValueOnce(Buffer.from(`100644 blob ${sha} 1\t${path}\0`));
      await expect(readTreeChanges(mocked, sha, sha, diffLimits)).rejects.toMatchObject({
        code: "UNSUPPORTED_PATH",
      });
    },
  );

  it("rejects non-UTF-8 paths without replacing bytes", async () => {
    const mocked = vi.fn<typeof run>();
    mocked
      .mockResolvedValueOnce(Buffer.from("commit\n"))
      .mockResolvedValueOnce(
        Buffer.concat([Buffer.from(`100644 blob ${sha} 1\t`), Buffer.from([0xff, 0])]),
      );
    await expect(readTreeChanges(mocked, sha, sha, diffLimits)).rejects.toMatchObject({
      code: "UNSUPPORTED_PATH",
    });
  });

  it("rejects an unterminated tree response", async () => {
    const mocked = vi.fn<typeof run>();
    mocked
      .mockResolvedValueOnce(Buffer.from("commit\n"))
      .mockResolvedValueOnce(Buffer.from(`100644 blob ${sha} 1\tincomplete.ts`));
    await expect(readTreeChanges(mocked, sha, sha, diffLimits)).rejects.toMatchObject({
      code: "INCOMPLETE_DIFF",
    });
  });
});

describe("patch completeness", () => {
  const headers = "diff --git a/old b/new\nindex a..b 100644\n--- a/old\n+++ b/new\n";
  const before = Buffer.from("old one\nanchor\nold two\n");
  const after = Buffer.from("new one\nanchor\nnew two\n");
  const firstHunk = "@@ -1 +1 @@\n-old one\n+new one\n";
  const secondHunk = "@@ -3 +3 @@\n-old two\n+new two\n";

  it("checks all hunks and keeps their actual line coordinates", () => {
    expect(parseLineDiff(Buffer.from(headers + firstHunk + secondHunk), before, after, 2)).toEqual(
      lineDiff(2, 2, hunk(1, 1, 1, 1), hunk(3, 1, 3, 1)),
    );
  });

  it("ignores the byte-truncated function label in a Git hunk header", () => {
    const patch = Buffer.from(
      headers + firstHunk + secondHunk.replace("@@\n", "@@ \xc3\n"),
      "latin1",
    );
    expect(parseLineDiff(patch, before, after, 2)).toEqual(
      lineDiff(2, 2, hunk(1, 1, 1, 1), hunk(3, 1, 3, 1)),
    );
  });

  it.each([
    "",
    headers + firstHunk,
    headers + firstHunk + secondHunk.slice(0, -1),
    headers + firstHunk + secondHunk.replace("+new two", "+other"),
    headers + firstHunk + secondHunk.replace("-3 +3", "-2 +3"),
    headers + firstHunk + secondHunk.replace("-3 +3", "-3,2 +3"),
    headers + firstHunk + secondHunk.replace("-3 +3", "-3,0 +3,0"),
  ])("rejects partial or malformed patches %#", (patch) => {
    expect(() => parseLineDiff(Buffer.from(patch), before, after, 2)).toThrow(
      expect.objectContaining({ code: "INCOMPLETE_DIFF" }),
    );
  });
});

describe("worker boundary and Git isolation", () => {
  it("composes the pinned fetch and tree readers through the worker entry point", async () => {
    const input = { repositoryUrl: "https://github.com/owner/repo", baseSha: base, headSha: head };
    const fixtureTransport = vi.fn<typeof run>(async (args, ...limits) =>
      args[0] === "fetch" ? Buffer.alloc(0) : run(args, ...limits),
    );
    vi.spyOn(gitWorkspace, "withGitWorkspace").mockImplementation(async (task) =>
      task(fixtureTransport),
    );

    const result = await comparePinnedRevisions(input);
    expect(result).toMatchObject({ ...input, complete: true });
    expect(result.files).toHaveLength(23);
    expect(fixtureTransport.mock.calls[0]?.[0].slice(-3)).toEqual([
      "https://github.com/owner/repo.git",
      base,
      head,
    ]);
  });

  it("fails closed on a fetch failure and releases the worker for a retry", async () => {
    const input = { repositoryUrl: "https://github.com/owner/repo", baseSha: base, headSha: base };
    const fixtureTransport = vi.fn<typeof run>(async (args, ...limits) =>
      args[0] === "fetch" ? Buffer.alloc(0) : run(args, ...limits),
    );
    vi.spyOn(gitWorkspace, "withGitWorkspace")
      .mockRejectedValueOnce(new Error("local secret, path, or upstream diagnostic"))
      .mockImplementation(async (task) => task(fixtureTransport));

    const pending = comparePinnedRevisions(input);
    await expect(comparePinnedRevisions(input)).rejects.toMatchObject({ code: "DIFF_BUSY" });
    await expect(pending).rejects.toMatchObject({
      code: "GIT_FAILED",
      message: "Git could not retrieve or read the selected commits within the worker limits.",
    });
    await expect(comparePinnedRevisions(input)).resolves.toEqual({
      ...input,
      complete: true,
      files: [],
    });
    expect(fixtureTransport.mock.calls[0]?.[0].slice(-2)).toEqual([
      "https://github.com/owner/repo.git",
      base,
    ]);
  });

  it.each([
    "http://github.com/owner/repo",
    "https://github.com.evil.test/owner/repo",
    "https://user@github.com/owner/repo",
    "https://github.com:443/owner/repo",
    "https://github.com/owner/%2e%2e",
    "https://github.com/owner/..",
    "https://github.com/owner/repo.git",
    "https://github.com/owner/repo?url=local",
    "https://github.com/owner/repo\n",
    "ext::sh -c any",
  ])("rejects invalid pinned repository URL %j", async (repositoryUrl) => {
    await expect(
      comparePinnedRevisions({ repositoryUrl, baseSha: sha, headSha: sha }),
    ).rejects.toMatchObject({
      code: "INVALID_COMPARISON",
    });
  });

  it.each(["--help", "a".repeat(39), `${sha}\n`, `${sha}^{tree}`, "master", "A".repeat(40)])(
    "rejects a noncanonical SHA %j",
    async (headSha) => {
      const repositoryUrl = "https://github.com/owner/repo";
      await expect(
        comparePinnedRevisions({ repositoryUrl, baseSha: sha, headSha }),
      ).rejects.toMatchObject({
        code: "INVALID_COMPARISON",
      });
    },
  );

  it("removes workspaces after success and failure", async () => {
    const temporaryDirs = async () =>
      (await readdir(tmpdir())).filter((name) => name.startsWith("impactlens-diff-")).sort();
    const before = await temporaryDirs();
    await withGitWorkspace(async (isolated) => {
      expect((await temporaryDirs()).length).toBe(before.length + 1);
      expect((await isolated(["rev-parse", "--is-bare-repository"], 8)).toString()).toBe("true\n");
    });
    expect(await temporaryDirs()).toEqual(before);
    await expect(
      withGitWorkspace((isolated) => isolated(["cat-file", "blob", sha], 1)),
    ).rejects.toMatchObject({
      code: "GIT_FAILED",
      message: "Git could not retrieve or read the selected commits within the worker limits.",
    });
    expect(await temporaryDirs()).toEqual(before);
  });

  it("blocks local transport even for valid object IDs", async () => {
    await expect(
      withGitWorkspace((isolated) => isolated(["fetch", source, base], 0)),
    ).rejects.toMatchObject({
      code: "GIT_FAILED",
    });
  });

  it("isolates Git from inherited repository and configuration variables", async () => {
    vi.stubEnv("GIT_DIR", source);
    vi.stubEnv("GIT_CONFIG_COUNT", "1");
    vi.stubEnv("GIT_CONFIG_KEY_0", "impactlens.marker");
    vi.stubEnv("GIT_CONFIG_VALUE_0", "ambient-configuration");
    try {
      await withGitWorkspace(async (isolated) => {
        expect((await isolated(["rev-parse", "--is-bare-repository"], 8)).toString()).toBe(
          "true\n",
        );
        await expect(isolated(["config", "--get", "impactlens.marker"], 128)).rejects.toMatchObject(
          {
            code: "GIT_FAILED",
          },
        );
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("uses a deadline shared by all Git commands", async () => {
    const expired = createGitRunner(bare, { ...gitLimits, wallTimeMs: 0 });
    await expect(expired(["version"], 100)).rejects.toMatchObject({ code: "DIFF_TIMEOUT" });
  });

  it("terminates a running Git process at its wall-time limit", async () => {
    const input = join(workspace, "blocked-input");
    execFileSync("/usr/bin/mkfifo", [input]);
    await expect(
      withGitWorkspace((isolated) => isolated(["hash-object", "--no-filters", "--", input], 41), {
        ...gitLimits,
        wallTimeMs: 250,
      }),
    ).rejects.toMatchObject({ code: "DIFF_TIMEOUT" });
  });

  it("enforces the OS file size limit during Git writes", async () => {
    await put("size-test.bin", randomBytes(4_096));
    const tip = commit("large fixture for pack size enforcement");
    git(source, ["branch", "pack-size-test", tip]);
    const smallPack = createGitRunner(source, { ...gitLimits, packBytes: 1_024 });
    await expect(smallPack(["repack", "-ad"], 0)).rejects.toMatchObject({
      code: "REPOSITORY_LIMIT",
    });
  });
});
