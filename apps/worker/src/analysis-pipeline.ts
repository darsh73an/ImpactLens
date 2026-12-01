import { SourceParseError, typeScriptAnalyzer } from "@impactlens/code-analyzer";
import type { RouteAnalyzer, SourceRevision } from "@impactlens/code-analyzer";
import { buildDependencyGraph, DependencyGraphError } from "@impactlens/graph-engine";
import type { ImpactOptions } from "@impactlens/graph-engine";
import { analysisConfigHash, analysisVersion } from "@impactlens/shared/analysis";

import type { ExactDiff, PinnedComparison } from "./diff-types.js";
import { withPinnedComparison } from "./exact-diff.js";
import { buildImpactReport } from "./impact-report.js";
import type { ReportRevision } from "./impact-report.js";
import { readRevisionSources } from "./revision-sources.js";
import type { RevisionSources } from "./revision-sources.js";
import { testSourceStem } from "./test-discovery.js";

async function analyzeRevision(
  { files, omissions, otherFiles }: RevisionSources,
  revision: SourceRevision,
  analyzer: RouteAnalyzer,
  indexTests: boolean,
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
    const graph = buildDependencyGraph(
      {
        ...revision,
        configHash: analysisConfigHash,
        symbolAnalyzerVersion: analysis.analyzerVersion,
        dependencyAnalyzerVersion: analysis.dependencyAnalyzerVersion,
      },
      analysis,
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
) {
  const repositoryId = diff.repositoryUrl;
  const indexTests = version === analysisVersion;
  const base = await analyzeRevision(
    baseSources,
    { repositoryId, commitSha: diff.baseSha },
    analyzer,
    indexTests,
  );
  const head =
    diff.baseSha === diff.headSha
      ? base
      : await analyzeRevision(
          headSources,
          { repositoryId, commitSha: diff.headSha },
          analyzer,
          indexTests,
        );
  // Order shared revision writes consistently when comparisons run concurrently.
  const graphs = (base === head ? [base] : [base, head])
    .flatMap((revision) => ("graph" in revision ? [revision.graph] : []))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  return { report: buildImpactReport(diff, { base, head }, options, version), graphs };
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
) {
  // Release the scratch repository before compiler work. Only bounded text snapshots cross stages.
  const { diff, base, head } = await withPinnedComparison(comparison, async (run, diff, trees) => {
    const base = await readRevisionSources(run, trees.base, analyzer);
    const head =
      trees.base === trees.head ? base : await readRevisionSources(run, trees.head, analyzer);
    return { diff, base, head };
  });
  return prepareComparisonImpact(diff, { base, head }, analyzer, undefined, version);
}

export async function analyzePinnedRevisions(
  comparison: PinnedComparison,
  analyzer: RouteAnalyzer = typeScriptAnalyzer,
) {
  return (await preparePinnedImpact(comparison, analyzer)).report;
}

export type PreparedImpact = Awaited<ReturnType<typeof preparePinnedImpact>>;
