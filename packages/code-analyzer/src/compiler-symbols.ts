import { createHash } from "node:crypto";

import ts from "typescript";

import { parserLimits } from "./repository-files.js";
import { sourceLimit } from "./types.js";
import type {
  ParsedSource,
  SourceRange,
  SourceRevision,
  SourceSymbol,
  SymbolIndex,
} from "./types.js";

const signaturePrinter = ts.createPrinter({ removeComments: true });

type Declaration = {
  kind: SourceSymbol["kind"];
  name: ts.Node | string;
  span?: ts.Node;
  modifierOwner?: ts.Node;
};
type Scope = NonNullable<SourceSymbol["scope"]>;
type LexicalScope = { identity: Scope; family: string };
type ExportName = SourceSymbol["exports"][number];

export function unwrapExpression(expression: ts.Expression): ts.Expression;
export function unwrapExpression(expression: ts.Node): ts.Node;
export function unwrapExpression(expression: ts.Node): ts.Node {
  while (
    ts.isParenthesizedExpression(expression) ||
    ts.isAsExpression(expression) ||
    ts.isTypeAssertionExpression(expression) ||
    ts.isSatisfiesExpression(expression) ||
    ts.isNonNullExpression(expression)
  ) {
    expression = expression.expression;
  }
  return expression;
}

function expressionKind(expression: ts.Expression): "function" | "class" | undefined {
  if (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression)) return "function";
  if (ts.isClassExpression(expression)) return "class";
}

function variableDeclaration(node: ts.VariableDeclaration, name: ts.Identifier): Declaration {
  const initializer = node.initializer && unwrapExpression(node.initializer);
  const statement = ts.isVariableDeclarationList(node.parent) ? node.parent.parent : undefined;
  return {
    kind: initializer ? (expressionKind(initializer) ?? "variable") : "variable",
    name,
    span: node,
    modifierOwner: statement && ts.isVariableStatement(statement) ? statement : node,
  };
}

function describeDeclaration(
  node: ts.Node,
  modifiers: readonly ts.Modifier[],
): Declaration | undefined {
  const isDefault = modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword);
  if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) {
    if (node.name) return { kind: "function", name: node.name };
    if (isDefault) return { kind: "function", name: "default" };
  }
  if (ts.isClassLike(node)) {
    if (node.name) return { kind: "class", name: node.name };
    if (isDefault) return { kind: "class", name: "default" };
  }
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
    return variableDeclaration(node, node.name);
  }
  if (ts.isBindingElement(node) && ts.isIdentifier(node.name)) {
    let owner = node.parent.parent;
    while (ts.isBindingElement(owner)) owner = owner.parent.parent;
    if (ts.isVariableDeclaration(owner)) {
      return { ...variableDeclaration(owner, node.name), kind: "variable" };
    }
  }
  if (ts.isConstructorDeclaration(node)) return { kind: "constructor", name: "constructor" };
  if (ts.isMethodDeclaration(node) || ts.isMethodSignature(node)) {
    return { kind: "method", name: node.name };
  }
  if (ts.isGetAccessorDeclaration(node)) return { kind: "getter", name: node.name };
  if (ts.isSetAccessorDeclaration(node)) return { kind: "setter", name: node.name };
  if (ts.isPropertyDeclaration(node) || ts.isPropertySignature(node)) {
    return { kind: "property", name: node.name };
  }
  if (ts.isInterfaceDeclaration(node)) return { kind: "interface", name: node.name };
  if (ts.isTypeAliasDeclaration(node)) return { kind: "typeAlias", name: node.name };
  if (ts.isEnumDeclaration(node)) return { kind: "enum", name: node.name };
  if (ts.isEnumMember(node)) return { kind: "enumMember", name: node.name };
  if (ts.isModuleDeclaration(node)) return { kind: "namespace", name: node.name };
  if (ts.isExportSpecifier(node)) {
    return { kind: "export", name: node.name, span: node.parent.parent };
  }
  if (ts.isExportAssignment(node) && !node.isExportEquals) {
    const expression = unwrapExpression(node.expression);
    if (!ts.isIdentifier(expression)) {
      return { kind: expressionKind(expression) ?? "export", name: "default" };
    }
  }
}

function declarationName(node: ts.Node): string | undefined {
  if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) return node.text || undefined;
  // A literal computed key has a fixed spelling. Expressions require resolution.
  const name = ts.isComputedPropertyName(node) ? node.expression : node;
  if (ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) return name.text;
}

function unnamedScope(node: ts.Node): string | undefined {
  if (ts.isFunctionLike(node)) return "function";
  if (ts.isClassLike(node)) return "class";
  if (ts.isObjectLiteralExpression(node)) return "object";
  if (ts.isTypeLiteralNode(node)) return "typeLiteral";
  if (ts.isCatchClause(node)) return "catch";
  if (ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node))
    return "loop";
  if (ts.isCaseBlock(node)) return "switch";
  if (ts.isClassStaticBlockDeclaration(node)) return "staticBlock";
  if (ts.isBlock(node)) {
    const parent = node.parent;
    if (!(ts.isFunctionLike(parent) && "body" in parent && parent.body === node)) return "block";
  }
}

function modifiersOf(node: ts.Node): readonly ts.Modifier[] {
  return ts.canHaveModifiers(node) ? (ts.getModifiers(node) ?? []) : [];
}

function hash(value: readonly (string | number | null)[]): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function symbolFor(checker: ts.TypeChecker, symbol: ts.Symbol | undefined): ts.Symbol | undefined {
  return symbol && checker.getExportSymbolOfSymbol(symbol);
}

function localExports(source: ts.SourceFile, checker: ts.TypeChecker) {
  const names = new Map<ts.Symbol, ExportName[]>();
  function add(symbol: ts.Symbol | undefined, entry: ExportName) {
    const target = symbolFor(checker, symbol);
    // An import binding is an alias to another file. Keep local declaration exports here.
    if (!target || target.flags & ts.SymbolFlags.Alias) return;
    const entries = names.get(target);
    if (entries) entries.push(entry);
    else names.set(target, [entry]);
  }

  for (const statement of source.statements) {
    if (ts.isExportDeclaration(statement) && !statement.moduleSpecifier) {
      const clause = statement.exportClause;
      if (!clause || !ts.isNamedExports(clause)) continue;
      for (const specifier of clause.elements) {
        add(checker.getExportSpecifierLocalTargetSymbol(specifier), {
          name: specifier.name.text,
          typeOnly: statement.isTypeOnly || specifier.isTypeOnly,
        });
      }
    } else if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
      const expression = unwrapExpression(statement.expression);
      if (ts.isIdentifier(expression)) {
        add(checker.getSymbolAtLocation(expression), { name: "default", typeOnly: false });
      }
    }
  }
  return names;
}

export function sourceRange(source: ts.SourceFile, node: ts.Node): SourceRange {
  function position(offset: number) {
    const { line, character } = source.getLineAndCharacterOfPosition(offset);
    return { offset, line: line + 1, column: character + 1 };
  }
  return { start: position(node.getStart(source)), end: position(node.getEnd()) };
}

function discriminator(node: ts.Node, source: ts.SourceFile, isStatic: boolean): string {
  const member = isStatic ? "static" : "instance";
  if (!ts.isFunctionLike(node) || ("body" in node && node.body)) return member;

  // Signatures have their own keys. Inserting an overload does not shift other signatures
  // or the implementation. Identical repeated signatures are disambiguated by an ordinal.
  const print = (part: ts.Node) =>
    signaturePrinter.printNode(ts.EmitHint.Unspecified, part, source);
  return hash([
    member,
    "signature",
    ...(node.typeParameters?.map(print) ?? []),
    "parameters",
    ...node.parameters.map(print),
    node.type ? print(node.type) : null,
  ]);
}

function declarationSpace(
  node: ts.Node,
  checker: ts.TypeChecker,
  erased: boolean,
): SourceSymbol["declarationSpace"] {
  if (
    erased ||
    ts.isMethodSignature(node) ||
    ts.isPropertySignature(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    (ts.isFunctionLike(node) && !("body" in node && node.body))
  )
    return "type";

  if (ts.isExportSpecifier(node)) {
    if (ts.isTypeOnlyImportOrExportDeclaration(node)) return "type";
    const alias = checker.getSymbolAtLocation(node.name);
    if (!alias || !(alias.flags & ts.SymbolFlags.Alias)) return "unknown";
    const target = checker.getAliasedSymbol(alias);
    if (!target.declarations?.length) return "unknown";
    // The pinned compiler tracks type-only aliases through intermediate re-exports.
    const compiler = checker as ts.TypeChecker & {
      getTypeOnlyAliasDeclaration(symbol: ts.Symbol): ts.Declaration | undefined;
    };
    if (compiler.getTypeOnlyAliasDeclaration(alias) || !(target.flags & ts.SymbolFlags.Value))
      return "type";
    return target.flags & ts.SymbolFlags.Type ? "both" : "runtime";
  }
  if (ts.isModuleDeclaration(node)) {
    const symbol = checker.getSymbolAtLocation(node.name);
    return symbol && symbol.flags & ts.SymbolFlags.ValueModule ? "both" : "type";
  }
  return ts.isClassLike(node) || ts.isEnumDeclaration(node) || ts.isEnumMember(node)
    ? "both"
    : "runtime";
}

export function createSymbolIndex(
  program: ts.Program,
  revision: SourceRevision,
  trackNodes = false,
  routeCallbacks?: ReadonlyMap<ts.Node, string | undefined>,
) {
  const analyzerVersion = routeCallbacks ? "typescript-route-symbols-v3" : "typescript-symbols-v3";
  const symbols: SourceSymbol[] = [];
  const declarations = new Map<ts.Node, SourceSymbol>();
  const symbolFilesSkipped: string[] = [];
  const result: SymbolIndex = { revision, analyzerVersion, symbols, symbolFilesSkipped };
  let outputBytes = 0;
  // Nested spans overlap. Cap total hashing work even for deeply nested declarations.
  let remainingSpanUnits = 2 * parserLimits.maxTreeBytes;

  function addFile(source: ts.SourceFile, { path, language }: ParsedSource) {
    const checker = program.getTypeChecker();
    const aliases = localExports(source, checker);
    const occurrences = new Map<string, number>();

    function keyFor(parts: readonly (string | null)[]): string {
      const group = hash([revision.repositoryId, path, ...parts]);
      const previous = occurrences.get(group) ?? 0;
      occurrences.set(group, previous + 1);
      return previous === 0 ? group : hash([group, previous]);
    }

    function visit(
      node: ts.Node,
      scope: LexicalScope | null,
      erased: boolean,
    ): LexicalScope | null {
      const modifiers = modifiersOf(node);
      const candidate =
        describeDeclaration(node, modifiers) ??
        (routeCallbacks?.has(node) ? { kind: "function", name: "<route callback>" } : undefined);
      const nameNode = typeof candidate?.name === "object" ? candidate.name : undefined;
      const name = nameNode ? declarationName(nameNode) : candidate?.name;
      if (!candidate || typeof name !== "string") {
        const kind = unnamedScope(node);
        if (!kind) return scope;
        return {
          identity: {
            key: keyFor([scope?.identity.key ?? null, "scope", kind]),
            kind,
            symbolKey: scope?.identity.symbolKey,
          },
          family: hash([scope?.family ?? null, "scope", kind]),
        };
      }

      const { kind } = candidate;
      const isStatic = modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword);
      const declaration = discriminator(node, source, isStatic);
      const registration = routeCallbacks?.get(node);
      const signature = registration ? hash([declaration, registration]) : declaration;
      const key = keyFor([scope?.identity.key ?? null, kind, name, signature]);
      const family = hash([scope?.family ?? null, kind, name, signature]);
      const declarationModifiers = candidate.modifierOwner
        ? modifiersOf(candidate.modifierOwner)
        : modifiers;
      const target =
        aliases.size && nameNode && symbolFor(checker, checker.getSymbolAtLocation(nameNode));
      const typeOnly = kind === "typeAlias" || kind === "interface";
      const exports = new Map<string, ExportName>();
      function addExport(name: string, typeOnly: boolean) {
        const previous = exports.get(name);
        exports.set(name, { name, typeOnly: typeOnly && (previous?.typeOnly ?? true) });
      }
      const defaultExport =
        ts.isExportAssignment(node) ||
        declarationModifiers.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword);
      if (
        defaultExport ||
        declarationModifiers.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ||
        (ts.isModuleDeclaration(node) && node.flags & ts.NodeFlags.NestedNamespace)
      ) {
        addExport(defaultExport ? "default" : name, typeOnly);
      }
      if (target) {
        for (const alias of aliases.get(target) ?? []) {
          addExport(alias.name, typeOnly || alias.typeOnly);
        }
      }
      if (ts.isExportSpecifier(node)) {
        addExport(name, ts.isTypeOnlyImportOrExportDeclaration(node));
      }
      const span = candidate.span ?? node;
      // Named bindings have their own source text even when the report displays the whole clause.
      const textSpan = ts.isExportSpecifier(node) ? node : span;
      const start = textSpan.getStart(source);
      const end = textSpan.getEnd();
      const shared = ts.isExportSpecifier(node) ? node.parent.parent.moduleSpecifier : undefined;
      const cost = end - start + (shared ? shared.end - shared.pos : 0);
      const content =
        cost <= remainingSpanUnits
          ? hash([
              source.text.slice(start, end),
              ...(shared ? [shared.getText(source)] : []),
              ts.isExportSpecifier(node) && node.parent.parent.isTypeOnly ? "export-type" : null,
              ...declarationModifiers.map(({ kind }) => kind),
              ts.isVariableDeclaration(span) ? span.parent.flags & ts.NodeFlags.BlockScoped : null,
            ])
          : undefined;
      if (content) remainingSpanUnits -= cost;
      const symbol: SourceSymbol = {
        ...revision,
        analyzerVersion,
        key,
        id: hash([revision.commitSha, analyzerVersion, key]),
        path,
        language,
        name,
        kind,
        scope: scope?.identity ?? null,
        correspondence: { group: family, ...(content && { content }) },
        declarationSpace: declarationSpace(
          node,
          checker,
          erased ||
            (ts.isPropertyDeclaration(node) &&
              modifiers.some((m) => m.kind === ts.SyntaxKind.AbstractKeyword)),
        ),
        range: sourceRange(source, span),
        nameRange: nameNode ? sourceRange(source, nameNode) : undefined,
        exports: [...exports.values()],
      };
      outputBytes += Buffer.byteLength(JSON.stringify(symbol));
      if (symbols.length >= parserLimits.maxSymbols)
        sourceLimit("symbol-records", symbols.length + 1, parserLimits.maxSymbols);
      if (outputBytes > parserLimits.maxSymbolBytes)
        sourceLimit("symbol-bytes", outputBytes, parserLimits.maxSymbolBytes);
      symbols.push(symbol);
      if (trackNodes) declarations.set(node, symbol);
      return { identity: { key, kind, symbolKey: key }, family };
    }

    const options = program.getCompilerOptions();
    const preserveConstEnums =
      options.preserveConstEnums ?? (options.isolatedModules || options.verbatimModuleSyntax);
    const pending = [
      {
        node: source as ts.Node,
        scope: null as LexicalScope | null,
        erased: source.isDeclarationFile,
      },
    ];
    while (pending.length) {
      const current = pending.pop();
      if (!current) break;
      const erased =
        current.erased ||
        modifiersOf(current.node).some(
          (m) =>
            m.kind === ts.SyntaxKind.DeclareKeyword ||
            (m.kind === ts.SyntaxKind.ConstKeyword &&
              ts.isEnumDeclaration(current.node) &&
              !preserveConstEnums),
        );
      const scope = visit(current.node, current.scope, erased);
      const children: ts.Node[] = [];
      current.node.forEachChild((child) => {
        children.push(child);
      });
      for (let i = children.length - 1; i >= 0; i -= 1) {
        pending.push({ node: children[i], scope, erased });
      }
    }
  }

  return {
    result,
    declarations,
    addFile,
    skipFile: (path: string) => symbolFilesSkipped.push(path),
  };
}
