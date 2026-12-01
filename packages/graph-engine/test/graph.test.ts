import { describe, expect, it } from "vitest";

import { buildDependencyGraph, dependencyGraphIdentity, graphLimits } from "../src/index.js";
import { fixtureScope, graphFixture, span } from "./fixture.js";

describe("dependency graph", () => {
  it("keeps cycles, self-edges, type-only use, detached nodes and all uncertainty evidence", () => {
    const fixture = graphFixture();
    const graph = buildDependencyGraph(fixtureScope, fixture);
    const [a, b, type] = fixture.symbols;
    const modules = [...graph.nodes.values()].filter((node) => node.kind === "module");

    expect(graph.nodes.size).toBe(12);
    expect(modules.find((node) => node.path === "broken.ts")?.skipped).toBe(true);
    expect(modules.find((node) => node.path === "empty.ts")?.skipped).toBe(false);
    expect(graph.nodes.get(a.id)).toMatchObject({
      key: a.key,
      path: a.path,
      symbol: { name: a.name },
    });
    expect(graph.edges).toHaveLength(6);
    expect(graph.outgoing.get(a.id)?.map(({ targetId }) => targetId)).toEqual(
      expect.arrayContaining([a.id, b.id, type.id]),
    );
    expect(graph.incoming.get(a.id)?.map(({ sourceId }) => sourceId)).toEqual(
      expect.arrayContaining([a.id, b.id]),
    );
    expect(graph.incoming.get(type.id)).toEqual([
      expect.objectContaining({
        usage: "type-only",
        evidence: { kind: "reference", range: span(50) },
      }),
    ]);
    expect(
      graph.outgoing
        .get(a.id)
        ?.filter(({ targetId }) => targetId === b.id)
        .map(({ evidence }) => evidence.range.start.offset)
        .sort(),
    ).toEqual([10, 20]);

    const moduleA = modules.find((node) => node.path === a.path);
    const moduleB = modules.find((node) => node.path === b.path);
    expect(moduleA && graph.outgoing.get(moduleA.id)).toEqual([
      expect.objectContaining({ targetId: moduleB?.id, kind: "IMPORTS" }),
    ]);
    expect(graph.uncertain).toHaveLength(4);
    expect(graph.uncertain).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: "ambiguous",
          reason: "multiple-targets",
          evidence: { kind: "call", range: span(100) },
        }),
        expect.objectContaining({ status: "dynamic", reason: "runtime-expression" }),
        expect.objectContaining({ status: "unresolved", reason: "missing-module" }),
        expect.objectContaining({ status: "external", reason: "external-module" }),
      ]),
    );
    expect(graph.uncertain.every((observation) => !("targetId" in observation))).toBe(true);
    for (const node of graph.nodes.values()) {
      if (["empty.ts", "broken.ts", "a.py", "a.java"].includes(node.path)) {
        expect(graph.outgoing.get(node.id)).toEqual([]);
        expect(graph.incoming.get(node.id)).toEqual([]);
      }
    }
  });

  it("sorts shuffled inputs deterministically and merges duplicate observations only at the same site", () => {
    const result = graphFixture();
    const original = buildDependencyGraph(fixtureScope, result);
    const repeated = buildDependencyGraph(fixtureScope, {
      ...result,
      files: [...result.files].reverse(),
      symbols: [...result.symbols].reverse(),
      dependencies: [
        ...result.dependencies,
        result.dependencies[0],
        result.dependencies[8],
      ].reverse(),
    });
    expect(repeated).toEqual(original);
    expect([...repeated.nodes.keys()]).toEqual([...original.nodes.keys()]);
    expect([...repeated.incoming.keys()]).toEqual([...original.incoming.keys()]);
  });

  it("retains stable keys across revisions while scoping graph and node IDs", () => {
    const otherScope = { ...fixtureScope, commitSha: "b".repeat(40) };
    const anotherRepo = { ...fixtureScope, repositoryId: "another-repo" };
    const first = buildDependencyGraph(fixtureScope, graphFixture());
    const second = buildDependencyGraph(otherScope, graphFixture(otherScope));
    const third = buildDependencyGraph(anotherRepo, graphFixture(anotherRepo));
    expect(new Set([first.id, second.id, third.id]).size).toBe(3);
    const nodes = [...first.nodes.values()];
    expect(new Set([...second.nodes.values()].map((node) => node.key))).toEqual(
      new Set(nodes.map((node) => node.key)),
    );
    expect(nodes.every((node) => !second.nodes.has(node.id) && !third.nodes.has(node.id))).toBe(
      true,
    );

    for (const scope of [
      { ...fixtureScope, configHash: "1".repeat(64) },
      { ...fixtureScope, symbolAnalyzerVersion: "another-symbol-version" },
      { ...fixtureScope, dependencyAnalyzerVersion: "another-dependency-version" },
    ])
      expect(dependencyGraphIdentity(scope).id).not.toBe(first.id);
  });

  it("represents a completely empty revision", () => {
    const graph = buildDependencyGraph(fixtureScope, {
      ...graphFixture(),
      files: [],
      symbols: [],
      dependencies: [],
      symbolFilesSkipped: [],
    });
    expect(graph.nodes.size).toBe(0);
    expect(graph.edges).toEqual([]);
    expect(graph.uncertain).toEqual([]);
    expect(graph.incoming.size + graph.outgoing.size).toBe(0);
  });

  it("rejects mismatched analyzer output or symbols from another revision or repo", () => {
    const input = graphFixture();
    const [symbol] = input.symbols;
    for (const wrong of [
      { ...input, revision: { ...input.revision, commitSha: "b".repeat(40) } },
      { ...input, dependencyAnalyzerVersion: "wrong-version" },
      { ...input, symbols: [{ ...symbol, repositoryId: "another-repo" }] },
      { ...input, symbols: [{ ...symbol, commitSha: "b".repeat(40) }] },
      { ...input, symbols: [{ ...symbol, analyzerVersion: "wrong-version" }] },
    ]) {
      expect(() => buildDependencyGraph(fixtureScope, wrong)).toThrow(
        expect.objectContaining({ code: "INVALID_GRAPH" }),
      );
    }
  });

  it("rejects duplicate module, symbol-ID and declaration-key identities", () => {
    const input = graphFixture();
    for (const wrong of [
      { ...input, files: [...input.files, input.files[0]] },
      { ...input, symbols: [...input.symbols, input.symbols[0]] },
      { ...input, symbols: [...input.symbols, { ...input.symbols[0], id: "f".repeat(64) }] },
    ]) {
      expect(() => buildDependencyGraph(fixtureScope, wrong)).toThrow(
        expect.objectContaining({ code: "INVALID_GRAPH" }),
      );
    }
  });

  it("rejects dangling, mismatched and skipped-file endpoints", () => {
    const input = graphFixture();
    const [dependency] = input.dependencies;
    const [symbol] = input.symbols;
    for (const endpoint of [
      { path: "other.ts" },
      { path: "broken.ts" },
      { path: "b.ts", symbolId: symbol.id },
      { path: symbol.path, symbolId: "f".repeat(64) },
    ]) {
      for (const relationship of [
        { ...dependency, status: "resolved" as const, target: endpoint },
        { ...dependency, source: endpoint },
      ]) {
        expect(() =>
          buildDependencyGraph(fixtureScope, { ...input, dependencies: [relationship] }),
        ).toThrow(expect.objectContaining({ code: "INVALID_GRAPH" }));
      }
    }
  });

  it("rejects unknown skipped files, path escapes, malformed spans and conflicting provenance", () => {
    const input = graphFixture();
    const first = input.dependencies[0];
    const evidence = { ...first.evidence, range: { ...span(10), end: span(10).start } };
    for (const wrong of [
      { ...input, symbolFilesSkipped: ["missing.ts"] },
      { ...input, files: [{ path: "../other.ts", language: "typescript" }] },
      {
        ...input,
        dependencies: [
          { ...first, evidence: { ...evidence, range: { ...evidence.range, end: span(0).start } } },
        ],
      },
      {
        ...input,
        dependencies: [
          first,
          {
            ...first,
            evidence: {
              ...first.evidence,
              range: {
                start: { ...first.evidence.range.start, line: 2 },
                end: { ...first.evidence.range.end, line: 2 },
              },
            },
          },
        ],
      },
    ]) {
      expect(() => buildDependencyGraph(fixtureScope, wrong)).toThrow(
        expect.objectContaining({ code: "INVALID_GRAPH" }),
      );
    }
  });

  it("rejects excessive graph cardinality and serialized evidence size", () => {
    const input = graphFixture();
    for (const wrong of [
      { ...input, files: Array.from({ length: graphLimits.maxModules + 1 }, () => input.files[0]) },
      {
        ...input,
        symbols: Array.from({ length: graphLimits.maxSymbols + 1 }, () => input.symbols[0]),
      },
      {
        ...input,
        dependencies: Array.from(
          { length: graphLimits.maxRelationships + 1 },
          () => input.dependencies[0],
        ),
      },
      {
        ...input,
        symbols: [
          {
            ...input.symbols[0],
            exports: Array.from({ length: 12 }, () => ({
              name: "\0".repeat(512 * 1_024),
              typeOnly: false,
            })),
          },
          ...input.symbols.slice(1),
        ],
      },
    ]) {
      expect(() => buildDependencyGraph(fixtureScope, wrong)).toThrow(
        expect.objectContaining({ code: "GRAPH_LIMIT" }),
      );
    }
  });
});
