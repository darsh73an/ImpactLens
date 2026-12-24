import ts from "typescript";

import type { CompilerResolutionHost } from "./compiler-bindings.js";

import {
  ambiguous,
  createBindingResolver,
  dynamic,
  isCommonJsRequire,
  missingSymbol,
  unindexed,
  unsupported,
} from "./compiler-bindings.js";
import { sourceRange, unwrapExpression } from "./compiler-symbols.js";
import { parserLimits } from "./repository-files.js";
import { sourceLimit } from "./types.js";
import type {
  DependencyEvidence,
  DependencyIndex,
  DependencyKind,
  DependencyUncertainty,
  SourceSymbol,
  StaticDependency,
} from "./types.js";

const typeOnlyBinding = { status: "unresolved", reason: "type-only-binding" } as const;
const incompatibleCall = { status: "unresolved", reason: "incompatible-call-target" } as const;

type Resolver = ReturnType<typeof createBindingResolver>;
type Lookup = Parameters<Resolver["resolve"]>[0];
type BindingResult = ReturnType<Resolver["resolve"]>;

function isTypeOnlyBinding(binding: BindingResult): boolean {
  return (
    binding.status === "resolved" &&
    (binding.typeOnly || ("symbol" in binding && !(binding.symbol.flags & ts.SymbolFlags.Value)))
  );
}

function memberAccess(node: ts.Node) {
  if (ts.isPropertyAccessExpression(node))
    return { receiver: node.expression, name: node.name.text };
  if (ts.isQualifiedName(node)) return { receiver: node.left, name: node.right.text };
  if (ts.isElementAccessExpression(node)) {
    const argument = unwrapExpression(node.argumentExpression);
    const name =
      ts.isStringLiteralLike(argument) || ts.isNumericLiteral(argument) ? argument.text : undefined;
    return { receiver: node.expression, name };
  }
}

function isReferenceName(node: ts.Identifier | ts.PrivateIdentifier) {
  const parent = node.parent;
  if (ts.isShorthandPropertyAssignment(parent) || ts.isComputedPropertyName(parent)) return true;
  return !(
    ("name" in parent && parent.name === node) ||
    ("tagName" in parent && parent.tagName === node) ||
    (ts.isQualifiedName(parent) && parent.right === node) ||
    (ts.isBindingElement(parent) && parent.propertyName === node) ||
    ts.isJsxNamespacedName(parent) ||
    ts.isMetaProperty(parent) ||
    ((ts.isLabeledStatement(parent) || ts.isBreakOrContinueStatement(parent)) &&
      parent.label === node) ||
    (ts.isTypePredicateNode(parent) && parent.parameterName === node)
  );
}

function isTypeOnlyHeritage(clause: ts.HeritageClause) {
  return (
    clause.token === ts.SyntaxKind.ImplementsKeyword || ts.isInterfaceDeclaration(clause.parent)
  );
}

function callUncertainty(node: ts.Node, construct: boolean): DependencyUncertainty | undefined {
  if (ts.isClassLike(node)) {
    if (hasDeclareModifier(node)) return dynamic;
    return construct ? undefined : incompatibleCall;
  }
  if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) {
    if (!node.body) return dynamic;
    const async = ts
      .getModifiers(node)
      ?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword);
    return construct && (async || node.asteriskToken) ? incompatibleCall : undefined;
  }
  if (ts.isArrowFunction(node)) return construct ? incompatibleCall : undefined;
  if (ts.isMethodDeclaration(node)) {
    if (!node.body) return dynamic;
    return construct ? incompatibleCall : undefined;
  }
  if (ts.isVariableDeclaration(node)) {
    if (
      ts.isVariableDeclarationList(node.parent) &&
      !!(node.parent.flags & ts.NodeFlags.Const) &&
      node.initializer
    ) {
      return callUncertainty(unwrapExpression(node.initializer), construct);
    }
  }
  if (ts.isExportAssignment(node)) {
    return callUncertainty(unwrapExpression(node.expression), construct);
  }
  if (ts.isPropertyDeclaration(node)) {
    if (
      node.initializer &&
      ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.ReadonlyKeyword)
    ) {
      return callUncertainty(unwrapExpression(node.initializer), construct);
    }
  }
  return dynamic;
}

function hasDeclareModifier(node: ts.ClassLikeDeclaration) {
  return (
    node.getSourceFile().isDeclarationFile ||
    !!ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword)
  );
}

function constructedClass(node: ts.Node) {
  if (ts.isClassLike(node)) return node;
  const expression = ts.isExportAssignment(node)
    ? node.expression
    : ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)
      ? node.initializer
      : undefined;
  if (!expression) return;
  const value = unwrapExpression(expression);
  if (ts.isClassExpression(value)) return value;
}

export function resolveTypeScriptDependencies(
  program: ts.Program,
  host: CompilerResolutionHost,
  declarations: ReadonlyMap<ts.Node, SourceSymbol>,
  sources: ReadonlyMap<ts.SourceFile, string>,
  legacyConstruction = false,
): DependencyIndex {
  const { checker, resolve, resolveNamespaceMember, countStep } = createBindingResolver(
    program,
    host,
    sources,
    true,
  );
  const dependencies: StaticDependency[] = [];
  const uncertainSizes: number[] = [];
  const expressions = new WeakMap<ts.Node, BindingResult>();
  // Keep receiver edges in the graph, but compare only the selected member.
  const namespaceReceivers = new WeakSet<ts.Node>();
  const initializers = new WeakMap<ts.ClassLikeDeclaration, SourceSymbol[]>();

  function constructionTargets(node: ts.ClassLikeDeclaration) {
    const cached = initializers.get(node);
    if (cached) return cached;
    const targets: SourceSymbol[] = [];
    for (const member of node.members) {
      countStep();
      const symbol = declarations.get(member);
      if (symbol?.declarationSpace !== "runtime") continue;
      if (
        (ts.isConstructorDeclaration(member) && member.body) ||
        (ts.isPropertyDeclaration(member) &&
          member.initializer &&
          !ts.getModifiers(member)?.some(({ kind }) => kind === ts.SyntaxKind.StaticKeyword))
      ) {
        targets.push(symbol);
      }
    }
    initializers.set(node, targets);
    return targets;
  }
  let confirmed = 0;
  let confirmedBytes = 0;
  let uncertainBytes = 0;
  let omitted = 0;

  function symbolAt(node: ts.Node) {
    return ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
  }

  function bindingAt(node: ts.Node): BindingResult {
    const pending: { node: ts.Node; receiver: ts.Node; name: string | undefined }[] = [];
    let current = node;
    let result = expressions.get(current);
    // Walk receivers first so namespace and nested re-export lookups use the original
    // module, including any conflicting star exports hidden by the checker.
    while (!result) {
      countStep();
      const member = memberAccess(current);
      if (!member) {
        const symbol = symbolAt(current);
        result = symbol ? resolve({ symbol }) : missingSymbol;
        expressions.set(current, result);
        break;
      }
      pending.push({ node: current, ...member });
      current = unwrapExpression(member.receiver);
      result = expressions.get(current);
    }
    for (let i = pending.length - 1; i >= 0; i -= 1) {
      const { node: access, receiver, name } = pending[i];
      if (name === undefined) {
        if (result.status === "resolved" && "source" in result)
          namespaceReceivers.add(unwrapExpression(receiver));
        result = dynamic;
      } else if (result.status === "resolved" && "source" in result) {
        namespaceReceivers.add(unwrapExpression(receiver));
        result = resolveNamespaceMember(result, name);
      } else if (result.status === "resolved" || result === missingSymbol) {
        const receiverType = checker.getTypeAtLocation(receiver);
        const symbol =
          symbolAt(access) ??
          (ts.isElementAccessExpression(access)
            ? checker.getPropertyOfType(receiverType, name)
            : undefined);
        result = symbol
          ? resolve({ symbol }, result.status === "resolved" && result.typeOnly)
          : receiverType.flags &
              (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter)
            ? dynamic
            : missingSymbol;
      }
      expressions.set(access, result);
    }
    return result;
  }

  function addFile(source: ts.SourceFile, path: string) {
    const covered = new Set<ts.Node>();

    // An observation's location and role are evidence. Coalesce only identical records.
    const seen = new Set<string>();
    function append(dependency: StaticDependency) {
      const key = JSON.stringify(dependency);
      if (seen.has(key)) return;
      const bytes = Buffer.byteLength(key);
      if (dependency.status === "resolved") {
        if (++confirmed > parserLimits.maxDependencies)
          sourceLimit("dependency-records", confirmed, parserLimits.maxDependencies);
        confirmedBytes += bytes;
        if (confirmedBytes > parserLimits.maxDependencyBytes)
          sourceLimit("dependency-bytes", confirmedBytes, parserLimits.maxDependencyBytes);
      } else {
        if (
          uncertainSizes.length >= parserLimits.maxUncertainDependencies ||
          uncertainBytes + bytes > parserLimits.maxUncertainDependencyBytes
        ) {
          omitted++;
          return;
        }
        uncertainSizes.push(bytes);
        uncertainBytes += bytes;
      }
      seen.add(key);
      dependencies.push(dependency);
    }

    function record(
      node: ts.Node,
      owner: SourceSymbol | undefined,
      kind: DependencyKind,
      evidence: DependencyEvidence["kind"],
      typeOnly: boolean,
      binding: BindingResult,
    ) {
      let construction: ts.ClassLikeDeclaration | undefined;
      let endpoint:
        | Pick<Extract<StaticDependency, { status: "resolved" }>, "status" | "target">
        | DependencyUncertainty;
      const calling = kind === "CALLS" || (kind === "EXTENDS" && !typeOnly);
      if (kind === "IMPORTS" || evidence === "export") {
        typeOnly ||= isTypeOnlyBinding(binding);
      }
      if (binding.status !== "resolved") endpoint = binding;
      else if (!typeOnly && isTypeOnlyBinding(binding)) endpoint = typeOnlyBinding;
      else if ("source" in binding) {
        const path = sources.get(binding.source);
        endpoint = calling ? dynamic : path ? { status: "resolved", target: { path } } : unindexed;
      } else {
        const candidates = [...new Set(binding.symbol.declarations ?? [])];
        // All overloads share a fixed runtime declaration when there is one body.
        const implementations = candidates.filter(
          (node) => ts.isFunctionLike(node) && "body" in node && node.body,
        );
        const targetNode =
          candidates.length === 1
            ? candidates[0]
            : implementations.length === 1 &&
                candidates.every(
                  (node) =>
                    node.kind === implementations[0].kind &&
                    node.parent === implementations[0].parent,
                )
              ? implementations[0]
              : undefined;
        const target = targetNode && declarations.get(targetNode);
        if (!legacyConstruction && evidence === "construct" && targetNode)
          construction = constructedClass(targetNode);
        if (candidates.length > 1 && !targetNode) endpoint = ambiguous;
        else if (
          kind === "EXTENDS" &&
          !typeOnly &&
          targetNode &&
          !(ts.isClassLike(targetNode) || target?.kind === "class")
        )
          endpoint = dynamic;
        else {
          const uncertainty =
            calling && targetNode
              ? callUncertainty(targetNode, evidence === "construct" || kind === "EXTENDS")
              : undefined;
          endpoint =
            uncertainty ??
            (target
              ? { status: "resolved", target: { path: target.path, symbolId: target.id } }
              : unindexed);
        }
      }
      const dependency: StaticDependency = {
        kind,
        usage: typeOnly ? "type-only" : "runtime",
        source: owner ? { path, symbolId: owner.id } : { path },
        evidence: { kind: evidence, range: sourceRange(source, node) },
        ...endpoint,
      };
      if (
        owner &&
        endpoint.status === "resolved" &&
        binding.status === "resolved" &&
        binding.sites &&
        !namespaceReceivers.has(node)
      ) {
        dependency.bindingSites = binding.sites.map((site) => {
          countStep();
          const file = site.getSourceFile();
          const path = sources.get(file);
          if (!path) throw new Error("Binding site is outside the indexed sources.");
          const line = file.getLineAndCharacterOfPosition(site.getStart(file)).line + 1;
          return { path, line };
        });
      }
      append(dependency);
      // Keep the callee span for binding comparisons. The full new expression
      // witnesses execution of the instance members at this site only.
      if (construction && endpoint.status === "resolved" && ts.isNewExpression(node.parent)) {
        const range = sourceRange(source, node.parent);
        for (const member of constructionTargets(construction)) {
          append({
            kind: "CALLS",
            usage: "runtime",
            source: dependency.source,
            evidence: { kind: "construct", range },
            status: "resolved",
            target: { path: member.path, symbolId: member.id },
          });
        }
      }
      if (binding.status !== "resolved" || (!typeOnly && isTypeOnlyBinding(binding)))
        return dependency;
      for (const alias of binding.namedExports ?? []) {
        const target = declarations.get(alias.declaration);
        if (!target || target === owner) continue;
        // A type-only branch of a star export supplies no runtime dependency.
        if (!typeOnly && alias.typeOnly) continue;
        append({
          kind: kind === "IMPORTS" ? "IMPORTS" : "REFERENCES",
          usage: dependency.usage,
          source: dependency.source,
          evidence: { ...dependency.evidence, kind: "export-binding" },
          status: "resolved",
          target: { path: target.path, symbolId: target.id },
        });
      }
      return dependency;
    }

    function moduleEdge(
      node: ts.Node,
      owner: SourceSymbol | undefined,
      evidence: DependencyEvidence["kind"],
      typeOnly: boolean,
      lookup: Lookup | undefined,
    ) {
      return record(
        node,
        owner,
        "IMPORTS",
        evidence,
        typeOnly,
        lookup ? resolve(lookup) : unsupported,
      );
    }

    function use(
      node: ts.Node,
      owner: SourceSymbol | undefined,
      kind: DependencyKind,
      evidence: DependencyEvidence["kind"],
      typeOnly: boolean,
    ) {
      const expression = unwrapExpression(node);
      covered.add(expression);
      const binding =
        ts.isIdentifier(expression) ||
        ts.isPrivateIdentifier(expression) ||
        memberAccess(expression)
          ? bindingAt(expression)
          : dynamic;
      record(node, owner, kind, evidence, typeOnly, binding);
    }

    function visit(node: ts.Node, owner: SourceSymbol | undefined, typeOnly: boolean): boolean {
      if (ts.isImportDeclaration(node)) {
        const { importClause, moduleSpecifier } = node;
        const isTypeOnly = importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword;
        if (!ts.isStringLiteralLike(moduleSpecifier)) {
          moduleEdge(moduleSpecifier, owner, "import", isTypeOnly, undefined);
          return false;
        }
        const { name, namedBindings } = importClause ?? {};
        if (name)
          moduleEdge(name, owner, "import", isTypeOnly, {
            specifier: moduleSpecifier,
            name: "default",
          });
        if (namedBindings && ts.isNamedImports(namedBindings)) {
          for (const binding of namedBindings.elements) {
            moduleEdge(binding, owner, "import", isTypeOnly || binding.isTypeOnly, {
              specifier: moduleSpecifier,
              name: (binding.propertyName ?? binding.name).text,
            });
          }
        } else if (namedBindings) {
          moduleEdge(namedBindings, owner, "import", isTypeOnly, { specifier: moduleSpecifier });
        }
        if (
          !name &&
          (!namedBindings || (ts.isNamedImports(namedBindings) && !namedBindings.elements.length))
        ) {
          moduleEdge(moduleSpecifier, owner, "import", isTypeOnly, { specifier: moduleSpecifier });
        }
        return false;
      }

      if (ts.isExportDeclaration(node)) {
        const { exportClause, moduleSpecifier, isTypeOnly } = node;
        if (exportClause && ts.isNamedExports(exportClause) && exportClause.elements.length) {
          for (const binding of exportClause.elements) {
            const specifierTypeOnly = isTypeOnly || binding.isTypeOnly;
            const bindingOwner = declarations.get(binding) ?? owner;
            let primary;
            if (moduleSpecifier) {
              primary = moduleEdge(
                binding,
                bindingOwner,
                "re-export",
                specifierTypeOnly,
                ts.isStringLiteralLike(moduleSpecifier)
                  ? {
                      specifier: moduleSpecifier,
                      name: (binding.propertyName ?? binding.name).text,
                    }
                  : undefined,
              );
            } else {
              const symbol = checker.getExportSpecifierLocalTargetSymbol(binding);
              const result = symbol ? resolve({ symbol }) : missingSymbol;
              primary = record(
                binding,
                bindingOwner,
                "REFERENCES",
                "export",
                specifierTypeOnly,
                result,
              );
            }
            if (bindingOwner !== owner) {
              // Preserve the original module-level relationship for consumers that
              // import the barrel as a module, including side-effect-only imports.
              append({
                ...primary,
                source: owner ? { path, symbolId: owner.id } : { path },
              });
            }
          }
        } else if (moduleSpecifier) {
          moduleEdge(
            exportClause ?? moduleSpecifier,
            owner,
            "re-export",
            isTypeOnly,
            ts.isStringLiteralLike(moduleSpecifier) ? { specifier: moduleSpecifier } : undefined,
          );
        }
        return false;
      }

      if (
        ts.isImportEqualsDeclaration(node) ||
        (ts.isExportAssignment(node) && node.isExportEquals)
      ) {
        moduleEdge(
          node,
          owner,
          "commonjs",
          ts.isImportEqualsDeclaration(node) && node.isTypeOnly,
          undefined,
        );
        return false;
      }

      if (ts.isExportAssignment(node) && ts.isIdentifier(unwrapExpression(node.expression))) {
        use(node.expression, owner, "REFERENCES", "export", false);
      } else if (ts.isImportTypeNode(node)) {
        const argument = ts.isLiteralTypeNode(node.argument) && node.argument.literal;
        if (argument && ts.isStringLiteralLike(argument)) {
          const qualifier = node.qualifier;
          if (qualifier) {
            const segments: string[] = [];
            let name = qualifier;
            while (ts.isQualifiedName(name)) {
              segments.push(name.right.text);
              name = name.left;
            }
            let result = resolve({ specifier: argument, name: name.text }, true);
            for (const member of segments.reverse()) {
              if (result.status !== "resolved") break;
              if ("source" in result) result = resolveNamespaceMember(result, member);
              else {
                const symbol = checker
                  .getExportsOfModule(result.symbol)
                  .find((symbol) => symbol.name === member);
                result = symbol ? resolve({ symbol }, true) : missingSymbol;
              }
            }
            record(qualifier, owner, "IMPORTS", "import-type", true, result);
            covered.add(qualifier);
            covered.add(name);
            for (let part = qualifier; ts.isQualifiedName(part); part = part.left)
              covered.add(part);
          } else moduleEdge(argument, owner, "import-type", true, { specifier: argument });
        } else moduleEdge(node.argument, owner, "import-type", true, undefined);
      } else if (
        ts.isCallExpression(node) ||
        ts.isNewExpression(node) ||
        ts.isTaggedTemplateExpression(node)
      ) {
        const callee = ts.isTaggedTemplateExpression(node) ? node.tag : node.expression;
        const expression = unwrapExpression(callee);
        if (expression.kind === ts.SyntaxKind.ImportKeyword) {
          record(node, owner, "IMPORTS", "dynamic-import", false, dynamic);
        } else if (ts.isCallExpression(node) && isCommonJsRequire(expression, checker)) {
          covered.add(expression);
          const argument = node.arguments.at(0);
          if (argument && ts.isStringLiteralLike(argument) && node.arguments.length === 1)
            moduleEdge(node, owner, "commonjs", false, { specifier: argument, commonjs: true });
          else record(node, owner, "IMPORTS", "commonjs", false, dynamic);
        } else use(callee, owner, "CALLS", ts.isNewExpression(node) ? "construct" : "call", false);
      } else if (ts.isJsxOpeningLikeElement(node)) {
        const { tagName } = node;
        if (
          ts.isPropertyAccessExpression(tagName) ||
          (ts.isIdentifier(tagName) && !/^[a-z]|-/u.test(tagName.text))
        ) {
          use(tagName, owner, "REFERENCES", "jsx", false);
        }
      } else if (ts.isJsxClosingElement(node)) {
        return false;
      } else if (ts.isExpressionWithTypeArguments(node) && ts.isHeritageClause(node.parent)) {
        const kind =
          node.parent.token === ts.SyntaxKind.ImplementsKeyword ? "IMPLEMENTS" : "EXTENDS";
        use(node.expression, owner, kind, "heritage", isTypeOnlyHeritage(node.parent));
      } else if (
        !covered.has(node) &&
        (memberAccess(node) ||
          ((ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) && isReferenceName(node)))
      ) {
        const symbol = symbolAt(node);
        if (
          !symbol?.declarations?.every(
            (decl) => ts.isParameter(decl) || ts.isTypeParameterDeclaration(decl),
          )
        ) {
          use(node, owner, "REFERENCES", "reference", typeOnly);
        }
      }
      return true;
    }

    const pending: {
      node: ts.Node;
      owner?: SourceSymbol;
      callable?: SourceSymbol;
      executable?: boolean;
      typeOnly: boolean;
    }[] = [{ node: source, typeOnly: false }];
    while (pending.length) {
      const entry = pending.pop();
      if (!entry) break;
      const { node, owner: enclosing, typeOnly: inherited } = entry;
      const declared = declarations.get(node);
      let owner = declared ?? enclosing;
      let { callable, executable } = entry;
      if (ts.isFunctionLike(node)) {
        let container: ts.Node = node;
        while (
          ts.isParenthesizedExpression(container.parent) ||
          ts.isAsExpression(container.parent) ||
          ts.isTypeAssertionExpression(container.parent) ||
          ts.isSatisfiesExpression(container.parent) ||
          ts.isNonNullExpression(container.parent)
        ) {
          countStep();
          container = container.parent;
        }
        const parent = container.parent;
        const immediate =
          ts.isCallExpression(parent) &&
          parent.expression === container &&
          (ts.isArrowFunction(node) || (ts.isFunctionExpression(node) && !node.asteriskToken));
        if (!immediate) {
          const bound =
            (ts.isVariableDeclaration(parent) && parent.initializer === container) ||
            (ts.isExportAssignment(parent) && parent.expression === container)
              ? declarations.get(parent)
              : undefined;
          owner = declared ?? bound;
          callable = bound ?? declared;
          executable = !!bound && !!declared && bound !== declared;
        }
      }
      const typeOnly =
        inherited ||
        (ts.isTypeNode(node) &&
          !(
            ts.isExpressionWithTypeArguments(node) &&
            ts.isHeritageClause(node.parent) &&
            !isTypeOnlyHeritage(node.parent)
          ));
      const start = dependencies.length;
      const descend = visit(node, owner, typeOnly);
      // Retain the lexical dependency and also attribute eager runtime evaluation to
      // its callable. Creating a nested function above starts a separate execution context.
      if (callable && executable && owner !== callable) {
        const end = dependencies.length;
        for (let i = start; i < end; i++) {
          const dependency = dependencies[i];
          if (dependency.usage === "runtime")
            append({ ...dependency, source: { path, symbolId: callable.id } });
        }
      }
      if (!descend) continue;
      const children: ts.Node[] = [];
      node.forEachChild((child) => {
        children.push(child);
      });
      for (let i = children.length - 1; i >= 0; i -= 1) {
        const child = children[i];
        const evaluatesVariable =
          ts.isVariableDeclaration(node) &&
          (child === node.initializer || (child === node.name && !ts.isIdentifier(child)));
        const deferredField =
          ts.isPropertyDeclaration(node) &&
          child === node.initializer &&
          !ts.getModifiers(node)?.some(({ kind }) => kind === ts.SyntaxKind.StaticKeyword);
        const evaluatesOutsideCallable =
          ts.isFunctionLike(node) && (ts.isComputedPropertyName(child) || ts.isDecorator(child));
        pending.push({
          node: child,
          owner,
          callable: evaluatesOutsideCallable
            ? entry.callable
            : deferredField
              ? undefined
              : callable,
          executable: evaluatesOutsideCallable
            ? entry.executable
            : !deferredField && (executable || evaluatesVariable),
          typeOnly,
        });
      }
    }
  }

  for (const [source, path] of sources) addFile(source, path);
  // Confirmed records have priority within the existing graph and transfer ceilings.
  let uncertain = 0;
  let outputBytes = confirmedBytes;
  const retained = dependencies.filter(({ status }) => {
    if (status === "resolved") return true;
    const bytes = uncertainSizes[uncertain++];
    if (
      confirmed + uncertain > parserLimits.maxDependencies ||
      outputBytes + bytes > parserLimits.maxDependencyBytes
    ) {
      omitted++;
      return false;
    }
    outputBytes += bytes;
    return true;
  });
  return {
    dependencyAnalyzerVersion: legacyConstruction
      ? "typescript-dependencies-v6"
      : "typescript-dependencies-v7",
    dependencies: retained,
    dependencyEvidence: {
      confirmed,
      uncertain: retained.length - confirmed,
      omitted,
      maxUncertainRecords: parserLimits.maxUncertainDependencies,
      maxUncertainBytes: parserLimits.maxUncertainDependencyBytes,
    },
  };
}
