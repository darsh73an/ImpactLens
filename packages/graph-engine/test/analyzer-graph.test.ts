import { expect, it } from "vitest";

import { typeScriptAnalyzer } from "../../code-analyzer/test/compiled-analyzer.js";
import { fixtureFiles, fixtureRevision } from "../../code-analyzer/test/day14-fixture.js";
import { buildDependencyGraph } from "../src/index.js";
import { fixtureScope } from "./fixture.js";

it("round-trips all symbol and dependency records from the compiled analyzer into the graph", async () => {
  const result = await typeScriptAnalyzer.resolveDependencies(fixtureFiles, fixtureRevision);
  const graph = buildDependencyGraph(
    {
      ...fixtureRevision,
      symbolAnalyzerVersion: result.analyzerVersion,
      dependencyAnalyzerVersion: result.dependencyAnalyzerVersion,
      configHash: fixtureScope.configHash,
    },
    result,
  );

  expect(graph.nodes.size).toBe(40);
  expect(graph.edges.length + graph.uncertain.length).toBe(77);
  const constructs = graph.edges.filter(({ evidence }) => evidence.kind === "construct");
  expect(
    constructs.map(({ targetId }) => result.symbols.find(({ id }) => id === targetId)?.name).sort(),
  ).toEqual(["Report", "label"]);
  for (const symbol of result.symbols) {
    expect(graph.nodes.get(symbol.id)).toMatchObject({
      path: symbol.path,
      key: symbol.key,
      symbol: { name: symbol.name, kind: symbol.kind, range: symbol.range },
    });
  }
  for (const dependency of result.dependencies) {
    const source = dependency.source;
    const sourceId =
      source.symbolId ??
      [...graph.nodes.values()].find((node) => node.kind === "module" && node.path === source.path)
        ?.id;
    const relationship = {
      kind: dependency.kind,
      usage: dependency.usage,
      evidence: dependency.evidence,
      status: dependency.status,
    };
    if (dependency.status === "resolved") {
      const target = dependency.target;
      const targetId =
        target.symbolId ??
        [...graph.nodes.values()].find(
          (node) => node.kind === "module" && node.path === target.path,
        )?.id;
      expect(sourceId && graph.outgoing.get(sourceId)).toContainEqual(
        expect.objectContaining({
          ...relationship,
          targetId,
        }),
      );
    } else {
      expect(graph.uncertain).toContainEqual(
        expect.objectContaining({
          ...relationship,
          sourceId,
          reason: dependency.reason,
        }),
      );
    }
  }
}, 10_000);
