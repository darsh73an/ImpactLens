import type { ExactDiff } from "../../../worker/src/diff-types";
import type { ImpactReport, ImpactRevision } from "../../../worker/src/impact-report";

import { record } from "./analysis-client";
import type { AnalysisJob } from "./analysis-client";
import { comparisonSummary } from "./comparison-summary";

export type { ImpactRevision };
export type Side = keyof ImpactReport["revisions"];
export type Witness = ImpactRevision["affectedSymbols"][number]["shortestPath"];
export type Finding = ImpactRevision["affectedSymbols"][number];
export type EvidenceNode = ImpactRevision["evidence"]["nodes"][number];
export type EvidenceEdge = ImpactRevision["evidence"]["edges"][number];
export type Endpoint = ImpactRevision["affectedEndpoints"][number];

// Older saved reports predate one or more of these stages.
export type SavedImpactReport = Omit<
  ImpactReport,
  "riskFactors" | "riskAssessment" | "testRecommendations"
> &
  Partial<Pick<ImpactReport, "riskFactors" | "riskAssessment" | "testRecommendations">>;

export const sides = ["head", "base"] as const;

export function readSavedReport(job: AnalysisJob) {
  const summary = comparisonSummary(job);
  if (!summary || !record(job.result)) return null;
  const { result } = job;
  if (summary.staticComplete === null) {
    return { kind: "diff" as const, files: result.files as ExactDiff["files"] };
  }
  const { revisions } = result;
  if (
    !record(revisions) ||
    !sides.every((side) => {
      const revision = revisions[side];
      return (
        record(revision) &&
        revision.commitSha === (side === "base" ? job.baseSha : job.headSha) &&
        record(revision.summary) &&
        record(revision.inputs) &&
        record(revision.observations) &&
        record(revision.evidence) &&
        Array.isArray(revision.evidence.nodes) &&
        Array.isArray(revision.evidence.edges) &&
        [
          "changedModules",
          "changedSymbols",
          "affectedFiles",
          "affectedSymbols",
          "affectedEndpoints",
          "mappingOmissions",
          "skipped",
          "diagnostics",
        ].every((key) => Array.isArray(revision[key]))
      );
    })
  )
    return null;
  // The local API serves the worker's persisted, versioned report.
  return { kind: "impact" as const, data: result as unknown as SavedImpactReport };
}

export function sourceHref(
  job: Pick<AnalysisJob, "repositoryUrl" | "baseSha" | "headSha">,
  side: Side,
  path: string,
  first?: number,
  last = first,
) {
  const parts = path.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) return null;
  let encoded;
  try {
    encoded = parts.map((part) => encodeURIComponent(part)).join("/");
  } catch {
    return null;
  }
  const fragment =
    first && Number.isSafeInteger(first) && first > 0
      ? `#L${String(first)}${last && last > first ? `-L${String(last)}` : ""}`
      : "";
  const sha = side === "base" ? job.baseSha : job.headSha;
  return `${job.repositoryUrl}/blob/${sha}/${encoded}${fragment}`;
}

export function humanize(value: string) {
  return value.replaceAll(/[-_]/g, " ").replace(/^./, (initial) => initial.toUpperCase());
}

const usageLabels: Record<Finding["usage"], string> = {
  runtime: "Runtime",
  "type-only": "Type-only",
  "runtime-unconfirmed": "Runtime unconfirmed",
};

export function usageLabel(usage: Finding["usage"]) {
  return usageLabels[usage];
}

export function nodeName(node: EvidenceNode) {
  if (node.kind === "module") return node.path.split("/").at(-1) ?? node.path;
  // Some valid string-named declarations contain control characters.
  const name = node.symbol.name.replace(
    // eslint-disable-next-line no-control-regex
    /[\u0000-\u001f\u007f-\u009f]/g,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  return name || "(empty name)";
}

export function indexEvidence(revision: Pick<ImpactRevision, "evidence">) {
  return {
    nodes: new Map(revision.evidence.nodes.map((node) => [node.id, node])),
    edges: new Map(revision.evidence.edges.map((step) => [step.edge.id, step])),
  };
}

export type EvidenceIndex = ReturnType<typeof indexEvidence>;

const findingPointer =
  /^\/revisions\/(head|base)\/(changedModules|changedSymbols|affectedSymbols|affectedFiles|affectedEndpoints)\/(0|[1-9]\d*)$/;

export const contractPointer =
  /^\/riskFactors\/A\/evidence\/routeSurface\/(added|removed)\/(0|[1-9]\d*)$/;

export function readFinding(report: SavedImpactReport, pointer: string) {
  const match = findingPointer.exec(pointer);
  if (!match) return null;
  const side = match[1] as Side;
  const kind = match[2] as
    "changedModules" | "changedSymbols" | "affectedSymbols" | "affectedFiles" | "affectedEndpoints";
  const index = Number(match[3]);
  const entry = report.revisions[side][kind].at(index);
  if (!entry) return null;
  return { side, kind, index, label: "route" in entry ? entry.route.path : entry.path };
}
