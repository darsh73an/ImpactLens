import { performance } from "node:perf_hooks";

export type AnalysisTimings = Partial<
  Record<"git" | "compiler" | "graph" | "traversal" | "risk" | "report", number>
>;

export function recordTiming(
  timings: AnalysisTimings | undefined,
  stage: keyof AnalysisTimings,
  started: number,
) {
  if (timings) timings[stage] = (timings[stage] ?? 0) + (performance.now() - started);
}

export function timeStage<T>(
  timings: AnalysisTimings | undefined,
  stage: keyof AnalysisTimings,
  work: () => T,
): T {
  if (!timings) return work();
  const started = performance.now();
  try {
    return work();
  } finally {
    recordTiming(timings, stage, started);
  }
}
