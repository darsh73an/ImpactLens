export type CommitSha = string;

export interface HealthResponse {
  status: "ok";
}

export type AnalysisJobResponse = {
  id: string;
  repositoryUrl: string;
  baseSha: CommitSha;
  headSha: CommitSha;
  analyzerVersion: string;
  configHash: string;
  generation: number;
  previousRunId: string | null;
  status: "queued" | "processing" | "completed" | "failed";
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
