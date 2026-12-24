import { describe, expect, it } from "vitest";

import { graphLimits, graphWitness, indexGraphFindings, selectGraphEvidence } from "./impact-graph";
import {
  indexEvidence,
  sourceHref,
  type EvidenceEdge,
  type EvidenceNode,
  type Finding,
  type ImpactRevision,
  type Witness,
} from "./impact-report";

const revisionPins = {
  repositoryUrl: "https://github.com/owner/repo",
  baseSha: "a".repeat(40),
  headSha: "b".repeat(40),
};

function node(id: string): EvidenceNode {
  return {
    id,
    kind: "module",
    key: id,
    path: `src/${id}.ts`,
    language: "typescript",
    skipped: false,
  };
}

const location = { offset: 0, line: 1, column: 1 };

function step(
  sourceId: string,
  targetId: string,
  usage: "type-only" | "runtime" = "runtime",
): EvidenceEdge {
  return {
    sourcePath: node(sourceId).path,
    edge: {
      id: `${sourceId}/${targetId}`,
      sourceId,
      targetId,
      usage,
      status: "resolved",
      kind: "IMPORTS",
      evidence: { kind: "import", range: { start: location, end: location } },
    },
  };
}

function finding(steps: EvidenceEdge[], usage: Finding["usage"] = "runtime"): Finding {
  const startId = steps[0].edge.targetId;
  const nodeId = steps[steps.length - 1].edge.sourceId;
  return {
    path: node(nodeId).path,
    usage,
    shortestPath: {
      startId,
      nodeId,
      distance: steps.length,
      kind: steps.length === 1 ? "direct" : "transitive",
      usage: steps.some(({ edge }) => edge.usage === "type-only") ? "type-only" : "runtime",
      steps: steps.map(({ edge }) => edge.id),
    },
  };
}

function fixture(nodes: string[], edges: EvidenceEdge[], affectedFiles: Finding[]) {
  const revision = {
    changedModules: [{ id: "root", kind: "module", path: "src/root.ts", evidence: {} }],
    changedSymbols: [],
    affectedFiles,
    affectedSymbols: [],
  } satisfies Pick<
    ImpactRevision,
    "changedSymbols" | "changedModules" | "affectedSymbols" | "affectedFiles"
  >;
  return { revision, index: indexEvidence({ evidence: { nodes: nodes.map(node), edges } }) };
}

const filters = { mode: "files", usage: "all", query: "", isolate: false } as const;

describe("report graph projection", () => {
  it("keeps a type-only shortcut distinct from the longer all-runtime witness", () => {
    const shortcut = step("dependent", "root", "type-only");
    const runtime = [step("middle", "root"), step("dependent", "middle")];
    const hit = { ...finding([shortcut]), runtimePath: finding(runtime).shortestPath };
    const { revision, index } = fixture(
      ["root", "middle", "dependent"],
      [shortcut, ...runtime],
      [hit],
    );
    const overall = selectGraphEvidence(revision, index, filters);
    expect([...overall.nodes]).toEqual([
      ["root", 0],
      ["dependent", 1],
    ]);
    expect([...overall.edges]).toEqual([shortcut.edge.id]);
    const runtimeOnly = selectGraphEvidence(revision, index, { ...filters, usage: "runtime" });
    expect([...runtimeOnly.nodes]).toEqual([
      ["root", 0],
      ["middle", 1],
      ["dependent", 2],
    ]);
    expect([...runtimeOnly.edges]).toEqual(runtime.map(({ edge }) => edge.id));
    expect(
      selectGraphEvidence(revision, index, { ...filters, usage: "type-only" }).edges.size,
    ).toBe(0);
  });

  it.each([true, false])(
    "keeps a focused type-only shortcut out of Runtime (isolate %s)",
    (isolate) => {
      const shortcut = step("dependent", "root", "type-only");
      const runtime = [step("middle", "root"), step("dependent", "middle")];
      const hit = { ...finding([shortcut]), runtimePath: finding(runtime).shortestPath };
      const { revision, index } = fixture(
        ["root", "middle", "dependent"],
        [shortcut, ...runtime],
        [hit],
      );
      const graph = selectGraphEvidence(revision, index, {
        ...filters,
        usage: "runtime",
        isolate,
        focus: { mode: "files", nodeId: hit.shortestPath.nodeId, witness: hit.shortestPath },
      });
      expect([...graph.edges]).toEqual(runtime.map(({ edge }) => edge.id));
      expect(graph.focused).toBe(true);
      expect(graph.witness).toBe(hit.runtimePath);
      expect(graph.isolated).toBe(isolate);
    },
  );

  it("rejects mixed edges even when a saved witness is labelled runtime", () => {
    const shortcut = step("dependent", "root", "type-only");
    const hit = finding([shortcut]);
    const witness = { ...hit.shortestPath, usage: "runtime" as const };
    const { revision, index } = fixture(
      ["root", "dependent"],
      [shortcut],
      [{ ...hit, shortestPath: witness }],
    );
    const graph = selectGraphEvidence(revision, index, {
      ...filters,
      usage: "runtime",
      isolate: true,
      focus: { mode: "files", nodeId: witness.nodeId, witness },
    });
    expect([...graph.nodes.keys()]).toEqual(["root"]);
    expect(graph.edges.size).toBe(0);
    expect(graph.witness).toBeUndefined();
    expect(graph.isolated).toBe(false);
  });

  it("bounds the canvas, keeps chosen witnesses whole, and finds targets beyond the default slice", () => {
    const edges = Array.from({ length: 100 }, (_, index) => step(`leaf-${String(index)}`, "root"));
    const hits = edges.map((item) => finding([item]));
    const { revision, index } = fixture(
      ["root", ...edges.map(({ edge }) => edge.sourceId)],
      edges,
      hits,
    );
    const graph = selectGraphEvidence(revision, index, filters);
    expect(graph.nodes.size).toBe(graphLimits.nodes);
    expect(graph.edges.size).toBeLessThanOrEqual(graphLimits.edges);
    expect(graph.candidates).toBe(101);
    expect(graph.nodes.has("leaf-99")).toBe(false);
    const filtered = selectGraphEvidence(revision, index, { ...filters, query: "LEAF-99" });
    expect([...filtered.nodes.keys()]).toEqual(["root", "leaf-99"]);
    const witness = hits[99].shortestPath;
    const focused = selectGraphEvidence(revision, index, {
      ...filters,
      focus: { mode: "files", nodeId: witness.nodeId, witness },
    });
    expect(focused.focused).toBe(true);
    expect(focused.nodes.has("leaf-99")).toBe(true);
    expect(focused.nodes.size).toBe(graphLimits.nodes);
  });

  it("enforces the edge cap even when all candidate nodes fit", () => {
    const paths = Array.from({ length: 40 }, (_, index) => {
      const first = `first-${String(index % 4)}`;
      const second = `second-${String(index % 11)}`;
      const third = `third-${String(index % 17)}`;
      return [step(first, "root"), step(second, first), step(third, second)];
    });
    const edges = paths.flat();
    const ids = new Set(["root", ...edges.map(({ edge }) => edge.sourceId)]);
    const { revision, index } = fixture(
      [...ids],
      edges,
      paths.map((path) => finding(path)),
    );
    const graph = selectGraphEvidence(revision, index, filters);
    expect(ids.size).toBeLessThan(graphLimits.nodes);
    expect(graph.edges.size).toBeLessThanOrEqual(graphLimits.edges);
    expect(graph.edges.size).toBeGreaterThan(graphLimits.edges - 3);
    expect(graph.included).toBeLessThan(graph.candidates);
    for (const key of graph.edges) {
      const relationship = index.edges.get(key);
      expect(relationship && graph.nodes.has(relationship.edge.sourceId)).toBe(true);
      expect(relationship && graph.nodes.has(relationship.edge.targetId)).toBe(true);
    }
  });

  it("rejects a disconnected witness without drawing a partial path or adding unrelated observations", () => {
    const edge = step("dependent", "other");
    const witness: Witness = { ...finding([edge]).shortestPath, startId: "root" };
    const { revision, index } = fixture(["root", "dependent", "other", "unresolved"], [edge], []);
    const graph = selectGraphEvidence(revision, index, {
      ...filters,
      isolate: true,
      focus: { mode: "files", nodeId: witness.nodeId, witness },
    });
    expect(graph.focused).toBe(false);
    expect(graph.nodes.size).toBe(0);
    expect(graph.edges.size).toBe(0);
  });
});

describe("pinned source links", () => {
  it("links deleted and renamed evidence to the correct SHA and encodes Git path segments", () => {
    expect(sourceHref(revisionPins, "base", "dir/a #%.ts", 2, 4)).toBe(
      `https://github.com/owner/repo/blob/${revisionPins.baseSha}/dir/a%20%23%25.ts#L2-L4`,
    );
    expect(sourceHref(revisionPins, "head", "dir/日本.ts", 1)).toBe(
      `https://github.com/owner/repo/blob/${revisionPins.headSha}/dir/%E6%97%A5%E6%9C%AC.ts#L1`,
    );
    expect(sourceHref(revisionPins, "base", "../escape.ts")).toBeNull();
    expect(sourceHref(revisionPins, "base", "src/\ud800.ts")).toBeNull();
  });
});

it("finds the selected runtime endpoint when a file has two witnesses", () => {
  const shortcut = step("short", "root", "type-only");
  const runtime = [step("middle", "root"), step("runtime-end", "middle")];
  const hit = { ...finding([shortcut]), runtimePath: finding(runtime).shortestPath };
  const { revision, index } = fixture(
    ["root", "short", "middle", "runtime-end"],
    [shortcut, ...runtime],
    [hit],
  );
  const endpoint = hit.runtimePath.nodeId;
  index.nodes.set(endpoint, {
    id: endpoint,
    kind: "symbol",
    key: endpoint,
    path: hit.path,
    language: "typescript",
    symbol: {
      name: endpoint,
      kind: "function",
      scope: null,
      range: { start: location, end: location },
      exports: [],
    },
  });
  expect(
    selectGraphEvidence(revision, index, {
      ...filters,
      usage: "runtime",
      query: endpoint,
    }).nodes.has(endpoint),
  ).toBe(true);
  expect(
    selectGraphEvidence(revision, index, { ...filters, usage: "runtime" }).nodes.has(endpoint),
  ).toBe(true);
  const findings = indexGraphFindings(revision.affectedFiles, index);
  expect(findings.get("short")).toBe(hit);
  expect(findings.get(endpoint)).toBe(hit);
  expect(graphWitness(findings.get(endpoint), endpoint, "all")).toBe(hit.runtimePath);
  expect(graphWitness(findings.get("short"), "short", "all")).toBe(hit.shortestPath);
  expect(graphWitness(findings.get("short"), "short", "runtime")).toBeUndefined();
});
