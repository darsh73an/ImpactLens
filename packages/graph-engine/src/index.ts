import { createHash } from "node:crypto";

import type { DependencyIndex, ParseResult, SymbolIndex } from "@impactlens/code-analyzer";
import type { ZodType } from "zod";

import {
  compareText,
  dependencySchema,
  graphLimits,
  maxSymbolNameLength,
  nodeSchema,
  relationshipSchema,
  scopeSchema,
  sourceFile,
  sourcePath,
} from "./model.js";
import type {
  DependencyGraphScope,
  GraphEdge,
  GraphNode,
  GraphRelationship,
  GraphUncertainty,
} from "./model.js";

export { graphLimits };
export { impactLimits, impactVersion, traceImpact } from "./impact.js";
export type { ImpactFinding, ImpactOptions, ImpactPath, ImpactResult } from "./impact.js";
export type { DependencyGraphScope, GraphEdge, GraphNode, GraphRelationship, GraphUncertainty };

type Analysis = Pick<ParseResult, "files"> & SymbolIndex & DependencyIndex;

export type DependencyGraph = Readonly<{
  id: string;
  scope: DependencyGraphScope;
  contentHash: string;
  nodes: ReadonlyMap<string, GraphNode>;
  edges: readonly GraphEdge[];
  uncertain: readonly GraphUncertainty[];
  /** Built and restored adjacency lists are ordered by edge ID. */
  incoming: ReadonlyMap<string, readonly GraphEdge[]>;
  outgoing: ReadonlyMap<string, readonly GraphEdge[]>;
}>;

const messages = {
  INVALID_GRAPH: "The dependency graph contains invalid or out-of-scope records.",
  GRAPH_LIMIT: "The dependency graph exceeded a resource limit.",
  GRAPH_CONFLICT: "A different dependency graph already exists for this identity.",
} as const;

export class DependencyGraphError extends Error {
  constructor(readonly code: keyof typeof messages) {
    super(messages[code]);
    this.name = "DependencyGraphError";
  }
}

function invalid(): never {
  throw new DependencyGraphError("INVALID_GRAPH");
}

function read<T>(schema: ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalid();
  return parsed.data;
}

function hash(value: readonly unknown[]) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function dependencyGraphIdentity(input: DependencyGraphScope) {
  const scope = read(scopeSchema, input);
  return { scope, id: hash(["dependency-graph-v1", ...Object.values(scope)]) };
}

function moduleIdentity(scope: DependencyGraphScope, path: string) {
  const key = hash(["module", scope.repositoryId, path]);
  return { key, id: hash(["module", scope.commitSha, key]) };
}

function relationshipIdentity(graphId: string, relationship: Omit<GraphRelationship, "id">) {
  const { kind, sourceId, status, targetId, reason, usage, evidence } = relationship;
  return hash([
    graphId,
    sourceId,
    targetId ?? null,
    kind,
    usage,
    status,
    reason ?? null,
    evidence.kind,
    evidence.range.start.offset,
    evidence.range.end.offset,
  ]);
}

function enforceCount(count: number, max: number) {
  if (count > max) throw new DependencyGraphError("GRAPH_LIMIT");
}

function field(record: unknown, key: string): unknown {
  return record && typeof record === "object" && Object.hasOwn(record, key)
    ? (record as Record<string, unknown>)[key]
    : undefined;
}

function boundSymbolNames(record: unknown, availableBytes: number) {
  const symbol = field(record, "symbol");
  if (!symbol) return;

  let nameBytes = 0;
  function accountName(name: unknown) {
    if (typeof name !== "string") return;
    enforceCount(name.length, maxSymbolNameLength);
    nameBytes += Buffer.byteLength(JSON.stringify(name));
    enforceCount(nameBytes, availableBytes);
  }

  accountName(field(symbol, "name"));
  const exports = field(symbol, "exports");
  if (Array.isArray(exports)) {
    enforceCount(exports.length, graphLimits.maxSymbols);
    for (const entry of exports) accountName(field(entry, "name"));
  }
}

type GraphIdentity = ReturnType<typeof dependencyGraphIdentity>;

function assembleGraph(
  identity: GraphIdentity,
  nodeRecords: readonly unknown[],
  observations: readonly unknown[],
) {
  const { id, scope } = identity;
  enforceCount(nodeRecords.length, graphLimits.maxModules + graphLimits.maxSymbols);
  enforceCount(observations.length, graphLimits.maxRelationships);

  let bytes = 0;
  function account(record: GraphNode | GraphRelationship) {
    bytes += Buffer.byteLength(JSON.stringify(record)) + 1;
    enforceCount(bytes, graphLimits.maxBytes);
  }

  const nodes = new Map<string, GraphNode>();
  const modules = new Map<string, Extract<GraphNode, { kind: "module" }>>();
  const keys = new Set<string>();
  const incoming = new Map<string, GraphEdge[]>();
  const outgoing = new Map<string, GraphEdge[]>();

  for (const record of nodeRecords) {
    boundSymbolNames(record, graphLimits.maxBytes - bytes);
    const node = read(nodeSchema, record);
    account(node);
    if (nodes.has(node.id) || keys.has(node.key)) invalid();
    if (node.kind === "module") {
      const expected = moduleIdentity(scope, node.path);
      if (modules.has(node.path) || node.id !== expected.id || node.key !== expected.key) invalid();
      modules.set(node.path, node);
    }
    nodes.set(node.id, node);
    keys.add(node.key);
    incoming.set(node.id, []);
    outgoing.set(node.id, []);
  }
  enforceCount(modules.size, graphLimits.maxModules);
  enforceCount(nodes.size - modules.size, graphLimits.maxSymbols);
  for (const node of nodes.values()) {
    const module = modules.get(node.path);
    if (!module || module.language !== node.language || (node.kind === "symbol" && module.skipped))
      invalid();
  }

  const relationships = new Map<string, GraphRelationship>();
  for (const record of observations) {
    const relationship = read(relationshipSchema, record);
    account(relationship);
    const source = nodes.get(relationship.sourceId);
    if (
      !source ||
      (source.kind === "module" && source.skipped) ||
      relationship.id !== relationshipIdentity(id, relationship)
    )
      invalid();

    if (relationship.status === "resolved") {
      const target = nodes.get(relationship.targetId);
      if (!target || (target.kind === "module" && target.skipped)) invalid();
    }
    const existing = relationships.get(relationship.id);
    if (existing && JSON.stringify(existing) !== JSON.stringify(relationship)) invalid();
    relationships.set(relationship.id, relationship);
  }

  const checksum = createHash("sha256").update(id).update("\n");
  const sortedNodes = new Map([...nodes].sort(([left], [right]) => compareText(left, right)));
  const sortedRelationships = [...relationships.values()].sort((a, b) => compareText(a.id, b.id));
  const edges: GraphEdge[] = [];
  const uncertain: GraphUncertainty[] = [];
  for (const node of sortedNodes.values()) checksum.update(JSON.stringify(node)).update("\n");
  for (const relationship of sortedRelationships) {
    checksum.update(JSON.stringify(relationship)).update("\n");
    if (relationship.status === "resolved") {
      edges.push(relationship);
      outgoing.get(relationship.sourceId)?.push(relationship);
      incoming.get(relationship.targetId)?.push(relationship);
    } else {
      uncertain.push(relationship);
    }
  }

  return {
    ...identity,
    contentHash: checksum.digest("hex"),
    nodes: sortedNodes,
    edges,
    uncertain,
    incoming: new Map([...sortedNodes.keys()].map((key) => [key, incoming.get(key) ?? []])),
    outgoing: new Map([...sortedNodes.keys()].map((key) => [key, outgoing.get(key) ?? []])),
  } satisfies DependencyGraph;
}

export function buildDependencyGraph(
  input: DependencyGraphScope,
  analysis: Analysis,
): DependencyGraph {
  const identity = dependencyGraphIdentity(input);
  const { scope } = identity;
  if (
    analysis.revision.repositoryId !== scope.repositoryId ||
    analysis.revision.commitSha !== scope.commitSha ||
    analysis.analyzerVersion !== scope.symbolAnalyzerVersion ||
    analysis.dependencyAnalyzerVersion !== scope.dependencyAnalyzerVersion
  )
    invalid();
  enforceCount(analysis.files.length, graphLimits.maxModules);
  enforceCount(analysis.symbolFilesSkipped.length, graphLimits.maxModules);
  enforceCount(analysis.symbols.length, graphLimits.maxSymbols);
  enforceCount(analysis.dependencies.length, graphLimits.maxRelationships);

  const skipped = new Set(analysis.symbolFilesSkipped.map((path) => read(sourcePath, path)));
  const modules = new Map<string, string>();
  const nodeRecords: unknown[] = analysis.files.map((entry) => {
    const { path, language } = read(sourceFile, entry);
    if (modules.has(path)) invalid();
    const identity = moduleIdentity(scope, path);
    modules.set(path, identity.id);
    return { ...identity, path, language, kind: "module", skipped: skipped.delete(path) };
  });
  if (skipped.size) invalid();

  const symbolPaths = new Map<string, string>();
  for (const entry of analysis.symbols) {
    const { id, key, path, language, repositoryId, commitSha, analyzerVersion } = entry;
    if (
      repositoryId !== scope.repositoryId ||
      commitSha !== scope.commitSha ||
      analyzerVersion !== scope.symbolAnalyzerVersion ||
      symbolPaths.has(id)
    )
      invalid();
    symbolPaths.set(id, path);
    nodeRecords.push({ id, key, path, language, kind: "symbol", symbol: entry });
  }

  function endpoint({ path, symbolId }: { path: string; symbolId?: string }) {
    if (symbolId !== undefined) {
      if (symbolPaths.get(symbolId) !== path) invalid();
      return symbolId;
    }
    return modules.get(path) ?? invalid();
  }

  const observations = analysis.dependencies.map((record) => {
    const entry = read(dependencySchema, record);
    const details = {
      kind: entry.kind,
      usage: entry.usage,
      evidence: entry.evidence,
      sourceId: endpoint(entry.source),
    };
    const observation =
      entry.status === "resolved"
        ? { ...details, status: entry.status, targetId: endpoint(entry.target) }
        : { ...details, status: entry.status, reason: entry.reason };
    return { id: relationshipIdentity(identity.id, observation), ...observation };
  });
  return assembleGraph(identity, nodeRecords, observations);
}

/** Rebuild the same adjacency maps from normalized persistence rows. */
export function restoreDependencyGraph(
  input: DependencyGraphScope,
  nodes: readonly unknown[],
  relationships: readonly unknown[],
  expectedHash: string,
): DependencyGraph {
  const graph = assembleGraph(dependencyGraphIdentity(input), nodes, relationships);
  if (
    graph.contentHash !== expectedHash ||
    graph.edges.length + graph.uncertain.length !== relationships.length
  )
    invalid();
  return graph;
}
