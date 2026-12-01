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
});

it("preserves base evidence when head parsing exceeds a resource limit", async () => {
  const partial = await analyzeComparisonSources(diff, sources, {
    ...typeScriptAnalyzer,
    identifyRoutes: (files, revision) => {
      if (revision.commitSha === headSha)
        return Promise.reject(new SourceParseError("PARSER_LIMIT"));
      return typeScriptAnalyzer.identifyRoutes(files, revision);
    },
  });
  expect(partial.complete).toBe(false);
  expect(partial.revisions.head).toMatchObject({
    complete: false,
    unavailable: "PARSER_LIMIT",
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
});
