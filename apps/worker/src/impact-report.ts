import { timeStage } from "./analysis-timing.js";
import type { AnalysisTimings } from "./analysis-timing.js";
import type {
  DependencyIndex,
  ParseResult,
  RouteIndex,
  SourceParseError,
} from "@impactlens/code-analyzer";
import { buildDependencyGraph, impactLimits } from "@impactlens/graph-engine";
import type {
  DependencyGraph,
  ImpactFinding,
  ImpactOptions,
  ImpactPath,
} from "@impactlens/graph-engine";
import {
  analysisIdentity,
  analysisVersion,
  usesProjectAnalysis,
  impactReportVersion,
  labelledImpactAnalysisVersion,
  labelledImpactReportVersion,
  testImpactReportVersion,
  previousImpactReportVersion,
  testImpactAnalysisVersion,
  dependencyImpactAnalysisVersion,
} from "@impactlens/shared/analysis";

import type { BindingUse, ComparisonEdge } from "./comparison-impact.js";
import { analyzeComparisonRouteImpact, publicRouteKey } from "./comparison-route-impact.js";
import type { ExactDiff, RevisionSources } from "./diff-types.js";
import { calculateRiskFactors } from "./risk-factors.js";
import { scoreRisk } from "./risk-scoring.js";
import { recommendRegressionTests } from "./test-recommendations.js";

type Side = "base" | "head";
type RouteImpact = ReturnType<typeof analyzeComparisonRouteImpact>;
type MappingOmission = RouteImpact["impact"]["omissions"][number];
type RevisionFailure = "PARSER_LIMIT" | "PARSER_TIMEOUT" | "GRAPH_LIMIT";

export type ReportRevision = {
  inputs: Omit<RevisionSources, "files"> & { selectedFiles: number };
  testFiles?: readonly string[];
  testStems?: Readonly<Record<string, string>>;
  parserLimit?: SourceParseError["limit"];
  dependencyEvidence?: DependencyIndex["dependencyEvidence"];
  bindingUses?: readonly BindingUse[];
  skipped: readonly { path: string; reason: "syntax-error" | "not-indexed" }[];
  diagnostics: ParseResult["diagnostics"];
  diagnosticsTruncated: boolean;
} & ({ graph: DependencyGraph; routes: RouteIndex } | { unavailable: RevisionFailure });

function compareText(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function coverageComplete(revision: ReportRevision) {
  return (
    "graph" in revision &&
    !revision.inputs.omissions.length &&
    !revision.skipped.length &&
    !revision.diagnosticsTruncated &&
    !revision.dependencyEvidence?.omitted &&
    !revision.diagnostics.some(({ severity }) => severity === "error" || severity === "warning")
  );
}

function emptyRevision(
  repositoryId: string,
  commitSha: string,
  configHash: string,
  reference?: RouteIndex,
) {
  const revision = { repositoryId, commitSha };
  const analyzerVersion = reference?.analyzerVersion ?? "unavailable";
  const dependencyAnalyzerVersion = reference?.dependencyAnalyzerVersion ?? "unavailable";
  const graph = buildDependencyGraph(
    {
      ...revision,
      configHash,
      symbolAnalyzerVersion: analyzerVersion,
      dependencyAnalyzerVersion,
    },
    {
      revision,
      analyzerVersion,
      dependencyAnalyzerVersion,
      files: [],
      symbols: [],
      symbolFilesSkipped: [],
      dependencies: [],
    },
  );
  return {
    graph,
    routes: {
      revision,
      analyzerVersion,
      dependencyAnalyzerVersion,
      routeAnalyzerVersion: reference?.routeAnalyzerVersion ?? "unavailable",
      routes: [],
      routeObservations: [],
    },
  };
}

function reportRevision(
  side: Side,
  commitSha: string,
  sourceRoot: string,
  revision: ReportRevision,
  result: RouteImpact,
  changedPaths: ReadonlySet<string>,
  mappingOmissions: readonly MappingOmission[],
  removalCoverageComplete: boolean,
) {
  const { changed, impact } = result.impact[side];
  const { findings, observations: routeObservations } = result.routes[side];
  const graph = "graph" in revision ? revision.graph : undefined;
  const nodeIds = new Set(changed.map(({ id }) => id));
  const edges = new Map<string, { sourcePath: string; edge: ComparisonEdge }>();
  const completeCoverage = coverageComplete(revision);

  function witness({ steps, ...path }: ImpactPath) {
    return {
      ...path,
      steps: steps.map((step) => {
        const { edge } = step;
        nodeIds.add(edge.sourceId);
        nodeIds.add(edge.targetId);
        edges.set(edge.id, step);
        return edge.id;
      }),
    };
  }

  function affected({ path, shortestPath, runtimePath }: ImpactFinding) {
    return {
      path,
      usage:
        runtimePath || shortestPath.usage === "runtime"
          ? ("runtime" as const)
          : impact.complete && completeCoverage
            ? ("type-only" as const)
            : ("runtime-unconfirmed" as const),
      shortestPath: witness(shortestPath),
      ...(runtimePath && { runtimePath: witness(runtimePath) }),
    };
  }

  const changedSymbols = changed.filter(({ kind }) => kind === "symbol");
  const changedModules = changed.filter(({ kind }) => kind === "module");
  const affectedSymbols = impact.affectedSymbols.map(affected);
  const affectedFiles = impact.affectedFiles
    .filter(({ path }) => !changedPaths.has(path))
    .map(affected);
  const affectedEndpoints = findings.map(({ handlerImpact, status, ...finding }) => {
    for (const handler of finding.route.handlers) {
      nodeIds.add(handler.symbolId);
      for (const id of handler.exportBindingIds ?? []) nodeIds.add(id);
    }
    return {
      ...finding,
      status:
        status === "removed" && !removalCoverageComplete ? ("indeterminate" as const) : status,
      ...(handlerImpact && {
        handlerImpact: {
          handler: handlerImpact.handler,
          change: handlerImpact.change,
          distance: handlerImpact.path?.distance ?? 0,
          ...(handlerImpact.path && { path: witness(handlerImpact.path) }),
        },
      }),
    };
  });

  const observations: Record<
    "unresolved" | "external" | "dynamic" | "ambiguous",
    (
      | { kind: "dependency"; sourcePath: string; observation: (typeof impact.uncertain)[number] }
      | { kind: "route"; observation: (typeof routeObservations)[number] }
    )[]
  > = { unresolved: [], external: [], dynamic: [], ambiguous: [] };
  for (const observation of impact.uncertain) {
    const node = graph?.nodes.get(observation.sourceId);
    if (!node) throw new Error("Missing dependency observation source.");
    nodeIds.add(node.id);
    observations[observation.status].push({
      kind: "dependency",
      sourcePath: node.path,
      observation,
    });
  }
  for (const observation of routeObservations) {
    observations[observation.status].push({ kind: "route", observation });
  }

  function countImpact(values: readonly ReturnType<typeof affected>[]) {
    const counts = {
      total: values.length,
      direct: 0,
      transitive: 0,
      runtime: 0,
      typeOnly: 0,
      runtimeUnconfirmed: 0,
    };
    for (const value of values) {
      counts[value.shortestPath.kind]++;
      if (value.usage === "runtime") counts.runtime++;
      else if (value.usage === "type-only") counts.typeOnly++;
      else counts.runtimeUnconfirmed++;
    }
    return counts;
  }

  return {
    commitSha,
    /** Append a segment-encoded path and optional #L<line> fragment to link to evidence. */
    sourceRoot,
    graph: graph ? { id: graph.id, contentHash: graph.contentHash, scope: graph.scope } : null,
    routeAnalyzerVersion: "routes" in revision ? revision.routes.routeAnalyzerVersion : null,
    unavailable: "unavailable" in revision ? revision.unavailable : null,
    ...(revision.parserLimit && { parserLimit: revision.parserLimit }),
    ...(revision.dependencyEvidence && { dependencyEvidence: revision.dependencyEvidence }),
    inputs: revision.inputs,
    skipped: revision.skipped,
    diagnostics: revision.diagnostics,
    diagnosticsTruncated: revision.diagnosticsTruncated,
    mappingOmissions,
    traversal: graph
      ? {
          version: impact.version,
          complete: impact.complete,
          truncated: impact.truncated,
          limitsHit: impact.limitsHit,
          unknownStartIds: impact.unknownStartIds,
          visitedNodes: impact.visitedNodes,
          examinedEdges: impact.examinedEdges,
        }
      : null,
    changedModules,
    changedSymbols,
    affectedFiles,
    affectedSymbols,
    affectedEndpoints,
    observations,
    evidence: {
      nodes: [...nodeIds].sort(compareText).map((id) => {
        const node = graph?.nodes.get(id);
        if (!node) throw new Error("Missing impact evidence node.");
        return node;
      }),
      edges: [...edges.values()].sort((a, b) => compareText(a.edge.id, b.edge.id)),
    },
    summary: {
      indexedFiles: graph
        ? [...graph.nodes.values()].filter((node) => node.kind === "module" && !node.skipped).length
        : 0,
      changedSymbols: changedSymbols.length,
      affectedFiles: countImpact(affectedFiles),
      affectedSymbols: countImpact(affectedSymbols),
      endpoints: {
        observed: affectedEndpoints.filter(({ status }) => status === "observed").length,
        removed: affectedEndpoints.filter(({ status }) => status === "removed").length,
        indeterminate: affectedEndpoints.filter(({ status }) => status === "indeterminate").length,
      },
      observations: {
        unresolved: observations.unresolved.length,
        external: observations.external.length,
        dynamic: observations.dynamic.length,
        ambiguous: observations.ambiguous.length,
      },
    },
    complete:
      completeCoverage &&
      impact.complete &&
      !mappingOmissions.length &&
      !affectedEndpoints.some(({ status }) => status === "indeterminate"),
  };
}

export type ImpactRevision = ReturnType<typeof reportRevision>;

/** Project pinned graph findings into a self-contained report with revision-local evidence. */
export function buildImpactReport(
  diff: ExactDiff,
  { base, head }: Record<Side, ReportRevision>,
  options?: ImpactOptions,
  version: string = analysisVersion,
  timings?: AnalysisTimings,
) {
  const {
    id: runId,
    configHash,
    analyzerVersion,
    repositoryUrl,
    baseSha,
    headSha,
  } = analysisIdentity(diff, version);
  const baseInput =
    "graph" in base
      ? base
      : emptyRevision(
          repositoryUrl,
          baseSha,
          configHash,
          "routes" in head ? head.routes : undefined,
        );
  const headInput =
    "graph" in head
      ? head
      : emptyRevision(
          repositoryUrl,
          headSha,
          configHash,
          "routes" in base ? base.routes : undefined,
        );
  if (
    baseInput.graph.scope.configHash !== configHash ||
    headInput.graph.scope.configHash !== configHash
  ) {
    throw new Error("Impact report inputs do not match the comparison configuration.");
  }
  const files = [...diff.files].sort((a, b) =>
    compareText((a.new ?? a.old).path, (b.new ?? b.old).path),
  );
  const result = analyzeComparisonRouteImpact(
    { ...diff, files },
    {
      base: { ...baseInput.graph, bindingUses: base.bindingUses },
      head: { ...headInput.graph, bindingUses: head.bindingUses },
    },
    { base: baseInput.routes, head: headInput.routes },
    options,
    timings,
  );
  const headCoverageComplete = coverageComplete(head);
  // Missing JS/TS or routing configuration can conceal a replacement registration.
  // Other unsupported files remain in aggregate coverage and the mapping warnings.
  const missingRouteInputs = result.impact.omissions.filter(
    ({ path }) =>
      /\.(?:[cm]?[jt]s|[jt]sx)$/u.test(path) ||
      /(?:^|\/)(?:package\.json|(?:tsconfig|jsconfig|next\.config|middleware|proxy)\.[^/]+|vercel\.json)$/u.test(
        path,
      ) ||
      /(?:^|\/)pages\/api\/|(?:^|\/)app\/(?:.*\/)?route\./u.test(path),
  );
  const removalCoverageComplete =
    headCoverageComplete && coverageComplete(base) && !missingRouteInputs.length;
  function project(side: Side, commitSha: string, revision: ReportRevision) {
    const paths = files.flatMap((file) => {
      const entry = side === "base" ? file.old : file.new;
      return entry ? [entry.path] : [];
    });
    return reportRevision(
      side,
      commitSha,
      `${repositoryUrl}/blob/${commitSha}/`,
      revision,
      result,
      new Set(paths),
      result.impact.omissions.filter((omission) => omission.side === side),
      removalCoverageComplete,
    );
  }
  const revisions = { base: project("base", baseSha, base), head: project("head", headSha, head) };
  const complete = revisions.base.complete && revisions.head.complete;
  const testRecommendations =
    usesProjectAnalysis(version) ||
    version === labelledImpactAnalysisVersion ||
    version === testImpactAnalysisVersion ||
    version === dependencyImpactAnalysisVersion
      ? recommendRegressionTests(revisions, { base, head })
      : undefined;
  const { riskFactors, riskAssessment } = timeStage(timings, "risk", () => {
    const riskFactors = calculateRiskFactors(
      files,
      revisions,
      { base: coverageComplete(base), head: headCoverageComplete },
      "routes" in base && "routes" in head ? { base: base.routes, head: head.routes } : undefined,
      testRecommendations?.gap,
    );
    const breakingContracts: string[] = [];
    const surface = riskFactors.A.evidence.routeSurface;
    if (surface) {
      for (const [index, removal] of surface.removed.entries()) {
        if (removal.confirmed) {
          breakingContracts.push(`/riskFactors/A/evidence/routeSurface/removed/${String(index)}`);
        }
      }
    }

    const affectedEntryPoints = new Map<string, string>();
    let unresolvedAffectedHandler = false;
    for (const side of ["head", "base"] as const) {
      for (const [index, finding] of revisions[side].affectedEndpoints.entries()) {
        if (finding.status !== "observed") continue;
        if (!finding.route.handlers.some(({ role }) => role === "handler")) {
          unresolvedAffectedHandler = true;
          continue;
        }
        if (!finding.handlerImpact) continue;
        const key = publicRouteKey(finding.route);
        if (!affectedEntryPoints.has(key)) {
          affectedEntryPoints.set(key, `/revisions/${side}/affectedEndpoints/${String(index)}`);
        }
      }
    }
    return {
      riskFactors,
      riskAssessment: scoreRisk(riskFactors, {
        analysisComplete: complete && !unresolvedAffectedHandler,
        confirmed: {
          "breaking-public-api": breakingContracts,
          "affected-public-entry-points": [...affectedEntryPoints.values()],
        },
      }),
    };
  });
  return {
    reportVersion: usesProjectAnalysis(version)
      ? impactReportVersion
      : version === labelledImpactAnalysisVersion
        ? labelledImpactReportVersion
        : testRecommendations
          ? testImpactReportVersion
          : previousImpactReportVersion,
    runId,
    repositoryUrl,
    baseSha,
    headSha,
    analyzerVersion,
    configHash,
    complete,
    exactDiffComplete: diff.complete,
    files,
    traversalLimits: { ...impactLimits, ...options?.limits },
    summary: {
      changedFiles: files.length,
      added: files.filter(({ kind }) => kind === "added").length,
      modified: files.filter(({ kind }) => kind === "modified").length,
      deleted: files.filter(({ kind }) => kind === "deleted").length,
      renamed: files.filter(({ kind }) => kind === "renamed").length,
      skipped: files.filter(({ analysis }) => analysis.status === "skipped").length,
    },
    revisions,
    testRecommendations,
    riskFactors,
    riskAssessment,
  };
}

export type ImpactReport = ReturnType<typeof buildImpactReport>;
