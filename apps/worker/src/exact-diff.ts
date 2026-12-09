import { withGitWorkspace } from "./diff-git.js";
import type { RunGit } from "./diff-git.js";
import { readLineChanges } from "./diff-lines.js";
import { diffLimits, readComparisonTrees } from "./diff-tree.js";
import { DiffError } from "./diff-types.js";
import type { ExactDiff, FileVersion, PinnedComparison } from "./diff-types.js";

export { DiffError } from "./diff-types.js";
export type {
  ChangedFile,
  DiffHunk,
  ExactDiff,
  FileVersion,
  LineRange,
  PinnedComparison,
} from "./diff-types.js";

const canonicalGitHubUrl =
  /^https:\/\/github\.com\/[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/([a-z0-9_.-]{1,100})$/;

function isCommitSha(value: unknown): value is string {
  return typeof value === "string" && value.length === 40 && /^[0-9a-f]{40}$/.test(value);
}

export function isPinnedComparison(input: unknown): input is PinnedComparison {
  if (typeof input !== "object" || !input || !("repositoryUrl" in input)) return false;
  if (typeof input.repositoryUrl !== "string") return false;

  const match = canonicalGitHubUrl.exec(input.repositoryUrl);
  const name = match?.[1];
  return (
    match?.[0] === input.repositoryUrl &&
    !!name &&
    name !== "." &&
    name !== ".." &&
    !name.endsWith(".git") &&
    "baseSha" in input &&
    isCommitSha(input.baseSha) &&
    "headSha" in input &&
    isCommitSha(input.headSha)
  );
}

let comparing = false;

/** Read only the exact Git objects in one isolated workspace. */
export async function withPinnedComparison<T>(
  input: PinnedComparison,
  consume: (
    run: RunGit,
    diff: ExactDiff,
    trees: { base: ReadonlyMap<string, FileVersion>; head: ReadonlyMap<string, FileVersion> },
  ) => Promise<T>,
  workspace: typeof withGitWorkspace = withGitWorkspace,
): Promise<T> {
  if (!isPinnedComparison(input)) throw new DiffError("INVALID_COMPARISON");
  const standalone = workspace === withGitWorkspace;
  if (standalone && comparing) throw new DiffError("DIFF_BUSY");
  const { repositoryUrl, baseSha, headSha } = input;

  if (standalone) comparing = true;
  try {
    return await workspace(async (run) => {
      await run(
        [
          "fetch",
          "--quiet",
          "--depth=1",
          "--keep",
          "--no-tags",
          "--no-recurse-submodules",
          "--no-auto-maintenance",
          "--no-write-fetch-head",
          `${repositoryUrl}.git`,
          ...new Set([baseSha, headSha]),
        ],
        0,
      );
      const { base, head, changes } = await readComparisonTrees(run, baseSha, headSha, diffLimits);
      const files = await readLineChanges(run, changes, diffLimits);
      return consume(
        run,
        { repositoryUrl, baseSha, headSha, complete: true, files },
        { base, head },
      );
    });
  } catch (error) {
    if (error instanceof DiffError) throw error;
    throw new DiffError("GIT_FAILED");
  } finally {
    if (standalone) comparing = false;
  }
}

export function comparePinnedRevisions(
  input: PinnedComparison,
  workspace?: typeof withGitWorkspace,
): Promise<ExactDiff> {
  return withPinnedComparison(input, (_run, diff) => Promise.resolve(diff), workspace);
}
