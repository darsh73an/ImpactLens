import type { RunGit } from "./diff-git.js";
import { assertComplete, decodeUtf8, diffLimits } from "./diff-tree.js";
import { DiffError } from "./diff-types.js";
import type { ChangedFile, DiffHunk, FileVersion, LineRange, TreeChange } from "./diff-types.js";

const emptyBlob = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";
const hunkHeader = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: [^\n]*)?$/;
const noNewline = "\\ No newline at end of file";
const sourceExtension = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const generatedName =
  /(?:\.(?:generated|gen|min)\.[^/]+|(?:^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock))$/;
const generatedHeader = /^\s*(?:\/\/|\/\*|\*|#)\s*(?:@generated\b|code generated\b.*do not edit)/im;

export function isGeneratedFile(path: string, text = "") {
  return generatedName.test(path) || generatedHeader.test(text.slice(0, 2048));
}

function range(start: string, count = "1"): LineRange {
  const result = { start: Number(start), count: Number(count) };
  assertComplete(
    Number.isSafeInteger(result.start) &&
      Number.isSafeInteger(result.count) &&
      (result.count === 0 || result.start >= 1),
  );
  return result;
}

function splitSource(text: string) {
  // Keep the terminators so a CRLF or missing final newline remains observable.
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

export function parseLineDiff(patch: Buffer, oldBlob: Buffer, newBlob: Buffer, maxHunks: number) {
  // Compare bytes so even a function label cut mid-character by Git remains parseable.
  const oldLines = splitSource(oldBlob.toString("latin1"));
  const newLines = splitSource(newBlob.toString("latin1"));
  const hunks: DiffHunk[] = [];
  let additions = 0;
  let deletions = 0;
  let oldIndex = 0;
  let newIndex = 0;

  function checkUnchanged(oldEnd: number, newEnd: number) {
    assertComplete(
      oldEnd >= oldIndex &&
        newEnd >= newIndex &&
        oldEnd <= oldLines.length &&
        newEnd <= newLines.length &&
        oldEnd - oldIndex === newEnd - newIndex,
    );
    while (oldIndex < oldEnd) assertComplete(oldLines[oldIndex++] === newLines[newIndex++]);
  }

  if (patch.length) {
    const records = patch.toString("latin1").split("\n");
    assertComplete(records.pop() === "");
    // The diff runs on two blob IDs. Git emits four file header records before its first hunk.
    assertComplete(
      records[0]?.startsWith("diff --git ") &&
        records[1]?.startsWith("index ") &&
        records[2]?.startsWith("--- ") &&
        records[3]?.startsWith("+++ ") &&
        records.length > 4,
    );
    for (let index = 4; index < records.length;) {
      const header = hunkHeader.exec(records[index++]);
      assertComplete(header);
      const old = range(header[1], header[2]);
      const next = range(header[3], header[4]);
      assertComplete(old.count || next.count);
      checkUnchanged(old.start - Number(old.count > 0), next.start - Number(next.count > 0));
      const oldEnd = oldIndex + old.count;
      const newEnd = newIndex + next.count;
      assertComplete(oldEnd <= oldLines.length && newEnd <= newLines.length);

      while (oldIndex < oldEnd || newIndex < newEnd) {
        const line = records.at(index++);
        assertComplete(line !== undefined);
        const prefix = line[0];
        assertComplete(
          (prefix === "-" && oldIndex < oldEnd) || (prefix === "+" && newIndex < newEnd),
        );
        const expected = prefix === "-" ? oldLines[oldIndex++] : newLines[newIndex++];
        const hasFinalNewline = records[index] !== noNewline;
        if (!hasFinalNewline) index++;
        assertComplete(line.slice(1) + (hasFinalNewline ? "\n" : "") === expected);
      }

      if (hunks.length >= maxHunks) throw new DiffError("DIFF_LIMIT");
      hunks.push({ old, new: next });
      deletions += old.count;
      additions += next.count;
    }
  }
  // A valid-looking prefix, including an empty patch, cannot hide an omitted change.
  checkUnchanged(oldLines.length, newLines.length);
  return { status: "available" as const, additions, deletions, hunks };
}

function omitted(
  change: TreeChange,
  reason: Extract<ChangedFile["lines"], { status: "omitted" }>["reason"],
): ChangedFile {
  return {
    ...change,
    lines: { status: "omitted", reason },
    analysis: { status: "skipped", reason },
  };
}

async function readBlob(run: RunGit, version: FileVersion | null) {
  if (!version) return Buffer.alloc(0);
  assertComplete(version.bytes !== null);
  const blob = await run(["cat-file", "blob", version.objectId], version.bytes);
  assertComplete(blob.length === version.bytes);
  return blob;
}

function eligibility(
  change: TreeChange,
  oldText: string,
  newText: string,
): ChangedFile["analysis"] {
  const sides = [
    { file: change.old, text: oldText },
    { file: change.new, text: newText },
  ];
  const sources = sides.filter(({ file }) => file && sourceExtension.test(file.path));
  if (
    sides.some(({ file }) => file && isGeneratedFile(file.path)) ||
    sources.some(({ file, text }) => file && isGeneratedFile(file.path, text))
  ) {
    return { status: "skipped", reason: "generated" };
  }
  return sources.length
    ? { status: "eligible" }
    : { status: "skipped", reason: "unsupported_extension" };
}

export async function readLineChanges(
  run: RunGit,
  changes: TreeChange[],
  limits: Readonly<typeof diffLimits>,
): Promise<ChangedFile[]> {
  let remainingHunks = limits.hunks;
  const files: ChangedFile[] = [];
  let hasEmptyBlob = false;
  for (const change of changes) {
    if (
      [change.old, change.new].some(
        (file) => file && (file.mode === "120000" || file.mode === "160000"),
      )
    ) {
      files.push(omitted(change, "non_regular_file"));
      continue;
    }
    if (Math.max(change.old?.bytes ?? 0, change.new?.bytes ?? 0) > limits.blobBytes) {
      files.push(omitted(change, "oversized"));
      continue;
    }

    const oldBlob = await readBlob(run, change.old);
    const oldId = change.old?.objectId ?? emptyBlob;
    const newId = change.new?.objectId ?? emptyBlob;
    const newBlob = oldId === newId ? oldBlob : await readBlob(run, change.new);
    if (oldBlob.includes(0) || newBlob.includes(0)) {
      files.push(omitted(change, "binary"));
      continue;
    }

    let oldText: string;
    let newText: string;
    try {
      oldText = decodeUtf8(oldBlob);
      newText = decodeUtf8(newBlob);
    } catch {
      files.push(omitted(change, "non_utf8"));
      continue;
    }

    let lines: ChangedFile["lines"] = {
      status: "available",
      additions: 0,
      deletions: 0,
      hunks: [],
    };
    if (oldId !== newId) {
      if (!hasEmptyBlob && (oldId === emptyBlob || newId === emptyBlob)) {
        const result = await run(["hash-object", "-w", "--stdin"], 41);
        assertComplete(result.toString("ascii") === `${emptyBlob}\n`);
        hasEmptyBlob = true;
      }
      const patch = await run(
        [
          "diff",
          "--text",
          "--no-color",
          "--no-ext-diff",
          "--no-textconv",
          "--no-indent-heuristic",
          "--diff-algorithm=myers",
          "--inter-hunk-context=0",
          "--unified=0",
          oldId,
          newId,
          "--",
        ],
        limits.patchBytes,
        "DIFF_LIMIT",
      );
      lines = parseLineDiff(patch, oldBlob, newBlob, remainingHunks);
      remainingHunks -= lines.hunks.length;
    }
    files.push({ ...change, lines, analysis: eligibility(change, oldText, newText) });
  }
  return files;
}
