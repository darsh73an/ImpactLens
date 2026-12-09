import { record } from "./analysis-client";
import type { AnalysisJob } from "./analysis-client";

const severities = ["Low", "Moderate", "High", "Critical", "Insufficient evidence"] as const;
type Severity = (typeof severities)[number];

function isSeverity(value: unknown): value is Severity {
  return severities.some((severity) => severity === value);
}

function inRange(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max;
}

export function comparisonSummary(job: AnalysisJob) {
  const { result } = job;
  if (
    job.status !== "completed" ||
    !record(result) ||
    result.repositoryUrl !== job.repositoryUrl ||
    result.baseSha !== job.baseSha ||
    result.headSha !== job.headSha ||
    !Array.isArray(result.files)
  )
    return null;

  const legacy =
    job.analyzerVersion === "exact-diff-v1" &&
    result.complete === true &&
    result.reportVersion === undefined;
  const impact =
    (result.reportVersion === "impact-report-v1" ||
      result.reportVersion === "impact-report-v2" ||
      result.reportVersion === "impact-report-v3" ||
      result.reportVersion === "impact-report-v4") &&
    result.runId === job.id &&
    result.analyzerVersion === job.analyzerVersion &&
    result.configHash === job.configHash &&
    result.exactDiffComplete === true &&
    typeof result.complete === "boolean";
  if (!legacy && !impact) return null;

  const risk = impact && record(result.riskAssessment) ? result.riskAssessment : null;
  const coverage = risk && record(risk.evidenceCoverage) ? risk.evidenceCoverage : null;
  const skipped = result.files.filter(
    (file: unknown) =>
      record(file) &&
      ((record(file.analysis) && file.analysis.status === "skipped") ||
        (record(file.lines) && file.lines.status === "omitted")),
  ).length;
  return {
    changedFiles: result.files.length,
    skipped,
    staticComplete: impact ? result.complete === true : null,
    score: inRange(risk?.score, 100) ? risk.score : null,
    severity: isSeverity(risk?.severity) ? risk.severity : null,
    coverage: inRange(coverage?.ratio, 1) ? coverage.ratio : null,
    partialCoverage: coverage?.status === "partial",
  };
}
