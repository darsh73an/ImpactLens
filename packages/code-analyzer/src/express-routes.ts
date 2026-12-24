import ts from "typescript";

import { isConst, isInlineHandler, visitRouteNodes } from "./route-context.js";
import type { RouteContext, RouteDeclarations } from "./route-context.js";
import { unwrapExpression } from "./compiler-symbols.js";
import { sourceLimit } from "./types.js";
import type { ApiRoute, RouteObservation } from "./types.js";

const framework = "express";
const methods = new Set(["get", "post", "put", "patch", "delete", "head", "options", "all"]);

type Registration = {
  call: ts.CallExpression;
  method: string;
  path: string;
  args: ts.Expression[];
};
type Mount = { call: ts.CallExpression; position: ts.Expression; path: string; child: Router };
type Middleware = { call: ts.CallExpression; position: ts.Expression; path: string };
type Router = {
  kind: "app" | "router";
  declaration: ts.VariableDeclaration & { name: ts.Identifier };
  routes: Registration[];
  mounts: Mount[];
  middleware: Middleware[];
};

function member(node: ts.Expression) {
  if (ts.isPropertyAccessExpression(node)) {
    return { receiver: node.expression, name: node.name.text, optional: !!node.questionDotToken };
  }
  if (ts.isElementAccessExpression(node)) {
    const key = unwrapExpression(node.argumentExpression);
    return {
      receiver: node.expression,
      name: ts.isStringLiteralLike(key) ? key.text : undefined,
      optional: !!node.questionDotToken,
    };
  }
}

function hasTopLevelStatement(node: ts.Node) {
  let current = node;
  while (ts.isParenthesizedExpression(current.parent)) current = current.parent;
  return ts.isExpressionStatement(current.parent) && ts.isSourceFile(current.parent.parent);
}

function topLevelBinding(node: ts.VariableDeclaration) {
  const statement = node.parent.parent;
  return ts.isVariableStatement(statement) && ts.isSourceFile(statement.parent);
}

function pathTemplate(node: ts.Expression) {
  const value = unwrapExpression(node);
  if (!ts.isStringLiteralLike(value)) return;
  if (value.text.length > 4_096) sourceLimit("route-path-length", value.text.length, 4_096);
  // Support plain segments and simple named parameters across Express versions.
  if (
    /^\/(?:[a-zA-Z0-9_.~%-]+|:[a-zA-Z_][a-zA-Z_0-9]*)(?:\/(?:[a-zA-Z0-9_.~%-]+|:[a-zA-Z_][a-zA-Z_0-9]*))*\/?$/u.test(
      value.text,
    ) ||
    value.text === "/"
  ) {
    return value.text;
  }
}

function joinPath(prefix: string, path: string) {
  const joined = prefix.replace(/\/$/u, "") + (path === "/" && prefix !== "/" ? "" : path);
  if (joined.length > 4_096) sourceLimit("route-path-length", joined.length, 4_096);
  return joined || "/";
}

// Middleware at a path prefix can also match only a subset of a parameterized endpoint.
function covers(prefix: string, endpoint: string) {
  const parts = prefix.split("/").filter(Boolean);
  const route = endpoint.split("/").filter(Boolean);
  if (parts.length > route.length) return "none";
  let partial = false;
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].startsWith(":") || parts[i].toLowerCase() === route[i].toLowerCase()) continue;
    if (!route[i].startsWith(":")) return "none";
    partial = true;
  }
  return partial ? "partial" : "all";
}

export function collectExpressRoutes(context: RouteContext) {
  const { checker, countStep, resolve, bindingAt, sources, sourceOf } = context;
  const routers = new Map<ts.VariableDeclaration, Router>();
  const mounted = new Set<Router>();
  const callbacks = new Map<ts.Node, string | undefined>();

  function observe(
    node: ts.Node,
    status: RouteObservation["status"],
    reason: RouteObservation["reason"],
    details: Pick<RouteObservation, "path" | "method"> = {},
  ) {
    context.observe({ framework, status, reason, source: sourceOf(node), ...details });
  }

  function isExpressPackage(specifier: ts.Expression | undefined) {
    return (
      !!specifier &&
      ts.isStringLiteral(specifier) &&
      specifier.text === "express" &&
      resolve({ specifier }).status === "external"
    );
  }

  function factory(node: ts.Expression): Router["kind"] | undefined {
    const access = member(node);
    const object = access ? unwrapExpression(access.receiver) : node;
    if (!ts.isIdentifier(object) || (access && (access.optional || access.name !== "Router")))
      return;
    const symbol = checker.getSymbolAtLocation(object);
    if (symbol && context.writes.has(checker.getExportSymbolOfSymbol(symbol))) return;
    const entries = symbol?.declarations;
    if (entries?.length !== 1) return;
    const entry = entries[0];
    if (
      ts.isImportClause(entry) &&
      entry.phaseModifier === undefined &&
      isExpressPackage(entry.parent.moduleSpecifier)
    ) {
      return access ? "router" : "app";
    }
    if (
      ts.isNamespaceImport(entry) &&
      entry.parent.phaseModifier === undefined &&
      access &&
      isExpressPackage(entry.parent.parent.moduleSpecifier)
    )
      return "router";
    if (
      ts.isImportSpecifier(entry) &&
      !entry.isTypeOnly &&
      entry.parent.parent.phaseModifier === undefined &&
      isExpressPackage(entry.parent.parent.parent.moduleSpecifier)
    ) {
      const name = (entry.propertyName ?? entry.name).text;
      if (name === "Router" && !access) return "router";
      if (name === "default") return access ? "router" : "app";
    }
    if (!ts.isVariableDeclaration(entry) || !isConst(entry) || !entry.initializer) return;
    const value = unwrapExpression(entry.initializer);
    if (
      !ts.isCallExpression(value) ||
      value.questionDotToken ||
      value.arguments.length !== 1 ||
      !ts.isIdentifier(value.expression) ||
      value.expression.text !== "require" ||
      checker.getSymbolAtLocation(value.expression)?.declarations?.length ||
      !isExpressPackage(value.arguments[0])
    )
      return;
    return access ? "router" : "app";
  }

  function routerAt(expression: ts.Expression) {
    const binding = bindingAt(expression);
    if (binding?.status !== "resolved" || binding.typeOnly || !("symbol" in binding)) return;
    const entries = binding.symbol.declarations;
    if (entries?.length !== 1) return;
    const node = entries[0];
    if (
      !ts.isVariableDeclaration(node) ||
      !ts.isIdentifier(node.name) ||
      !node.initializer ||
      !sources.has(node.getSourceFile()) ||
      node.getSourceFile().isDeclarationFile
    )
      return;
    const cached = routers.get(node);
    const value = unwrapExpression(node.initializer);
    const kind =
      ts.isCallExpression(value) &&
      !value.questionDotToken &&
      factory(unwrapExpression(value.expression));
    if (!kind) return;
    const router: Router = cached ?? {
      kind,
      declaration: node as Router["declaration"],
      routes: [],
      mounts: [],
      middleware: [],
    };
    routers.set(node, router);
    return {
      router,
      stable: isConst(node) && topLevelBinding(node) && !context.writes.has(binding.symbol),
    };
  }

  function trackCallback(argument: ts.Expression) {
    const expression = unwrapExpression(argument);
    if (!isInlineHandler(expression)) return;
    const call = argument.parent;
    const path =
      ts.isCallExpression(call) && call.arguments.length && pathTemplate(call.arguments[0]);
    const callee = ts.isCallExpression(call) && call.expression;
    const anchor =
      path && callee && ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)
        ? JSON.stringify([callee.expression.text, callee.name.text, path])
        : undefined;
    callbacks.set(expression, anchor);
  }

  function use(owner: Router, call: ts.CallExpression) {
    const first = call.arguments.at(0);
    if (!first) return;
    const rest = call.arguments.slice(1);
    const path = pathTemplate(first);
    let args = rest;
    if (!path) {
      if (
        routerAt(first) ||
        isInlineHandler(unwrapExpression(first)) ||
        "node" in context.handlerTarget(bindingAt(first)) ||
        (rest.length === 0 && ts.isIdentifier(unwrapExpression(first)))
      ) {
        args = [first, ...rest];
      } else {
        observe(first, "dynamic", "route-path");
        return;
      }
    }
    if (!args.length) observe(call, "unresolved", "handler", { path });
    for (const position of args) {
      countStep();
      const child = routerAt(position);
      if (child?.stable) {
        owner.mounts.push({ call, position, path: path ?? "/", child: child.router });
        mounted.add(child.router);
      } else if (child) {
        observe(position, "ambiguous", "mount-target", { path });
      } else {
        trackCallback(position);
        owner.middleware.push({ call, position, path: path ?? "/" });
      }
    }
  }

  for (const source of sources.keys()) {
    if (source.isDeclarationFile) continue;
    visitRouteNodes(source, countStep, (node) => {
      if (!ts.isCallExpression(node)) return;
      const access = member(unwrapExpression(node.expression));
      if (
        !access ||
        (access.name &&
          access.name !== "use" &&
          access.name !== "route" &&
          !methods.has(access.name))
      )
        return;
      const owner = routerAt(access.receiver);
      if (!owner) return;
      const { name } = access;
      if (name === "get" && owner.router.kind === "app" && node.arguments.length === 1) return;
      if (!name) {
        observe(node, "dynamic", "route-method");
        return;
      }
      const method = name === "all" ? "*" : name.toUpperCase();
      const argument = node.arguments.at(0);
      const path = argument && pathTemplate(argument);
      if (name === "route") {
        observe(node, "ambiguous", "registration-context", { path });
        return;
      }
      if (
        !owner.stable ||
        !hasTopLevelStatement(node) ||
        node.questionDotToken ||
        access.optional
      ) {
        observe(node, "ambiguous", "registration-context", {
          method: name === "use" ? undefined : method,
          path,
        });
        return;
      }
      if (name === "use") {
        use(owner.router, node);
      } else if (!path) {
        observe(argument ?? node, "dynamic", "route-path", { method });
      } else {
        const args = node.arguments.slice(1);
        for (const argument of args) trackCallback(argument);
        owner.router.routes.push({ call: node, method, path, args });
      }
    });
  }

  function collect(declarations: RouteDeclarations) {
    const checkedMiddleware = new Set<Middleware>();
    const middlewarePaths = new Map<Middleware, string>();
    function handler(
      argument: ts.Expression,
      endpoint?: Pick<RouteObservation, "path" | "method">,
      reason: RouteObservation["reason"] = "handler",
    ) {
      countStep();
      const expression = unwrapExpression(argument);
      const binding = bindingAt(expression);
      const target = isInlineHandler(expression)
        ? { node: expression }
        : ts.isCallExpression(expression) || ts.isConditionalExpression(expression)
          ? { status: "dynamic" as const }
          : context.handlerTarget(binding);
      const symbol = "node" in target ? declarations.get(target.node) : undefined;
      if (!symbol) {
        observe(argument, "status" in target ? target.status : "unresolved", reason, endpoint);
        return;
      }
      return {
        symbolId: symbol.id,
        binding: sourceOf(argument),
        ...context.handlerExportBindings(binding, declarations),
      };
    }

    const reached = new Set<Router>();
    const groups = new Map<string, ApiRoute | null>();
    type Frame = {
      router: Router;
      prefix: string;
      chain: readonly { frame: Frame; mount: Mount }[];
    };
    for (const root of routers.values()) {
      if (root.kind !== "app" || mounted.has(root)) continue;
      const application = {
        path: sourceOf(root.declaration).path,
        name: root.declaration.name.text,
      };
      const pending: Frame[] = [{ router: root, prefix: "/", chain: [] }];
      for (let frame = pending.pop(); frame; frame = pending.pop()) {
        countStep();
        const { router, prefix, chain } = frame;
        reached.add(router);
        // A reachable .use can respond even when no explicit endpoint consumes it.
        // Record each call once per mount, including middleware after the last route.
        let previousCall: ts.CallExpression | undefined;
        for (const middleware of router.middleware) {
          const path = joinPath(prefix, middleware.path);
          middlewarePaths.set(middleware, path);
          if (middleware.call === previousCall) continue;
          previousCall = middleware.call;
          context.middleware({
            path,
            registration: sourceOf(middleware.call),
          });
        }
        for (const route of router.routes) {
          countStep();
          const path = joinPath(prefix, route.path);
          const details = { method: route.method, path };
          const registration = sourceOf(route.call);
          const key = JSON.stringify([
            application,
            path
              .toLowerCase()
              .replace(/:[a-z_][a-z_0-9]*/gu, ":")
              .replace(/\/$/u, ""),
            route.method,
          ]);
          const previous = groups.get(key);
          if (previous !== undefined) {
            if (previous) {
              context.suppress(previous);
              context.observe({
                framework,
                status: "ambiguous",
                reason: "duplicate-registration",
                source: previous.registration,
                method: previous.method,
                path: previous.path,
              });
            }
            observe(route.call, "ambiguous", "duplicate-registration", details);
            groups.set(key, null);
            continue;
          }
          const handlers: ApiRoute["handlers"][number][] = [];
          for (const stage of [...chain, { frame, mount: undefined }]) {
            const stop = stage.mount?.position ?? route.call;
            for (const middleware of stage.frame.router.middleware) {
              countStep();
              const coverage = covers(joinPath(stage.frame.prefix, middleware.path), path);
              if (coverage === "none") continue;
              if (middleware.position.getSourceFile() !== stop.getSourceFile()) {
                observe(middleware.position, "ambiguous", "middleware-order", details);
              } else if (middleware.position.pos < stop.pos) {
                if (coverage === "partial")
                  observe(middleware.position, "ambiguous", "middleware-path", details);
                else {
                  checkedMiddleware.add(middleware);
                  const item = handler(middleware.position, details, "mount-target");
                  if (item)
                    handlers.push({
                      ...item,
                      role: "middleware",
                      registration: sourceOf(middleware.call),
                    });
                }
              }
            }
          }
          for (const arg of route.args) {
            const item = handler(arg, details);
            if (item) handlers.push({ ...item, role: "handler" });
          }
          if (!route.args.length) observe(route.call, "unresolved", "handler", details);
          const entry: ApiRoute = {
            category: "PUBLIC_ENTRYPOINT",
            framework,
            ...details,
            application,
            registration,
            pathKind: path.split("/").some((segment) => segment.startsWith(":"))
              ? "parameterized"
              : "literal",
            mounts: chain.map(({ mount }) => sourceOf(mount.call)),
            handlers,
          };
          context.route(entry);
          groups.set(key, entry);
        }
        for (let i = router.mounts.length - 1; i >= 0; i--) {
          countStep();
          const mount = router.mounts[i];
          if (router === mount.child || chain.some(({ frame }) => frame.router === mount.child)) {
            observe(mount.call, "ambiguous", "mount-cycle");
            continue;
          }
          if (chain.length >= 32) sourceLimit("route-mount-depth", chain.length + 1, 32);
          pending.push({
            router: mount.child,
            prefix: joinPath(prefix, mount.path),
            chain: [...chain, { frame, mount }],
          });
        }
      }
    }

    for (const router of routers.values()) {
      if (!reached.has(router)) {
        for (const route of router.routes) {
          observe(route.call, "unresolved", "unmounted-router", { method: route.method });
        }
        for (const mount of router.mounts) {
          observe(mount.call, "unresolved", "unmounted-router");
        }
      }
      // Also retain .use evidence when no supported endpoint consumes the middleware.
      for (const middleware of router.middleware) {
        if (checkedMiddleware.has(middleware)) continue;
        const path = middlewarePaths.get(middleware);
        handler(middleware.position, { path }, path ? "mount-target" : "unmounted-router");
      }
    }
  }
  return { callbacks, collect };
}
