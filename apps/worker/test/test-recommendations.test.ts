import type { GraphEdge, GraphNode } from "@impactlens/graph-engine";
import { beforeAll, expect, it } from "vitest";

import { typeScriptAnalyzer } from "../../../packages/code-analyzer/test/compiled-analyzer.js";
import { analyzeComparisonSources } from "../src/analysis-pipeline.js";
import type { ImpactReport } from "../src/impact-report.js";
import { testSourceStem } from "../src/test-discovery.js";
import { recommendRegressionTests } from "../src/test-recommendations.js";
import {
  measureRecommendations,
  regressionDiff,
  regressionFixture,
  relevantTests,
} from "./regression-test-fixture.js";

const sources = {
  base: { files: regressionFixture.base, omissions: [], otherFiles: 0 },
  head: { files: regressionFixture.head, omissions: [], otherFiles: 0 },
};

function recommendations(report: ImpactReport) {
  if (!report.testRecommendations) throw new Error("Missing test recommendations");
  return report.testRecommendations;
}

let report: ImpactReport;
beforeAll(async () => {
  report = await analyzeComparisonSources(regressionDiff, sources, typeScriptAnalyzer);
}, 15_000);

it("discovers literal test and spec markers across supported JS and TS extensions", () => {
  for (const extension of ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"]) {
    for (const marker of ["test", "spec"]) {
      expect(testSourceStem(`src/a.unit.${marker}.${extension}`)).toBe("src/a.unit");
    }
  }
  for (const path of [
    "test/a.ts",
    "a.test.d.ts",
    "a.test.ts.backup",
    "a.SPEC.js",
    ".test.ts",
    "a.test.ts\n",
    "a.test.py",
    "node_modules/pkg/a.spec.ts",
    ".git/a.test.js",
  ])
    expect(testSourceStem(path)).toBeUndefined();
  expect(
    testSourceStem("src/a.integration.ts", { suffixes: [".integration"], directories: [] }),
  ).toBe("src/a");
  expect(
    testSourceStem("src/a.test.ts", { suffixes: [".integration"], directories: [] }),
  ).toBeUndefined();
});

it("ranks direct links ahead of indirect candidates and puts filename matches last", () => {
  const found = recommendations(report);
  expect(found).toMatchObject({
    version: "test-recommendations-v2",
    complete: true,
    status: "linked",
    execution: "not-run",
    coverageEvidence: "unavailable",
  });
  expect(found.revisions.head).toMatchObject({ discovered: 8, indexed: 8 });
  expect(
    found.recommendations.map(({ rank, path, relationship, headStatus }) => [
      rank,
      path,
      relationship,
      headStatus,
    ]),
  ).toEqual([
    [1, "tests/a.test.ts", "confirmed", "indexed"],
    [2, "tests/b.spec.js", "confirmed", "indexed"],
    [3, "tests/old.test.ts", "confirmed", "absent"],
    [4, "tests/file.spec.jsx", "confirmed", "indexed"],
    [5, "tests/types.test.ts", "confirmed", "indexed"],
    [6, "tests/near.spec.tsx", "confirmed", "indexed"],
    [7, "tests/route.test.mjs", "confirmed", "indexed"],
    [8, "src/core.spec.ts", "heuristic", "indexed"],
  ]);
  expect(measureRecommendations(found, relevantTests)).toEqual({
    confirmed: { tp: 7, fp: 0, fn: 0, precision: 1, recall: 1, f1: 1 },
    all: { tp: 7, fp: 1, fn: 0, precision: 7 / 8, recall: 1, f1: 14 / 15 },
  });
});

it("retains pinned source sites and the underlying symbol, file, and endpoint impact findings", () => {
  const found = recommendations(report);
  for (const candidate of found.recommendations) {
    for (const reason of candidate.reasons) {
      const [, , side, field, index] = reason.finding.split("/");
      expect(side).toBe(reason.side);
      expect(reason.explanation.length).toBeGreaterThan(20);
      expect(found.revisions[reason.side].files).toContainEqual({
        path: candidate.path,
        status: "indexed",
      });
      expect(
        Object.fromEntries(Object.entries(report.revisions[reason.side]))[field],
      ).toHaveProperty(index);
      if (reason.relationship === "confirmed") {
        const dependency = found.revisions[reason.side].dependencies[reason.dependency];
        expect(dependency).toMatchObject({
          sourcePath: candidate.path,
          edge: { status: "resolved" },
        });
        expect(dependency?.edge.evidence.range.start.line).toBeGreaterThan(0);
      }
    }
  }
  expect(
    found.recommendations.find(({ path }) => path === "tests/file.spec.jsx")?.reasons[0],
  ).toMatchObject({ kind: "changed-file", usage: "runtime", distance: 1 });
  expect(
    found.recommendations.find(({ path }) => path === "tests/types.test.ts")?.reasons[0],
  ).toMatchObject({ kind: "changed-symbol", usage: "type-only", distance: 1 });
  const route = found.recommendations.find(({ path }) => path === "tests/route.test.mjs");
  const endpointReason = route?.reasons.find(({ kind }) => kind === "affected-endpoint-handler");
  expect(endpointReason).toMatchObject({
    side: "head",
    finding: "/revisions/head/affectedEndpoints/0",
    distance: 3,
  });
  if (endpointReason?.relationship !== "confirmed") throw new Error("Missing endpoint witness");
  expect(found.revisions.head.dependencies[endpointReason.dependency]).toMatchObject({
    targetPath: "app/api/value/route.ts",
    edge: { kind: "CALLS", evidence: { range: { start: { line: 2 } } } },
  });
  expect(report.revisions.head.affectedEndpoints[0].route.path).toBe("/api/value");
  expect(report.revisions.base.sourceRoot).toContain(regressionDiff.baseSha);
  expect(report.revisions.head.sourceRoot).toContain(regressionDiff.headSha);
});

it("scores the head static symbol-link gap with sufficient evidence and keeps historical tests out", () => {
  const found = recommendations(report);
  const gap = found.gap;
  expect(gap).toMatchObject({ linked: 3, withoutConfirmedLink: 1, reasons: [] });
  const nodes = new Map(report.revisions.head.evidence.nodes.map((node) => [node.id, node]));
  expect(
    gap.targets
      .map(({ symbolId, dependency }) => [nodes.get(symbolId)?.path, dependency !== null])
      .sort(),
  ).toEqual([
    ["app/api/value/route.ts", true],
    ["src/core.ts", true],
    ["src/deep.ts", false],
    ["src/wrapper.ts", true],
  ]);
  expect(report.riskFactors.T).toMatchObject({
    score: 25,
    evidence: { eligibleSymbols: 4, linkedSymbols: 3, withoutConfirmedLink: 1 },
  });
  expect(report.riskAssessment).toMatchObject({
    evidenceCoverage: { ratio: 0.9 },
  });
  expect(report.riskAssessment.contributions.find(({ factor }) => factor === "T")).toMatchObject({
    score: 25,
    normalizedWeight: 20 / 90,
    contribution: 500 / 90,
  });
});

it("supports a zero static gap with links to all eligible symbols and an external package import", async () => {
  const deepTest = {
    path: "tests/deep.test.ts",
    text: 'import "fixture-runner";\nimport { deep } from "../src/deep";\ndeep();\n',
  };
  const result = await analyzeComparisonSources(
    regressionDiff,
    { ...sources, head: { ...sources.head, files: [...sources.head.files, deepTest] } },
    typeScriptAnalyzer,
  );
  const found = recommendations(result);
  expect(found.revisions.head.observations.external).toBe(1);
  expect(found.gap).toMatchObject({ linked: 4, withoutConfirmedLink: 0, reasons: [] });
  expect(result.riskFactors.T.score).toBe(0);
  expect(result.riskAssessment.contributions.find(({ factor }) => factor === "T")).toMatchObject({
    contribution: 0,
    normalizedWeight: 20 / 90,
  });
  expect(found.coverageEvidence).toBe("unavailable");
});

it("keeps direct evidence under a traversal cutoff and leaves the gap factor unavailable", async () => {
  const result = await analyzeComparisonSources(regressionDiff, sources, typeScriptAnalyzer, {
    limits: { maxDepth: 0 },
  });
  const found = recommendations(result);
  expect(found.status).toBe("incomplete");
  expect(found.recommendations.map(({ path }) => path)).toContain("tests/a.test.ts");
  expect(found.recommendations.map(({ path }) => path)).not.toContain("tests/near.spec.tsx");
  expect(result.riskFactors.T).toMatchObject({
    score: null,
    reasons: ["test-analysis-incomplete"],
  });
});

it("links an affected file through a resolved module dependency", async () => {
  const fileTest = { path: "tests/module.test.cjs", text: 'import "../src/wrapper";\n' };
  const result = await analyzeComparisonSources(
    regressionDiff,
    { ...sources, head: { ...sources.head, files: [...sources.head.files, fileTest] } },
    typeScriptAnalyzer,
  );
  const found = recommendations(result);
  const reason = found.recommendations.find(({ path }) => path === fileTest.path)?.reasons[0];
  expect(reason).toMatchObject({ relationship: "confirmed", kind: "affected-file", distance: 2 });
  if (reason?.relationship !== "confirmed") throw new Error("Missing module dependency evidence");
  expect(found.revisions.head.dependencies[reason.dependency]).toMatchObject({
    sourcePath: fileTest.path,
    targetPath: "src/wrapper.ts",
    edge: { kind: "IMPORTS", evidence: { range: { start: { line: 1 } } } },
  });
});

it("reports dynamic and unresolved tests and withholds the gap factor even when some links resolve", async () => {
  // The literal module and named member identify the intended regression target on inspection.
  const dynamic = {
    path: "tests/dynamic.spec.ts",
    text: 'export async function check() { return (await import("../src/core")).value(); }\n',
  };
  const unresolved = {
    path: "tests/unresolved.test.ts",
    text: 'import { absent } from "../src/core";\nabsent();\n',
  };
  const result = await analyzeComparisonSources(
    regressionDiff,
    {
      ...sources,
      head: { ...sources.head, files: [...sources.head.files, dynamic, unresolved] },
    },
    typeScriptAnalyzer,
  );
  const found = recommendations(result);
  expect(found.status).toBe("incomplete");
  expect(found.revisions.head.observations.dynamic).toBeGreaterThan(0);
  expect(found.revisions.head.observations.unresolved).toBeGreaterThan(0);
  expect(
    found.recommendations.some(({ path }) => path === dynamic.path || path === unresolved.path),
  ).toBe(false);
  expect(measureRecommendations(found, [...relevantTests, dynamic.path])).toEqual({
    confirmed: { tp: 7, fp: 0, fn: 1, precision: 1, recall: 7 / 8, f1: 14 / 15 },
    all: { tp: 7, fp: 1, fn: 1, precision: 7 / 8, recall: 7 / 8, f1: 7 / 8 },
  });
  expect(result.riskFactors.T).toMatchObject({
    score: null,
    reasons: ["test-analysis-incomplete", "head-relationships-uncertain"],
  });
});

it("retains known test paths with parser and source omissions and still returns confirmed evidence from the other revision", async () => {
  const result = await analyzeComparisonSources(
    regressionDiff,
    {
      ...sources,
      head: {
        ...sources.head,
        files: [...sources.head.files, { path: "tests/syntax.test.ts", text: "export const = ;" }],
        omissions: [{ path: "tests/too-large.spec.ts", reason: "file-size-limit" }],
      },
    },
    typeScriptAnalyzer,
  );
  const found = recommendations(result);
  expect(found.status).toBe("incomplete");
  expect(found.revisions.head.files).toEqual(
    expect.arrayContaining([
      { path: "tests/syntax.test.ts", status: "unavailable", reason: "syntax-error" },
      { path: "tests/too-large.spec.ts", status: "unavailable", reason: "file-size-limit" },
    ]),
  );
  expect(
    found.recommendations.find(({ path }) => path === "tests/old.test.ts")?.reasons[0],
  ).toMatchObject({ relationship: "confirmed", side: "base" });
  expect(result.riskFactors.T.score).toBeNull();
});

it("distinguishes absent tests from heuristic-only suggestions and keeps both gap factors unavailable", async () => {
  const filter = (files: typeof sources.head.files) =>
    files.filter(({ path }) => !testSourceStem(path));
  const productionDiff = {
    ...regressionDiff,
    files: regressionDiff.files.filter(({ old }) => !testSourceStem(old?.path ?? "")),
  };
  const base = { ...sources.base, files: filter(sources.base.files) };
  const head = { ...sources.head, files: filter(sources.head.files) };
  const absent = await analyzeComparisonSources(productionDiff, { base, head }, typeScriptAnalyzer);
  expect(recommendations(absent)).toMatchObject({ status: "no-tests-found", recommendations: [] });
  expect(absent.riskFactors.T.score).toBeNull();
  expect(absent.riskFactors.T.reasons).toContain("no-head-tests-discovered");
  expect(absent.riskFactors.T.reasons).toContain("no-confirmed-runtime-symbol-links");
  const loose = await analyzeComparisonSources(
    productionDiff,
    {
      base,
      head: {
        ...head,
        files: [...head.files, { path: "src/core.spec.ts", text: "export const sample = 1;" }],
      },
    },
    typeScriptAnalyzer,
  );
  expect(recommendations(loose)).toMatchObject({
    status: "no-reliable-relationship",
    recommendations: [{ relationship: "heuristic" }],
    gap: { linked: 0 },
  });
  expect(loose.riskFactors.T).toMatchObject({
    score: null,
    reasons: ["no-confirmed-runtime-symbol-links"],
  });
});

it("produces byte-identical ranking and evidence after reversing source and change order", async () => {
  const replay = await analyzeComparisonSources(
    { ...regressionDiff, files: [...regressionDiff.files].reverse() },
    {
      base: { ...sources.base, files: [...sources.base.files].reverse() },
      head: { ...sources.head, files: [...sources.head.files].reverse() },
    },
    typeScriptAnalyzer,
  );
  expect(JSON.stringify(replay)).toBe(JSON.stringify(report));
});

it("falls back to declaration kind when a historical graph omits declarationSpace", () => {
  const historical = structuredClone(report);
  const recommendations = historical.testRecommendations;
  if (!recommendations) throw new Error("Missing test recommendations");
  function toRevisionInput(revision: (typeof historical.revisions)["head"]) {
    if (!revision.graph) throw new Error("Missing revision graph");
    const nodes = new Map<string, GraphNode>(
      revision.evidence.nodes.map((node) => {
        if (node.kind === "symbol") {
          const legacySymbol = { ...node.symbol };
          delete legacySymbol.declarationSpace;
          return [node.id, { ...node, symbol: legacySymbol }];
        }
        return [node.id, node];
      }),
    );
    const edges = revision.evidence.edges.map(({ edge }) => edge);
    const outgoing = new Map<string, GraphEdge[]>();
    const incoming = new Map<string, GraphEdge[]>();
    for (const edge of edges) {
      const outList = outgoing.get(edge.sourceId) ?? [];
      outList.push(edge);
      outgoing.set(edge.sourceId, outList);
      const inList = incoming.get(edge.targetId) ?? [];
      inList.push(edge);
      incoming.set(edge.targetId, inList);
    }
    return {
      inputs: revision.inputs,
      testFiles: [] as string[],
      skipped: revision.skipped,
      diagnostics: revision.diagnostics,
      diagnosticsTruncated: revision.diagnosticsTruncated,
      graph: {
        id: revision.graph.id,
        contentHash: revision.graph.contentHash,
        scope: revision.graph.scope,
        nodes,
        edges,
        outgoing,
        incoming,
        uncertain: [],
      },
      routes: {
        revision: { repositoryId: report.repositoryUrl, commitSha: revision.commitSha },
        analyzerVersion: "typescript-route-symbols-v1",
        dependencyAnalyzerVersion: "typescript-dependencies-v4",
        routeAnalyzerVersion: "typescript-routes-v2",
        routes: [],
        routeObservations: [],
      },
    };
  }
  const recomputed = recommendRegressionTests(report.revisions, {
    base: {
      ...toRevisionInput(historical.revisions.base),
      testFiles: recommendations.revisions.base.files.map(({ path }) => path),
    },
    head: {
      ...toRevisionInput(historical.revisions.head),
      testFiles: recommendations.revisions.head.files.map(({ path }) => path),
    },
  });
  expect(recomputed.gap.targets.map(({ symbolId }) => symbolId)).toEqual(
    report.testRecommendations?.gap.targets.map(({ symbolId }) => symbolId),
  );
  expect(recomputed.gap.linked).toBe(3);
  expect(recomputed.gap.withoutConfirmedLink).toBe(1);
});
