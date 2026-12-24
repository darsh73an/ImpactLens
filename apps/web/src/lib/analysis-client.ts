import type {
  AnalysisHistoryResponse,
  AnalysisJobResponse,
  HistoryFilters,
  RepositorySelection,
  RevisionNamespace,
  RevisionPage,
} from "@impactlens/shared";

export type AnalysisJob = AnalysisJobResponse;
export type AnalysisHistory = AnalysisHistoryResponse;
export type ComparisonInput = { repositoryUrl: string; base: string; head: string };

const repositoryUrlPattern = /^https:\/\/github\.com\/[a-z0-9-]+\/[a-z0-9._-]+$/i;
const endpoint = "/api/v1/analyses";
export const analysisAuthEvent = "impactlens:analysis-auth";
export const runIdPattern = /^analysis-[0-9a-f]{64}(?![\s\S])/;

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isPending(job: AnalysisJob) {
  return job.status === "queued" || job.status === "processing";
}

function jobTimestamp(job: AnalysisJob) {
  const timestamp = Date.parse(job.updatedAt);
  return Number.isNaN(timestamp) ? -Infinity : timestamp;
}

export function preferFreshJob(known: AnalysisJob, incoming: AnalysisJob) {
  const lastUpdate = jobTimestamp(known);
  const incomingUpdate = jobTimestamp(incoming);
  if (lastUpdate !== incomingUpdate) return lastUpdate > incomingUpdate ? known : incoming;
  return !isPending(known) && isPending(incoming) ? known : incoming;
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

async function request(path: string, signal: AbortSignal, options?: RequestInit): Promise<unknown> {
  const response = await fetch(`${endpoint}${path}`, {
    ...options,
    signal,
    cache: "no-store",
  });
  if (response.status === 204) return;
  const data: unknown = await response.json().catch(() => undefined);
  if (response.ok) return data;
  if (
    record(data) &&
    record(data.error) &&
    typeof data.error.message === "string" &&
    typeof data.error.code === "string"
  ) {
    if (
      (response.status === 401 || data.error.code === "ACCOUNT_DISABLED") &&
      typeof window !== "undefined" &&
      !signal.aborted
    ) {
      window.dispatchEvent(new CustomEvent(analysisAuthEvent, { detail: data.error.code }));
    }
    throw new AnalysisRequestError(data.error.message, data.error.code);
  }
  throw new AnalysisRequestError("The local API request failed. Try again.", "REQUEST_FAILED");
}

function jsonPost(input: Record<string, string | number>): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  };
}

function validRevision(value: unknown) {
  return (
    value === undefined ||
    (record(value) &&
      (value.kind === "branch" || value.kind === "tag" || value.kind === "commit") &&
      typeof value.label === "string" &&
      value.label.length > 0 &&
      value.label.length <= 255)
  );
}

function readJob(data: unknown): AnalysisJob {
  if (
    !record(data) ||
    typeof data.id !== "string" ||
    !runIdPattern.test(data.id) ||
    typeof data.repositoryUrl !== "string" ||
    !repositoryUrlPattern.test(data.repositoryUrl) ||
    !validRevision(data.baseRevision) ||
    !validRevision(data.headRevision) ||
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
  const data = await request("/validate", signal, jsonPost(input));
  if (!record(data) || typeof data.repositoryUrl !== "string") invalidResponse();
  return data.repositoryUrl;
}

export async function getRepository(
  repositoryUrl: string,
  signal: AbortSignal,
): Promise<RepositorySelection> {
  const data = await request("/repository", signal, jsonPost({ repositoryUrl }));
  if (
    !record(data) ||
    typeof data.repositoryUrl !== "string" ||
    !repositoryUrlPattern.test(data.repositoryUrl) ||
    typeof data.owner !== "string" ||
    typeof data.name !== "string" ||
    (data.defaultBranch !== null && typeof data.defaultBranch !== "string")
  )
    invalidResponse();
  return {
    repositoryUrl: data.repositoryUrl,
    owner: data.owner,
    name: data.name,
    defaultBranch: data.defaultBranch,
  };
}

export async function getRevisions(
  repositoryUrl: string,
  namespace: RevisionNamespace,
  page: number,
  signal: AbortSignal,
): Promise<RevisionPage> {
  const data = await request("/revisions", signal, jsonPost({ repositoryUrl, namespace, page }));
  if (
    !record(data) ||
    !Array.isArray(data.names) ||
    !data.names.every((name): name is string => typeof name === "string") ||
    (data.nextPage !== null && data.nextPage !== page + 1) ||
    typeof data.limited !== "boolean" ||
    typeof data.empty !== "boolean"
  )
    invalidResponse();
  return { names: data.names, nextPage: data.nextPage, limited: data.limited, empty: data.empty };
}

export async function getRecentRepositories(signal: AbortSignal): Promise<string[]> {
  const data = await request("/repositories", signal);
  if (
    !record(data) ||
    !Array.isArray(data.repositories) ||
    !data.repositories.every(
      (url): url is string => typeof url === "string" && repositoryUrlPattern.test(url),
    )
  )
    invalidResponse();
  return data.repositories;
}

export async function submitComparison(input: ComparisonInput, signal: AbortSignal) {
  return readJob(await request("", signal, jsonPost(input)));
}

export async function rerunAnalysis(source: AnalysisJob, signal: AbortSignal) {
  const job = readJob(
    await request(`/${encodeURIComponent(source.id)}/rerun`, signal, jsonPost({})),
  );
  if (
    job.previousRunId !== source.id ||
    job.generation <= source.generation ||
    job.repositoryUrl !== source.repositoryUrl ||
    job.baseSha !== source.baseSha ||
    job.headSha !== source.headSha
  ) {
    invalidResponse();
  }
  return job;
}

export async function deleteAnalysis(id: string, signal: AbortSignal) {
  const data = await request(`/${encodeURIComponent(id)}`, signal, {
    method: "DELETE",
    headers: { "X-Confirm-Delete": "true" },
  });
  if (data !== undefined) invalidResponse();
}

export async function getAnalysisStatus(id: string, signal: AbortSignal) {
  const job = readJob(await request(`/${encodeURIComponent(id)}/status`, signal));
  if (job.id !== id || job.result !== undefined) invalidResponse();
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
  filters: HistoryFilters = {},
): Promise<AnalysisHistory> {
  const query = new URLSearchParams();
  if (cursor) query.set("cursor", cursor);
  if (filters.repositoryUrl) query.set("repositoryUrl", filters.repositoryUrl);
  if (filters.status) query.set("status", filters.status);
  const data = await request(query.size ? `?${query}` : "", signal);
  if (
    !record(data) ||
    !Array.isArray(data.analyses) ||
    (data.nextCursor !== null &&
      (typeof data.nextCursor !== "string" || !runIdPattern.test(data.nextCursor)))
  )
    invalidResponse();
  return { analyses: data.analyses.map(readJob), nextCursor: data.nextCursor };
}
