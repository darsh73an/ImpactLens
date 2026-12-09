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
    | "index-skipped"
    | "ambiguous-declaration"
    | "declaration-evidence-unavailable";
};

function compareText(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function fileIndex(graph: DependencyGraph) {
  const files = new Map<string, IndexedFile>();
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
    }
  }
  return files;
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

function declarationCorrespondence(base: readonly SymbolNode[], head: readonly SymbolNode[]) {
  const groups = new Map<string, Record<Side, SymbolNode[]>>();
  for (const [side, nodes] of [
    ["base", base],
    ["head", head],
  ] as const) {
    for (const node of nodes) {
      const group = node.symbol.correspondence?.group ?? node.key;
      const entry = groups.get(group) ?? { base: [], head: [] };
      if (!groups.has(group)) groups.set(group, entry);
      entry[side].push(node);
    }
  }

  const pairs = new Map<string, SymbolNode>();
  const ambiguous = new Set<string>();
  function pair(before: SymbolNode, after: SymbolNode) {
    pairs.set(before.id, after);
    pairs.set(after.id, before);
  }
  for (const group of groups.values()) {
    if (!group.base.length || !group.head.length) continue;
    if (group.base.length === 1 && group.head.length === 1) {
      pair(group.base[0], group.head[0]);
      continue;
    }
    const exact = new Map<string, Record<Side, SymbolNode[]>>();
    for (const side of ["base", "head"] as const) {
      for (const node of group[side]) {
        const content = node.symbol.correspondence?.content;
        if (!content) continue;
        const entry = exact.get(content) ?? { base: [], head: [] };
        if (!exact.has(content)) exact.set(content, entry);
        entry[side].push(node);
      }
    }
    for (const { base, head } of exact.values()) {
      if (base.length === 1 && head.length === 1) pair(base[0], head[0]);
    }
    const unmatchedBase = group.base.filter(({ id }) => !pairs.has(id));
    const unmatchedHead = group.head.filter(({ id }) => !pairs.has(id));
    if (unmatchedBase.length && unmatchedHead.length) {
      for (const { id } of [...unmatchedBase, ...unmatchedHead]) ambiguous.add(id);
    }
  }
  return { pairs, ambiguous };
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
    const file = indexes[side].get(path);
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
    const previous = oldRanges.length
      ? indexed("base", path)
      : indexes.base.get(path)?.module?.skipped === false
        ? indexes.base.get(path)
        : undefined;
    if (next) {
      // Confirmed module-level imports also carry file impact for textual changes.
      if (oldRanges[0]) record("head", next.module, "base", { path, range: oldRanges[0] });
      if (newRanges[0]) record("head", next.module, "head", { path, range: newRanges[0] });
    }
    const { pairs, ambiguous } = declarationCorrespondence(
      previous?.symbols ?? [],
      next?.symbols ?? [],
    );
    const issues = {
      base: new Set<MappingOmission["reason"]>(),
      head: new Set<MappingOmission["reason"]>(),
    };
    function changedRange(side: Side, node: SymbolNode, ranges: readonly LineRange[]) {
      const range = overlappingRange(node, ranges);
      if (!range) return;
      if (ambiguous.has(node.id)) {
        issues[side].add("ambiguous-declaration");
        return;
      }
      const peer = pairs.get(node.id);
      if (!peer) return range;
      const [before, after] = side === "base" ? [node, peer] : [peer, node];
      if (unchangedExportBinding(after, before)) return;
      const beforeText = before.symbol.correspondence?.content;
      const afterText = after.symbol.correspondence?.content;
      if (beforeText && afterText) {
        if (beforeText !== afterText) return range;
        if (before.symbol.kind !== "export") return;
        const beforeBinding = bindingTarget(base, before);
        const afterBinding = bindingTarget(head, after);
        if (beforeBinding && afterBinding) return range;
        if (beforeBinding || afterBinding) issues[side].add("declaration-evidence-unavailable");
        return;
      }
      // Historical graph fixtures predate correspondence data.
      if (!before.symbol.correspondence && !after.symbol.correspondence) return range;
      issues[side].add("declaration-evidence-unavailable");
    }

    for (const node of next?.symbols ?? []) {
      const range = changedRange("head", node, newRanges);
      if (range) record("head", node, "head", { path, range });
    }
    for (const node of previous?.symbols ?? []) {
      const range = changedRange("base", node, oldRanges);
      if (!range) continue;
      const surviving = pairs.get(node.id);
      if (surviving) {
        record("head", surviving, "base", { path, range });
        // The base graph still owns any reference whose binding disappeared or became type-only.
        const before = bindingTarget(base, node);
        const after = before && bindingTarget(head, surviving);
        if (before && (!after || (before.usage === "runtime" && after.usage === "type-only")))
          record("base", node, "base", { path, range });
      } else record("base", node, "base", { path, range });
    }
    for (const side of ["base", "head"] as const) {
      for (const reason of issues[side]) omissions.push({ side, path, reason });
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
