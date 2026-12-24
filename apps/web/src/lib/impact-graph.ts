import {
  nodeName,
  type EvidenceIndex,
  type Finding,
  type ImpactRevision,
  type Witness,
} from "./impact-report";

export const graphLimits = { nodes: 48, edges: 72 };
export type GraphMode = "symbols" | "files";
export type GraphFilter = "all" | Finding["usage"];
export type GraphFocus = { nodeId: string; witness?: Witness; mode: GraphMode };

export function indexGraphFindings(findings: readonly Finding[], evidence: EvidenceIndex) {
  const byEndpoint = new Map<string, Finding>();
  for (const finding of findings) {
    for (const witness of [finding.shortestPath, finding.runtimePath]) {
      if (witness && evidence.nodes.get(witness.nodeId)?.path === finding.path)
        byEndpoint.set(witness.nodeId, finding);
    }
  }
  return byEndpoint;
}

export function graphWitness(finding: Finding | undefined, nodeId: string, usage: GraphFilter) {
  if (!finding || (usage !== "all" && usage !== finding.usage)) return;
  const { shortestPath, runtimePath } = finding;
  if (runtimePath?.nodeId === nodeId && (usage === "runtime" || shortestPath.nodeId !== nodeId))
    return runtimePath;
  if (shortestPath.nodeId === nodeId && (usage !== "runtime" || shortestPath.usage === "runtime"))
    return shortestPath;
}

export function selectGraphEvidence(
  revision: Pick<
    ImpactRevision,
    "changedSymbols" | "changedModules" | "affectedSymbols" | "affectedFiles"
  >,
  evidence: EvidenceIndex,
  {
    mode,
    usage,
    query,
    focus,
    isolate,
  }: { mode: GraphMode; usage: GraphFilter; query: string; focus?: GraphFocus; isolate: boolean },
) {
  const roots = [...revision.changedSymbols, ...revision.changedModules];
  const changed = new Set(roots.map(({ id }) => id));
  const findings = mode === "symbols" ? revision.affectedSymbols : revision.affectedFiles;
  const eligibleRoots = mode === "symbols" ? revision.changedSymbols : revision.changedModules;
  const matching = query.trim().toLowerCase();
  function matches(id: string) {
    if (!matching) return true;
    const node = evidence.nodes.get(id);
    return (
      node &&
      (node.path.toLowerCase().includes(matching) ||
        nodeName(node).toLowerCase().includes(matching))
    );
  }

  const selection = focus?.mode === mode ? focus : undefined;
  let filteredWitness: Witness | undefined;
  const candidates = findings.flatMap(({ shortestPath, runtimePath, usage: findingUsage }) => {
    if (usage !== "all" && usage !== findingUsage) return [];
    if (usage !== "all") {
      const witness = usage === "runtime" ? (runtimePath ?? shortestPath) : shortestPath;
      if (
        usage === "runtime" &&
        (witness.usage !== "runtime" ||
          witness.steps.some((id) => evidence.edges.get(id)?.edge.usage !== "runtime"))
      )
        return [];
      if (witness.nodeId === selection?.nodeId) filteredWitness = witness;
      return matches(witness.nodeId) ? [witness] : [];
    }
    if (matches(shortestPath.nodeId)) return [shortestPath];
    return runtimePath && matches(runtimePath.nodeId) ? [runtimePath] : [];
  });
  const matchingRoots = eligibleRoots.filter(({ id }) => matches(id));
  const shownNodes = new Map<string, number>();
  const shownEdges = new Set<string>();

  function add(id: string, witness?: Witness) {
    const steps = witness?.steps.map((key) => evidence.edges.get(key)) ?? [];
    const chain = new Map<string, number>([[witness?.startId ?? id, 0]]);
    const edgeIds = new Set<string>();
    let previous = witness?.startId;
    for (const [offset, step] of steps.entries()) {
      // Edges store dependent -> dependency. The witness is ordered from the change outward.
      if (!step || step.edge.targetId !== previous) return false;
      previous = step.edge.sourceId;
      edgeIds.add(step.edge.id);
      chain.set(previous, offset + 1);
    }
    if (witness && (previous !== id || witness.distance !== steps.length)) return false;
    if ([...chain.keys()].some((key) => !evidence.nodes.has(key))) return false;
    const newNodes = [...chain.keys()].filter((key) => !shownNodes.has(key)).length;
    const newEdges = [...edgeIds].filter((key) => !shownEdges.has(key)).length;
    if (
      shownNodes.size + newNodes > graphLimits.nodes ||
      shownEdges.size + newEdges > graphLimits.edges
    )
      return false;
    for (const [key, depth] of chain) {
      shownNodes.set(key, Math.min(depth, shownNodes.get(key) ?? depth));
    }
    for (const key of edgeIds) shownEdges.add(key);
    return true;
  }

  const witness = usage === "all" ? selection?.witness : filteredWitness;
  const isolated = isolate && !!witness;
  const focused =
    selection && (witness || !selection.witness) ? add(selection.nodeId, witness) : false;
  let included = 0;
  if (!isolated) {
    const ordered = [...candidates].sort((a, b) => a.distance - b.distance);
    for (const witness of ordered) {
      if (add(witness.nodeId, witness)) included++;
    }
    for (const { id } of matchingRoots) {
      if (add(id)) included++;
    }
  }
  return {
    nodes: shownNodes,
    edges: shownEdges,
    changed,
    focused,
    witness,
    isolated,
    included,
    candidates: matchingRoots.length + candidates.length,
  };
}
