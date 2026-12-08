import type { RouteIndex } from "@impactlens/code-analyzer";

import { publicRouteKey, routeSurfaceChanges } from "./comparison-route-impact.js";
import type { ChangedFile } from "./diff-types.js";
import type { ImpactRevision } from "./impact-report.js";
import type { recommendRegressionTests } from "./test-recommendations.js";

const sides = ["base", "head"] as const;
type Revisions<Value> = Record<(typeof sides)[number], Value>;

function factor<Evidence>(
  points: number | null,
  reasons: string[],
  explanation: string,
  evidence: Evidence,
) {
  return {
    score: points === null || reasons.length ? null : Math.min(points, 100),
    reasons,
    explanation,
    evidence,
  };
}

function impactEvidence(revision: ImpactRevision) {
  let maxRuntimeDepth = 0;
  for (const findings of [revision.affectedSymbols, revision.affectedFiles]) {
    for (const finding of findings) {
      if (finding.usage === "runtime") {
        const { distance } = finding.runtimePath ?? finding.shortestPath;
        maxRuntimeDepth = Math.max(maxRuntimeDepth, distance);
      }
    }
  }
  const { affectedSymbols, affectedFiles, endpoints, observations } = revision.summary;
  return { affectedSymbols, affectedFiles, endpoints, maxRuntimeDepth, observations };
}

/** Derive factors only from the canonical Git diff and validated revision projections. */
export function calculateRiskFactors(
  files: readonly ChangedFile[],
  revisions: Revisions<ImpactRevision>,
  completeSourceCoverage: Revisions<boolean>,
  routes?: Revisions<RouteIndex>,
  testGap?: ReturnType<typeof recommendRegressionTests>["gap"],
) {
  let additions = 0;
  let deletions = 0;
  let lineDiffsAvailable = 0;
  for (const file of files) {
    if (file.lines.status !== "available") continue;
    lineDiffsAvailable++;
    additions += file.lines.additions;
    deletions += file.lines.deletions;
  }
  const lineDiffsOmitted = files.length - lineDiffsAvailable;
  const unscannedChanges = files.filter(
    ({ analysis, lines }) => analysis.status === "skipped" || lines.status === "omitted",
  ).length;
  const C = factor(
    additions + deletions,
    lineDiffsOmitted ? ["line-diff-omitted"] : [],
    "One point per verified added or deleted line, capped at 100. All verified text changes count. See files for the Git ranges and any line omissions.",
    { changedFiles: files.length, lineDiffsAvailable, lineDiffsOmitted, additions, deletions },
  );

  const dependencyReasons: string[] = [];
  const contractReasons: string[] = [];
  if (unscannedChanges) {
    dependencyReasons.push("changed-files-outside-analysis");
    contractReasons.push("changed-files-outside-analysis");
  }
  const confirmedEndpoints = new Set<string>();
  let runtimeFindings = 0;
  let typeOnlyFindings = 0;
  let maxRuntimeDepth = 0;
  let unresolvedObservations = 0;
  let uncertainRouteSurface = 0;
  const impact = { base: impactEvidence(revisions.base), head: impactEvidence(revisions.head) };
  for (const side of sides) {
    const revision = revisions[side];
    if (files.length) {
      if (!revision.graph) {
        dependencyReasons.push(`${side}-analysis-unavailable`);
        contractReasons.push(`${side}-analysis-unavailable`);
      } else {
        if (
          !completeSourceCoverage[side] ||
          revision.mappingOmissions.some(
            ({ reason }) => reason === "not-indexed" || reason === "index-skipped",
          )
        ) {
          dependencyReasons.push(`${side}-source-coverage-incomplete`);
          contractReasons.push(`${side}-source-coverage-incomplete`);
        }
        if (!revision.traversal?.complete) dependencyReasons.push(`${side}-traversal-incomplete`);
      }
      if (revision.summary.endpoints.indeterminate) {
        dependencyReasons.push(`${side}-endpoint-impact-indeterminate`);
      }
    }
    for (const { route, status } of revision.affectedEndpoints) {
      if (status !== "indeterminate") confirmedEndpoints.add(publicRouteKey(route));
    }
    const { affectedSymbols, affectedFiles, maxRuntimeDepth: depth, observations } = impact[side];
    runtimeFindings += affectedSymbols.runtime + affectedFiles.runtime;
    typeOnlyFindings += affectedSymbols.typeOnly + affectedFiles.typeOnly;
    maxRuntimeDepth = Math.max(maxRuntimeDepth, depth);
    unresolvedObservations +=
      observations.unresolved + observations.dynamic + observations.ambiguous;
    for (const { reason } of routes?.[side].routeObservations ?? []) {
      if (reason !== "handler" && reason !== "middleware-order" && reason !== "middleware-path") {
        uncertainRouteSurface++;
      }
    }
  }
  const dependencyPoints =
    2 * runtimeFindings + typeOnlyFindings + maxRuntimeDepth + 5 * confirmedEndpoints.size;
  if (files.length && dependencyPoints === 0 && unresolvedObservations) {
    dependencyReasons.push("no-confirmed-impact-with-unresolved-observations");
  }
  const D = factor(
    dependencyPoints,
    dependencyReasons,
    "Two points per runtime symbol or file finding, one per type-only finding, one per hop of the deepest confirmed shortest runtime path, and five per distinct affected public method/path per framework, capped at 100. Symbols and files are counted per revision. Runtime-unconfirmed findings and indeterminate endpoints supply no points. Revision findings carry the witnesses and coverage details.",
    { revisions: impact, maxRuntimeDepth, confirmedEndpoints: confirmedEndpoints.size },
  );

  // Surface comparison is independent of reverse BFS and its traversal limits.
  const delta = !files.length
    ? { added: [], removed: [] }
    : routes && routeSurfaceChanges(files, routes.base, routes.head);
  const confirmedRemovals = new Set(
    revisions.base.affectedEndpoints
      .filter(({ status }) => status === "removed")
      .map(({ route }) => publicRouteKey(route)),
  );
  const surface = delta && {
    added: delta.added,
    removed: delta.removed.map((removal) => ({
      ...removal,
      confirmed: !!removal.edit && confirmedRemovals.has(publicRouteKey(removal)),
    })),
  };
  if (
    surface?.removed.some((entry) => entry.edit && !entry.confirmed) &&
    !contractReasons.length &&
    !uncertainRouteSurface
  )
    contractReasons.push("removal-indeterminate");
  if (files.length && uncertainRouteSurface) contractReasons.push("route-surface-uncertain");
  const deltas = surface ? [...surface.added, ...surface.removed] : [];
  const anchoredChanges = deltas.filter(({ edit }) => edit !== null).length;
  if (anchoredChanges !== deltas.length)
    contractReasons.push("route-surface-delta-without-git-edit");
  const A = factor(
    20 * anchoredChanges,
    contractReasons,
    "Twenty points per added or removed statically recognized Express or Next.js public method/path shape with a Git-backed registration or mount edit, capped at 100. A method or path replacement counts as one removal and one addition. Explicit handlers covered by another supported registration or implicit method do not count as removals. Each removal records its own confirmation evidence.",
    {
      routeSurface: surface ?? null,
      anchoredChanges: surface ? anchoredChanges : null,
      uncertainRouteSurface: surface ? uncertainRouteSurface : null,
    },
  );

  return {
    C,
    D,
    T: testGap
      ? factor(
          testGap.targets.length
            ? (100 * testGap.withoutConfirmedLink) / testGap.targets.length
            : null,
          testGap.reasons,
          "Percentage of changed or affected head runtime source symbols without a confirmed direct static test dependency, when analysis is complete and at least one symbol is linked. This measures a static evidence gap.",
          {
            eligibleSymbols: testGap.targets.length,
            linkedSymbols: testGap.linked,
            withoutConfirmedLink: testGap.withoutConfirmedLink,
            findings: "/testRecommendations/gap/targets",
          },
        )
      : factor(
          null,
          ["test-evidence-unavailable"],
          "Linked test and coverage evidence is unavailable.",
          null,
        ),
    A,
    H: factor(
      null,
      ["historical-evidence-unavailable"],
      "Reliable historical failure evidence is unavailable.",
      null,
    ),
  };
}
