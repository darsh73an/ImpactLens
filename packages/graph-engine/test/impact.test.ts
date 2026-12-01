import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";

import type { StaticDependency } from "@impactlens/code-analyzer";
import { describe, expect, it, vi } from "vitest";

import {
  buildDependencyGraph,
  graphLimits,
  impactLimits,
  restoreDependencyGraph,
  traceImpact,
} from "../src/index.js";
import type { ImpactFinding } from "../src/index.js";
import { fixtureScope, graphFixture, span } from "./fixture.js";

const locations = {
  core: "core.py",
  alt: "Alt.java",
  left: "left.ts",
  right: "right.ts",
  handler: "api.ts",
  leaf: "leaf.ts",
  typeClient: "api.ts",
  typeConsumer: "typed.ts",
  shared: "shared.ts",
  isolated: "isolated.ts",
};
type Name = keyof typeof locations;
type Relationship = [source: Name, target: Name, offset: number, usage?: "type-only"];

const relationships: Relationship[] = [
  ["left", "core", 10],
  ["left", "core", 11],
  ["right", "core", 20],
  ["handler", "left", 30],
  ["handler", "right", 40],
  ["handler", "core", 50, "type-only"],
  ["leaf", "handler", 60],
  ["typeClient", "core", 70, "type-only"],
  ["typeConsumer", "typeClient", 80],
  ["core", "leaf", 90],
  ["core", "core", 100],
  ["shared", "alt", 110],
  ["right", "alt", 120],
];

function language(path: string) {
  if (path.endsWith(".py")) return "python";
  if (path.endsWith(".java")) return "java";
  return "typescript";
}

function fixture(connections = relationships) {
  const input = graphFixture();
  const files = [...new Set(Object.values(locations))].map((path) => ({
    path,
    language: language(path),
  }));
  const entries = Object.entries(locations).map(([name, path]) => ({
    ...input.symbols[0],
    id: createHash("sha256").update(`id-${name}`).digest("hex"),
    key: createHash("sha256").update(`key-${name}`).digest("hex"),
    path,
    name,
    language: language(path),
  }));
  const symbolsByName = new Map(entries.map((entry) => [entry.name, entry]));
  const namesById = new Map(entries.map(({ id, name }) => [id, name]));
  function endpoint(name: Name) {
    const symbol = symbolsByName.get(name);
    if (!symbol) throw new Error(`Missing fixture symbol ${name}`);
    return { path: locations[name], symbolId: symbol.id };
  }
  const dependencies: StaticDependency[] = connections.map(([source, target, offset, usage]) => ({
    source: endpoint(source),
    target: endpoint(target),
    status: "resolved",
    kind: usage ? "REFERENCES" : "CALLS",
    usage: usage ?? "runtime",
    evidence: { kind: usage ? "reference" : "call", range: span(offset) },
  }));
  // Uncertain sites on a reachable module remain visible even with no confirmed target.
  for (const dependency of input.dependencies) {
    if (dependency.status !== "resolved") {
      dependencies.push({ ...dependency, source: endpoint("left") });
    }
  }
  if (dependencies[0]) dependencies.push(dependencies[0]);
  const analysis = { ...input, files, symbols: entries, symbolFilesSkipped: [], dependencies };
  return { graph: buildDependencyGraph(fixtureScope, analysis), endpoint, namesById, analysis };
}

function label({ shortestPath, runtimePath }: ImpactFinding) {
  return [shortestPath.distance, shortestPath.usage, runtimePath?.distance ?? null];
}

describe("confirmed reverse impact", () => {
  it("matches manually labelled symbols, files, shortest paths and evidence through a branching cycle", () => {
    const { graph, endpoint, namesById } = fixture();
    const result = traceImpact(graph, [endpoint("core").symbolId]);
    expect(result).toMatchObject({ complete: true, truncated: false, visitedNodes: 7 });
    expect(
      Object.fromEntries(
        result.affectedSymbols.map((hit) => [namesById.get(hit.shortestPath.nodeId), label(hit)]),
      ),
    ).toEqual({
      left: [1, "runtime", null],
      right: [1, "runtime", null],
      handler: [1, "type-only", 2],
      leaf: [2, "type-only", 3],
      typeClient: [1, "type-only", null],
      typeConsumer: [2, "type-only", null],
    });
    expect(Object.fromEntries(result.affectedFiles.map((hit) => [hit.path, label(hit)]))).toEqual({
      "api.ts": [1, "type-only", 2],
      "leaf.ts": [2, "type-only", 3],
      "left.ts": [1, "runtime", null],
      "right.ts": [1, "runtime", null],
      "typed.ts": [2, "type-only", null],
    });
    for (const finding of result.affectedSymbols) {
      for (const path of [finding.shortestPath, finding.runtimePath]) {
        if (!path) continue;
        let current = path.startId;
        const pathNodes = new Set([current]);
        expect(namesById.get(current)).toBe("core");
        for (const { sourcePath, edge } of path.steps) {
          const from = namesById.get(edge.sourceId) as Name;
          const target = namesById.get(edge.targetId);
          expect(edge.targetId).toBe(current);
          expect(pathNodes.has(edge.sourceId)).toBe(false);
          expect(sourcePath).toBe(locations[from]);
          expect(edge.status).toBe("resolved");
          expect(relationships).toContainEqual([
            from,
            target,
            edge.evidence.range.start.offset,
            ...(edge.usage === "type-only" ? ["type-only"] : []),
          ]);
          pathNodes.add(edge.sourceId);
          current = edge.sourceId;
        }
        expect(current).toBe(path.nodeId);
        expect(path.steps).toHaveLength(path.distance);
        expect(path.kind).toBe(path.distance === 1 ? "direct" : "transitive");
        expect(path.usage).toBe(
          path.steps.some(({ edge }) => edge.usage === "type-only") ? "type-only" : "runtime",
        );
      }
    }
    expect(result.uncertain).toEqual(graph.uncertain);
    expect(result.uncertain.map(({ status }) => status).sort()).toEqual([
      "ambiguous",
      "dynamic",
      "external",
      "unresolved",
    ]);
  });

  it("chooses the closest of multiple roots and excludes all roots from the findings", () => {
    const { graph, endpoint, namesById } = fixture();
    const starts = ["core", "alt", "right", "right"] as const;
    const result = traceImpact(
      graph,
      starts.map((name) => endpoint(name).symbolId),
    );
    expect(result.startIds).toHaveLength(3);
    expect(
      result.affectedSymbols.map(({ shortestPath }) => namesById.get(shortestPath.nodeId)).sort(),
    ).toEqual(["handler", "leaf", "left", "shared", "typeClient", "typeConsumer"]);
    const shared = result.affectedSymbols.find(({ path }) => path === "shared.ts");
    expect(shared?.shortestPath).toMatchObject({
      startId: endpoint("alt").symbolId,
      distance: 1,
      kind: "direct",
    });
    const handler = result.affectedSymbols.find(
      ({ shortestPath }) => namesById.get(shortestPath.nodeId) === "handler",
    );
    const runtime = handler?.runtimePath ?? handler?.shortestPath;
    expect(runtime).toMatchObject({
      startId: endpoint("right").symbolId,
      distance: 1,
      usage: "runtime",
    });
  });

  it("aggregates module-only reachability by file and applies edge-kind filters", () => {
    const graph = buildDependencyGraph(fixtureScope, graphFixture());
    const root = [...graph.nodes.values()].find(
      ({ kind, path }) => kind === "module" && path === "b.ts",
    );
    if (!root) throw new Error("Missing fixture module");
    const result = traceImpact(graph, [root.id], { edgeKinds: ["IMPORTS"] });
    expect(result.affectedSymbols).toEqual([]);
    expect(result.affectedFiles).toMatchObject([
      { path: "a.ts", shortestPath: { kind: "direct", distance: 1, usage: "runtime" } },
    ]);
    expect(
      traceImpact(graph, [root.id], { edgeKinds: ["CALLS"], limits: { maxDepth: 0 } }),
    ).toMatchObject({ complete: true, affectedFiles: [] });
  });

  it("has byte-identical output for permuted builds, persistence rows and start order", () => {
    const { graph, analysis, endpoint } = fixture();
    const rebuilt = buildDependencyGraph(fixtureScope, {
      ...analysis,
      files: [...analysis.files].reverse(),
      dependencies: [...analysis.dependencies].reverse(),
      symbols: [...analysis.symbols].reverse(),
    });
    const restored = restoreDependencyGraph(
      graph.scope,
      [...graph.nodes.values()].reverse(),
      [...graph.edges, ...graph.uncertain].reverse(),
      graph.contentHash,
    );
    const ids = [endpoint("core").symbolId, endpoint("alt").symbolId];
    for (const options of [{}, { limits: { maxNodes: 4 } }, { limits: { maxEdges: 5 } }]) {
      const expected = JSON.stringify(traceImpact(graph, ids, options));
      for (const candidate of [rebuilt, restored]) {
        expect(JSON.stringify(traceImpact(candidate, [...ids].reverse(), options))).toBe(expected);
      }
    }
  });

  it("handles isolated, empty and unknown starts and reports incomplete scope", () => {
    const { graph, endpoint } = fixture();
    const isolated = endpoint("isolated").symbolId;
    for (const startIds of [[], [isolated]]) {
      expect(traceImpact(graph, startIds)).toMatchObject({
        startIds,
        complete: true,
        affectedSymbols: [],
        affectedFiles: [],
      });
    }
    const unknown = "f".repeat(64);
    expect(traceImpact(graph, [isolated, unknown, unknown])).toMatchObject({
      startIds: [isolated],
      unknownStartIds: [unknown],
      complete: false,
      truncated: false,
    });
  });
});

describe("traversal budgets", () => {
  const { graph, endpoint } = fixture([
    ["left", "core", 10],
    ["handler", "left", 20],
    ["core", "handler", 30],
  ]);
  const start = [endpoint("core").symbolId];

  it("stops at the depth boundary only if a new visit would exceed it", () => {
    expect(traceImpact(graph, start, { limits: { maxDepth: 1 } })).toMatchObject({
      truncated: true,
      complete: false,
      limitsHit: ["depth"],
      affectedSymbols: [{ path: "left.ts", shortestPath: { distance: 1 } }],
    });
    expect(traceImpact(graph, start, { limits: { maxDepth: 2 } })).toMatchObject({
      complete: true,
      limitsHit: [],
      visitedNodes: 3,
    });
  });

  it("caps unique nodes and initializes multiple roots atomically", () => {
    expect(traceImpact(graph, start, { limits: { maxNodes: 2 } })).toMatchObject({
      truncated: true,
      limitsHit: ["nodes"],
      visitedNodes: 2,
      affectedSymbols: [{ path: "left.ts" }],
    });
    expect(
      traceImpact(graph, [...start, endpoint("alt").symbolId], { limits: { maxNodes: 1 } }),
    ).toMatchObject({
      truncated: true,
      limitsHit: ["nodes"],
      visitedNodes: 0,
      affectedSymbols: [],
    });
    const tooMany = Array<string>(graphLimits.maxModules + graphLimits.maxSymbols + 1).fill(
      start[0],
    );
    expect(traceImpact(graph, tooMany)).toMatchObject({
      complete: false,
      limitsHit: ["start-count"],
    });
  });

  it("charges every adjacency examined, including filtered edges and closing cycles", () => {
    expect(traceImpact(graph, start, { limits: { maxEdges: 5 } })).toMatchObject({
      truncated: true,
      limitsHit: ["edges"],
      examinedEdges: 5,
      visitedNodes: 3,
    });
    expect(traceImpact(graph, start, { limits: { maxEdges: 6 } })).toMatchObject({
      complete: true,
      examinedEdges: 6,
      visitedNodes: 3,
    });
    expect(traceImpact(graph, start, { limits: { maxEdges: 1 }, edgeKinds: [] })).toMatchObject({
      complete: false,
      limitsHit: ["edges"],
      examinedEdges: 1,
      affectedSymbols: [],
    });
  });

  it("keeps discovered evidence when the memory budget is exhausted", () => {
    expect(traceImpact(graph, start, { limits: { maxMemoryBytes: 3_000 } })).toMatchObject({
      complete: false,
      truncated: true,
      limitsHit: ["memory"],
      visitedNodes: 2,
      affectedSymbols: [{ path: "left.ts", shortestPath: { steps: [{ sourcePath: "left.ts" }] } }],
    });
    expect(traceImpact(graph, start, { limits: { maxMemoryBytes: 0 } })).toMatchObject({
      limitsHit: ["memory"],
      visitedNodes: 0,
    });
  });

  it("reports a deadline reached during traversal and preserves completed paths", () => {
    let ticks = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => (++ticks < 8 ? 0 : 1_000));
    try {
      expect(traceImpact(graph, start)).toMatchObject({
        complete: false,
        truncated: true,
        limitsHit: ["runtime"],
        visitedNodes: 2,
        affectedSymbols: [{ path: "left.ts" }],
      });
    } finally {
      clock.mockRestore();
    }
  });

  it.each([-1, 0.5, Number.NaN, Infinity, impactLimits.maxDepth + 1])(
    "rejects an invalid limit override (%s)",
    (maxDepth) => {
      expect(() => traceImpact(graph, start, { limits: { maxDepth } })).toThrow(RangeError);
    },
  );
});
