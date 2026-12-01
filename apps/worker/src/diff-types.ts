import type { RepositoryFile } from "@impactlens/code-analyzer";
import type { PinnedComparison } from "@impactlens/shared/analysis";

export type { PinnedComparison };

export type ExactDiff = PinnedComparison & {
  /** All changed paths are accounted for. Per-file line omissions are explicit. */
  complete: true;
  files: ChangedFile[];
};

export type FileVersion = {
  /** Repository-relative Git path. Treat as data, never as a local filename. */
  path: string;
  objectId: string;
  mode: "100644" | "100755" | "120000" | "160000";
  /** A gitlink references a commit and has no blob size. */
  bytes: number | null;
};

export type LineRange = {
  /** One-based starting line, or the number of preceding lines for a zero-length range. */
  start: number;
  count: number;
};

export type DiffHunk = {
  old: LineRange;
  new: LineRange;
};

type LineOmission = "binary" | "non_utf8" | "oversized" | "non_regular_file";

type LineDiff =
  | { status: "available"; additions: number; deletions: number; hunks: DiffHunk[] }
  | { status: "omitted"; reason: LineOmission };

type AnalysisEligibility =
  | { status: "eligible" }
  | { status: "skipped"; reason: LineOmission | "unsupported_extension" | "generated" };

export type TreeChange =
  | { kind: "added"; old: null; new: FileVersion }
  | { kind: "deleted"; old: FileVersion; new: null }
  | { kind: "modified"; old: FileVersion; new: FileVersion }
  | { kind: "renamed"; old: FileVersion; new: FileVersion; similarity: number };

export type ChangedFile = TreeChange & { lines: LineDiff; analysis: AnalysisEligibility };

type SourceOmissionReason =
  | "non-regular-file"
  | "unsafe-path"
  | "path-limit"
  | "generated"
  | "file-size-limit"
  | "file-count-limit"
  | "tree-size-limit"
  | "binary"
  | "non-utf8"
  | "incompatible-line-endings";

export type RevisionSources = {
  files: readonly RepositoryFile[];
  omissions: readonly { path: string; reason: SourceOmissionReason }[];
  otherFiles: number;
};

const errorMessages = {
  INVALID_COMPARISON: "Use a canonical public GitHub repository URL and two pinned commit SHAs.",
  DIFF_BUSY: "The worker is already comparing a repository.",
  REPOSITORY_LIMIT: "The selected revisions exceed the repository size or file count limit.",
  DIFF_LIMIT: "The selected revisions exceed the diff size or changed path limit.",
  DIFF_TIMEOUT: "The comparison exceeded the time limit.",
  GIT_FAILED: "Git could not retrieve or read the selected commits within the worker limits.",
  GIT_TRANSIENT: "GitHub could not serve the selected commits.",
  INCOMPLETE_DIFF: "The selected commits could not be compared completely.",
  UNSUPPORTED_PATH: "The repository contains a path the worker cannot represent safely.",
  WORKSPACE_FAILED: "The worker could not prepare or clean up the temporary workspace.",
} as const;

export class DiffError extends Error {
  constructor(readonly code: keyof typeof errorMessages) {
    super(errorMessages[code]);
    this.name = "DiffError";
  }
}
