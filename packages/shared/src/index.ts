export type CommitSha = string;

export interface HealthResponse {
  status: "ok";
}

export type AnalysisStatus = "queued" | "processing" | "completed" | "failed";
export type RevisionKind = "branch" | "tag" | "commit";
export type RevisionLabel = { kind: RevisionKind; label: string };
export type RepositorySelection = {
  repositoryUrl: string;
  owner: string;
  name: string;
  defaultBranch: string | null;
};
export type RevisionNamespace = "branches" | "tags";
export type RevisionPage = {
  names: string[];
  nextPage: number | null;
  limited: boolean;
  empty: boolean;
};
export type HistoryFilters = { repositoryUrl?: string; status?: AnalysisStatus };

export type AnalysisJobResponse = {
  id: string;
  repositoryUrl: string;
  baseSha: CommitSha;
  headSha: CommitSha;
  baseRevision?: RevisionLabel;
  headRevision?: RevisionLabel;
  analyzerVersion: string;
  configHash: string;
  generation: number;
  previousRunId: string | null;
  status: AnalysisStatus;
  attempts: number;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  error: { code: string; message: string } | null;
  result?: unknown;
};

export type AnalysisHistoryResponse = {
  analyses: Omit<AnalysisJobResponse, "result">[];
  nextCursor: string | null;
};
