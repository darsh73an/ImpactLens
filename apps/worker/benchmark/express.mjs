import { Buffer } from "node:buffer";
import process from "node:process";

import { parserLimits, SourceParseError, typeScriptAnalyzer } from "@impactlens/code-analyzer";
import { analysisVersion, previousImpactAnalysisVersion } from "@impactlens/shared/analysis";

import { preparePinnedImpact } from "../dist/analysis-pipeline.js";

const comparison = {
  repositoryUrl: "https://github.com/expressjs/express",
  baseSha: "1faf228935aa0a13111f92c28ee795be64ce3f0f",
  headSha: "cd7d4397c398a3f3ecadeaf9ef6ac1377bd414c4",
};

function countBy(items, key) {
  const counts = new Map();
  for (const item of items) {
    const group = key(item);
    counts.set(group, (counts.get(group) ?? 0) + 1);
  }
  return Object.fromEntries([...counts].sort(([left], [right]) => left.localeCompare(right)));
}

function sourceRegion(path) {
  if (path.startsWith("test/")) return "test";
  if (path.startsWith("examples/")) return "examples";
  return "other";
}

const replays = [];
for (const version of [previousImpactAnalysisVersion, analysisVersion]) {
  const revisions = [];
  const analyzer = {
    ...typeScriptAnalyzer,
    async identifyRoutes(files, revision, additionalRoots) {
      const input = {
        sha: revision.commitSha,
        files: files.length,
        textBytes: files.reduce((sum, { text }) => sum + Buffer.byteLength(text), 0),
        selectedFilesByRegion: countBy(files, ({ path }) => sourceRegion(path)),
        supplementalRoots: additionalRoots?.length ?? 0,
      };
      try {
        const result = await typeScriptAnalyzer.identifyRoutes(files, revision, additionalRoots);
        revisions.push({
          ...input,
          indexedSources: result.files.length,
          symbols: result.symbols.length,
          dependencies: result.dependencies.length,
          dependenciesByStatus: countBy(result.dependencies, ({ status }) => status),
          dependenciesByRegion: countBy(result.dependencies, ({ source }) =>
            sourceRegion(source.path),
          ),
          uncertainByReason: countBy(
            result.dependencies.filter(({ status }) => status !== "resolved"),
            ({ reason }) => reason,
          ),
        });
        return result;
      } catch (error) {
        if (!(error instanceof SourceParseError)) throw error;
        revisions.push({ ...input, code: error.code, limit: error.limit });
        throw error;
      }
    },
  };
  const timings = {};
  const { report, graphs } = await preparePinnedImpact(comparison, analyzer, version, { timings });
  replays.push({
    version,
    revisions,
    changedFiles: report.summary.changedFiles,
    complete: report.complete,
    exactDiffComplete: report.exactDiffComplete,
    graphs: graphs.map(({ scope, nodes, edges, uncertain }) => ({
      sha: scope.commitSha,
      nodes: nodes.size,
      edges: edges.length,
      uncertainties: uncertain.length,
    })),
    timingsMs: timings,
  });
}
process.stdout.write(JSON.stringify({ comparison, parserLimits, replays }, null, 2) + "\n");
