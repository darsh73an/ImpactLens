import type { GraphEdge, GraphNode } from "@impactlens/graph-engine";

import type { ImpactRevision, ReportRevision } from "./impact-report.js";
import { sourceStem, testSourceStem } from "./test-discovery.js";

type Side = "base" | "head";
type Revisions<T> = Record<Side, T>;

const relevance = [
  "changed-symbol",
  "changed-file",
  "affected-endpoint-handler",
  "affected-symbol",
  "affected-file",
  "same-file-stem",
] as const;
type Kind = (typeof relevance)[number];
type Target = { kind: Kind; finding: string; distance: number; usage: GraphEdge["usage"] };
type Match =
  | (Target & { relationship: "confirmed"; dependency: GraphEdge })
  | { kind: "same-file-stem"; relationship: "heuristic"; finding: string };

const reasons: Record<Kind, string> = {
  "changed-symbol": "The test has a resolved static dependency on a changed declaration.",
  "changed-file": "The test has a resolved static dependency on a changed module.",
  "affected-endpoint-handler":
    "The test has a resolved static dependency on a handler bound to the affected endpoint.",
  "affected-symbol": "The test depends on a declaration with a confirmed impact path.",
  "affected-file": "The test depends on a module in a file with a confirmed impact finding.",
  "same-file-stem": "The test and a changed or affected file share a directory and filename stem.",
};

function compareText(a: string, b: string) {
  return a < b ? -1 : Number(a > b);
}

function compareMatches(a: Match, b: Match) {
  if (a.relationship === "confirmed" && b.relationship === "confirmed") {
    return (
      a.distance - b.distance ||
      Number(a.usage === "type-only") - Number(b.usage === "type-only") ||
      relevance.indexOf(a.kind) - relevance.indexOf(b.kind)
    );
  }
  return Number(a.relationship === "heuristic") - Number(b.relationship === "heuristic");
}

function compareEvidence(a: Match, b: Match) {
  return (
    compareMatches(a, b) ||
    (a.relationship === "confirmed" && b.relationship === "confirmed"
      ? compareDependencies(a.dependency, b.dependency)
      : 0) ||
    compareText(a.finding, b.finding)
  );
}

function compareDependencies(a: GraphEdge, b: GraphEdge) {
  return (
    Number(a.kind !== "CALLS") - Number(b.kind !== "CALLS") ||
    Number(a.kind === "IMPORTS") - Number(b.kind === "IMPORTS") ||
    compareText(a.id, b.id)
  );
}

function discoveryIncomplete(input: ReportRevision) {
  return input.diagnostics.some(
    ({ code }) => typeof code === "string" && code.startsWith("TEST_DISCOVERY_"),
  );
}

function analyzeRevisionTests(side: Side, revision: ImpactRevision, input: ReportRevision) {
  const graph = "graph" in input ? input.graph : undefined;
  const modules = new Map<string, Extract<GraphNode, { kind: "module" }>>();
  for (const node of graph?.nodes.values() ?? []) {
    if (node.kind === "module") modules.set(node.path, node);
  }
  const omissions = new Map(revision.inputs.omissions.map(({ path, reason }) => [path, reason]));
  const skips = new Map(revision.skipped.map(({ path, reason }) => [path, reason]));
  const paths = [
    ...new Set(
      input.testFiles ??
        [...modules.keys(), ...omissions.keys(), ...skips.keys()].filter((path) =>
          testSourceStem(path),
        ),
    ),
  ].sort(compareText);
  const index = new Map(
    paths.map((path) => {
      const reason = omissions.get(path) ?? skips.get(path) ?? revision.unavailable;
      const module = modules.get(path);
      return [
        path,
        module && !module.skipped && !reason
          ? { path, status: "indexed" as const }
          : { path, status: "unavailable" as const, reason: reason ?? "not-indexed" },
      ];
    }),
  );

  const targets = new Map<string, Target[]>();
  const stems = new Map<string, string>();
  const runtimeSymbols = new Set<string>();
  const linkedSymbols = new Map<string, GraphEdge>();
  const candidates = new Map<string, Map<Kind, Match>>();

  function record(stem: string | undefined, finding: string) {
    if (stem && !stems.has(stem)) stems.set(stem, finding);
  }

  function addTarget(id: string, target: Target) {
    const previous = targets.get(id);
    if (previous) previous.push(target);
    else targets.set(id, [target]);
  }

  function isRuntimeSymbol(symbol: Extract<GraphNode, { kind: "symbol" }>["symbol"]) {
    return symbol.declarationSpace
      ? symbol.declarationSpace === "both" || symbol.declarationSpace === "runtime"
      : symbol.kind !== "interface" && symbol.kind !== "typeAlias";
  }

  function addRuntimeSymbol(id: string) {
    const node = graph?.nodes.get(id);
    if (
      node?.kind === "symbol" &&
      !index.has(node.path) &&
      sourceStem(node.path) &&
      isRuntimeSymbol(node.symbol)
    )
      runtimeSymbols.add(id);
  }

  function addMatch(path: string, match: Match) {
    let byKind = candidates.get(path);
    if (!byKind) {
      byKind = new Map();
      candidates.set(path, byKind);
    }
    const previous = byKind.get(match.kind);
    if (!previous || compareEvidence(match, previous) < 0) byKind.set(match.kind, match);
  }

  for (const [key, kind] of [
    ["changedModules", "changed-file"],
    ["changedSymbols", "changed-symbol"],
  ] as const) {
    for (const [offset, { id, path }] of revision[key].entries()) {
      if (index.has(path)) continue;
      const finding = `/revisions/${side}/${key}/${String(offset)}`;
      const node = graph?.nodes.get(id);
      const usage =
        node?.kind === "symbol" &&
        (node.symbol.declarationSpace
          ? node.symbol.declarationSpace === "type"
          : node.symbol.kind === "interface" || node.symbol.kind === "typeAlias")
          ? "type-only"
          : "runtime";
      addTarget(id, { kind, finding, distance: 0, usage });
      record(sourceStem(path), finding);
      if (kind === "changed-symbol") addRuntimeSymbol(id);
    }
  }

  for (const [key, kind] of [
    ["affectedSymbols", "affected-symbol"],
    ["affectedFiles", "affected-file"],
  ] as const) {
    for (const [offset, { path, shortestPath, runtimePath }] of revision[key].entries()) {
      const witness = runtimePath ?? shortestPath;
      const root = graph?.nodes.get(witness.startId);
      if (!root || index.has(root.path) || index.has(path)) continue;
      const nodeId = kind === "affected-file" ? modules.get(path)?.id : witness.nodeId;
      if (!nodeId) continue;
      const finding = `/revisions/${side}/${key}/${String(offset)}`;
      addTarget(nodeId, { kind, finding, distance: witness.distance, usage: witness.usage });
      record(sourceStem(path), finding);
      if (kind === "affected-symbol" && witness.usage === "runtime") addRuntimeSymbol(nodeId);
    }
  }

  // Use one deterministic endpoint witness per handler. A shared handler can serve many routes.
  const endpoints = new Set<string>();
  for (const [offset, endpoint] of revision.affectedEndpoints.entries()) {
    if (endpoint.status === "indeterminate") continue;
    for (const handler of endpoint.route.handlers) {
      const id = handler.symbolId;
      if (
        handler.role !== "handler" ||
        endpoints.has(id) ||
        index.has(graph?.nodes.get(id)?.path ?? "")
      )
        continue;
      const target = targets.get(id)?.find(({ usage }) => usage === "runtime");
      if (!target && !endpoint.registrationChanges.length) continue;
      endpoints.add(id);
      addTarget(id, {
        kind: "affected-endpoint-handler",
        finding: `/revisions/${side}/affectedEndpoints/${String(offset)}`,
        distance: target?.distance ?? 0,
        usage: "runtime",
      });
    }
  }

  // Scan existing confirmed edges once. Rank using the already bounded impact witnesses.
  const dependencies = new Map<
    string,
    { sourcePath: string; targetPath: string; edge: GraphEdge }
  >();
  for (const [sourceId, outgoing] of graph?.outgoing ?? []) {
    const source = graph?.nodes.get(sourceId);
    if (!source || index.get(source.path)?.status !== "indexed") continue;
    for (const edge of outgoing) {
      const matches = targets.get(edge.targetId);
      const target = graph?.nodes.get(edge.targetId);
      if (!matches || !target || index.has(target.path)) continue;
      dependencies.set(edge.id, { sourcePath: source.path, targetPath: target.path, edge });
      for (const match of matches) {
        if (match.kind === "affected-endpoint-handler" && edge.usage !== "runtime") continue;
        addMatch(source.path, {
          ...match,
          relationship: "confirmed",
          dependency: edge,
          distance: match.distance + 1,
          usage: edge.usage === "type-only" ? edge.usage : match.usage,
        });
      }
      if (edge.usage === "runtime" && runtimeSymbols.has(edge.targetId)) {
        const previous = linkedSymbols.get(edge.targetId);
        if (!previous || compareDependencies(edge, previous) < 0)
          linkedSymbols.set(edge.targetId, edge);
      }
    }
  }

  const evidenceIds = new Set<string>();
  const byPath = new Map<string, Match[]>();
  for (const [path, file] of index) {
    if (file.status !== "indexed") continue;
    const matches = [...(candidates.get(path)?.values() ?? [])].sort(compareEvidence);
    const finding = stems.get(input.testStems?.[path] ?? testSourceStem(path) ?? "");
    if (!matches.length && finding)
      matches.push({ kind: "same-file-stem", relationship: "heuristic", finding });
    if (matches.length) byPath.set(path, matches);
    for (const match of matches)
      if (match.relationship === "confirmed") evidenceIds.add(match.dependency.id);
  }

  const gapTargets = [...runtimeSymbols].sort(compareText).map((symbolId) => {
    const link = linkedSymbols.get(symbolId);
    if (link) evidenceIds.add(link.id);
    return { symbolId, dependency: link?.id ?? null };
  });
  const observations = { unresolved: 0, external: 0, dynamic: 0, ambiguous: 0 };
  for (const { sourceId, status } of graph?.uncertain ?? []) {
    if (index.has(graph?.nodes.get(sourceId)?.path ?? "")) observations[status]++;
  }
  const discoveryComplete = !discoveryIncomplete(input) && (!!input.testFiles || revision.complete);
  const complete =
    discoveryComplete &&
    revision.complete &&
    paths.every((path) => index.get(path)?.status === "indexed") &&
    observations.unresolved + observations.dynamic + observations.ambiguous === 0;
  return {
    summary: {
      complete,
      ...(input.testFiles && { discoveryComplete }),
      discovered: paths.length,
      indexed: [...index.values()].filter(({ status }) => status === "indexed").length,
      files: [...index.values()],
      observations,
      dependencies: Object.fromEntries(
        [...evidenceIds].sort(compareText).map((id) => [id, dependencies.get(id)]),
      ),
    },
    byPath,
    discoveryComplete,
    gapTargets,
    linked: linkedSymbols.size,
  };
}

/** Build static recommendations from the pinned impact graph. The worker never runs the tests. */
export function recommendRegressionTests(
  revisions: Revisions<ImpactRevision>,
  inputs: Revisions<ReportRevision>,
) {
  const base = analyzeRevisionTests("base", revisions.base, inputs.base);
  const head = analyzeRevisionTests("head", revisions.head, inputs.head);
  const headFiles = new Map(head.summary.files.map((file) => [file.path, file.status]));
  const candidates = [...new Set([...head.byPath.keys(), ...base.byPath.keys()])].map((path) => {
    const matches = [
      ...(head.byPath.get(path) ?? []).map((match) => ({ ...match, side: "head" as const })),
      ...(base.byPath.get(path) ?? []).map((match) => ({ ...match, side: "base" as const })),
    ].sort(
      (a, b) =>
        compareMatches(a, b) ||
        Number(a.side === "base") - Number(b.side === "base") ||
        compareEvidence(a, b),
    );
    return { path, headStatus: headFiles.get(path) ?? "absent", matches, best: matches[0] };
  });
  candidates.sort(
    (a, b) =>
      compareMatches(a.best, b.best) ||
      Number(a.best.side === "base") - Number(b.best.side === "base") ||
      compareText(a.path, b.path),
  );
  const recommendations = candidates.map(({ path, headStatus, matches, best }, index) => ({
    path,
    rank: index + 1,
    headStatus: headStatus === "absent" && !head.discoveryComplete ? "unknown" : headStatus,
    relationship: best.relationship,
    reasons: matches.map((match) => {
      const explanation = reasons[match.kind];
      if (match.relationship === "heuristic") return { ...match, explanation };
      return { ...match, dependency: match.dependency.id, explanation };
    }),
  }));

  const complete = base.summary.complete && head.summary.complete;
  const gapReasons = [];
  if (!complete) gapReasons.push("test-analysis-incomplete");
  const { unresolved, ambiguous, dynamic } = revisions.head.summary.observations;
  if (unresolved + ambiguous + dynamic) gapReasons.push("head-relationships-uncertain");
  if (!head.summary.discovered) gapReasons.push("no-head-tests-discovered");
  if (!head.gapTargets.length) gapReasons.push("no-head-runtime-symbol-targets");
  if (!head.linked) gapReasons.push("no-confirmed-runtime-symbol-links");

  return {
    version: "test-recommendations-v2",
    complete,
    status: !complete
      ? "incomplete"
      : recommendations.some(({ relationship }) => relationship === "confirmed")
        ? "linked"
        : base.summary.discovered + head.summary.discovered === 0
          ? "no-tests-found"
          : "no-reliable-relationship",
    execution: "not-run",
    coverageEvidence: "unavailable",
    revisions: { base: base.summary, head: head.summary },
    recommendations,
    gap: {
      reasons: gapReasons,
      targets: head.gapTargets,
      linked: head.linked,
      withoutConfirmedLink: head.gapTargets.length - head.linked,
    },
  };
}
