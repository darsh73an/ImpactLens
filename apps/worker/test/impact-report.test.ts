import { beforeAll, expect, it } from "vitest";

import { SourceParseError } from "@impactlens/code-analyzer";

import { typeScriptAnalyzer } from "../../../packages/code-analyzer/test/compiled-analyzer.js";
import { analyzeComparisonSources } from "../src/analysis-pipeline.js";
import type { ExactDiff } from "../src/diff-types.js";
import type { ImpactReport } from "../src/impact-report.js";
import { changedFile, fileVersion } from "./impact-fixture.js";
import { activeRoute, legacyRoute, reportFixture } from "./impact-report-fixture.js";

const baseSha = "a".repeat(40);
const headSha = "b".repeat(40);
const diff: ExactDiff = {
  repositoryUrl: "https://github.com/impactlens/labelled-report",
  baseSha,
  headSha,
  complete: true,
  files: [
    changedFile(
      { kind: "modified", old: fileVersion("logic.ts", "1"), new: fileVersion("logic.ts", "2") },
      [{ old: { start: 1, count: 3 }, new: { start: 1, count: 2 } }],
    ),
    changedFile({ kind: "deleted", old: fileVersion(legacyRoute, "3"), new: null }, [
      { old: { start: 1, count: 2 }, new: { start: 0, count: 0 } },
    ]),
  ],
};

const sources = {
  base: { files: reportFixture.base, otherFiles: 0, omissions: [] },
  head: { files: reportFixture.head, otherFiles: 0, omissions: [] },
};
type Revision = ImpactReport["revisions"]["base"];
type Witness = Revision["affectedSymbols"][number]["shortestPath"];

function name(revision: Revision, id: string) {
  const node = revision.evidence.nodes.find((node) => node.id === id);
  return node?.kind === "symbol" ? node.symbol.name : node?.path;
}

function symbolLabels(revision: Revision) {
  return revision.affectedSymbols
    .map(({ shortestPath, usage }) => [
      name(revision, shortestPath.nodeId),
      shortestPath.distance,
      usage,
    ])
    .sort();
}

function evidenceLabels(revision: Revision, path: Witness) {
  let previous = path.startId;
  const labels = [];
  for (const id of path.steps) {
    const witness = revision.evidence.edges.find(({ edge }) => edge.id === id);
    if (!witness) throw new Error("Missing evidence edge");
    const { sourcePath, edge } = witness;
    expect(edge.targetId).toBe(previous);
    previous = edge.sourceId;
    labels.push([sourcePath, edge.evidence.range.start.line, edge.kind]);
  }
  expect(previous).toBe(path.nodeId);
  expect(labels).toHaveLength(path.distance);
  return labels;
}

let report: ImpactReport;
beforeAll(async () => {
  report = await analyzeComparisonSources(diff, sources, typeScriptAnalyzer);
}, 15_000);

it("matches manually labelled changes, dependents and endpoints with pinned shortest evidence", () => {
  const { base, head } = report.revisions;
  expect(report.complete).toBe(true);
  expect(report.files.map(({ kind, old }) => [old?.path, kind])).toEqual([
    [legacyRoute, "deleted"],
    ["logic.ts", "modified"],
  ]);
  expect(base.changedSymbols.map(({ id }) => name(base, id)).sort()).toEqual(["DELETE", "removed"]);
  expect(head.changedSymbols.map(({ id }) => name(head, id)).sort()).toEqual([
    "\0",
    "Shape",
    "value",
  ]);
  expect(symbolLabels(base)).toEqual([["formerCaller", 1, "runtime"]]);
  expect(symbolLabels(head)).toEqual([
    ["Alias", 1, "type-only"],
    ["GET", 3, "runtime"],
    ["direct", 1, "runtime"],
    ["indirect", 2, "runtime"],
  ]);
  const files = (revision: Revision) =>
    revision.affectedFiles
      .map(({ path, shortestPath, usage }) => [path, shortestPath.distance, usage])
      .sort();
  expect(files(base)).toEqual([["retired.ts", 1, "runtime"]]);
  expect(files(head)).toEqual([
    [activeRoute, 3, "runtime"],
    ["runtime.ts", 1, "runtime"],
    ["types.ts", 1, "type-only"],
  ]);

  const [removed] = base.affectedEndpoints;
  const [affected] = head.affectedEndpoints;
  expect(base.affectedEndpoints).toHaveLength(1);
  expect(head.affectedEndpoints).toHaveLength(1);
  expect(removed).toMatchObject({
    status: "removed",
    route: { path: "/api/legacy", method: "DELETE", registration: { path: legacyRoute } },
    registrationChanges: [{ side: "base" }],
  });
  expect(affected).toMatchObject({
    status: "observed",
    route: { path: "/api/current", method: "GET", registration: { path: activeRoute } },
    handlerImpact: {
      distance: 3,
      change: {
        head: { path: "logic.ts", range: { start: 1, count: 2 } },
        base: { path: "logic.ts", range: { start: 1, count: 3 } },
      },
    },
  });
  if (!affected.handlerImpact?.path) throw new Error("Missing endpoint witness");
  expect(evidenceLabels(head, affected.handlerImpact.path)).toEqual([
    ["runtime.ts", 2, "CALLS"],
    ["runtime.ts", 3, "CALLS"],
    [activeRoute, 2, "CALLS"],
  ]);
  expect(evidenceLabels(base, base.affectedSymbols[0].shortestPath)).toEqual([
    ["retired.ts", 2, "CALLS"],
  ]);
  expect(base.sourceRoot).toBe(`${diff.repositoryUrl}/blob/${baseSha}/`);
  expect(head.sourceRoot).toBe(`${diff.repositoryUrl}/blob/${headSha}/`);

  expect(report.summary).toMatchObject({ changedFiles: 2, modified: 1, deleted: 1, skipped: 0 });
  expect(head.summary.affectedSymbols).toEqual({
    total: 4,
    direct: 2,
    transitive: 2,
    runtime: 3,
    typeOnly: 1,
    runtimeUnconfirmed: 0,
  });
  expect(base.summary.endpoints.removed).toBe(1);
  expect(head.summary.endpoints.observed).toBe(1);
});

it("keeps each uncertainty class out of confirmed evidence", () => {
  const head = report.revisions.head;
  const labels = Object.fromEntries(
    Object.entries(head.observations).map(([status, observations]) => [
      status,
      observations
        .map((entry) =>
          entry.kind === "dependency"
            ? [
                entry.sourcePath,
                entry.observation.evidence.range.start.line,
                entry.observation.reason,
              ]
            : [
                entry.observation.source.path,
                entry.observation.source.range.start.line,
                entry.observation.reason,
              ],
        )
        .sort(),
    ]),
  );
  expect(labels).toEqual({
    unresolved: [
      ["retired.ts", 1, "missing-symbol"],
      ["retired.ts", 2, "missing-symbol"],
      ["uncertain.ts", 1, "missing-module"],
    ],
    external: [["uncertain.ts", 2, "external-module"]],
    dynamic: [["uncertain.ts", 4, "runtime-expression"]],
    ambiguous: [["uncertain.ts", 4, "multiple-targets"]],
  });
  expect(head.summary.observations).toEqual({
    unresolved: 3,
    external: 1,
    dynamic: 1,
    ambiguous: 1,
  });
  expect(new Set(head.evidence.edges.map(({ edge }) => edge.status))).toEqual(
    new Set(["resolved"]),
  );
});

it("calculates factors from labelled line changes, revision-local impacts and route deletions", () => {
  const { C, D, A, T, H } = report.riskFactors;
  // Git adds 2 lines and deletes 5. There are 7 runtime symbol/file witnesses, 2 type-only,
  // a 3-hop deepest runtime witness and 2 endpoints. Only the legacy route shape disappears.
  expect(C).toMatchObject({ score: 7, reasons: [], evidence: { additions: 2, deletions: 5 } });
  expect(D).toMatchObject({
    score: 29,
    reasons: [],
    evidence: { confirmedEndpoints: 2, maxRuntimeDepth: 3 },
  });
  expect(A).toMatchObject({
    score: 20,
    reasons: [],
    evidence: {
      anchoredChanges: 1,
      routeSurface: {
        added: [],
        removed: [
          {
            method: "DELETE",
            path: "/api/legacy",
            edit: { side: "base", source: { path: legacyRoute } },
          },
        ],
      },
    },
  });
  expect(T).toMatchObject({
    score: null,
    evidence: { linkedSymbols: 0 },
  });
  expect(T.reasons).toContain("no-head-tests-discovered");
  expect(T.reasons).toContain("no-confirmed-runtime-symbol-links");
  expect(H).toMatchObject({
    score: null,
    reasons: ["historical-evidence-unavailable"],
    evidence: null,
  });
});

it("retains a longer runtime path and uses it for endpoint impact when a type-only shortcut exists", async () => {
  function withTypeShortcut(revision: typeof sources.base | typeof sources.head) {
    return {
      ...revision,
      files: revision.files.map((file) =>
        file.path === "runtime.ts"
          ? {
              ...file,
              text:
                'import type { Shape } from "./logic";\n' +
                file.text.replace("indirect()", "indirect(): number | Shape"),
            }
          : file,
      ),
    };
  }
  const result = await analyzeComparisonSources(
    diff,
    { base: withTypeShortcut(sources.base), head: withTypeShortcut(sources.head) },
    typeScriptAnalyzer,
  );
  const head = result.revisions.head;
  const consumer = head.affectedSymbols.find(
    ({ shortestPath }) => name(head, shortestPath.nodeId) === "GET",
  );
  expect(consumer).toMatchObject({
    usage: "runtime",
    shortestPath: { usage: "type-only", distance: 2 },
    runtimePath: { usage: "runtime", distance: 3 },
  });
  const handler = head.affectedEndpoints[0].handlerImpact;
  expect(handler?.path).toEqual(consumer?.runtimePath);
  if (!handler?.path) throw new Error("Missing runtime witness");
  expect(evidenceLabels(head, handler.path)).toEqual([
    ["runtime.ts", 3, "CALLS"],
    ["runtime.ts", 4, "CALLS"],
    [activeRoute, 2, "CALLS"],
  ]);
  expect(result.riskFactors.D.evidence.maxRuntimeDepth).toBe(3);
});

it("produces byte-identical complete reports when input tree and file order changes", async () => {
  const replay = await analyzeComparisonSources(
    { ...diff, files: [...diff.files].reverse() },
    {
      base: { ...sources.base, files: [...sources.base.files].reverse() },
      head: { ...sources.head, files: [...sources.head.files].reverse() },
    },
    typeScriptAnalyzer,
  );
  expect(JSON.stringify(replay)).toBe(JSON.stringify(report));
});

it("keeps the weighted score visible and cites a confirmed breaking HTTP contract floor", () => {
  expect(report.riskAssessment).toMatchObject({
    modelVersion: "risk-score-v2",
    score: 1235 / 70,
    severity: "High",
    evidenceCoverage: { ratio: 0.7, level: "partial", status: "partial" },
    severityFloors: [
      {
        reason: "breaking-public-api",
        minimumSeverity: "High",
        evidence: ["/riskFactors/A/evidence/routeSurface/removed/0"],
      },
    ],
  });
  expect(report.riskFactors.A.evidence.routeSurface?.removed[0]).toMatchObject({
    path: "/api/legacy",
    edit: { side: "base", source: { path: legacyRoute } },
  });
});

it("explicitly marks truncated traversal and retains witnesses already found", async () => {
  const partial = await analyzeComparisonSources(diff, sources, typeScriptAnalyzer, {
    limits: { maxDepth: 1 },
  });
  expect(partial).toMatchObject({
    complete: false,
    exactDiffComplete: true,
    traversalLimits: { maxDepth: 1 },
  });
  expect(partial.revisions.head.traversal).toMatchObject({
    complete: false,
    truncated: true,
    limitsHit: ["depth"],
  });
  expect(symbolLabels(partial.revisions.head)).toEqual([
    ["Alias", 1, "runtime-unconfirmed"],
    ["direct", 1, "runtime"],
  ]);
  expect(partial.revisions.head.affectedEndpoints).toEqual([]);
  expect(partial.revisions.base.summary.endpoints.removed).toBe(1);
  expect(partial.riskFactors).toMatchObject({
    C: { score: 7 },
    D: {
      score: null,
      reasons: ["head-traversal-incomplete"],
      evidence: { revisions: { head: { affectedSymbols: { runtime: 1, runtimeUnconfirmed: 1 } } } },
    },
    A: { score: 20 },
  });
  expect(partial.riskAssessment).toMatchObject({
    score: 510 / 45,
    severity: "High",
    evidenceCoverage: { ratio: 0.45, level: "low", status: "partial" },
    severityFloors: [{ reason: "breaking-public-api" }],
  });
});

it("preserves base evidence when head parsing exceeds a resource limit", async () => {
  const partial = await analyzeComparisonSources(diff, sources, {
    ...typeScriptAnalyzer,
    identifyRoutes: (files, revision) => {
      if (revision.commitSha === headSha)
        return Promise.reject(
          new SourceParseError("PARSER_LIMIT", {
            resource: "dependency-records",
            observed: 20_001,
            maximum: 20_000,
          }),
        );
      return typeScriptAnalyzer.identifyRoutes(files, revision);
    },
  });
  expect(partial.complete).toBe(false);
  expect(partial.revisions.head).toMatchObject({
    complete: false,
    unavailable: "PARSER_LIMIT",
    parserLimit: { resource: "dependency-records", observed: 20_001, maximum: 20_000 },
    graph: null,
    traversal: null,
    mappingOmissions: [{ path: "logic.ts", reason: "not-indexed" }],
  });
  expect(
    partial.revisions.base.affectedEndpoints.map(({ route, status }) => [route.path, status]),
  ).toEqual([
    ["/api/current", "indeterminate"],
    ["/api/legacy", "indeterminate"],
  ]);
  expect(
    partial.revisions.base.affectedSymbols.some(
      ({ shortestPath }) => name(partial.revisions.base, shortestPath.nodeId) === "formerCaller",
    ),
  ).toBe(true);
  expect(partial.riskFactors).toMatchObject({
    C: { score: 7 },
    D: {
      score: null,
      // The missing head leaves all touched base declarations as traversal roots.
      evidence: { revisions: { base: { affectedSymbols: { runtime: 4 } } } },
    },
    A: {
      score: null,
      reasons: ["head-analysis-unavailable"],
      evidence: { routeSurface: null, anchoredChanges: null },
    },
  });
  expect(partial.riskFactors.D.reasons).toContain("head-analysis-unavailable");
  expect(partial.riskAssessment).toMatchObject({
    score: 7,
    severity: "Insufficient evidence",
    evidenceCoverage: { ratio: 0.3, level: "low", status: "partial" },
    severityFloors: [],
  });
});

it("accounts for unsupported changes, missing source files and syntax diagnostics", async () => {
  const unsupported = {
    ...changedFile({ kind: "added", old: null, new: fileVersion("README.md", "3") }),
    analysis: { status: "skipped" as const, reason: "unsupported_extension" as const },
  };
  const result = await analyzeComparisonSources(
    { ...diff, files: [...diff.files, unsupported] },
    {
      base: sources.base,
      head: {
        ...sources.head,
        files: [...sources.head.files, { path: "invalid.ts", text: "function )" }],
        omissions: [{ path: "large.ts", reason: "file-size-limit" }],
      },
    },
    typeScriptAnalyzer,
  );
  expect(result).toMatchObject({ complete: false, summary: { changedFiles: 3, skipped: 1 } });
  expect(result.revisions.head).toMatchObject({
    inputs: { omissions: [{ path: "large.ts", reason: "file-size-limit" }] },
    skipped: [{ path: "invalid.ts", reason: "syntax-error" }],
    mappingOmissions: [{ path: "README.md", reason: "unsupported_extension" }],
  });
  expect(result.revisions.head.diagnostics[0]).toMatchObject({
    path: "invalid.ts",
    phase: "syntax",
  });
  expect(result.revisions.base.affectedEndpoints).toMatchObject([{ status: "indeterminate" }]);
  expect(result.riskFactors).toMatchObject({
    C: { score: 7, evidence: { lineDiffsAvailable: 3 } },
    D: { score: null },
    A: {
      score: null,
      reasons: ["changed-files-outside-analysis", "head-source-coverage-incomplete"],
    },
  });
  expect(result.riskFactors.D.reasons).toContain("changed-files-outside-analysis");
  expect(result.riskFactors.D.reasons).toContain("head-source-coverage-incomplete");
});

function sourceFiles(files: { path: string; text: string }[]) {
  return {
    files: [{ path: "package.json", text: '{"dependencies":{"next":"16.0.0"}}' }, ...files],
    otherFiles: 0,
    omissions: [],
  };
}

function replaceLine(path: string, line: number) {
  return changedFile(
    { kind: "modified", old: fileVersion(path, "1"), new: fileVersion(path, "2") },
    [{ old: { start: line, count: 1 }, new: { start: line, count: 1 } }],
  );
}

it("counts a method replacement as two pinned changes to the same route template", async () => {
  const path = "app/items/[id]/route.ts";
  const result = await analyzeComparisonSources(
    { ...diff, files: [replaceLine(path, 1)] },
    {
      base: sourceFiles([{ path, text: "export function GET() { return 1; }\n" }]),
      head: sourceFiles([{ path, text: "export function POST() { return 1; }\n" }]),
    },
    typeScriptAnalyzer,
  );
  expect(result.riskFactors).toMatchObject({
    C: { score: 2 },
    D: { score: 10, evidence: { confirmedEndpoints: 2 } },
    A: {
      score: 40,
      evidence: {
        routeSurface: {
          removed: [
            {
              method: "GET",
              path: "/items/[id]",
              edit: { side: "base", hunk: { start: 1, count: 1 } },
            },
          ],
          added: [
            {
              method: "POST",
              path: "/items/[id]",
              edit: { side: "head", hunk: { start: 1, count: 1 } },
            },
          ],
        },
      },
    },
  });
});

it("counts an Express registration edit to the same public method and path once for dependency impact", async () => {
  const path = "server.ts";
  const prefix = 'import express from "express";\nconst app = express();\n';
  const result = await analyzeComparisonSources(
    { ...diff, files: [replaceLine(path, 3)] },
    {
      base: sourceFiles([{ path, text: prefix + 'app.get("/same", () => 1);\n' }]),
      head: sourceFiles([{ path, text: prefix + 'app.get("/same", () => 2);\n' }]),
    },
    typeScriptAnalyzer,
  );
  expect(result.riskFactors).toMatchObject({
    C: { score: 2 },
    D: { score: 5, evidence: { confirmedEndpoints: 1 } },
    A: { score: 0, evidence: { routeSurface: { added: [], removed: [] } } },
  });
});

it("detects a Next.js URL change from an exact file rename with zero line churn", async () => {
  const old = "app/old/route.ts";
  const next = "app/new/route.ts";
  const text = "export function GET() { return 1; }\n";
  const file = changedFile({
    kind: "renamed",
    old: fileVersion(old, "1"),
    new: fileVersion(next, "1"),
    similarity: 100,
  });
  const result = await analyzeComparisonSources(
    { ...diff, files: [file] },
    { base: sourceFiles([{ path: old, text }]), head: sourceFiles([{ path: next, text }]) },
    typeScriptAnalyzer,
  );
  expect(result.riskFactors).toMatchObject({
    C: { score: 0 },
    D: { score: 10 },
    A: {
      score: 40,
      evidence: {
        routeSurface: {
          removed: [{ path: "/old", edit: { side: "base", source: { path: old } } }],
          added: [{ path: "/new", edit: { side: "head", source: { path: next } } }],
        },
      },
    },
  });
});

it("retains route catalogue deltas without claiming a contract score if the registration edit is missing", async () => {
  const path = "server.ts";
  const base =
    'import express from "express";\nconst app = express();\napp.get("/same", () => 1);\n';
  const head = base.replace("const app = express();", "const app = otherFactory();");
  const result = await analyzeComparisonSources(
    { ...diff, files: [replaceLine(path, 2)] },
    { base: sourceFiles([{ path, text: base }]), head: sourceFiles([{ path, text: head }]) },
    typeScriptAnalyzer,
  );
  expect(result.riskFactors.A).toMatchObject({
    score: null,
    reasons: ["route-surface-delta-without-git-edit"],
    evidence: { anchoredChanges: 0, routeSurface: { removed: [{ path: "/same", edit: null }] } },
  });
});

it("keeps a route replaced by a dynamic path out of confirmed dependency and contract scoring", async () => {
  const path = "server.ts";
  const prefix = 'import express from "express";\nconst app = express();\n';
  const result = await analyzeComparisonSources(
    { ...diff, files: [replaceLine(path, 3)] },
    {
      base: sourceFiles([{ path, text: prefix + 'app.get("/existing", () => 1);\n' }]),
      head: sourceFiles([{ path, text: prefix + "app.get(process.env.ROUTE, () => 1);\n" }]),
    },
    typeScriptAnalyzer,
  );
  expect(result.riskFactors).toMatchObject({
    C: { score: 2 },
    D: { score: null, evidence: { confirmedEndpoints: 0 } },
    A: {
      score: null,
      reasons: ["route-surface-uncertain"],
      evidence: { uncertainRouteSurface: 1 },
    },
  });
  expect(result.riskAssessment).toMatchObject({
    score: 2,
    severity: "Insufficient evidence",
    severityFloors: [],
  });
});

it("preserves Low severity when an explicit wildcard still covers the removed method", async () => {
  const path = "server.ts";
  const prefix = 'import express from "express";\nconst app = express();\n';
  const result = await analyzeComparisonSources(
    { ...diff, files: [replaceLine(path, 3)] },
    {
      base: sourceFiles([{ path, text: prefix + 'app.get("/same", () => 1);\n' }]),
      head: sourceFiles([{ path, text: prefix + 'app.all("/same", () => 1);\n' }]),
    },
    typeScriptAnalyzer,
  );
  expect(result.riskFactors.A.score).toBe(20);
  expect(result.riskFactors.A.evidence.routeSurface?.removed).toEqual([]);
  expect(result.riskAssessment).toMatchObject({ severity: "Low", severityFloors: [] });
});

it.each([true, false])(
  "requires five distinct entry points with confirmed handler impact (resolved: %s)",
  async (resolved) => {
    const path = "server.ts";
    function server(value: number) {
      const declarations = Array.from({ length: 5 }, (_, i) => {
        const handler = resolved ? `() => ${String(value)}` : `lookup(${String(value)})`;
        return `app.get("/item${String(i)}", ${handler});\n`;
      });
      return 'import express from "express";\nconst app = express();\n' + declarations.join("");
    }
    const file = changedFile(
      { kind: "modified", old: fileVersion(path, "1"), new: fileVersion(path, "2") },
      [{ old: { start: 3, count: 5 }, new: { start: 3, count: 5 } }],
    );
    const result = await analyzeComparisonSources(
      { ...diff, files: [file] },
      {
        base: sourceFiles([{ path, text: server(1) }]),
        head: sourceFiles([{ path, text: server(2) }]),
      },
      typeScriptAnalyzer,
    );
    expect(result.revisions.head.affectedEndpoints).toHaveLength(5);
    expect(result.riskAssessment.score).toBeLessThan(30);
    if (resolved) {
      expect(result.riskAssessment).toMatchObject({
        severity: "High",
        confirmedAffectedEntryPoints: 5,
        severityFloors: [
          {
            reason: "affected-public-entry-points",
            evidence: Array.from(
              { length: 5 },
              (_, i) => `/revisions/head/affectedEndpoints/${String(i)}`,
            ),
          },
        ],
      });
    } else {
      expect(
        result.revisions.head.affectedEndpoints.every(({ handlerImpact }) => !handlerImpact),
      ).toBe(true);
      expect(result.riskAssessment).toMatchObject({
        severity: "Insufficient evidence",
        confirmedAffectedEntryPoints: 0,
        severityFloors: [],
      });
    }
  },
);

it("distinguishes no observed dependencies from unresolved dependency evidence", async () => {
  const path = "isolated.ts";
  const change = { ...diff, files: [replaceLine(path, 1)] };
  const base = sourceFiles([{ path, text: "export const count = 1;\n" }]);
  const head = sourceFiles([{ path, text: "export const count = 2;\n" }]);
  const complete = await analyzeComparisonSources(change, { base, head }, typeScriptAnalyzer);
  expect(complete.riskFactors).toMatchObject({ D: { score: 0 }, A: { score: 0 } });
  const partial = await analyzeComparisonSources(
    change,
    {
      base,
      head: {
        ...head,
        files: [...head.files, { path: "caller.ts", text: 'import "./unknown";\n' }],
      },
    },
    typeScriptAnalyzer,
  );
  expect(partial.riskFactors).toMatchObject({
    D: { score: null, reasons: ["no-confirmed-impact-with-unresolved-observations"] },
    A: { score: 0 },
  });
});

it("caps dependency and contract scores while retaining raw findings", async () => {
  const logic = "logic.ts";
  const callers =
    'import { value } from "./logic";\n' +
    Array.from(
      { length: 55 },
      (_, i) => `export function caller${String(i)}() { return value(); }\n`,
    ).join("");
  const endpoints = Array.from({ length: 6 }, (_, i) => ({
    path: `app/new${String(i)}/route.ts`,
    text: "export function GET() { return 1; }\n",
  }));
  const files = [
    replaceLine(logic, 1),
    ...endpoints.map(({ path }) =>
      changedFile({ kind: "added", old: null, new: fileVersion(path, "4") }, [
        { old: { start: 0, count: 0 }, new: { start: 1, count: 1 } },
      ]),
    ),
  ];
  const result = await analyzeComparisonSources(
    { ...diff, files },
    {
      base: sourceFiles([
        { path: logic, text: "export function value() { return 1; }\n" },
        { path: "callers.ts", text: callers },
      ]),
      head: sourceFiles([
        { path: logic, text: "export function value() { return 2; }\n" },
        { path: "callers.ts", text: callers },
        ...endpoints,
      ]),
    },
    typeScriptAnalyzer,
  );
  // 55 runtime symbols and a runtime file, one hop, six endpoint shapes. Six additions at 20 each.
  expect(result.riskFactors).toMatchObject({
    C: { score: 8 },
    D: {
      score: 100,
      evidence: {
        confirmedEndpoints: 6,
        maxRuntimeDepth: 1,
        revisions: { head: { affectedSymbols: { runtime: 55 } } },
      },
    },
    A: { score: 100, evidence: { anchoredChanges: 6 } },
  });
});

it.each([
  ["/items/:id", "/items/:id(\\d+)", "indeterminate"],
  ["/items/:id", "/items/:id+", "indeterminate"],
  ["/static", "/ab+cd", "indeterminate"],
  ["/static", "/*rest", "indeterminate"],
  ["/static", "/:replacement", "indeterminate"],
  ["/fixed", "/other", "removed"],
])(
  "distinguishes %s from %s without guessing unsupported route languages",
  async (before, after, status) => {
    const path = "server.ts";
    const revision = (route: string) =>
      sourceFiles([
        {
          path,
          text:
            'import express from "express";\nconst app = express();\napp.get(' +
            JSON.stringify(route) +
            ", () => 1);\n",
        },
      ]);
    const result = await analyzeComparisonSources(
      { ...diff, files: [replaceLine(path, 3)] },
      { base: revision(before), head: revision(after) },
      typeScriptAnalyzer,
    );
    expect(result.revisions.base.affectedEndpoints).toMatchObject([{ status }]);
    expect(result.riskFactors.A.evidence.routeSurface?.removed).toMatchObject([
      { path: before, confirmed: status === "removed" },
    ]);
    expect(result.riskAssessment.severityFloors.length).toBe(Number(status === "removed"));
  },
);

it.each([
  ["[id]", "[userId]", true],
  ["[...parts]", "[...rest]", true],
  ["[[...parts]]", "[[...rest]]", true],
  ["[id]", "[...parts]", false],
  ["[...parts]", "[[...parts]]", false],
])("preserves Next parameter cardinality from %s to %s", async (before, after, equivalent) => {
  const old = `app/users/${before}/route.ts`,
    next = `app/users/${after}/route.ts`;
  const text = "export function GET() {}";
  const change = changedFile({
    kind: "renamed",
    old: fileVersion(old, "1"),
    new: fileVersion(next, "1"),
    similarity: 100,
  });
  const result = await analyzeComparisonSources(
    { ...diff, files: [change] },
    { base: sourceFiles([{ path: old, text }]), head: sourceFiles([{ path: next, text }]) },
    typeScriptAnalyzer,
  );
  const surface = result.riskFactors.A.evidence.routeSurface;
  expect(surface?.added.length).toBe(equivalent ? 0 : 1);
  expect(surface?.removed.length).toBe(equivalent ? 0 : 1);
  expect(result.revisions.base.affectedEndpoints[0].status).toBe(
    equivalent ? "observed" : "indeterminate",
  );
  expect(result.riskAssessment.severityFloors).toEqual([]);
});

it.each([
  ["[id]", "removed"],
  ["[...parts]", "removed"],
  ["[[...parts]]", "indeterminate"],
])("distinguishes Next root / from /%s", async (segment, status) => {
  const old = "app/route.ts";
  const next = `app/${segment}/route.ts`;
  const text = "export function GET() {}";
  const change = changedFile({
    kind: "renamed",
    old: fileVersion(old, "1"),
    new: fileVersion(next, "1"),
    similarity: 100,
  });
  const result = await analyzeComparisonSources(
    { ...diff, files: [change] },
    { base: sourceFiles([{ path: old, text }]), head: sourceFiles([{ path: next, text }]) },
    typeScriptAnalyzer,
  );
  expect(result.revisions.base.affectedEndpoints).toMatchObject([{ status }]);
  expect(result.riskFactors.A.evidence.routeSurface?.removed).toMatchObject([
    { path: "/", confirmed: status === "removed" },
  ]);
  expect(result.riskAssessment.severityFloors.length).toBe(Number(status === "removed"));
});

it("scopes ambiguous Express mount targets to their mount prefix during removal checks", async () => {
  const path = "server.ts";
  const baseCode = `import express from "express";
const app = express();
app.get("/v1/items", () => 1);
app.get("/v2/items", () => 2);
`;
  const headCode = `import express from "express";
const app = express();
let dynamicRouter = express.Router();
app.use("/v1", dynamicRouter);
`;
  const result = await analyzeComparisonSources(
    {
      ...diff,
      files: [
        changedFile(
          { kind: "modified", old: fileVersion(path, "1"), new: fileVersion(path, "2") },
          [{ old: { start: 3, count: 2 }, new: { start: 3, count: 2 } }],
        ),
      ],
    },
    {
      base: sourceFiles([{ path, text: baseCode }]),
      head: sourceFiles([{ path, text: headCode }]),
    },
    typeScriptAnalyzer,
  );
  expect(
    result.revisions.base.affectedEndpoints.map(({ route, status }) => [route.path, status]).sort(),
  ).toEqual([
    ["/v1/items", "indeterminate"],
    ["/v2/items", "removed"],
  ]);
  expect(result.riskAssessment.severityFloors.map(({ reason }) => reason)).toEqual([
    "breaking-public-api",
  ]);
});

it("withholds confirmed endpoint removal when routing configuration is omitted on head", async () => {
  const path = "app/gone/route.ts";
  const result = await analyzeComparisonSources(
    {
      ...diff,
      files: [
        changedFile({ kind: "deleted", old: fileVersion(path, "1"), new: null }, [
          { old: { start: 1, count: 1 }, new: { start: 0, count: 0 } },
        ]),
        {
          ...changedFile({ kind: "added", old: null, new: fileVersion("next.config.mjs", "2") }),
          lines: { status: "omitted", reason: "oversized" },
          analysis: { status: "skipped", reason: "oversized" },
        },
      ],
    },
    {
      base: sourceFiles([{ path, text: "export function GET() {}\n" }]),
      head: {
        ...sourceFiles([]),
        omissions: [{ path: "next.config.mjs", reason: "file-size-limit" }],
      },
    },
    typeScriptAnalyzer,
  );
  expect(result.revisions.base.affectedEndpoints).toMatchObject([{ status: "indeterminate" }]);
  expect(result.riskFactors.A.evidence.routeSurface?.removed).toMatchObject([
    { path: "/gone", confirmed: false },
  ]);
  expect(result.riskAssessment.severityFloors).toEqual([]);
});

it("maps same-line edits and reports ambiguous sibling removal", async () => {
  const path = "siblings.ts";
  const input = (text: string) => ({ files: [{ path, text }], omissions: [], otherFiles: 0 });
  const result = await analyzeComparisonSources(
    {
      ...diff,
      files: [
        changedFile(
          { kind: "modified", old: fileVersion(path, "1"), new: fileVersion(path, "2") },
          [
            { old: { start: 1, count: 1 }, new: { start: 1, count: 1 } },
            { old: { start: 2, count: 1 }, new: { start: 1, count: 0 } },
          ],
        ),
      ],
    },
    {
      base: input("export const a = 1, b = 2;\n{ const item = 1; }\n{ const item = 1; }\n"),
      head: input("export const a = 3, b = 2;\n{ const item = 1; }\n"),
    },
    typeScriptAnalyzer,
  );
  expect
    .soft(result.revisions.head.changedSymbols.map(({ id }) => name(result.revisions.head, id)))
    .toEqual(["a"]);
  expect.soft(result.revisions.base.changedSymbols).toEqual([]);
  expect
    .soft(result.revisions.base.mappingOmissions)
    .toContainEqual(expect.objectContaining({ path, reason: "ambiguous-declaration" }));
});

it("discovers directory and integration tests while excluding helpers", async () => {
  const input = {
    files: [
      "src/logic.ts",
      "__tests__/logic.ts",
      "__tests__/helpers/db.ts",
      "__tests__/setup.ts",
      "specs/client.integration-test.ts",
      "src/contest.ts",
    ].map((path) => ({
      path,
      text: "export {};",
    })),
    omissions: [],
    otherFiles: 0,
  };
  const result = await analyzeComparisonSources(
    { ...diff, files: [] },
    { base: input, head: input },
    typeScriptAnalyzer,
  );
  expect(result.testRecommendations?.revisions.head.files.map(({ path }) => path)).toEqual([
    "__tests__/logic.ts",
    "specs/client.integration-test.ts",
  ]);
});

it("maps a removed distinct sibling to the base declaration and leaves the surviving sibling alone", async () => {
  const path = "siblings.ts";
  const input = (text: string) => ({ files: [{ path, text }], omissions: [], otherFiles: 0 });
  const { revisions } = await analyzeComparisonSources(
    {
      ...diff,
      files: [
        changedFile(
          { kind: "modified", old: fileVersion(path, "1"), new: fileVersion(path, "2") },
          [{ old: { start: 1, count: 1 }, new: { start: 0, count: 0 } }],
        ),
      ],
    },
    {
      base: input("{ const item = 1; }\n{ const item = 2; }\n"),
      head: input("{ const item = 2; }\n"),
    },
    typeScriptAnalyzer,
  );
  expect(revisions.head.changedSymbols).toEqual([]);
  expect(revisions.base.mappingOmissions).toEqual([]);
  expect(revisions.base.changedSymbols).toEqual([
    expect.objectContaining({ evidence: { base: { path, range: { start: 1, count: 1 } } } }),
  ]);
});

it("reports incomplete test discovery when its pinned configuration is invalid", async () => {
  const input = sourceFiles([{ path: "module.ts", text: "export {};" }]);
  const invalid = {
    ...input,
    files: [...input.files, { path: "impactlens.tests.json", text: '{"suffixes":["**/*.test"]}' }],
  };
  const result = await analyzeComparisonSources(
    { ...diff, files: [] },
    { base: input, head: invalid },
    typeScriptAnalyzer,
  );
  expect(result.testRecommendations).toMatchObject({
    status: "incomplete",
    revisions: {
      base: { discoveryComplete: true, discovered: 0 },
      head: { discoveryComplete: false, discovered: 0 },
    },
  });
  expect(result.revisions.head.diagnostics).toContainEqual(
    expect.objectContaining({ code: "TEST_DISCOVERY_CONFIG_UNSUPPORTED" }),
  );
});

async function retarget(
  before: string,
  after: string,
  body: string,
  path = "service.ts",
  extra: { path: string; text: string }[] = [],
  hunks = [{ old: { start: 1, count: 1 }, new: { start: 1, count: after.split("\n").length } }],
) {
  const shared = [
    ...reportFixture.head.filter(({ path }) => path === "package.json"),
    ...extra,
    {
      path: "old.ts",
      text: "export function value(){return 1}\nexport interface Shape { a: number }\nexport const stable = 1; export function other(){return 3} export default value;",
    },
    {
      path: "new.ts",
      text: 'export function value(){return 2}\nexport interface Shape { b: number }\nexport { stable } from "./old"; export default value;',
    },
    {
      path: activeRoute,
      text: 'import { read } from "../../../service";\nexport function GET(){return read()}',
    },
    { path: "client.test.ts", text: 'import { read } from "./service";\nread()' },
  ];
  const input = (line: string) => ({
    files: [...shared, { path, text: line + "\n" + body }],
    otherFiles: 0,
    omissions: [],
  });
  return analyzeComparisonSources(
    {
      ...diff,
      files: [
        changedFile(
          { kind: "modified", old: fileVersion(path, "1"), new: fileVersion(path, "2") },
          hunks,
        ),
      ],
    },
    { base: input(before), head: input(after) },
    typeScriptAnalyzer,
  );
}

it("propagates a retargeted import to an unchanged caller, endpoint and test", async () => {
  const result = await retarget(
    'import { value } from "./old";',
    'import { value } from "./new";',
    "export function read(){return value()}",
  );
  const head = result.revisions.head;
  expect(symbolLabels(head)).toEqual([
    ["GET", 2, "runtime"],
    ["read", 1, "runtime"],
  ]);
  expect(head.changedSymbols).toEqual([]);
  expect(head.affectedEndpoints).toHaveLength(1);
  expect(head.affectedEndpoints[0]).toMatchObject({
    route: { path: "/api/current" },
    handlerImpact: {
      distance: 2,
      change: { head: { path: "service.ts", range: { start: 1, count: 1 } } },
    },
  });
  expect(result.testRecommendations?.recommendations).toMatchObject([
    { path: "client.test.ts", relationship: "confirmed" },
  ]);
  expect(result.riskFactors.D).toMatchObject({
    score: 15,
    evidence: { confirmedEndpoints: 1, maxRuntimeDepth: 2 },
  });
  expect(result.riskFactors.T).toMatchObject({
    score: 50,
    evidence: { eligibleSymbols: 2, linkedSymbols: 1 },
  });
  const witness = head.affectedEndpoints[0].handlerImpact?.path;
  if (!witness) throw new Error("Missing retargeted endpoint witness");
  expect(evidenceLabels(head, witness)).toEqual([
    ["service.ts", 2, "REFERENCES"],
    [activeRoute, 2, "CALLS"],
  ]);
  const firstEdge = head.evidence.edges.find(({ edge }) => edge.id === witness.steps[0]);
  expect(firstEdge).toMatchObject({
    sourcePath: "service.ts",
    edge: {
      binding: {
        base: { path: "old.ts", name: "value", usage: "runtime", kind: "CALLS" },
        head: { path: "new.ts", name: "value", usage: "runtime", kind: "CALLS" },
      },
    },
  });
});

it.each([
  [
    'import { value as run, stable } from "./old";',
    'import { value as run, stable } from "./new";',
    "export function read(){return run()}\nexport function sibling(){return stable}",
  ],
  [
    'import * as ns from "./old";',
    'import * as ns from "./new";',
    "export function read(){return ns.value()}\nexport function sibling(){return ns.stable}",
  ],
  [
    'import { value as run } from "./old";',
    'import { other as run } from "./old";',
    "export function read(){return run()}",
  ],
  ['import run from "./old";', 'import run from "./new";', "export function read(){return run()}"],
  [
    'import { value as run } from "./old";',
    'import { value as run } from "./new";\nimport {stable} from "./old";',
    "export function read(){return run()}",
  ],
])("tracks only the changed binding in %s", async (before, after, body) => {
  const result = await retarget(before, after, body);
  expect(symbolLabels(result.revisions.head)).toEqual([
    ["GET", 2, "runtime"],
    ["read", 1, "runtime"],
  ]);
});

it("anchors the endpoint to the import hunk after an unrelated earlier change", async () => {
  const result = await retarget(
    '// before\n\n\nimport { value } from "./old";',
    '// after\n\n\nimport { value } from "./new";',
    "export function read(){return value()}",
    "service.ts",
    [],
    [1, 4].map((start) => ({ old: { start, count: 1 }, new: { start, count: 1 } })),
  );
  expect(result.revisions.head.affectedEndpoints[0].handlerImpact?.change).toEqual({
    base: { path: "service.ts", range: { start: 4, count: 1 } },
    head: { path: "service.ts", range: { start: 4, count: 1 } },
  });
});

it("propagates through a star barrel and a second intermediate barrel", async () => {
  const result = await retarget(
    'export * from "./old";',
    'export * from "./new";',
    "",
    "barrel.ts",
    [
      { path: "bridge.ts", text: 'export * from "./barrel";' },
      {
        path: "service.ts",
        text: 'import { value, stable } from "./bridge";\nexport function read(){return value()}\nexport function sibling(){return stable}',
      },
    ],
  );
  expect(symbolLabels(result.revisions.head)).toEqual([
    ["GET", 2, "runtime"],
    ["read", 1, "runtime"],
  ]);
});

it("keeps type-only retargeting out of runtime endpoint and test-gap evidence", async () => {
  const result = await retarget(
    'import type { Shape } from "./old";',
    'import type { Shape } from "./new";',
    "export function read(): Shape {return {} as Shape}",
  );
  const head = result.revisions.head;
  expect(symbolLabels(head)).toEqual([
    ["GET", 2, "type-only"],
    ["read", 1, "type-only"],
  ]);
  expect(head.affectedEndpoints).toEqual([]);
  expect(result.riskFactors.T.evidence?.eligibleSymbols).toBe(0);
  expect(result.riskFactors.D.evidence).toMatchObject({
    confirmedEndpoints: 0,
    maxRuntimeDepth: 0,
  });
});

it("keeps runtime and type-only retargeting distinct in one import", async () => {
  const result = await retarget(
    'import { value, type Shape } from "./old";',
    'import { value, type Shape } from "./new";',
    "export function read(){return value()}\nexport type Input = Shape;",
  );
  expect(symbolLabels(result.revisions.head)).toEqual([
    ["GET", 2, "runtime"],
    ["Input", 1, "type-only"],
    ["read", 1, "runtime"],
  ]);
  expect(result.riskFactors.T.evidence?.eligibleSymbols).toBe(2);
});

it("ignores equivalent import spellings and unused retargeted imports", async () => {
  const result = await retarget(
    'import { value, stable } from "./old";',
    'import { value, stable } from "./new";',
    "export function read(){return stable}",
  );
  expect(symbolLabels(result.revisions.head)).toEqual([]);
  expect(result.revisions.head.affectedEndpoints).toEqual([]);
  expect(result.testRecommendations?.recommendations).toEqual([]);
  const equivalent = await retarget(
    'import { value } from "./old";',
    'import { value } from "./old.ts";',
    "export function read(){return value()}",
  );
  expect(symbolLabels(equivalent.revisions.head)).toEqual([]);
});

it.each([
  ["missing", "unresolved"],
  ["conflict", "ambiguous"],
] as const)("does not assert a retarget for %s", async (module, status) => {
  const result = await retarget(
    'import { value } from "./old";',
    'import { value } from "./' + module + '";',
    "export function read(){return value()}",
    "service.ts",
    [{ path: "conflict.ts", text: 'export * from "./old"; export * from "./new";' }],
  );
  expect(symbolLabels(result.revisions.head)).toEqual([]);
  expect(result.revisions.head.affectedEndpoints).toEqual([]);
  const observations = result.revisions.head.observations[status];
  expect(
    observations.some(
      (entry) =>
        entry.kind === "dependency" &&
        entry.sourcePath === "service.ts" &&
        entry.observation.evidence.kind === "call",
    ),
  ).toBe(true);
  expect(result.riskFactors.D.score).toBeNull();
});

it("IL-03 keeps GET /user indeterminate when middleware replaces its registration", async () => {
  const path = "server.js";
  const revision = (method: string) =>
    sourceFiles([
      {
        path,
        text: `import express from "express";
const app = express();
const handler = (req, res) => res.send("user");
app.${method}("/user", handler);
`,
      },
    ]);
  const result = await analyzeComparisonSources(
    { ...diff, files: [replaceLine(path, 4)] },
    { base: revision("get"), head: revision("use") },
    typeScriptAnalyzer,
  );
  expect(result.revisions.base.summary.endpoints).toEqual({
    observed: 0,
    removed: 0,
    indeterminate: 1,
  });
  expect(result.riskFactors.A.evidence.routeSurface?.removed).toMatchObject([
    { method: "GET", path: "/user", confirmed: false },
  ]);
  expect(result.riskFactors.D.evidence.confirmedEndpoints).toBe(0);
  expect(result.riskAssessment.severityFloors).toEqual([]);
});

it("IL-04 excludes a deleted test application from public contracts", async () => {
  const path = "server.test.js";
  const result = await analyzeComparisonSources(
    {
      ...diff,
      files: [
        changedFile({ kind: "deleted", old: fileVersion(path, "1"), new: null }, [
          { old: { start: 1, count: 3 }, new: { start: 0, count: 0 } },
        ]),
      ],
    },
    {
      base: sourceFiles([
        {
          path,
          text: `import express from "express";
const app = express();
app.get("/user", (req, res) => res.send("user"));
`,
        },
      ]),
      head: sourceFiles([]),
    },
    typeScriptAnalyzer,
  );
  expect(result.revisions.base.affectedEndpoints).toEqual([]);
  expect(result.riskFactors.A.evidence.routeSurface).toEqual({ added: [], removed: [] });
  expect(result.riskFactors.A.evidence.anchoredChanges).toBe(0);
  expect(result.riskFactors.D.evidence.confirmedEndpoints).toBe(0);
  expect(result.riskAssessment.severityFloors).toEqual([]);
});

it.each([
  ["app.use(handler);", "indeterminate"],
  ['app.use("/USER/", handler);', "indeterminate"],
  ['app.use("/:name", handler);', "indeterminate"],
  ['app.use("/users", handler);', "removed"],
  ['app.use("/user/detail/extra", handler);', "removed"],
  ['app.use("/other", external);', "removed"],
  ["", "removed"],
])("IL-03 checks the prefix boundary for %s", async (replacement, status) => {
  const path = "server.ts";
  const revision = (registration: string) =>
    sourceFiles([
      {
        path,
        text: `import express from "express";
const app = express();
const handler = () => 1;
${registration}
`,
      },
    ]);
  const result = await analyzeComparisonSources(
    { ...diff, files: [replaceLine(path, 4)] },
    { base: revision('app.post("/user/detail", handler);'), head: revision(replacement) },
    typeScriptAnalyzer,
  );
  const removed = status === "removed";
  expect(result.revisions.base.affectedEndpoints).toMatchObject([{ status }]);
  expect(result.revisions.head.affectedEndpoints).toEqual([]);
  expect(result.riskFactors.A.evidence.routeSurface).toMatchObject({
    added: [],
    removed: [{ confirmed: removed }],
  });
  expect(result.riskFactors.D.evidence.confirmedEndpoints).toBe(Number(removed));
  expect(result.riskAssessment.severityFloors.map(({ reason }) => reason)).toEqual(
    removed ? ["breaking-public-api"] : [],
  );
});

it("IL-03 resolves middleware under each production mount and ignores detached routers", async () => {
  const path = "server.ts";
  const revision = (registration: string) =>
    sourceFiles([
      {
        path,
        text: `import express from "express";
const app = express(), router = express.Router(), detached = express.Router();
const handler = () => 1;
app.use("/api", router);
detached.use(handler);
${registration}
`,
      },
    ]);
  const result = await analyzeComparisonSources(
    { ...diff, files: [replaceLine(path, 6)] },
    {
      base: revision('app.get("/api/user", handler); app.get("/other/user", handler);'),
      head: revision('router.use("/user", handler);'),
    },
    typeScriptAnalyzer,
  );
  expect(result.revisions.base.affectedEndpoints).toMatchObject([
    {
      route: { path: "/api/user" },
      status: "indeterminate",
      possibleMiddleware: {
        path: "/api/user",
        registration: { path, range: { start: { line: 6 } } },
      },
    },
    { route: { path: "/other/user" }, status: "removed" },
  ]);
  expect(result.riskFactors.A.evidence.routeSurface?.removed).toMatchObject([
    { path: "/api/user", confirmed: false },
    { path: "/other/user", confirmed: true },
  ]);
  expect(result.riskAssessment.severityFloors).toMatchObject([
    { reason: "breaking-public-api", evidence: ["/riskFactors/A/evidence/routeSurface/removed/1"] },
  ]);
});

it("IL-04 excludes test registrations on production apps and keeps production router impact", async () => {
  const files = (value: number) =>
    sourceFiles([
      { path: "impactlens.tests.json", text: '{"suffixes":[".check"],"directories":["cases"]}' },
      {
        path: "server.ts",
        text: `import express from "express";
import { router } from "./router";
export const app = express();
app.use("/public", router);
`,
      },
      {
        path: "router.ts",
        text: `import express from "express";
export const router = express.Router();
export function handler() { return ${String(value)}; }
router.get("/user", handler);
`,
      },
      {
        path: "server.check.ts",
        text: `import { app } from "./server";
import { handler } from "./router";
app.get("/test", handler);
app.use("/public", handler);
app.get(runtimePath, handler);
handler();
`,
      },
      {
        path: "cases/router.ts",
        text: `import express from "express";
import { router, handler } from "../router";
const app = express();
app.use("/fixture", router);
router.get("/test", handler);
`,
      },
    ]);
  const result = await analyzeComparisonSources(
    { ...diff, files: [replaceLine("router.ts", 3)] },
    { base: files(1), head: files(2) },
    typeScriptAnalyzer,
  );
  expect(result.revisions.head.affectedEndpoints).toMatchObject([
    { status: "observed", route: { path: "/public/user", handlers: [{ role: "handler" }] } },
  ]);
  expect(result.revisions.head.affectedEndpoints[0].route.handlers).toHaveLength(1);
  expect(result.riskFactors.D.evidence.confirmedEndpoints).toBe(1);
  expect(result.riskFactors.A.evidence).toMatchObject({
    anchoredChanges: 0,
    uncertainRouteSurface: 0,
  });
  expect(result.testRecommendations?.recommendations).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ path: "server.check.ts", relationship: "confirmed" }),
    ]),
  );
});

it("IL-04 keeps a production removal confirmed when only tests still register the path", async () => {
  const path = "server.ts";
  const files = (registration: string) =>
    sourceFiles([
      {
        path,
        text: `import express from "express";
export const app = express();
${registration}
`,
      },
      {
        path: "__tests__/server.ts",
        text: `import { app } from "../server";
app.get("/user", () => 1);
app.use(() => 1);
`,
      },
    ]);
  const result = await analyzeComparisonSources(
    { ...diff, files: [replaceLine(path, 3)] },
    { base: files('app.get("/user", () => 1);'), head: files("") },
    typeScriptAnalyzer,
  );
  expect(result.revisions.base.summary.endpoints).toEqual({
    observed: 0,
    removed: 1,
    indeterminate: 0,
  });
  expect(result.riskFactors.A.evidence.routeSurface?.removed).toMatchObject([
    { path: "/user", confirmed: true },
  ]);
  expect(result.riskAssessment.severityFloors).toMatchObject([{ reason: "breaking-public-api" }]);
});

it.each(["constructor() { const initial = value(); }", "field = value();"])(
  "IL-05 propagates %s through construction to a handler and endpoint",
  async (member) => {
    const files = (value: number) =>
      sourceFiles([
        { path: "logic.ts", text: `export function value() { return ${String(value)}; }` },
        {
          path: "client.ts",
          text: `import { value } from "./logic";
export class Client { ${member} }`,
        },
        {
          path: activeRoute,
          text: `import { Client as Service } from "../../../client";
export function GET() { return new Service(); }`,
        },
        { path: "client.test.ts", text: 'import { GET } from "./app/api/current/route"; GET();' },
      ]);
    const result = await analyzeComparisonSources(
      { ...diff, files: [replaceLine("logic.ts", 1)] },
      { base: files(1), head: files(2) },
      typeScriptAnalyzer,
    );
    const head = result.revisions.head;
    expect(symbolLabels(head)).toContainEqual(["GET", 2, "runtime"]);
    const path = head.affectedEndpoints[0]?.handlerImpact?.path;
    if (!path) throw new Error("Missing construction witness");
    expect(evidenceLabels(head, path)).toEqual([
      ["client.ts", 2, "CALLS"],
      [activeRoute, 2, "CALLS"],
    ]);
    expect(head.affectedEndpoints).toMatchObject([
      { route: { path: "/api/current" }, handlerImpact: { distance: 2 } },
    ]);
    expect(result.riskFactors.D.evidence.confirmedEndpoints).toBe(1);
    expect(result.testRecommendations?.recommendations).toMatchObject([
      { path: "client.test.ts", relationship: "confirmed" },
    ]);
  },
);

it("IL-06 scores equivalent pinned test inventories equally and excludes test targets", async () => {
  async function compare(path: string, custom: boolean) {
    const files = (value: number) =>
      sourceFiles([
        ...(custom ? [{ path: "impactlens.tests.json", text: '{"suffixes":[".check"]}' }] : []),
        { path: "logic.ts", text: `export function value() { return ${String(value)}; }` },
        {
          path: "reader.ts",
          text: 'import { value } from "./logic"; export function read() { return value(); }',
        },
        {
          path,
          text: `import { value } from "./logic";
function verify() { return value(); }`,
        },
      ]);
    return analyzeComparisonSources(
      { ...diff, files: [replaceLine("logic.ts", 1)] },
      { base: files(1), head: files(2) },
      typeScriptAnalyzer,
    );
  }
  const standard = await compare("logic.test.ts", false);
  const custom = await compare("logic.check.ts", true);
  expect(standard.riskFactors.T).toMatchObject({
    score: 50,
    evidence: { eligibleSymbols: 2, linkedSymbols: 1 },
  });
  expect(custom.riskFactors.T).toEqual(standard.riskFactors.T);
  expect(custom.riskAssessment).toEqual(standard.riskAssessment);
  expect(custom.testRecommendations?.gap.targets.map(({ symbolId }) => symbolId)).toEqual(
    standard.testRecommendations?.gap.targets.map(({ symbolId }) => symbolId),
  );
  expect(custom.testRecommendations?.recommendations[0].reasons.map(({ kind }) => kind)).toEqual(
    standard.testRecommendations?.recommendations[0].reasons.map(({ kind }) => kind),
  );
});

it("IL-06 excludes a changed custom test from its own recommendations", async () => {
  const path = "suite.check.ts";
  const files = (value: number) =>
    sourceFiles([
      { path: "impactlens.tests.json", text: '{"suffixes":[".check"]}' },
      { path, text: `function verify() { return ${String(value)}; }\nverify();` },
    ]);
  const result = await analyzeComparisonSources(
    { ...diff, files: [replaceLine(path, 1)] },
    { base: files(1), head: files(2) },
    typeScriptAnalyzer,
  );
  expect(result.testRecommendations?.recommendations).toEqual([]);
  expect(result.testRecommendations?.gap.targets).toEqual([]);
});

it("IL-05 limits construction to eager instance work and preserves uncertain and type-only uses", async () => {
  const files = (value: number) =>
    sourceFiles([
      { path: "logic.ts", text: `export function value() { return ${String(value)}; }` },
      {
        path: "client.ts",
        text: `import { value } from "./logic";
export class Client {
  static shared = value();
  method() { return value(); }
  callback = () => value();
  constructor() { const deferred = () => value(); }
  field!: typeof value;
}
export class Other { field = value(); }`,
      },
      {
        path: activeRoute,
        text: `import { Client } from "../../../client";
import type { Other } from "../../../client";
export function GET() { return new Client(); }
export function POST() { return new Other(); }
export function PUT() { return new (selectClass())(); }
export function PATCH() { return new Missing(); }`,
      },
    ]);
  const result = await analyzeComparisonSources(
    { ...diff, files: [replaceLine("logic.ts", 1)] },
    { base: files(1), head: files(2) },
    typeScriptAnalyzer,
  );
  const head = result.revisions.head;
  expect(symbolLabels(head)).toContainEqual(["field", 1, "type-only"]);
  expect(symbolLabels(head)).toContainEqual(["method", 1, "runtime"]);
  expect(head.affectedEndpoints).toEqual([]);
  expect(result.riskFactors.D.evidence.confirmedEndpoints).toBe(0);
  const uncertain = [...head.observations.unresolved, ...head.observations.dynamic].flatMap(
    (entry) =>
      entry.kind === "dependency" && entry.observation.evidence.kind === "construct"
        ? [entry.observation.reason]
        : [],
  );
  expect(uncertain.sort()).toEqual(["missing-symbol", "runtime-expression", "type-only-binding"]);
});

it("IL-05 follows a namespace class expression and only the executable overload", async () => {
  const files = (value: number) =>
    sourceFiles([
      { path: "logic.ts", text: `export function value() { return ${String(value)}; }` },
      {
        path: "client.ts",
        text: `import { value } from "./logic";
export const Client = class {
  constructor();
  constructor(input = value()) {}
  #initial = value();
};`,
      },
      {
        path: activeRoute,
        text: `import * as lib from "../../../client";
export function GET() { return new lib.Client(); }`,
      },
    ]);
  const result = await analyzeComparisonSources(
    { ...diff, files: [replaceLine("logic.ts", 1)] },
    { base: files(1), head: files(2) },
    typeScriptAnalyzer,
  );
  const head = result.revisions.head;
  expect(symbolLabels(head)).toContainEqual(["GET", 2, "runtime"]);
  expect(head.affectedEndpoints).toHaveLength(1);
  const index = await typeScriptAnalyzer.resolveDependencies(files(2).files, {
    repositoryId: diff.repositoryUrl,
    commitSha: headSha,
  });
  const targets = index.dependencies.flatMap((dep) => {
    if (dep.status !== "resolved" || dep.evidence.kind !== "construct") return [];
    const symbol = index.symbols.find(({ id }) => id === dep.target.symbolId);
    return [[symbol?.name, symbol?.declarationSpace]];
  });
  expect(targets).toEqual([
    ["Client", "runtime"],
    ["constructor", "runtime"],
    ["#initial", "runtime"],
  ]);
});

it("IL-06 uses the inventory at each pin for changed declarations and heuristic stems", async () => {
  const path = "cases/service.ts";
  const files = (directory: string, value: number) =>
    sourceFiles([
      { path: "impactlens.tests.json", text: JSON.stringify({ directories: [directory] }) },
      {
        path: value === 1 ? path : "cases/new.ts",
        text: `export function service() { return ${String(value)}; }`,
      },
      { path: "cases/service.test.ts", text: "export function check() {}" },
    ]);
  const result = await analyzeComparisonSources(
    {
      ...diff,
      files: [
        changedFile({ kind: "deleted", old: fileVersion(path, "1"), new: null }, [
          { old: { start: 1, count: 1 }, new: { start: 0, count: 0 } },
        ]),
        changedFile({ kind: "added", old: null, new: fileVersion("cases/new.ts", "2") }, [
          { old: { start: 0, count: 0 }, new: { start: 1, count: 1 } },
        ]),
        {
          ...replaceLine("impactlens.tests.json", 1),
          analysis: { status: "skipped", reason: "unsupported_extension" },
        },
      ],
    },
    { base: files("checks", 1), head: files("cases", 2) },
    typeScriptAnalyzer,
  );
  expect(result.testRecommendations?.recommendations).toMatchObject([
    { path: "cases/service.test.ts", relationship: "heuristic", reasons: [{ side: "base" }] },
  ]);
  expect(result.testRecommendations?.gap.targets).toEqual([]);
  expect(result.riskFactors.T.evidence?.eligibleSymbols).toBe(0);
});
