import { performance } from "node:perf_hooks";

type Stage = "git" | "compiler" | "graph" | "traversal" | "risk" | "report" | "snapshotLoad";
export type AnalysisTimings = Partial<
  Record<
    | Stage
    | "compilerRequests"
    | "snapshotHits"
    | "snapshotMisses"
    | "snapshotInvalid"
    | "snapshotUnavailable",
    number
  >
>;

export function recordTiming(timings: AnalysisTimings | undefined, stage: Stage, started: number) {
  if (timings) timings[stage] = (timings[stage] ?? 0) + (performance.now() - started);
}

export function timeStage<T>(timings: AnalysisTimings | undefined, stage: Stage, work: () => T): T {
  if (!timings) return work();
  const started = performance.now();
  try {
    return work();
  } finally {
    recordTiming(timings, stage, started);
  }
}
