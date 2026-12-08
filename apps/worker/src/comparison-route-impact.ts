import type { AnalysisTimings } from "./analysis-timing.js";
import type {
  ApiRoute,
  RouteIndex,
  RouteObservation,
  RouteSource,
} from "@impactlens/code-analyzer";
import type { DependencyGraph, ImpactOptions, ImpactPath } from "@impactlens/graph-engine";

import { analyzeComparisonImpact } from "./comparison-impact.js";
import type { ChangedFile, ExactDiff, LineRange } from "./diff-types.js";

type Side = "base" | "head";
type ComparisonImpact = ReturnType<typeof analyzeComparisonImpact>;
type ChangeEvidence = ComparisonImpact[Side]["changed"][number]["evidence"];

type HandlerImpact = {
  handler: ApiRoute["handlers"][number];
  change: ChangeEvidence;
  path?: ImpactPath;
};

type RouteEdit = { side: Side; source: RouteSource; hunk?: LineRange };
type RouteImpact = {
  route: ApiRoute;
  status: "observed" | "removed" | "indeterminate";
  registrationChanges: readonly RouteEdit[];
  handlerImpact?: HandlerImpact;
};

function invalidIndex(): never {
  throw new Error("Route index does not match the pinned dependency graph.");
}

function routeSources(route: ApiRoute) {
  return [
    route.registration,
    ...route.mounts,
    ...route.handlers.flatMap(({ binding, registration }) =>
      registration ? [binding, registration] : [binding],
    ),
  ];
}

export function validateRouteIndex(graph: DependencyGraph, index: RouteIndex) {
  const { scope } = graph;
  if (
    index.revision.repositoryId !== scope.repositoryId ||
    index.revision.commitSha !== scope.commitSha ||
    index.analyzerVersion !== scope.symbolAnalyzerVersion ||
    index.dependencyAnalyzerVersion !== scope.dependencyAnalyzerVersion
  )
    invalidIndex();
  const paths = new Set(
    [...graph.nodes.values()]
      .filter((node) => node.kind === "module" && !node.skipped)
      .map(({ path }) => path),
  );
  for (const route of index.routes) {
    if (
      (route.application && !paths.has(route.application.path)) ||
      routeSources(route).some(({ path }) => !paths.has(path)) ||
      route.handlers.some(
        ({ symbolId, exportBindingIds }) =>
          graph.nodes.get(symbolId)?.kind !== "symbol" ||
          exportBindingIds?.some((id) => {
            const node = graph.nodes.get(id);
            return node?.kind !== "symbol" || node.symbol.kind !== "export";
          }),
      )
    ) {
      invalidIndex();
    }
  }
  if (index.routeObservations.some(({ source }) => !paths.has(source.path))) invalidIndex();
}

function routeKey(route: ApiRoute, renamed?: ReadonlyMap<string, string>) {
  const app = route.application;
  return JSON.stringify([
    route.framework,
    route.method,
    route.path,
    app && [renamed?.get(app.path) ?? app.path, app.name],
  ]);
}

/** Public method/path shape within a supported framework, independent of local app names. */
export function publicRouteKey({
  framework,
  method,
  path,
}: Pick<ApiRoute, "framework" | "method" | "path">) {
  return JSON.stringify([framework, method, path]);
}

export function routeSurfaceChanges(
  files: readonly ChangedFile[],
  base: RouteIndex,
  head: RouteIndex,
) {
  const changes = indexChanges(files);
  const baseKeys = new Set(base.routes.map(publicRouteKey));
  const headKeys = new Set(head.routes.map(publicRouteKey));

  function difference(side: Side, index: RouteIndex, otherKeys: ReadonlySet<string>) {
    const found = new Map<
      string,
      Pick<ApiRoute, "framework" | "method" | "path" | "application" | "registration"> & {
        edit: RouteEdit | null;
      }
    >();
    for (const route of index.routes) {
      const key = publicRouteKey(route);
      if (otherKeys.has(key) || found.get(key)?.edit) continue;
      const { framework, method, path, application, registration } = route;
      let edit;
      for (const source of [registration, ...route.mounts]) {
        edit = editAt(source, changes[side].get(source.path), side);
        if (edit) break;
      }
      if (edit || !found.has(key)) {
        found.set(key, { framework, method, path, application, registration, edit: edit ?? null });
      }
    }
    return [...found.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, entry]) => entry);
  }

  return {
    removed: difference("base", base, headKeys),
    added: difference("head", head, baseKeys),
  };
}

function indexChanges(files: readonly ChangedFile[]) {
  const base = new Map<string, ChangedFile>();
  const head = new Map<string, ChangedFile>();
  const renamed = new Map<string, string>();
  for (const file of files) {
    if (file.old) base.set(file.old.path, file);
    if (file.new) head.set(file.new.path, file);
    if (file.kind === "renamed") renamed.set(file.old.path, file.new.path);
  }
  return { base, head, renamed };
}

function editAt(
  source: RouteSource,
  file: ChangedFile | undefined,
  side: Side,
): RouteEdit | undefined {
  if (!file || file.analysis.status !== "eligible" || file.lines.status !== "available") return;
  if (file.kind !== "modified") return { side, source };
  if (file.old.objectId === file.new.objectId) return;
  const { start, end } = source.range;
  const last = end.line - Number(end.column === 1);
  let low = 0;
  let high = file.lines.hunks.length;
  // Hunk endpoints are ordered even when one side contains zero changed lines.
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const range = file.lines.hunks[middle][side === "base" ? "old" : "new"];
    if (range.start + range.count <= start.line) low = middle + 1;
    else high = middle;
  }
  for (let i = low; i < file.lines.hunks.length; i++) {
    const hunk = file.lines.hunks[i][side === "base" ? "old" : "new"];
    if (hunk.start > last) break;
    if (hunk.count > 0) return { side, source, hunk };
  }
}

function createRemovalCheck(
  head: DependencyGraph,
  observations: readonly RouteObservation[],
  changes: ReturnType<typeof indexChanges>,
) {
  const indexed = new Map<string, boolean>();
  for (const node of head.nodes.values()) {
    if (node.kind === "module") indexed.set(node.path, !node.skipped);
  }

  const pathUncertainty = new Map<string, RouteObservation[]>();
  const signatureUncertainty = new Map<string, RouteObservation[]>();
  for (const item of observations) {
    if (
      item.reason === "handler" ||
      item.reason === "middleware-path" ||
      item.reason === "middleware-order" ||
      item.reason === "unmounted-router"
    )
      continue;
    for (const [key, map] of [
      [item.source.path, pathUncertainty],
      [item.path, signatureUncertainty],
    ] as const) {
      if (key === undefined) continue;
      if (
        map === pathUncertainty &&
        !editAt(item.source, changes.head.get(item.source.path), "head")
      )
        continue;
      const group = map.get(key);
      if (group) group.push(item);
      else map.set(key, [item]);
    }
  }

  return function couldBePresent(route: ApiRoute, edits: readonly RouteEdit[]) {
    function matches(item: RouteObservation) {
      return (
        item.framework === route.framework &&
        (item.method == null || route.method == null || item.method === route.method)
      );
    }
    if (signatureUncertainty.get(route.path)?.some(matches)) return true;
    return edits.some(({ source }) => {
      const file = changes.base.get(source.path);
      if (file?.kind === "deleted") return false;
      const next = changes.renamed.get(source.path) ?? source.path;
      return !indexed.get(next) || pathUncertainty.get(next)?.some(matches);
    });
  };
}

function mapRevision(
  side: Side,
  index: RouteIndex,
  impact: ComparisonImpact[Side],
  changes: ReturnType<typeof indexChanges>,
  statusFor: (route: ApiRoute, edits: readonly RouteEdit[]) => RouteImpact["status"],
  priorEdits?: ReadonlyMap<string, readonly RouteEdit[]>,
) {
  const roots = new Map(impact.changed.map(({ id, evidence }) => [id, evidence]));
  const paths = new Map<string, ImpactPath>();
  for (const { shortestPath, runtimePath } of impact.impact.affectedSymbols) {
    const path = runtimePath ?? shortestPath;
    if (path.usage === "runtime") paths.set(path.nodeId, path);
  }

  const findings: RouteImpact[] = [];
  for (const route of index.routes) {
    let handlerImpact: HandlerImpact | undefined;
    for (const handler of route.handlers) {
      for (const id of [handler.symbolId, ...(handler.exportBindingIds ?? [])]) {
        const direct = roots.get(id);
        if (direct) {
          handlerImpact = { handler, change: direct };
          break;
        }
        const path = paths.get(id);
        const change = path && roots.get(path.startId);
        if (change && (!handlerImpact?.path || path.distance < handlerImpact.path.distance)) {
          handlerImpact = { handler, path, change };
        }
      }
      if (handlerImpact && !handlerImpact.path) break;
    }

    const registrationChanges = [...(priorEdits?.get(routeKey(route)) ?? [])];
    const seen = new Set<string>();
    for (const source of routeSources(route)) {
      const edit = editAt(source, changes[side].get(source.path), side);
      if (!edit) continue;
      const key = JSON.stringify([source.path, edit.hunk ?? null]);
      if (seen.has(key)) continue;
      seen.add(key);
      registrationChanges.push(edit);
    }

    if (registrationChanges.length || handlerImpact) {
      findings.push({
        route,
        status: statusFor(route, registrationChanges),
        registrationChanges,
        ...(handlerImpact && { handlerImpact }),
      });
    }
  }
  return { findings, observations: index.routeObservations };
}

/** Project Day 17's revision-local symbol witnesses onto public endpoint registrations. */
export function analyzeComparisonRouteImpact(
  diff: ExactDiff,
  graphs: { base: DependencyGraph; head: DependencyGraph },
  indexes: { base: RouteIndex; head: RouteIndex },
  options?: ImpactOptions,
  timings?: AnalysisTimings,
) {
  for (const side of ["base", "head"] as const) validateRouteIndex(graphs[side], indexes[side]);
  if (indexes.base.routeAnalyzerVersion !== indexes.head.routeAnalyzerVersion) invalidIndex();
  const impact = analyzeComparisonImpact(diff, graphs, options, timings);
  const changes = indexChanges(diff.files);
  const headKeys = new Set(indexes.head.routes.map((route) => routeKey(route)));
  const couldBePresent = createRemovalCheck(graphs.head, indexes.head.routeObservations, changes);
  const base = mapRevision("base", indexes.base, impact.base, changes, (route, edits) => {
    if (headKeys.has(routeKey(route, changes.renamed))) return "observed";
    if (!edits.length || couldBePresent(route, edits)) return "indeterminate";
    return "removed";
  });
  const priorEdits = new Map(
    base.findings
      .filter(
        ({ status, registrationChanges }) => status === "observed" && registrationChanges.length,
      )
      .map(({ route, registrationChanges }) => [
        routeKey(route, changes.renamed),
        registrationChanges,
      ]),
  );
  const head = mapRevision(
    "head",
    indexes.head,
    impact.head,
    changes,
    () => "observed",
    priorEdits,
  );
  return {
    impact,
    routes: { base, head },
    routeAnalyzerVersion: indexes.head.routeAnalyzerVersion,
  };
}
