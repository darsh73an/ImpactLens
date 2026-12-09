import type { AnalysisHistoryResponse, AnalysisJobResponse } from "@impactlens/shared";

export type AnalysisJob = AnalysisJobResponse;
export type AnalysisHistory = AnalysisHistoryResponse;
export type ComparisonInput = { repositoryUrl: string; base: string; head: string };

const endpoint = "/api/v1/analyses";
export const runIdPattern = /^analysis-[0-9a-f]{64}(?![\s\S])/;

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isPending(job: AnalysisJob) {
  return job.status === "queued" || job.status === "processing";
}

export class AnalysisRequestError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

function invalidResponse(): never {
  throw new AnalysisRequestError(
    "The local API returned an unexpected response.",
    "INVALID_RESPONSE",
  );
}

async function request(
  path: string,
  signal: AbortSignal,
  input?: ComparisonInput | Record<string, never>,
): Promise<unknown> {
  const response = await fetch(`${endpoint}${path}`, {
    signal,
    cache: "no-store",
    ...(input && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
  });
  const data: unknown = await response.json().catch(() => undefined);
  if (response.ok) return data;
  if (response.status === 401 && typeof window !== "undefined") {
    window.location.replace("/sign-in");
  }
  if (
    record(data) &&
    record(data.error) &&
    typeof data.error.message === "string" &&
    typeof data.error.code === "string"
  ) {
    throw new AnalysisRequestError(data.error.message, data.error.code);
  }
  throw new AnalysisRequestError("The local API request failed. Try again.", "REQUEST_FAILED");
}

function readJob(data: unknown): AnalysisJob {
  if (
    !record(data) ||
    typeof data.id !== "string" ||
    !runIdPattern.test(data.id) ||
    typeof data.repositoryUrl !== "string" ||
    !/^https:\/\/github\.com\/[a-z0-9-]+\/[a-z0-9._-]+$/i.test(data.repositoryUrl) ||
    typeof data.baseSha !== "string" ||
    typeof data.headSha !== "string" ||
    !/^[0-9a-f]{40}$/.test(data.baseSha) ||
    !/^[0-9a-f]{40}$/.test(data.headSha) ||
    typeof data.status !== "string" ||
    !["queued", "processing", "completed", "failed"].includes(data.status) ||
    typeof data.attempts !== "number" ||
    typeof data.configHash !== "string" ||
    typeof data.analyzerVersion !== "string" ||
    typeof data.generation !== "number" ||
    !Number.isSafeInteger(data.generation) ||
    data.generation < 1 ||
    (data.previousRunId !== null &&
      (typeof data.previousRunId !== "string" || !runIdPattern.test(data.previousRunId))) ||
    typeof data.createdAt !== "string" ||
    !Number.isFinite(Date.parse(data.createdAt)) ||
    typeof data.updatedAt !== "string" ||
    (data.startedAt !== null && typeof data.startedAt !== "string") ||
    (data.finishedAt !== null && typeof data.finishedAt !== "string") ||
    (data.error !== null &&
      (!record(data.error) ||
        typeof data.error.code !== "string" ||
        typeof data.error.message !== "string"))
  )
    invalidResponse();
  return data as AnalysisJob;
}

export async function validateComparison(input: ComparisonInput, signal: AbortSignal) {
  const data = await request("/validate", signal, input);
  if (!record(data) || typeof data.repositoryUrl !== "string") invalidResponse();
  return data.repositoryUrl;
}

export async function submitComparison(input: ComparisonInput, signal: AbortSignal) {
  return readJob(await request("", signal, input));
}

export async function rerunAnalysis(source: AnalysisJob, signal: AbortSignal) {
  const job = readJob(await request(`/${encodeURIComponent(source.id)}/rerun`, signal, {}));
  if (
    job.previousRunId !== source.id ||
    job.generation !== source.generation + 1 ||
    job.repositoryUrl !== source.repositoryUrl ||
    job.baseSha !== source.baseSha ||
    job.headSha !== source.headSha
  ) {
    invalidResponse();
  }
  return job;
}

export async function getAnalysis(id: string, signal: AbortSignal) {
  const job = readJob(await request(`/${encodeURIComponent(id)}`, signal));
  if (job.id !== id) invalidResponse();
  return job;
}

export async function getHistory(
  cursor: string | null,
  signal: AbortSignal,
): Promise<AnalysisHistory> {
  const data = await request(cursor ? `?cursor=${encodeURIComponent(cursor)}` : "", signal);
  if (
    !record(data) ||
    !Array.isArray(data.analyses) ||
    (data.nextCursor !== null &&
      (typeof data.nextCursor !== "string" || !runIdPattern.test(data.nextCursor)))
  )
    invalidResponse();
  return { analyses: data.analyses.map(readJob), nextCursor: data.nextCursor };
}
