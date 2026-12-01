import { SourceParseError, typeScriptAnalyzer } from "@impactlens/code-analyzer";
import type { RouteAnalyzer, SourceRevision } from "@impactlens/code-analyzer";
import { buildDependencyGraph, DependencyGraphError } from "@impactlens/graph-engine";
import type { ImpactOptions } from "@impactlens/graph-engine";
import { analysisConfigHash, analysisVersion } from "@impactlens/shared/analysis";
import { performance } from "node:perf_hooks";

import { recordTiming, timeStage } from "./analysis-timing.js";
import type { AnalysisTimings } from "./analysis-timing.js";
import type { ExactDiff, PinnedComparison, RevisionSources } from "./diff-types.js";
import { withPinnedComparison } from "./exact-diff.js";
import { buildImpactReport } from "./impact-report.js";
import type { ReportRevision } from "./impact-report.js";
import { readRevisionSources } from "./revision-sources.js";
import { testSourceStem } from "./test-discovery.js";

async function analyzeRevision(
  { files, omissions, otherFiles }: RevisionSources,
  revision: SourceRevision,
  analyzer: RouteAnalyzer,
  indexTests: boolean,
  timings?: AnalysisTimings,
): Promise<ReportRevision> {
  const inputs = { selectedFiles: files.length, omissions, otherFiles };
  const testRoots = indexTests
    ? files.filter(({ path }) => testSourceStem(path)).map(({ path }) => path)
    : undefined;
  const testFiles =
    testRoots &&
    [
      ...testRoots,
      ...omissions.filter(({ path }) => testSourceStem(path)).map(({ path }) => path),
    ].sort();
  let analysis;
  const compilerStarted = timings ? performance.now() : 0;
  try {
    const indexed = await analyzer.identifyRoutes(files, revision, testRoots);
    analysis = indexTests
      ? {
          ...indexed,
          dependencyAnalyzerVersion: `${indexed.dependencyAnalyzerVersion}-test-roots-v1`,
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
        skipped: [],
        diagnostics: [],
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
    skipped,
    diagnostics: analysis.diagnostics,
    diagnosticsTruncated: analysis.diagnosticsTruncated,
  };
  try {
    const graph = timeStage(timings, "graph", () =>
      buildDependencyGraph(
        {
          ...revision,
          configHash: analysisConfigHash,
          symbolAnalyzerVersion: analysis.analyzerVersion,
          dependencyAnalyzerVersion: analysis.dependencyAnalyzerVersion,
        },
        analysis,
      ),
    );
    return { ...coverage, graph, routes: analysis };
  } catch (error) {
    if (error instanceof DependencyGraphError && error.code === "GRAPH_LIMIT")
      return { ...coverage, unavailable: error.code };
    throw error;
  }
}

async function prepareComparisonImpact(
  diff: ExactDiff,
  { base: baseSources, head: headSources }: { base: RevisionSources; head: RevisionSources },
  analyzer: RouteAnalyzer,
  options?: ImpactOptions,
  version: string = analysisVersion,
  timings?: AnalysisTimings,
) {
  const repositoryId = diff.repositoryUrl;
  const indexTests = version === analysisVersion;
  const base = await analyzeRevision(
    baseSources,
    { repositoryId, commitSha: diff.baseSha },
    analyzer,
    indexTests,
    timings,
  );
  const head =
    diff.baseSha === diff.headSha
      ? base
      : await analyzeRevision(
          headSources,
          { repositoryId, commitSha: diff.headSha },
          analyzer,
          indexTests,
          timings,
        );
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
  return (await prepareComparisonImpact(diff, sources, analyzer, options)).report;
}

export async function preparePinnedImpact(
  comparison: PinnedComparison,
  analyzer: RouteAnalyzer = typeScriptAnalyzer,
  version: string = analysisVersion,
  {
    timings,
    workspace,
  }: { timings?: AnalysisTimings; workspace?: Parameters<typeof withPinnedComparison>[2] } = {},
) {
  // Release the scratch repository before compiler work. Only bounded text snapshots cross stages.
  const started = timings ? performance.now() : 0;
  const { diff, base, head } = await withPinnedComparison(
    comparison,
    async (run, diff, trees) => {
      const base = await readRevisionSources(run, trees.base, analyzer);
      const head =
        trees.base === trees.head ? base : await readRevisionSources(run, trees.head, analyzer);
      return { diff, base, head };
    },
    workspace,
  ).finally(() => {
    recordTiming(timings, "git", started);
  });
  return prepareComparisonImpact(diff, { base, head }, analyzer, undefined, version, timings);
}

export async function analyzePinnedRevisions(
  comparison: PinnedComparison,
  analyzer: RouteAnalyzer = typeScriptAnalyzer,
) {
  return (await preparePinnedImpact(comparison, analyzer)).report;
}

export type PreparedImpact = Awaited<ReturnType<typeof preparePinnedImpact>>;
