import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildDependencyGraph, dependencyGraphIdentity } from "@impactlens/graph-engine";
import { createDatabase } from "@impactlens/shared/database";

import { fixtureScope, graphFixture, span } from "../../../packages/graph-engine/test/fixture.js";
import { analyzeComparisonImpact } from "../src/comparison-impact.js";
import { createDependencyGraphStore } from "../src/dependency-graph-store.js";
import { comparisonFixture } from "./impact-fixture.js";

const databaseUrl = process.env.IMPACTLENS_TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)("dependency graph PostgreSQL persistence", () => {
  const prefix = `day16-test-${randomUUID()}`;
  let database: ReturnType<typeof createDatabase>;
  let secondConnection: ReturnType<typeof createDatabase>;
  let store: ReturnType<typeof createDependencyGraphStore>;
  let secondStore: ReturnType<typeof createDependencyGraphStore>;

  function scope() {
    return { ...fixtureScope, repositoryId: `${prefix}-${randomUUID()}` };
  }

  beforeAll(() => {
    if (!databaseUrl) throw new Error("Missing integration database URL");
    database = createDatabase(databaseUrl);
    secondConnection = createDatabase(databaseUrl);
    store = createDependencyGraphStore(database);
    secondStore = createDependencyGraphStore(secondConnection);
  });

  afterAll(async () => {
    try {
      await database.dependencyGraphRevision.deleteMany({
        where: { repositoryId: { startsWith: prefix } },
      });
    } finally {
      await Promise.all([database.$disconnect(), secondConnection.$disconnect()]);
    }
  });

  it("loads all evidence and adjacency through a separate connection after a batched write", async () => {
    const pin = scope();
    const input = graphFixture(pin);
    const [first] = input.dependencies;
    input.dependencies.push(
      ...Array.from({ length: 501 }, (_, index) => ({
        ...first,
        evidence: { ...first.evidence, range: span(1_000 + index) },
      })),
    );

    expect(await secondStore.load(pin)).toBeUndefined();
    const saved = await store.save(pin, input);
    const loaded = await secondStore.load(pin);
    expect(loaded).toEqual(saved);
    expect(saved.edges).toHaveLength(507);
    expect(saved.uncertain).toHaveLength(4);
    expect(await database.graphNode.count({ where: { graphId: saved.id } })).toBe(12);
    expect(await database.dependencyEdge.count({ where: { graphId: saved.id } })).toBe(511);
    await database.dependencyGraphRevision.delete({ where: { id: saved.id } });
    expect(await secondStore.load(pin)).toBeUndefined();
    expect(await database.graphNode.count({ where: { graphId: saved.id } })).toBe(0);
    expect(await database.dependencyEdge.count({ where: { graphId: saved.id } })).toBe(0);
  });

  it("reuses a single complete graph across concurrent saves and rejects conflicting content", async () => {
    const pin = scope();
    const input = graphFixture(pin);
    const reversed = { ...input, dependencies: [...input.dependencies].reverse() };
    const graphs = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        index % 2 ? store.save(pin, input) : secondStore.save(pin, reversed),
      ),
    );
    const [saved] = graphs;
    expect(new Set(graphs.map(({ contentHash }) => contentHash)).size).toBe(1);
    expect(
      await database.dependencyGraphRevision.count({ where: { repositoryId: pin.repositoryId } }),
    ).toBe(1);
    expect(await database.graphNode.count({ where: { graphId: saved.id } })).toBe(12);
    expect(await database.dependencyEdge.count({ where: { graphId: saved.id } })).toBe(10);
    await expect(secondStore.save(pin, { ...input, dependencies: [] })).rejects.toMatchObject({
      code: "GRAPH_CONFLICT",
    });
    expect(await store.load(pin)).toEqual(saved);
  });

  it("isolates revisions, repositories, version and configuration, including empty graphs", async () => {
    const base = scope();
    const head = { ...base, commitSha: "b".repeat(40) };
    const anotherRepo = scope();
    const anotherConfig = { ...base, configHash: "1".repeat(64) };
    const anotherVersion = { ...base, dependencyAnalyzerVersion: "fixture-dependencies-v2" };
    const pins = [base, head, anotherRepo, anotherConfig, anotherVersion];
    const saved = await Promise.all(
      pins.map((pin) => {
        const input = graphFixture(pin);
        return store.save(
          pin,
          pin === head
            ? { ...input, files: [], symbols: [], dependencies: [], symbolFilesSkipped: [] }
            : input,
        );
      }),
    );
    expect(new Set(saved.map(({ id }) => id)).size).toBe(pins.length);
    expect(await Promise.all(pins.map((pin) => secondStore.load(pin)))).toEqual(saved);
    expect(saved[1].nodes.size).toBe(0);
    expect(saved[1].incoming.size).toBe(0);
    expect(saved[1].uncertain).toHaveLength(0);
    await expect(store.save(anotherRepo, graphFixture(base))).rejects.toMatchObject({
      code: "INVALID_GRAPH",
    });
  });

  it("replays labelled comparison impact using exact persisted base and head evidence", async () => {
    const fixture = comparisonFixture(prefix);
    const { diff, baseScope, headScope } = fixture;
    try {
      await Promise.all([store.save(baseScope, fixture.base), store.save(headScope, fixture.head)]);
      const [base, head, wrongConfig] = await Promise.all([
        secondStore.load(baseScope),
        secondStore.load(headScope),
        secondStore.load({ ...headScope, configHash: baseScope.configHash }),
      ]);
      if (!base || !head) throw new Error("Missing persisted fixture");
      expect(wrongConfig).toBeUndefined();
      const replay = analyzeComparisonImpact(diff, { base, head });
      const inMemory = analyzeComparisonImpact(diff, {
        base: buildDependencyGraph(baseScope, fixture.base),
        head: buildDependencyGraph(headScope, fixture.head),
      });
      expect(JSON.stringify(replay)).toBe(JSON.stringify(inMemory));
      expect(replay.base.impact.affectedFiles.map(({ path }) => path).sort()).toEqual([
        "removed-client.ts",
        "uses-old-name.ts",
        "uses-retired.ts",
      ]);
      const distant = replay.head.impact.affectedSymbols.find(({ path }) => path === "upstream.ts");
      expect(distant?.shortestPath).toMatchObject({
        kind: "transitive",
        distance: 2,
        steps: [
          { sourcePath: "caller.ts", edge: { evidence: { range: { start: { line: 3 } } } } },
          { sourcePath: "upstream.ts", edge: { evidence: { range: { start: { line: 4 } } } } },
        ],
      });
    } finally {
      await database.dependencyGraphRevision.deleteMany({
        where: { repositoryId: diff.repositoryUrl },
      });
    }
  });

  it("enforces scoped FKs and natural uniqueness even with forged row IDs", async () => {
    const pin = scope();
    const otherPin = { ...pin, commitSha: "c".repeat(40) };
    const [graph, other] = await Promise.all([
      store.save(pin, graphFixture(pin)),
      store.save(otherPin, graphFixture(otherPin)),
    ]);
    const node = await database.graphNode.findFirstOrThrow({
      where: { graphId: graph.id, kind: "module" },
    });
    const confirmed = await database.dependencyEdge.findFirstOrThrow({
      where: { graphId: graph.id, status: "resolved" },
    });
    const observed = await database.dependencyEdge.findFirstOrThrow({
      where: { graphId: graph.id, status: "external" },
    });
    const revision = await database.dependencyGraphRevision.findUniqueOrThrow({
      where: { id: graph.id },
    });
    const otherNode = [...other.nodes.keys()][0];

    await expect(
      database.dependencyGraphRevision.create({ data: { ...revision, id: "f".repeat(64) } }),
    ).rejects.toMatchObject({ code: "P2002" });
    await expect(
      database.graphNode.create({ data: { ...node, id: "f".repeat(64) } }),
    ).rejects.toMatchObject({ code: "P2002" });
    await expect(
      database.graphNode.create({ data: { ...node, id: "f".repeat(64), key: "e".repeat(64) } }),
    ).rejects.toMatchObject({ code: "P2002" });
    for (const edge of [confirmed, observed]) {
      await expect(
        database.dependencyEdge.create({ data: { ...edge, id: "f".repeat(64) } }),
      ).rejects.toMatchObject({ code: "P2002" });
    }
    for (const endpoint of [{ targetId: otherNode }, { sourceId: otherNode }]) {
      await expect(
        database.dependencyEdge.create({ data: { ...confirmed, ...endpoint, id: "f".repeat(64) } }),
      ).rejects.toMatchObject({ code: "P2003" });
    }
    for (const edge of [
      { ...confirmed, targetId: null },
      { ...observed, targetId: confirmed.targetId },
      { ...observed, reason: "missing-module" },
    ]) {
      await expect(
        database.dependencyEdge.create({ data: { ...edge, id: "f".repeat(64) } }),
      ).rejects.toThrow(/dependency_edges_resolution/);
    }
    await expect(
      database.dependencyEdge.create({ data: { ...confirmed, id: "f".repeat(64), startLine: 0 } }),
    ).rejects.toThrow(/dependency_edges_source_range/);
  });

  it("rolls back a graph when the database rejects an edge and can retry the same identity", async () => {
    const pin = scope();
    const { id } = dependencyGraphIdentity(pin);
    const input = graphFixture(pin);
    input.dependencies[0] = {
      ...input.dependencies[0],
      evidence: { ...input.dependencies[0].evidence, range: span(424242) },
    };
    await database.$executeRaw`
      ALTER TABLE dependency_edges ADD CONSTRAINT day16_injected_rejection
      CHECK (start_offset <> 424242) NOT VALID
    `;
    try {
      await expect(store.save(pin, input)).rejects.toThrow(/day16_injected_rejection/);
      expect(await secondStore.load(pin)).toBeUndefined();
      expect(await database.dependencyGraphRevision.count({ where: { id } })).toBe(0);
      expect(await database.graphNode.count({ where: { graphId: id } })).toBe(0);
      expect(await database.dependencyEdge.count({ where: { graphId: id } })).toBe(0);
    } finally {
      await database.$executeRaw`ALTER TABLE dependency_edges DROP CONSTRAINT day16_injected_rejection`;
    }
    expect(await secondStore.load(pin)).toBeUndefined();
    const saved = await store.save(pin, input);
    expect(await secondStore.load(pin)).toEqual(saved);
  });

  it("rejects partial or modified graph data on load", async () => {
    const pin = scope();
    const graph = await store.save(pin, graphFixture(pin));
    await database.dependencyEdge.delete({
      where: { graphId_id: { graphId: graph.id, id: graph.edges[0].id } },
    });
    await expect(secondStore.load(pin)).rejects.toMatchObject({ code: "INVALID_GRAPH" });
  });
});
