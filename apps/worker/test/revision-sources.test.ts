import { expect, it, vi } from "vitest";

import { parserLimits, typeScriptAnalyzer } from "@impactlens/code-analyzer";

import type { RunGit } from "../src/diff-git.js";
import type { FileVersion } from "../src/diff-types.js";
import { readRevisionSources } from "../src/revision-sources.js";

const objectId = "a".repeat(40);

function file(
  path: string,
  bytes: number | null,
  mode: FileVersion["mode"] = "100644",
): FileVersion {
  return { path, bytes, mode, objectId };
}

function manifest(...entries: FileVersion[]) {
  return new Map(entries.map((entry) => [entry.path, entry]));
}

function blob(content: Buffer) {
  return Buffer.concat([
    Buffer.from(`${objectId} blob ${String(content.length)}\n`),
    content,
    Buffer.from("\n"),
  ]);
}

it("selects regular source and configuration blobs and names every relevant omission", async () => {
  const inputs = [
    Buffer.from("{}\n"),
    Buffer.from("export const x = 1;\r\n"),
    Buffer.from([0, 12]),
    Buffer.from("// @generated\nconst ignored = 1;\n"),
    Buffer.from([0xff, 0x0a]),
    Buffer.from("export const first = 1;\rexport const second = 2;\n"),
  ];
  const tree = manifest(
    file("README.md", 32),
    file("symlink.ts", 20, "120000"),
    file("submodule.ts", null, "160000"),
    file("node_modules/pretend.ts", 999),
    file("named.generated.ts", 15),
    file("a.ts", inputs[1].length),
    file("binary.ts", inputs[2].length),
    file("generated.ts", inputs[3].length),
    file("non-utf8.ts", inputs[4].length),
    file("separator.ts", inputs[5].length),
    file("large.ts", parserLimits.maxFileBytes + 1),
    file("aux.json", parserLimits.maxJsonBytes + 1),
    file("z".repeat(1_025) + ".ts", 20),
    file("unsafe\tpath.ts", 12),
    file("tsconfig.json", inputs[0].length),
  );
  const data = Buffer.concat(inputs.map(blob));
  const run = vi.fn<RunGit>().mockResolvedValue(data);
  const output = await readRevisionSources(run, tree, typeScriptAnalyzer);
  expect(run).toHaveBeenCalledExactlyOnceWith(
    ["cat-file", "--batch"],
    data.length,
    "INCOMPLETE_DIFF",
    `${objectId}\n`.repeat(inputs.length),
  );
  expect(output.files.map(({ path }) => path)).toEqual(["tsconfig.json", "a.ts"]);
  expect(output.otherFiles).toBe(2);
  expect(output.omissions).toEqual([
    { path: "aux.json", reason: "file-size-limit" },
    { path: "binary.ts", reason: "binary" },
    { path: "generated.ts", reason: "generated" },
    { path: "large.ts", reason: "file-size-limit" },
    { path: "named.generated.ts", reason: "generated" },
    { path: "non-utf8.ts", reason: "non-utf8" },
    { path: "separator.ts", reason: "incompatible-line-endings" },
    { path: "submodule.ts", reason: "non-regular-file" },
    { path: "symlink.ts", reason: "non-regular-file" },
    { path: "unsafe\tpath.ts", reason: "unsafe-path" },
    { path: "z".repeat(1_025) + ".ts", reason: "path-limit" },
  ]);
});

it("applies the file-count and byte budgets before reading blobs", async () => {
  const maxSize = parserLimits.maxFileBytes;
  const retained = parserLimits.maxTreeBytes / maxSize;
  const tree = manifest(
    ...Array.from({ length: retained + 1 }, (_, index) =>
      file(`large/${String(index).padStart(3, "0")}.ts`, maxSize),
    ),
    ...Array.from({ length: parserLimits.maxFiles }, (_, index) =>
      file(`small/${String(index).padStart(4, "0")}.ts`, 0),
    ),
  );
  const output = Buffer.concat([
    ...Array<Buffer>(retained).fill(blob(Buffer.alloc(maxSize, 65))),
    ...Array<Buffer>(parserLimits.maxFiles - retained).fill(blob(Buffer.alloc(0))),
  ]);
  const run = vi.fn<RunGit>().mockResolvedValue(output);
  const selected = await readRevisionSources(run, tree, typeScriptAnalyzer);
  expect(selected.files).toHaveLength(parserLimits.maxFiles);
  expect(selected.omissions.filter(({ reason }) => reason === "file-count-limit")).toHaveLength(
    retained,
  );
  expect(selected.omissions.filter(({ reason }) => reason === "tree-size-limit")).toEqual([
    { path: `large/${String(retained).padStart(3, "0")}.ts`, reason: "tree-size-limit" },
  ]);
  expect(run.mock.calls[0]?.[1]).toBe(output.length);
});

it("rejects truncated, misidentified or trailing Git batch output", async () => {
  const contents = blob(Buffer.from("test\n"));
  const differentId = Buffer.from(contents);
  differentId[0] = 98;
  const tree = manifest(file("actual.ts", 5));
  for (const output of [
    contents.subarray(0, -1),
    Buffer.concat([contents, Buffer.from("extra")]),
    differentId,
  ]) {
    const run = vi.fn<RunGit>().mockResolvedValue(output);
    await expect(readRevisionSources(run, tree, typeScriptAnalyzer)).rejects.toMatchObject({
      code: "INCOMPLETE_DIFF",
    });
  }
});
