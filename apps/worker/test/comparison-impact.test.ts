import { buildDependencyGraph } from "@impactlens/graph-engine";
import type { DependencyGraph } from "@impactlens/graph-engine";
import { describe, expect, it } from "vitest";

import { analyzeComparisonImpact } from "../src/comparison-impact.js";
import { changedFile, comparisonFixture, fileVersion } from "./impact-fixture.js";

function label(graph: DependencyGraph, id: string) {
  const node = graph.nodes.get(id);
  if (!node) throw new Error("Missing fixture node");
  return node.kind === "symbol" ? node.symbol.name : node.path;
}

describe("change mapping for pinned revisions", () => {
  const fixture = comparisonFixture();
  const base = buildDependencyGraph(fixture.baseScope, fixture.base);
  const head = buildDependencyGraph(fixture.headScope, fixture.head);

  it("matches labelled declaration, module and impact results on the correct revision", () => {
    const result = analyzeComparisonImpact(fixture.diff, { base, head });
    expect(result).toMatchObject({ complete: true, omissions: [] });
    expect(result.base.changed.map(({ id }) => label(base, id)).sort()).toEqual([
      "moved",
      "moved.ts",
      "removed",
      "retired",
      "retired.ts",
    ]);
    expect(result.head.changed.map(({ id }) => label(head, id)).sort()).toEqual([
      "added.ts",
      "addition",
      "edited",
      "edited.ts",
      "moved",
      "new-name.ts",
      "service.ts",
      "survivor",
    ]);
    expect(result.base.changed.find(({ id }) => label(base, id) === "removed")?.evidence).toEqual({
      base: { path: "service.ts", range: { start: 8, count: 2 } },
    });
    expect(result.head.changed.find(({ id }) => label(head, id) === "survivor")?.evidence).toEqual({
      base: { path: "service.ts", range: { start: 3, count: 1 } },
    });
    expect(result.head.changed.find(({ id }) => label(head, id) === "edited")?.evidence).toEqual({
      head: { path: "edited.ts", range: { start: 3, count: 1 } },
    });
    expect(
      result.base.changed.find(({ path, kind }) => path === "moved.ts" && kind === "module")
        ?.evidence,
    ).toEqual({ base: { path: "moved.ts" } });

    expect(result.base.impact.affectedSymbols).toMatchObject([
      { path: "removed-client.ts", shortestPath: { distance: 1, usage: "runtime" } },
    ]);
    expect(result.base.impact.affectedFiles.map(({ path }) => path).sort()).toEqual([
      "removed-client.ts",
      "uses-old-name.ts",
      "uses-retired.ts",
    ]);
    expect(
      Object.fromEntries(
        result.head.impact.affectedFiles.map(({ path, shortestPath }) => [
          path,
          [shortestPath.distance, shortestPath.usage],
        ]),
      ),
    ).toEqual({
      "caller.ts": [1, "runtime"],
      "imports-service.ts": [1, "runtime"],
      "type-client.ts": [1, "type-only"],
      "upstream.ts": [2, "runtime"],
    });
    const upstream = result.head.impact.affectedSymbols.find(({ path }) => path === "upstream.ts");
    expect(
      upstream?.shortestPath.steps.map(({ sourcePath, edge }) => [
        sourcePath,
        edge.evidence.range.start.line,
      ]),
    ).toEqual([
      ["caller.ts", 3],
      ["upstream.ts", 4],
    ]);
    expect(result.base.impact.scope.commitSha).toBe(fixture.diff.baseSha);
    expect(result.head.impact.scope.commitSha).toBe(fixture.diff.headSha);
  });

  it("reports available partial results when a changed file cannot be mapped", () => {
    const skip = { path: "broken.ts", language: "typescript" };
    const scopedHead = buildDependencyGraph(fixture.headScope, {
      ...fixture.head,
      files: [...fixture.head.files, skip],
      symbolFilesSkipped: [skip.path],
    });
    const fullLine = [{ old: { start: 0, count: 0 }, new: { start: 1, count: 1 } }];
    const result = analyzeComparisonImpact(
      {
        ...fixture.diff,
        files: [
          ...fixture.diff.files,
          changedFile({ kind: "added", old: null, new: fileVersion("missing.ts", "1") }, fullLine),
          changedFile({ kind: "added", old: null, new: fileVersion("broken.ts", "1") }, fullLine),
          {
            ...changedFile({ kind: "added", old: null, new: fileVersion("binary.ts", "1") }),
            lines: { status: "omitted", reason: "binary" },
            analysis: { status: "skipped", reason: "binary" },
          },
          changedFile({
            kind: "modified",
            old: fileVersion("mode-only.ts", "1"),
            new: { ...fileVersion("mode-only.ts", "1"), mode: "100755" },
          }),
        ],
      },
      { base, head: scopedHead },
    );
    expect(result).toMatchObject({
      complete: false,
      omissions: [
        { side: "head", path: "binary.ts", reason: "binary" },
        { side: "head", path: "broken.ts", reason: "index-skipped" },
        { side: "head", path: "missing.ts", reason: "not-indexed" },
      ],
      head: { impact: { complete: true } },
    });
    expect(result.head.impact.affectedSymbols).toHaveLength(3);
  });

  it("propagates traversal truncation and keeps results deterministic under diff reordering", () => {
    const options = { limits: { maxDepth: 1 } };
    const first = analyzeComparisonImpact(fixture.diff, { base, head }, options);
    expect(first).toMatchObject({
      complete: false,
      base: { impact: { complete: true } },
      head: { impact: { complete: false, truncated: true, limitsHit: ["depth"] } },
    });
    const reversed = { ...fixture.diff, files: [...fixture.diff.files].reverse() };
    expect(JSON.stringify(analyzeComparisonImpact(reversed, { base, head }, options))).toBe(
      JSON.stringify(first),
    );
  });

  it("rejects swapped or foreign revision graphs and mismatched analyzer versions", () => {
    const foreign = comparisonFixture("another-repo");
    const other = buildDependencyGraph(foreign.headScope, foreign.head);
    const updatedVersion = "fixture-dependencies-v2";
    const updated = buildDependencyGraph(
      { ...fixture.headScope, dependencyAnalyzerVersion: updatedVersion },
      { ...fixture.head, dependencyAnalyzerVersion: updatedVersion },
    );
    for (const graphs of [
      { base: head, head: base },
      { base, head: other },
      { base, head: updated },
    ]) {
      expect(() => analyzeComparisonImpact(fixture.diff, graphs)).toThrow(/pinned comparison/);
    }
  });
});
