import { parserLimits, SourceParseError, typeScriptAnalyzer } from "@impactlens/code-analyzer";
import type { RouteAnalyzer, SourceRevision } from "@impactlens/code-analyzer";
import { buildDependencyGraph, DependencyGraphError } from "@impactlens/graph-engine";
import type { ImpactOptions } from "@impactlens/graph-engine";
import {
  analysisConfigurationHash,
  analysisVersion,
  bindingImpactAnalysisVersion,
  usesProjectAnalysis,
  usesTestRouteExclusions,
  dependencyImpactAnalysisVersion,
  labelledImpactAnalysisVersion,
  testImpactAnalysisVersion,
} from "@impactlens/shared/analysis";
import { performance } from "node:perf_hooks";

import { recordTiming, timeStage } from "./analysis-timing.js";
import type { AnalysisTimings } from "./analysis-timing.js";
import type { ExactDiff, PinnedComparison, RevisionSources } from "./diff-types.js";
import { DiffError, isPinnedComparison, withPinnedComparison } from "./exact-diff.js";
import { buildImpactReport } from "./impact-report.js";
import type { ReportRevision } from "./impact-report.js";
import { readRevisionSources } from "./revision-sources.js";
import { prepareRevisionSnapshot } from "./revision-snapshot-store.js";
import type {
  RevisionSnapshotKey,
  RevisionSnapshotStore,
  SnapshotLookup,
  SnapshotPublication,
} from "./revision-snapshot-store.js";
import {
  previousTestDiscovery,
  readTestDiscovery,
  testDiscoveryConfigPath,
  testSourceStem,
} from "./test-discovery.js";

async function analyzeRevision(
  sources: RevisionSources,
  revision: SourceRevision,
  analyzer: RouteAnalyzer,
  indexTests: boolean,
  version: string,
  timings?: AnalysisTimings,
): Promise<ReportRevision> {
  const { files, omissions, otherFiles } = sources;
  const inputs = { selectedFiles: files.length, omissions, otherFiles };
  const discovery = usesProjectAnalysis(version)
    ? readTestDiscovery(sources)
    : { patterns: previousTestDiscovery, issue: undefined };
  const testStems = indexTests
    ? Object.fromEntries(
        [...files, ...omissions].flatMap(({ path }) => {
          const stem = testSourceStem(path, discovery.patterns);
          return stem ? [[path, stem] as const] : [];
        }),
      )
    : undefined;
  const testRoots =
    testStems && files.filter(({ path }) => Object.hasOwn(testStems, path)).map(({ path }) => path);
  const testFiles = testStems && Object.keys(testStems).sort();
  const discoveryDiagnostics = discovery.issue
    ? [
        {
          code: discovery.issue,
          path: testDiscoveryConfigPath,
          phase: "configuration" as const,
          severity: "warning" as const,
        },
      ]
    : [];
  let analysis;
  const compilerStarted = timings ? performance.now() : 0;
  if (timings) timings.compilerRequests = (timings.compilerRequests ?? 0) + 1;
  try {
    const indexed = await analyzer.identifyRoutes(
      files,
      revision,
      testRoots,
      usesTestRouteExclusions(version),
      version !== analysisVersion,
    );
    analysis = indexTests
      ? {
          ...indexed,
          dependencyAnalyzerVersion: `${indexed.dependencyAnalyzerVersion}-test-roots-${usesProjectAnalysis(version) ? "v2" : "v1"}`,
        }
      : indexed;
  } catch (error) {
    if (
      error instanceof SourceParseError &&
      (error.code === "PARSER_LIMIT" || error.code === "PARSER_TIMEOUT")
    ) {
      return {
        inputs,
        testFiles,
        testStems,
        parserLimit: error.limit,
        skipped: [],
        diagnostics: discoveryDiagnostics,
        diagnosticsTruncated: false,
        unavailable: error.code,
      };
    }
    throw error;
  } finally {
    recordTiming(timings, "compiler", compilerStarted);
  }
  const indexedPaths = new Set(analysis.files.map(({ path }) => path));
  const invalidPaths = new Set(analysis.symbolFilesSkipped);
  const skipped = files.flatMap<ReportRevision["skipped"][number]>(({ path }) => {
    if (invalidPaths.has(path)) return [{ path, reason: "syntax-error" as const }];
    if (analyzer.supports(path) && !indexedPaths.has(path))
      return [{ path, reason: "not-indexed" as const }];
    return [];
  });
  skipped.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const coverage = {
    inputs,
    testFiles,
    testStems,
    skipped,
    diagnostics: [...discoveryDiagnostics, ...analysis.diagnostics].slice(
      0,
      parserLimits.maxDiagnostics,
    ),
    diagnosticsTruncated:
      analysis.diagnosticsTruncated ||
      discoveryDiagnostics.length + analysis.diagnostics.length > parserLimits.maxDiagnostics,
    dependencyEvidence: analysis.dependencyEvidence,
  };
  try {
    const graph = timeStage(timings, "graph", () =>
      buildDependencyGraph(
        {
          ...revision,
          configHash: analysisConfigurationHash(version),
          symbolAnalyzerVersion: analysis.analyzerVersion,
          dependencyAnalyzerVersion: analysis.dependencyAnalyzerVersion,
        },
        analysis,
      ),
    );
    const bindingUses =
      usesTestRouteExclusions(version) || version === bindingImpactAnalysisVersion
        ? analysis.dependencies.flatMap(({ source, evidence, bindingSites }) =>
            source.symbolId && bindingSites
              ? [
                  {
                    sourceId: source.symbolId,
                    start: evidence.range.start.offset,
                    end: evidence.range.end.offset,
                    sites: bindingSites,
                  },
                ]
              : [],
          )
        : undefined;
    const {
      revision: routeRevision,
      analyzerVersion,
      dependencyAnalyzerVersion,
      routeAnalyzerVersion,
      routes,
      routeObservations,
      middlewarePrefixes,
    } = analysis;
    return {
      ...coverage,
      bindingUses,
      graph,
      routes: {
        revision: routeRevision,
        analyzerVersion,
        dependencyAnalyzerVersion,
        routeAnalyzerVersion,
        routes,
        routeObservations,
        middlewarePrefixes,
      },
    };
  } catch (error) {
    if (error instanceof DependencyGraphError && error.code === "GRAPH_LIMIT")
      return { ...coverage, unavailable: error.code };
    throw error;
  }
}

function prepareComparisonImpact(
  diff: ExactDiff,
  base: ReportRevision,
  head: ReportRevision,
  options?: ImpactOptions,
  version: string = analysisVersion,
  timings?: AnalysisTimings,
) {
  // Order shared revision writes consistently when comparisons run concurrently.
  const graphs = (base === head ? [base] : [base, head])
    .flatMap((revision) => ("graph" in revision ? [revision.graph] : []))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const report = timeStage(timings, "report", () =>
    buildImpactReport(diff, { base, head }, options, version, timings),
  );
  return { report, graphs };
}

export async function analyzeComparisonSources(
  diff: ExactDiff,
  sources: { base: RevisionSources; head: RevisionSources },
  analyzer: RouteAnalyzer,
  options?: ImpactOptions,
) {
  const repositoryId = diff.repositoryUrl;
  const base = await analyzeRevision(
    sources.base,
    { repositoryId, commitSha: diff.baseSha },
    analyzer,
    true,
    analysisVersion,
  );
  const head =
    diff.baseSha === diff.headSha
      ? base
      : await analyzeRevision(
          sources.head,
          { repositoryId, commitSha: diff.headSha },
          analyzer,
          true,
          analysisVersion,
        );
  return prepareComparisonImpact(diff, base, head, options).report;
}

type PinnedImpactOptions = {
  timings?: AnalysisTimings;
  workspace?: Parameters<typeof withPinnedComparison>[2];
  snapshots?: RevisionSnapshotStore;
};

type RevisionLookup = SnapshotLookup | { status: "unavailable" };

async function lookupSnapshot(
  snapshots: RevisionSnapshotStore | undefined,
  key: RevisionSnapshotKey,
  timings?: AnalysisTimings,
): Promise<RevisionLookup> {
  if (!snapshots) return { status: "miss" };
  const started = timings ? performance.now() : 0;
  try {
    const result = await snapshots.load(key);
    if (timings) {
      const metric =
        result.status === "hit"
          ? "snapshotHits"
          : result.status === "invalid"
            ? "snapshotInvalid"
            : "snapshotMisses";
      timings[metric] = (timings[metric] ?? 0) + 1;
    }
    return result;
  } catch {
    if (timings) timings.snapshotUnavailable = (timings.snapshotUnavailable ?? 0) + 1;
    return { status: "unavailable" };
  } finally {
    recordTiming(timings, "snapshotLoad", started);
  }
}

export async function preparePinnedImpact(
  comparison: PinnedComparison,
  analyzer: RouteAnalyzer = typeScriptAnalyzer,
  version: string = analysisVersion,
  { timings, workspace, snapshots }: PinnedImpactOptions = {},
) {
  if (!isPinnedComparison(comparison)) throw new DiffError("INVALID_COMPARISON");
  const { repositoryUrl: repositoryId, baseSha, headSha } = comparison;
  const equal = baseSha === headSha;
  const indexTests =
    usesProjectAnalysis(version) ||
    version === labelledImpactAnalysisVersion ||
    version === dependencyImpactAnalysisVersion ||
    version === testImpactAnalysisVersion;
  const snapshotStore = version === analysisVersion ? snapshots : undefined;
  const baseKey = {
    repositoryId,
    commitSha: baseSha,
    analyzerVersion: version,
    configHash: analysisConfigurationHash(version),
  };
  const headKey = { ...baseKey, commitSha: headSha };
  const baseLookup = await lookupSnapshot(snapshotStore, baseKey, timings);
  const headLookup = equal ? baseLookup : await lookupSnapshot(snapshotStore, headKey, timings);

  // Release the scratch repository before compiler work. Only bounded text snapshots cross stages.
  const started = timings ? performance.now() : 0;
  const { diff, baseSources, headSources } = await withPinnedComparison(
    comparison,
    async (run, diff, trees) => {
      const baseSources =
        baseLookup.status === "hit"
          ? undefined
          : await readRevisionSources(run, trees.base, analyzer);
      const headSources = equal
        ? baseSources
        : headLookup.status === "hit"
          ? undefined
          : await readRevisionSources(run, trees.head, analyzer);
      return { diff, baseSources, headSources };
    },
    workspace,
  ).finally(() => {
    recordTiming(timings, "git", started);
  });

  const publications = new Map<string, SnapshotPublication>();
  async function prepareRevision(
    key: RevisionSnapshotKey,
    lookup: RevisionLookup,
    sources: RevisionSources | undefined,
  ) {
    if (lookup.status === "hit") return lookup.revision;
    if (!sources) throw new DiffError("INCOMPLETE_DIFF");
    const { repositoryId, commitSha } = key;
    const revision = await analyzeRevision(
      sources,
      { repositoryId, commitSha },
      analyzer,
      indexTests,
      version,
      timings,
    );
    if (snapshotStore && lookup.status !== "unavailable") {
      const publication = prepareRevisionSnapshot(key, revision, lookup);
      if (publication) publications.set(publication.row.graphId, publication);
    }
    return revision;
  }
  const base = await prepareRevision(baseKey, baseLookup, baseSources);
  const head = equal ? base : await prepareRevision(headKey, headLookup, headSources);
  return {
    ...prepareComparisonImpact(diff, base, head, undefined, version, timings),
    publications,
  };
}

export async function analyzePinnedRevisions(
  comparison: PinnedComparison,
  analyzer: RouteAnalyzer = typeScriptAnalyzer,
) {
  return (await preparePinnedImpact(comparison, analyzer)).report;
}

export type PreparedImpact = Awaited<ReturnType<typeof preparePinnedImpact>>;
