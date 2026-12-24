import ts from "typescript";

import type { CompilerResolutionHost } from "./compiler-bindings.js";

import { createBindingResolver } from "./compiler-bindings.js";
import { sourceRange, unwrapExpression } from "./compiler-symbols.js";
import { sourceLimit } from "./types.js";
import type {
  ApiRoute,
  MiddlewarePrefix,
  RouteObservation,
  RouteSource,
  SourceSymbol,
} from "./types.js";

const maxRecords = 4_000;
const maxBytes = 4 * 1_024 * 1_024;

export function visitRouteNodes(
  source: ts.SourceFile,
  step: () => void,
  visit: (node: ts.Node) => void,
) {
  const pending: ts.Node[] = [source];
  for (let node = pending.pop(); node; node = pending.pop()) {
    step();
    visit(node);
    const children: ts.Node[] = [];
    node.forEachChild((child) => {
      children.push(child);
    });
    for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]);
  }
}

export function isConst(declaration: ts.VariableDeclaration) {
  return (
    ts.isVariableDeclarationList(declaration.parent) &&
    !!(declaration.parent.flags & ts.NodeFlags.Const)
  );
}

export function isInlineHandler(node: ts.Node): node is ts.ArrowFunction | ts.FunctionExpression {
  return ts.isArrowFunction(node) || ts.isFunctionExpression(node);
}

export function createRouteContext(
  program: ts.Program,
  host: CompilerResolutionHost,
  sources: ReadonlyMap<ts.SourceFile, string>,
  testPaths: ReadonlySet<string>,
) {
  const bindings = createBindingResolver(program, host, sources, true);
  const { checker, resolve, resolveNamespaceMember, countStep } = bindings;
  const writes = new Set<ts.Symbol>();

  function markWrite(node: ts.Expression) {
    const pending = [node];
    for (let current = pending.pop(); current; current = pending.pop()) {
      countStep();
      const target = unwrapExpression(current);
      if (ts.isIdentifier(target)) {
        const symbol = checker.getSymbolAtLocation(target);
        if (symbol) writes.add(checker.getExportSymbolOfSymbol(symbol));
      } else if (ts.isObjectLiteralExpression(target)) {
        for (const property of target.properties) {
          if (ts.isShorthandPropertyAssignment(property)) {
            const symbol = checker.getShorthandAssignmentValueSymbol(property);
            if (symbol) writes.add(checker.getExportSymbolOfSymbol(symbol));
          } else if (ts.isPropertyAssignment(property)) pending.push(property.initializer);
          else if (ts.isSpreadAssignment(property)) pending.push(property.expression);
        }
      } else if (ts.isArrayLiteralExpression(target)) {
        for (const element of target.elements) pending.push(element);
      } else if (ts.isSpreadElement(target)) pending.push(target.expression);
      else if (
        ts.isBinaryExpression(target) &&
        target.operatorToken.kind === ts.SyntaxKind.EqualsToken
      ) {
        pending.push(target.left);
      }
    }
  }

  // Keep test modules in the compiler and graph, but exclude their registrations and writes.
  const publicSources = new Map([...sources].filter(([, path]) => !testPaths.has(path)));
  for (const source of publicSources.keys()) {
    if (source.isDeclarationFile) continue;
    visitRouteNodes(source, countStep, (node) => {
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      )
        markWrite(node.left);
      else if (
        (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
        (node.operator === ts.SyntaxKind.PlusPlusToken ||
          node.operator === ts.SyntaxKind.MinusMinusToken)
      )
        markWrite(node.operand);
      else if (
        (ts.isForInStatement(node) || ts.isForOfStatement(node)) &&
        !ts.isVariableDeclarationList(node.initializer)
      )
        markWrite(node.initializer);
    });
  }

  // Only identifiers and members of statically resolved module namespaces establish a binding.
  function bindingAt(node: ts.Expression): ReturnType<typeof resolve> | undefined {
    const members: string[] = [];
    let target = unwrapExpression(node);
    while (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) {
      countStep();
      if (target.questionDotToken) return;
      if (ts.isPropertyAccessExpression(target)) members.push(target.name.text);
      else {
        const name = unwrapExpression(target.argumentExpression);
        if (!ts.isStringLiteral(name)) return;
        members.push(name.text);
      }
      target = unwrapExpression(target.expression);
    }
    if (!ts.isIdentifier(target)) return;
    const symbol = checker.getSymbolAtLocation(target);
    if (!symbol) return;
    let binding = resolve({ symbol });
    for (let i = members.length - 1; i >= 0; i--) {
      if (binding.status !== "resolved") return binding;
      if (!("source" in binding)) return;
      binding = resolveNamespaceMember(binding, members[i]);
    }
    return binding;
  }

  function handlerTarget(
    initial: ReturnType<typeof bindingAt>,
  ): { node: ts.Node } | { status: RouteObservation["status"] } {
    let binding = initial;
    let identity: ts.Node | undefined;
    const seen = new Set<ts.Symbol>();
    while (binding?.status === "resolved" && "symbol" in binding && !binding.typeOnly) {
      countStep();
      const { symbol } = binding;
      if (writes.has(symbol)) return { status: "ambiguous" };
      if (seen.has(symbol)) return { status: "unresolved" };
      seen.add(symbol);
      const declarations = symbol.declarations ?? [];
      const implementations = declarations.filter(
        (node) => ts.isFunctionDeclaration(node) && !!node.body,
      );
      const declaration =
        declarations.length === 1
          ? declarations[0]
          : implementations.length === 1 &&
              declarations.every(
                (node) =>
                  ts.isFunctionDeclaration(node) && node.parent === implementations[0].parent,
              )
            ? implementations[0]
            : undefined;
      if (!declaration) return { status: declarations.length > 1 ? "ambiguous" : "unresolved" };
      identity ??= declaration;
      if (ts.isFunctionDeclaration(declaration) && declaration.body) return { node: identity };
      const value =
        ts.isVariableDeclaration(declaration) && isConst(declaration)
          ? declaration.initializer
          : ts.isExportAssignment(declaration) && !declaration.isExportEquals
            ? declaration.expression
            : undefined;
      if (!value) return { status: "unresolved" };
      if (isInlineHandler(unwrapExpression(value))) return { node: identity };
      binding = bindingAt(value);
      if (!binding) return { status: "dynamic" };
    }
    return { status: binding?.status === "ambiguous" ? "ambiguous" : "unresolved" };
  }

  function handlerExportBindings(
    binding: ReturnType<typeof bindingAt>,
    declarations: RouteDeclarations,
  ) {
    if (binding?.status !== "resolved") return;
    const ids = new Set<string>();
    for (const { declaration, typeOnly } of binding.namedExports ?? []) {
      const symbol = declarations.get(declaration);
      if (symbol && !typeOnly) ids.add(symbol.id);
    }
    return ids.size ? { exportBindingIds: [...ids].sort() } : undefined;
  }

  function sourceOf(node: ts.Node): RouteSource {
    const source = node.getSourceFile();
    const path = sources.get(source);
    if (!path) throw new Error("Route evidence must belong to the indexed revision.");
    return { path, range: sourceRange(source, node) };
  }

  const routes: ApiRoute[] = [];
  const middlewarePrefixes: MiddlewarePrefix[] = [];
  const routeObservations: RouteObservation[] = [];
  const suppressed = new Set<ApiRoute>();
  let bytes = 0;
  function record<T>(collection: T[], entry: T) {
    bytes += Buffer.byteLength(JSON.stringify(entry));
    const count = routes.length + routeObservations.length + middlewarePrefixes.length + 1;
    if (count > maxRecords) sourceLimit("route-records", count, maxRecords);
    if (bytes > maxBytes) sourceLimit("route-bytes", bytes, maxBytes);
    collection.push(entry);
  }
  return {
    ...bindings,
    sources: publicSources,
    writes,
    sourceOf,
    bindingAt,
    handlerTarget,
    handlerExportBindings,
    get routes() {
      return routes.filter((route) => !suppressed.has(route));
    },
    routeObservations,
    middlewarePrefixes,
    middleware: (prefix: MiddlewarePrefix) => {
      record(middlewarePrefixes, prefix);
    },
    suppress: (route: ApiRoute) => suppressed.add(route),
    route: (route: ApiRoute) => {
      record(routes, route);
    },
    observe: (observation: RouteObservation) => {
      record(routeObservations, observation);
    },
  };
}

export type RouteContext = ReturnType<typeof createRouteContext>;
export type RouteDeclarations = ReadonlyMap<ts.Node, SourceSymbol>;
