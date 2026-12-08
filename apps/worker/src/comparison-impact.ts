import { timeStage } from "./analysis-timing.js";
import type { AnalysisTimings } from "./analysis-timing.js";
import { traceImpact } from "@impactlens/graph-engine";
import type { DependencyGraph, GraphNode, ImpactOptions } from "@impactlens/graph-engine";

import type { ChangedFile, ExactDiff, LineRange } from "./diff-types.js";

type Side = "base" | "head";
type SymbolNode = Extract<GraphNode, { kind: "symbol" }>;
type ModuleNode = Extract<GraphNode, { kind: "module" }>;
type IndexedFile = { module?: ModuleNode; symbols: SymbolNode[] };
type ChangeEvidence = { path: string; range?: LineRange };
type ChangedNode = Pick<GraphNode, "id" | "path" | "kind"> & {
  evidence: Partial<Record<Side, ChangeEvidence>>;
};
type MappingOmission = {
  side: Side;
  path: string;
  reason:
    | Extract<ChangedFile["analysis"], { status: "skipped" }>["reason"]
    | "not-indexed"
    | "index-skipped";
};

function compareText(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function fileIndex(graph: DependencyGraph) {
  const files = new Map<string, IndexedFile>();
  const symbolsByKey = new Map<string, SymbolNode>();
  for (const node of graph.nodes.values()) {
    let file = files.get(node.path);
    if (!file) {
      file = { symbols: [] };
      files.set(node.path, file);
    }
    if (node.kind === "module") {
      file.module = node;
    } else {
      file.symbols.push(node);
      symbolsByKey.set(node.key, node);
    }
  }
  return { files, symbolsByKey };
}

function overlappingRange({ symbol }: SymbolNode, ranges: readonly LineRange[]) {
  const { start, end } = symbol.range;
  // The declaration span is half-open. A zero-length diff side supplies no changed lines.
  if (start.offset === end.offset) return undefined;
  const lastLine = end.line - Number(end.column === 1);
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const range = ranges[middle];
    if (range.start + range.count <= start.line) low = middle + 1;
    else high = middle;
  }
  const first = ranges.at(low);
  return first && first.start <= lastLine ? first : undefined;
}

function bindingTarget(graph: DependencyGraph, node: SymbolNode) {
  if (node.symbol.kind !== "export") return;
  const edge = graph.outgoing
    .get(node.id)
    ?.find(({ evidence }) => evidence.kind === "re-export" || evidence.kind === "export");
  const target = edge && graph.nodes.get(edge.targetId);
  return edge && target ? { key: target.key, usage: edge.usage } : undefined;
}

/** Map an exact diff using graphs indexed under the canonical repository URL. */
export function analyzeComparisonImpact(
  { repositoryUrl, baseSha, headSha, files }: ExactDiff,
  { base, head }: { base: DependencyGraph; head: DependencyGraph },
  options?: ImpactOptions,
  timings?: AnalysisTimings,
) {
  if (
    base.scope.repositoryId !== repositoryUrl ||
    head.scope.repositoryId !== repositoryUrl ||
    base.scope.commitSha !== baseSha ||
    head.scope.commitSha !== headSha ||
    base.scope.symbolAnalyzerVersion !== head.scope.symbolAnalyzerVersion ||
    base.scope.dependencyAnalyzerVersion !== head.scope.dependencyAnalyzerVersion
  ) {
    throw new Error("Impact graph identities do not match the pinned comparison.");
  }

  const indexes = { base: fileIndex(base), head: fileIndex(head) };
  const changed = { base: new Map<string, ChangedNode>(), head: new Map<string, ChangedNode>() };
  const omissions: MappingOmission[] = [];

  function unchangedExportBinding(node: SymbolNode, previous: SymbolNode | undefined) {
    if (!previous) return false;
    const before = bindingTarget(base, previous);
    const after = bindingTarget(head, node);
    return before && after && before.key === after.key && before.usage === after.usage;
  }

  function indexed(side: Side, path: string) {
    const file = indexes[side].files.get(path);
    if (file?.module && !file.module.skipped) return { ...file, module: file.module };
    omissions.push({ side, path, reason: file ? "index-skipped" : "not-indexed" });
    return undefined;
  }

  function record(
    side: Side,
    { id, path, kind }: GraphNode,
    evidenceSide: Side,
    evidence: ChangeEvidence,
  ) {
    let entry = changed[side].get(id);
    if (!entry) {
      entry = { id, path, kind, evidence: {} };
      changed[side].set(id, entry);
    }
    entry.evidence[evidenceSide] = evidence;
  }

  function omit(change: ChangedFile, reason: MappingOmission["reason"]) {
    if (change.old) omissions.push({ side: "base", path: change.old.path, reason });
    if (change.new) omissions.push({ side: "head", path: change.new.path, reason });
  }

  for (const change of [...files].sort((a, b) =>
    compareText((a.new ?? a.old).path, (b.new ?? b.old).path),
  )) {
    if (change.kind === "modified" && change.old.objectId === change.new.objectId) continue;
    const sides = { base: change.old, head: change.new };
    if (change.analysis.status === "skipped") {
      omit(change, change.analysis.reason);
      continue;
    }
    if (change.lines.status === "omitted") {
      omit(change, change.lines.reason);
      continue;
    }

    const oldRanges = change.lines.hunks.map(({ old }) => old).filter(({ count }) => count > 0);
    const newRanges = change.lines.hunks.map((hunk) => hunk.new).filter(({ count }) => count > 0);
    if (change.kind !== "modified") {
      // A path addition, removal or rename changes the module and its path-scoped declarations.
      for (const side of ["base", "head"] as const) {
        const path = sides[side]?.path;
        if (!path) continue;
        const file = indexed(side, path);
        if (!file) continue;
        const ranges = side === "base" ? oldRanges : newRanges;
        record(side, file.module, side, { path, ...(ranges[0] && { range: ranges[0] }) });
        for (const node of file.symbols) {
          const range = overlappingRange(node, ranges);
          record(side, node, side, { path, ...(range && { range }) });
        }
      }
      continue;
    }

    const path = change.new.path;
    const next = indexed("head", path);
    if (next) {
      // Confirmed module-level imports also carry file impact for textual changes.
      if (oldRanges[0]) record("head", next.module, "base", { path, range: oldRanges[0] });
      if (newRanges[0]) record("head", next.module, "head", { path, range: newRanges[0] });
      for (const node of next.symbols) {
        const range = overlappingRange(node, newRanges);
        // Git supplies line ranges. Multiple named bindings can share an edited line
        // or a multiline export clause. Keep only the bindings whose resolution changed.
        if (range && !unchangedExportBinding(node, indexes.base.symbolsByKey.get(node.key)))
          record("head", node, "head", { path, range });
      }
    }
    if (!oldRanges.length) continue;
    const previous = indexed("base", path);
    if (!previous) continue;
    for (const node of previous.symbols) {
      const range = overlappingRange(node, oldRanges);
      if (!range) continue;
      const surviving = indexes.head.symbolsByKey.get(node.key);
      if (surviving) {
        if (unchangedExportBinding(surviving, node)) continue;
        record("head", surviving, "base", { path, range });
        // The base graph still owns any reference whose binding disappeared or became type-only.
        const before = bindingTarget(base, node);
        const after = before && bindingTarget(head, surviving);
        if (before && (!after || (before.usage === "runtime" && after.usage === "type-only")))
          record("base", node, "base", { path, range });
      } else record("base", node, "base", { path, range });
    }
  }

  function analyze(side: Side, graph: DependencyGraph) {
    const nodes = [...changed[side].values()].sort((a, b) => compareText(a.id, b.id));
    return {
      changed: nodes,
      impact: timeStage(timings, "traversal", () =>
        traceImpact(
          graph,
          nodes.map(({ id }) => id),
          options,
        ),
      ),
    };
  }

  const baseResult = analyze("base", base);
  const headResult = analyze("head", head);
  return {
    repositoryUrl,
    baseSha,
    headSha,
    base: baseResult,
    head: headResult,
    omissions,
    complete: !omissions.length && baseResult.impact.complete && headResult.impact.complete,
  };
}
