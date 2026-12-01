import type { AnalysisErrorCode } from "@impactlens/shared/analysis";

import { DiffError } from "./diff-types.js";

export class ReportLimitError extends Error {}

export function classifyAnalysisFailure(error: unknown): {
  code: AnalysisErrorCode;
  retry: boolean;
} {
  if (error instanceof ReportLimitError) return { code: "REPORT_LIMIT", retry: false };
  if (!(error instanceof DiffError) || error.code === "DIFF_BUSY") {
    return { code: "ANALYSIS_UNAVAILABLE", retry: true };
  }
  return { code: error.code, retry: error.code === "GIT_TRANSIENT" };
}
