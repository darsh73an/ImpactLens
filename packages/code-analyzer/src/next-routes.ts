import ts from "typescript";

import type { RouteContext, RouteDeclarations } from "./route-context.js";
import type { ApiRoute, RepositoryFile, RouteObservation } from "./types.js";

const appFramework = "next-app";
const pagesFramework = "next-pages";
const methods = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);

type RouteFile = {
  framework: string;
  nextProject: NonNullable<ApiRoute["nextProject"]>;
  source: ts.SourceFile;
  path: string;
  pathKind: "literal" | "parameterized";
};

function exportsIn(source: ts.SourceFile, names: ReadonlySet<string>) {
  const entries = new Map<string, ts.Node[]>();
  const wildcard: ts.ExportDeclaration[] = [];

  function add(name: string, node: ts.Node) {
    if (!names.has(name)) return;
    const current = entries.get(name);
    if (current) current.push(node);
    else entries.set(name, [node]);
  }

  for (const node of source.statements) {
    if (ts.isExportAssignment(node) && !node.isExportEquals) {
      add("default", node);
    } else if (ts.isExportDeclaration(node) && !node.isTypeOnly) {
      const clause = node.exportClause;
      if (!clause) wildcard.push(node);
      else if (ts.isNamedExports(clause)) {
        for (const specifier of clause.elements) {
          if (!specifier.isTypeOnly) add(specifier.name.text, specifier);
        }
      } else add(clause.name.text, clause);
    } else if (
      ts.canHaveModifiers(node) &&
      ts.getModifiers(node)?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword)
    ) {
      const modifiers = ts.getModifiers(node) ?? [];
      if (modifiers.some(({ kind }) => kind === ts.SyntaxKind.DefaultKeyword)) {
        add("default", node);
      } else if (ts.isVariableStatement(node)) {
        for (const declaration of node.declarationList.declarations) {
          if (ts.isIdentifier(declaration.name)) add(declaration.name.text, declaration);
        }
      } else if (ts.isFunctionDeclaration(node)) {
        // Overload signatures carry no runtime export site.
        if (node.name && node.body) add(node.name.text, node);
      } else if (ts.isClassDeclaration(node) && node.name) add(node.name.text, node);
    }
  }
  return { entries, wildcard };
}

const dynamicSegment =
  /^(?:\[[a-zA-Z0-9_-]+\]|\[\.\.\.[a-zA-Z0-9_-]+\]|\[\[\.\.\.[a-zA-Z0-9_-]+\]\])$/u;

// Discover project boundaries only in the compiler's bounded, repository-owned file map.
function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function nextProjects(inputs: readonly RepositoryFile[]) {
  const roots = new Map<string, { manifest?: string; config?: string }>([["", {}]]);
  const directories = new Set<string>();
  for (const { path, text } of inputs) {
    for (let slash = path.indexOf("/"); slash >= 0; slash = path.indexOf("/", slash + 1))
      directories.add(path.slice(0, slash + 1));
    const split = path.lastIndexOf("/") + 1;
    const file = path.slice(split);
    if (file !== "package.json" && !/^next\.config\.(js|mjs|ts)$/u.test(file)) continue;
    const root = path.slice(0, split);
    const metadata = roots.get(root) ?? {};
    if (file === "package.json") metadata.manifest = text;
    else metadata.config = path;
    roots.set(root, metadata);
  }

  const projects = new Map<string, string | undefined>();
  for (const [root, { manifest, config }] of roots) {
    let evidence;
    if (manifest) {
      try {
        const data: unknown = JSON.parse(manifest);
        if (isObject(data)) {
          for (const dependencies of [data.dependencies, data.devDependencies]) {
            if (
              isObject(dependencies) &&
              typeof dependencies.next === "string" &&
              dependencies.next.trim()
            )
              evidence = root + "package.json";
          }
          evidence ??= config;
        }
      } catch {
        /* Malformed metadata leaves the convention unconfirmed. */
      }
    }
    projects.set(root, evidence);
  }
  return function locate(path: string) {
    let root = path.slice(0, path.lastIndexOf("/") + 1);
    while (!projects.has(root)) root = root.slice(0, root.lastIndexOf("/", root.length - 2) + 1);
    return {
      root,
      evidence: projects.get(root),
      appRoot: root + (directories.has(root + "app/") ? "app/" : "src/app/"),
      pagesRoot: root + (directories.has(root + "pages/") ? "pages/" : "src/pages/"),
    };
  };
}

export function collectNextRoutes(
  context: RouteContext,
  declarations: RouteDeclarations,
  inputs: readonly RepositoryFile[],
) {
  const locate = nextProjects(inputs);
  const files = new Map<string, RouteFile[]>();

  for (const [source, path] of context.sources) {
    if (source.isDeclarationFile) continue;
    const { root, evidence, appRoot, pagesRoot } = locate(path);
    const app = path.startsWith(appRoot) && /(?:^|\/)route\.[jt]s$/u.test(path);
    const pages = path.startsWith(pagesRoot + "api/") && /\.[jt]sx?$/u.test(path);
    if (!app && !pages) continue;
    const framework = app ? appFramework : pagesFramework;
    const segments = path.slice((app ? appRoot : pagesRoot).length).split("/");
    if (app) {
      segments.pop();
      if (segments.some((segment) => segment.startsWith("_"))) continue;
    } else {
      const filename = segments.pop();
      if (!filename) continue;
      const name = filename.replace(/\.[jt]sx?$/u, "");
      if (name !== "index") segments.push(name);
    }

    if (
      segments.some(
        (segment) =>
          (app && (segment.startsWith("@") || /^\(\.{1,3}\)/u.test(segment))) ||
          (/[[\]]/u.test(segment) && !dynamicSegment.test(segment)) ||
          (segment.startsWith("[...") && segment !== segments.at(-1)) ||
          (segment.startsWith("[[...") && segment !== segments.at(-1)),
      )
    ) {
      context.observe({
        framework,
        projectRoot: root.slice(0, -1),
        status: "ambiguous",
        reason: "routing-convention",
        source: context.sourceOf(source),
      });
      continue;
    }
    const visible = app ? segments.filter((segment) => !/^\([^()]+\)$/u.test(segment)) : segments;
    const publicPath = "/" + visible.join("/");
    if (!evidence) {
      context.observe({
        framework,
        projectRoot: root.slice(0, -1),
        status: "ambiguous",
        reason: "framework-evidence",
        path: publicPath,
        source: context.sourceOf(source),
      });
      continue;
    }
    const route: RouteFile = {
      nextProject: { root: root.slice(0, -1), evidence },
      framework,
      source,
      path: publicPath,
      pathKind: visible.some((segment) => dynamicSegment.test(segment))
        ? "parameterized"
        : "literal",
    };
    const key =
      root +
      "/" +
      visible
        .map((segment) =>
          dynamicSegment.test(segment)
            ? segment.startsWith("[[")
              ? "[[...]]"
              : segment.startsWith("[...")
                ? "[...]"
                : "[]"
            : segment,
        )
        .join("/");
    const group = files.get(key);
    if (group) group.push(route);
    else files.set(key, [route]);
  }

  for (const group of files.values()) {
    for (const { framework, source, path, pathKind, nextProject } of group) {
      const app = framework === appFramework;
      const { entries, wildcard } = exportsIn(source, app ? methods : new Set(["default"]));
      function observe(
        node: ts.Node,
        status: RouteObservation["status"],
        reason: RouteObservation["reason"],
        method?: string | null,
      ) {
        context.observe({
          framework,
          projectRoot: nextProject.root,
          status,
          reason,
          path,
          method,
          source: context.sourceOf(node),
        });
      }
      if (group.length > 1) {
        observe(source, "ambiguous", "duplicate-registration");
        continue;
      }
      // A wildcard obscures which methods the route exports under the supported convention.
      if (app) {
        for (const node of wildcard) observe(node, "unresolved", "routing-convention");
        if (!entries.size && !wildcard.length) observe(source, "unresolved", "handler");
      } else if (!entries.has("default")) {
        observe(source, "unresolved", "handler", null);
      }
      for (const [name, sites] of entries) {
        const method = app ? name : null;
        if (sites.length !== 1) {
          for (const site of sites) observe(site, "ambiguous", "duplicate-registration", method);
          continue;
        }
        const [site] = sites;
        const registration = context.sourceOf(site);
        const binding = context.resolve({ source, name });
        const target = context.handlerTarget(binding);
        const symbol = "node" in target ? declarations.get(target.node) : undefined;
        if (!symbol)
          observe(site, "status" in target ? target.status : "unresolved", "handler", method);
        context.route({
          category: "PUBLIC_ENTRYPOINT",
          nextProject,
          framework,
          path,
          pathKind,
          method,
          registration,
          mounts: [],
          handlers: symbol
            ? [
                {
                  symbolId: symbol.id,
                  role: "handler",
                  binding: registration,
                  ...context.handlerExportBindings(binding, declarations),
                },
              ]
            : [],
        });
      }
    }
  }
}
