import type { AnalysisTimings } from "./analysis-timing.js";
import type { ApiRoute, RouteIndex, RouteSource } from "@impactlens/code-analyzer";
import type { DependencyGraph, ImpactOptions, ImpactPath } from "@impactlens/graph-engine";

import type { ComparisonEdge, RevisionGraph } from "./comparison-impact.js";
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
  /** A head registration still covers the base shape. Its implementation may differ. */
  headAvailability?: {
    via: "implicit-method" | "equivalent-path" | "all-methods";
    registration: RouteSource;
  };
  /** A head middleware prefix overlaps the base endpoint, with unknown response behavior. */
  possibleMiddleware?: { path: string; registration: RouteSource };
  handlerImpact?: HandlerImpact;
};

type RemovalStatus = Pick<RouteImpact, "status" | "possibleMiddleware">;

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
  for (const { path, registration } of index.middlewarePrefixes ?? []) {
    if (typeof path !== "string" || !path.startsWith("/") || !paths.has(registration.path))
      invalidIndex();
  }
}

type PublicRoute = Pick<ApiRoute, "framework" | "method" | "path" | "nextProject">;

function pathShape(framework: string, path: string) {
  return path
    .split("/")
    .map((segment) => {
      if (framework === "express")
        return /^:[a-zA-Z_][a-zA-Z_0-9]*$/u.test(segment) ? ":" : segment;
      return segment
        .replace(/^\[([a-zA-Z0-9_-]+)\]$/u, "[]")
        .replace(/^\[\.\.\.[a-zA-Z0-9_-]+\]$/u, "[...]")
        .replace(/^\[\[\.\.\.[a-zA-Z0-9_-]+\]\]$/u, "[[...]]");
    })
    .join("/");
}

function routeKey(route: ApiRoute, renamed?: ReadonlyMap<string, string>) {
  const app = route.application;
  return JSON.stringify([
    publicRouteKey(route),
    app && [renamed?.get(app.path) ?? app.path, app.name],
  ]);
}

export function publicRouteKey({ framework, method, path, nextProject }: PublicRoute) {
  return JSON.stringify([framework, nextProject?.root, method, pathShape(framework, path)]);
}

// Index implicit availability separately from explicit registrations and handler witnesses.
function availableMethods(routes: readonly ApiRoute[]) {
  const keys = new Map<string, ApiRoute>();
  for (const route of routes) {
    if (route.framework !== "express" && route.framework !== "next-app") continue;
    keys.set(publicRouteKey({ ...route, method: "OPTIONS" }), route);
    if (route.method === "GET") keys.set(publicRouteKey({ ...route, method: "HEAD" }), route);
  }
  // Prefer an explicit method registration when both witnesses exist.
  for (const route of routes) keys.set(publicRouteKey(route), route);
  return (route: PublicRoute) =>
    keys.get(publicRouteKey(route)) ??
    (route.framework === "express"
      ? keys.get(publicRouteKey({ ...route, method: "*" }))
      : undefined);
}

export function routeSurfaceChanges(
  files: readonly ChangedFile[],
  base: RouteIndex,
  head: RouteIndex,
) {
  const changes = indexChanges(files);
  const baseKeys = availableMethods(base.routes);
  const headKeys = availableMethods(head.routes);

  function difference(
    side: Side,
    index: RouteIndex,
    available: ReturnType<typeof availableMethods>,
  ) {
    const found = new Map<
      string,
      Pick<
        ApiRoute,
        "framework" | "method" | "path" | "application" | "registration" | "nextProject"
      > & {
        edit: RouteEdit | null;
      }
    >();
    for (const route of index.routes) {
      const key = publicRouteKey(route);
      if (available(route) || found.get(key)?.edit) continue;
      const { framework, method, path, application, registration, nextProject } = route;
      let edit;
      for (const source of [registration, ...route.mounts]) {
        edit = editAt(source, changes[side].get(source.path), side);
        if (edit) break;
      }
      if (edit || !found.has(key)) {
        found.set(key, {
          framework,
          method,
          path,
          application,
          registration,
          ...(nextProject && { nextProject }),
          edit: edit ?? null,
        });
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

function routeSegments(framework: string, path: string) {
  const shape = pathShape(framework, path);
  // Express may ignore case and a trailing slash depending on application settings.
  const normalized = framework === "express" ? shape.toLowerCase().replace(/\/$/u, "") : shape;
  return normalized === "/" || normalized === "" ? [] : normalized.split("/").slice(1);
}

function overlaps(left: readonly string[], right: readonly string[]) {
  const catchAll = (segment?: string) => segment === "[...]" || segment === "[[...]]";
  const parameter = (segment: string) => segment === ":" || segment === "[]";
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i++) {
    const a = left.at(i),
      b = right.at(i);
    if (catchAll(a)) return b !== undefined || a === "[[...]]";
    if (catchAll(b)) return a !== undefined || b === "[[...]]";
    if (a === undefined || b === undefined) return false;
    if (a !== b && !parameter(a) && !parameter(b)) return false;
  }
  return true;
}

function mightHandle(method: string | null | undefined, requested: string | null) {
  return (
    method == null ||
    requested === null ||
    method === "*" ||
    requested === "*" ||
    method === requested ||
    (requested === "HEAD" && method === "GET") ||
    requested === "OPTIONS"
  );
}

function createRemovalCheck(
  head: DependencyGraph,
  index: RouteIndex,
  changes: ReturnType<typeof indexChanges>,
) {
  const indexed = new Map<string, boolean>();
  for (const node of head.nodes.values()) {
    if (node.kind === "module") indexed.set(node.path, !node.skipped);
  }

  // Bucket competing registrations by project and first literal segment. Include
  // ambiguous observations in the same lookup so a moved registration can still
  // supply counterevidence. Unknown paths can match any segment.
  type Candidate = {
    method?: string | null;
    parts?: string[];
    middleware?: RouteImpact["possibleMiddleware"];
  };
  const projects = new Map<string, Map<string | undefined, Candidate[]>>();
  function family(framework: string, root?: string) {
    return framework === "express" ? framework : "next:" + (root ?? "");
  }
  function literal(parts?: string[]) {
    const first = parts?.[0];
    return first === ":" || first?.startsWith("[") ? undefined : first;
  }
  function add(
    framework: string,
    root: string | undefined,
    method?: string | null,
    path?: string,
    prefix = false,
    middleware?: RouteImpact["possibleMiddleware"],
  ) {
    const key = family(framework, root);
    const project = projects.get(key) ?? new Map<string | undefined, Candidate[]>();
    projects.set(key, project);
    const parts =
      path === undefined
        ? undefined
        : [...routeSegments(framework, path), ...(prefix ? ["[[...]]"] : [])];
    const first = literal(parts);
    const bucket = project.get(first) ?? [];
    bucket.push({ method, parts, middleware });
    project.set(first, bucket);
  }
  for (const route of index.routes)
    add(route.framework, route.nextProject?.root, route.method, route.path);
  for (const middleware of index.middlewarePrefixes ?? []) {
    add("express", undefined, undefined, middleware.path, true, middleware);
  }
  for (const item of index.routeObservations) {
    if (
      item.reason === "unmounted-router" ||
      item.reason === "middleware-path" ||
      item.reason === "middleware-order" ||
      (item.reason === "handler" && item.framework === "express")
    )
      continue;
    // An unsupported Next filesystem convention has no known public path. An edit to
    // it can be a replacement for a route removed in the same comparison.
    if (item.reason === "routing-convention" && !item.path && !changes.head.has(item.source.path))
      continue;
    add(
      item.framework,
      item.projectRoot,
      item.method,
      item.path,
      item.reason === "mount-target" && item.status === "ambiguous",
    );
  }

  return function removalStatus(route: ApiRoute, edits: readonly RouteEdit[]): RemovalStatus {
    const uncertain = { status: "indeterminate" } as const;
    const project = projects.get(family(route.framework, route.nextProject?.root));
    if (project) {
      const parts = routeSegments(route.framework, route.path);
      const first = literal(parts);
      const buckets =
        first === undefined
          ? project.values()
          : [project.get(first) ?? [], project.get(undefined) ?? []];
      let examined = 0;
      for (const bucket of buckets) {
        for (const candidate of bucket) {
          // Fail closed when disambiguating a crowded namespace exceeds the comparison budget.
          if (++examined > 512) return uncertain;
          if (
            mightHandle(candidate.method, route.method) &&
            (!candidate.parts || overlaps(parts, candidate.parts))
          )
            return candidate.middleware
              ? { ...uncertain, possibleMiddleware: candidate.middleware }
              : uncertain;
        }
      }
    }
    const missing = edits.some(({ source }) => {
      const file = changes.base.get(source.path);
      if (file?.kind === "deleted") return false;
      return !indexed.get(changes.renamed.get(source.path) ?? source.path);
    });
    return missing ? uncertain : { status: "removed" };
  };
}

function mapRevision(
  side: Side,
  index: RouteIndex,
  impact: ComparisonImpact[Side],
  changes: ReturnType<typeof indexChanges>,
  statusFor: (route: ApiRoute, edits: readonly RouteEdit[]) => RemovalStatus,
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
        if (!path) continue;
        const first: ComparisonEdge | undefined = path.steps.at(0)?.edge;
        const hunk = first?.binding?.hunk;
        const root = roots.get(path.startId);
        const change =
          hunk && root?.head && root.base
            ? {
                base: { path: root.base.path, range: hunk.old },
                head: { path: root.head.path, range: hunk.new },
              }
            : root;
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
        ...statusFor(route, registrationChanges),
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
  graphs: { base: RevisionGraph; head: RevisionGraph },
  indexes: { base: RouteIndex; head: RouteIndex },
  options?: ImpactOptions,
  timings?: AnalysisTimings,
) {
  for (const side of ["base", "head"] as const) validateRouteIndex(graphs[side], indexes[side]);
  if (indexes.base.routeAnalyzerVersion !== indexes.head.routeAnalyzerVersion) invalidIndex();
  const impact = analyzeComparisonImpact(diff, graphs, options, timings);
  const changes = indexChanges(diff.files);
  const available = availableMethods(indexes.head.routes);
  const removalStatus = createRemovalCheck(graphs.head, indexes.head, changes);
  const base = mapRevision("base", indexes.base, impact.base, changes, (route, edits) => {
    const match = available(route);
    if (match)
      return {
        status: match.handlers.some((handler) => handler.role === "handler")
          ? "observed"
          : "indeterminate",
      };
    if (!edits.length || !route.handlers.some((handler) => handler.role === "handler"))
      return { status: "indeterminate" };
    return removalStatus(route, edits);
  });
  for (const finding of base.findings) {
    if (finding.status !== "observed") continue;
    const match = available(finding.route);
    if (!match) continue;
    const via =
      match.method !== finding.route.method
        ? match.method === "*"
          ? "all-methods"
          : "implicit-method"
        : match.path !== finding.route.path
          ? "equivalent-path"
          : undefined;
    if (via) finding.headAvailability = { via, registration: match.registration };
  }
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
    () => ({ status: "observed" }),
    priorEdits,
  );
  return {
    impact,
    routes: { base, head },
    routeAnalyzerVersion: indexes.head.routeAnalyzerVersion,
  };
}
