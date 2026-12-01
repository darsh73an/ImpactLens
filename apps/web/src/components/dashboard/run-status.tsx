import type { AnalysisJob } from "../../lib/analysis-client";

const statusLabels = {
  queued: "Queued",
  processing: "Processing",
  completed: "Completed",
  failed: "Failed",
} satisfies Record<AnalysisJob["status"], string>;

export function RunStatus({ status }: { status: AnalysisJob["status"] }) {
  return (
    <span className="status-pill" data-status={status}>
      <span className="status-dot" />
      {statusLabels[status]}
    </span>
  );
}
