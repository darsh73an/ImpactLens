import type { RunGit } from "./diff-git.js";
import { DiffError } from "./diff-types.js";
import type { FileVersion, TreeChange } from "./diff-types.js";

export const diffLimits = {
  treeBytes: 128 * 1024 * 1024,
  treeFiles: 10_000,
  treeOutputBytes: 8 * 1024 * 1024,
  changedPaths: 1_000,
  blobBytes: 512 * 1024,
  patchBytes: 2 * 1024 * 1024,
  hunks: 20_000,
};

const treeEntry = /^(100644|100755|120000|160000) (blob|commit) ([0-9a-f]{40}) +([0-9]+|-)$/;
const rawEntry = /^:([0-7]{6}) ([0-7]{6}) ([0-9a-f]{40}) ([0-9a-f]{40}) (.+)$/;
const zeroId = "0".repeat(40);

export function decodeUtf8(data: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
}

export function assertComplete(condition: unknown): asserts condition {
  if (!condition) throw new DiffError("INCOMPLETE_DIFF");
}

function fields(output: Buffer) {
  if (!output.length) return [];
  assertComplete(output.at(-1) === 0);
  try {
    return decodeUtf8(output.subarray(0, -1)).split("\0");
  } catch {
    throw new DiffError("UNSUPPORTED_PATH");
  }
}

function readPath(path: string) {
  if (
    path
      .split("/")
      .some((segment) => !segment || [".", "..", ".git"].includes(segment.toLowerCase()))
  ) {
    throw new DiffError("UNSUPPORTED_PATH");
  }
  return path;
}

async function readTree(run: RunGit, sha: string, limits: Readonly<typeof diffLimits>) {
  const output = await run(
    ["ls-tree", "-r", "-l", "-z", "--full-tree", sha],
    limits.treeOutputBytes,
    "REPOSITORY_LIMIT",
  );
  const tree = new Map<string, FileVersion>();
  let bytesTotal = 0;
  for (const record of fields(output)) {
    const tab = record.indexOf("\t");
    assertComplete(tab !== -1);
    const path = readPath(record.slice(tab + 1));
    const entry = treeEntry.exec(record.slice(0, tab));
    assertComplete(entry && !tree.has(path));
    const [, mode, type, oid, size] = entry;
    const gitlink = mode === "160000";
    assertComplete(gitlink ? type === "commit" && size === "-" : type === "blob" && size !== "-");
    const bytes = gitlink ? null : Number(size);
    assertComplete(bytes === null || Number.isSafeInteger(bytes));
    bytesTotal += bytes ?? 0;
    if (tree.size >= limits.treeFiles || bytesTotal > limits.treeBytes) {
      throw new DiffError("REPOSITORY_LIMIT");
    }
    tree.set(path, { path, mode: mode as FileVersion["mode"], objectId: oid, bytes });
  }
  return tree;
}

function changedPaths(tree: Map<string, FileVersion>, other: Map<string, FileVersion>) {
  const paths = new Set<string>();
  for (const [path, entry] of tree) {
    const match = other.get(path);
    if (match?.objectId !== entry.objectId || match.mode !== entry.mode) paths.add(path);
  }
  return paths;
}

function consume(
  path: string,
  mode: string,
  oid: string,
  tree: Map<string, FileVersion>,
  remaining: Set<string>,
) {
  const entry = tree.get(path);
  assertComplete(entry && entry.mode === mode && entry.objectId === oid && remaining.delete(path));
  return entry;
}

export async function readTreeChanges(
  run: RunGit,
  baseSha: string,
  headSha: string,
  limits: Readonly<typeof diffLimits>,
): Promise<TreeChange[]> {
  return (await readComparisonTrees(run, baseSha, headSha, limits)).changes;
}

export async function readComparisonTrees(
  run: RunGit,
  baseSha: string,
  headSha: string,
  limits: Readonly<typeof diffLimits>,
) {
  // ls-tree accepts other tree-ish objects. Verify SHA identities and object types first.
  for (const sha of new Set([baseSha, headSha])) {
    const type = await run(["cat-file", "-t", sha], 16);
    assertComplete(type.toString("ascii") === "commit\n");
  }
  const base = await readTree(run, baseSha, limits);
  if (headSha === baseSha) return { base, head: base, changes: [] };
  const head = await readTree(run, headSha, limits);
  const oldPaths = changedPaths(base, head);
  const newPaths = changedPaths(head, base);
  const changed = new Set([...oldPaths, ...newPaths]);
  if (changed.size > limits.changedPaths) throw new DiffError("DIFF_LIMIT");

  const raw = fields(
    await run(
      [
        "diff-tree",
        "--no-commit-id",
        "--raw",
        "--abbrev=40",
        "--no-ext-diff",
        "--no-textconv",
        "--ignore-submodules=none",
        "--find-renames=50%",
        `-l${String(limits.changedPaths)}`,
        "-r",
        "-z",
        baseSha,
        headSha,
        "--",
      ],
      limits.treeOutputBytes,
      "DIFF_LIMIT",
    ),
  );
  const changes: TreeChange[] = [];
  for (let index = 0; index < raw.length;) {
    const record = rawEntry.exec(raw.at(index++) ?? "");
    const path = raw.at(index++);
    assertComplete(record && path !== undefined);
    const [, oldMode, newMode, oldId, newId, status] = record;
    switch (status) {
      case "A":
        assertComplete(oldMode === "000000" && oldId === zeroId && !base.has(path));
        changes.push({
          kind: "added",
          old: null,
          new: consume(path, newMode, newId, head, newPaths),
        });
        break;
      case "D":
        assertComplete(newMode === "000000" && newId === zeroId && !head.has(path));
        changes.push({
          kind: "deleted",
          old: consume(path, oldMode, oldId, base, oldPaths),
          new: null,
        });
        break;
      case "M":
      case "T":
        changes.push({
          kind: "modified",
          old: consume(path, oldMode, oldId, base, oldPaths),
          new: consume(path, newMode, newId, head, newPaths),
        });
        break;
      default: {
        const destination = raw.at(index++);
        const similarity = Number(status.slice(1));
        assertComplete(/^R[0-9]{3}$/.test(status) && similarity >= 50 && similarity <= 100);
        assertComplete(
          destination !== undefined &&
            path !== destination &&
            !head.has(path) &&
            !base.has(destination),
        );
        changes.push({
          kind: "renamed",
          old: consume(path, oldMode, oldId, base, oldPaths),
          new: consume(destination, newMode, newId, head, newPaths),
          similarity,
        });
      }
    }
  }
  assertComplete(!oldPaths.size && !newPaths.size);
  return { base, head, changes };
}
