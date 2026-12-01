import { performance } from "node:perf_hooks";

import type { DependencyGraph } from "./index.js";
import { compareText, graphLimits } from "./model.js";
import type { GraphEdge, GraphNode } from "./model.js";

export const impactVersion = "reverse-impact-v1";

export const impactLimits = Object.freeze({
  maxDepth: 32,
  maxNodes: 5_000,
  maxEdges: 2 * graphLimits.maxRelationships,
  maxRuntimeMs: 1_000,
  maxMemoryBytes: 16 * 1_024 * 1_024,
});

type Limits = Record<keyof typeof impactLimits, number>;
type LimitReason = "depth" | "nodes" | "edges" | "runtime" | "memory" | "start-count";

export type ImpactOptions = {
  limits?: Partial<Limits>;
  edgeKinds?: readonly GraphEdge["kind"][];
};

type ImpactStep = Readonly<{ sourcePath: string; edge: GraphEdge }>;

export type ImpactPath = Readonly<{
  startId: string;
  nodeId: string;
  distance: number;
  kind: "direct" | "transitive";
  /** A path containing any type-only step carries type-only evidence. */
  usage: GraphEdge["usage"];
  /** The steps run from the changed dependency to the affected dependent. */
  steps: readonly ImpactStep[];
}>;

export type ImpactFinding = Readonly<{
  path: string;
  shortestPath: ImpactPath;
  /** Shortest all-runtime witness when the overall shortest path uses a type-only edge. */
  runtimePath?: ImpactPath;
}>;

export type ImpactResult = Readonly<{
  version: typeof impactVersion;
  graphId: string;
  scope: DependencyGraph["scope"];
  contentHash: string;
  startIds: readonly string[];
  unknownStartIds: readonly string[];
  affectedSymbols: readonly ImpactFinding[];
  affectedFiles: readonly ImpactFinding[];
  uncertain: DependencyGraph["uncertain"];
  /** Completeness of the traversal of this graph under the selected edge filter. */
  complete: boolean;
  truncated: boolean;
  limitsHit: readonly LimitReason[];
  visitedNodes: number;
  examinedEdges: number;
}>;

type Visit = {
  nodeId: string;
  startId: string;
  runtimeOnly: boolean;
  usage: GraphEdge["usage"];
  steps: readonly ImpactStep[];
};

function resolveLimits(overrides: ImpactOptions["limits"]) {
  const limits: Limits = { ...impactLimits };
  for (const key of Object.keys(impactLimits) as (keyof Limits)[]) {
    const value = overrides?.[key] ?? impactLimits[key];
    if (!Number.isSafeInteger(value) || value < 0 || value > impactLimits[key]) {
      throw new RangeError(`Invalid impact traversal limit: ${key}`);
    }
    limits[key] = value;
  }
  return limits;
}

// Charge traversal-owned slots and path references. Graph data, evidence and strings are reused.
const initialBytes = 1_024;
const startInputBytes = 128;
const visitBytes = (distance: number) => 512 + 64 * distance;

/** Traverse a revision graph constructed or restored by the graph engine. */
export function traceImpact(
  graph: DependencyGraph,
  changedIds: readonly string[],
  options: ImpactOptions = {},
): ImpactResult {
  const limits = resolveLimits(options.limits);
  const deadline = performance.now() + limits.maxRuntimeMs;
  const edgeKinds = options.edgeKinds && new Set(options.edgeKinds);
  const limitsHit = new Set<LimitReason>();
  const startIds: string[] = [];
  const unknownStartIds: string[] = [];
  const symbols = new Map<string, ImpactFinding>();
  const files = new Map<string, ImpactFinding>();
  const visited = new Set<string>();
  const runtimeVisited = new Set<string>();
  const queue: Visit[] = [];
  let examinedEdges = 0;
  let memory = initialBytes + startInputBytes * changedIds.length;

  function timedOut() {
    if (performance.now() < deadline) return false;
    limitsHit.add("runtime");
    return true;
  }

  function result(): ImpactResult {
    const { id: graphId, scope, contentHash, uncertain } = graph;
    return {
      version: impactVersion,
      graphId,
      scope,
      contentHash,
      startIds,
      unknownStartIds,
      affectedSymbols: [...symbols.values()],
      affectedFiles: [...files.values()],
      uncertain,
      complete: !limitsHit.size && !unknownStartIds.length,
      truncated: limitsHit.size > 0,
      limitsHit: [...limitsHit],
      visitedNodes: visited.size,
      examinedEdges,
    };
  }

  function seed() {
    if (changedIds.length > graphLimits.maxModules + graphLimits.maxSymbols) {
      limitsHit.add("start-count");
      return false;
    }
    if (memory > limits.maxMemoryBytes) {
      limitsHit.add("memory");
      return false;
    }
    if (timedOut()) return false;
    for (const id of [...new Set(changedIds)].sort(compareText)) {
      if (timedOut()) return false;
      (graph.nodes.has(id) ? startIds : unknownStartIds).push(id);
    }
    // Seed the entire frontier or return no paths. A subset could change the shortest answers.
    if (startIds.length > limits.maxNodes) {
      limitsHit.add("nodes");
      return false;
    }
    memory += 2 * visitBytes(0) * startIds.length;
    if (memory > limits.maxMemoryBytes) {
      limitsHit.add("memory");
      return false;
    }
    for (const runtimeOnly of [false, true]) {
      const seen = runtimeOnly ? runtimeVisited : visited;
      for (const id of startIds) {
        if (timedOut()) return false;
        seen.add(id);
        queue.push({ nodeId: id, startId: id, runtimeOnly, usage: "runtime", steps: [] });
      }
    }
    return true;
  }

  function record(visit: Visit, node: GraphNode) {
    const { startId, nodeId, usage, steps } = visit;
    const distance = steps.length;
    const witness: ImpactPath = {
      startId,
      nodeId,
      distance,
      kind: distance === 1 ? "direct" : "transitive",
      usage,
      steps,
    };

    function update(findings: Map<string, ImpactFinding>, key: string) {
      const hit = findings.get(key);
      if (!hit) {
        findings.set(key, { path: node.path, shortestPath: witness });
      } else if (
        usage === "runtime" &&
        hit.shortestPath.usage === "type-only" &&
        !hit.runtimePath
      ) {
        findings.set(key, { ...hit, runtimePath: witness });
      }
    }

    if (node.kind === "symbol") update(symbols, nodeId);
    update(files, node.path);
  }

  if (!seed()) return result();
  // Each distance layer processes the unrestricted frontier before its runtime-only frontier.
  traversal: for (let index = 0; index < queue.length; index++) {
    if (timedOut()) break;
    const parent = queue[index];
    const seen = parent.runtimeOnly ? runtimeVisited : visited;
    const distance = parent.steps.length + 1;
    for (const edge of graph.incoming.get(parent.nodeId) ?? []) {
      if (timedOut()) break traversal;
      if (examinedEdges === limits.maxEdges) {
        limitsHit.add("edges");
        break traversal;
      }
      examinedEdges++;
      if (
        (parent.runtimeOnly && edge.usage === "type-only") ||
        (edgeKinds && !edgeKinds.has(edge.kind)) ||
        seen.has(edge.sourceId)
      )
        continue;
      if (distance > limits.maxDepth) {
        limitsHit.add("depth");
        continue;
      }
      if (!visited.has(edge.sourceId) && visited.size === limits.maxNodes) {
        limitsHit.add("nodes");
        break traversal;
      }
      memory += visitBytes(distance);
      if (memory > limits.maxMemoryBytes) {
        limitsHit.add("memory");
        break traversal;
      }
      const node = graph.nodes.get(edge.sourceId);
      if (!node) throw new Error("The dependency graph has an invalid incoming edge.");
      const visit: Visit = {
        nodeId: node.id,
        startId: parent.startId,
        runtimeOnly: parent.runtimeOnly,
        usage: parent.usage === "type-only" ? "type-only" : edge.usage,
        steps: [...parent.steps, { sourcePath: node.path, edge }],
      };
      seen.add(node.id);
      queue.push(visit);
      record(visit, node);
    }
  }
  return result();
}
