import ts from "typescript";

import { unwrapExpression } from "./compiler-symbols.js";
import { parserLimits, repositoryPath, repositoryRoot } from "./repository-files.js";
import { SourceParseError } from "./types.js";
import type { DependencyUncertainty } from "./types.js";

export const missingSymbol = { status: "unresolved", reason: "missing-symbol" } as const;
export const unsupported = { status: "unresolved", reason: "unsupported-syntax" } as const;
export const unindexed = { status: "unresolved", reason: "unindexed-target" } as const;
export const dynamic = { status: "dynamic", reason: "runtime-expression" } as const;
export const ambiguous = { status: "ambiguous", reason: "multiple-targets" } as const;

type Lookup =
  | { symbol: ts.Symbol }
  | { source: ts.SourceFile; name?: string }
  | { specifier: ts.StringLiteralLike; name?: string };

type Binding = { status: "resolved"; typeOnly: boolean } & (
  { symbol: ts.Symbol } | { source: ts.SourceFile }
);
type BindingResult = Binding | DependencyUncertainty;
type ModuleResult = ts.SourceFile | DependencyUncertainty;
type ExportStar = { specifier: ts.StringLiteralLike; typeOnly: boolean };

function isCommonJsExport(symbol: ts.Symbol): boolean {
  return !!symbol.declarations?.some(
    (node) => ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node),
  );
}

function aliasLookup(node: ts.Declaration, checker: ts.TypeChecker): Lookup | undefined {
  const clause = ts.isImportSpecifier(node)
    ? node.parent.parent
    : ts.isNamespaceImport(node)
      ? node.parent
      : ts.isImportClause(node)
        ? node
        : undefined;
  if (clause && ts.isImportDeclaration(clause.parent)) {
    const { moduleSpecifier } = clause.parent;
    if (!ts.isStringLiteralLike(moduleSpecifier)) return;
    const name = ts.isImportSpecifier(node)
      ? (node.propertyName ?? node.name).text
      : ts.isImportClause(node)
        ? "default"
        : undefined;
    return { specifier: moduleSpecifier, name };
  }
  if (ts.isNamespaceExport(node)) {
    const specifier = node.parent.moduleSpecifier;
    return specifier && ts.isStringLiteralLike(specifier) ? { specifier } : undefined;
  }
  if (ts.isExportSpecifier(node)) {
    const specifier = node.parent.parent.moduleSpecifier;
    if (specifier && ts.isStringLiteralLike(specifier)) {
      return { specifier, name: (node.propertyName ?? node.name).text };
    }
    const symbol = checker.getExportSpecifierLocalTargetSymbol(node);
    return symbol && { symbol };
  }
  if (ts.isExportAssignment(node)) {
    const expression = unwrapExpression(node.expression);
    if (ts.isIdentifier(expression)) {
      const symbol = checker.getSymbolAtLocation(expression);
      return symbol && { symbol };
    }
  }
}

function isLocalSpecifier(name: string, options: ts.CompilerOptions): boolean {
  if (ts.isExternalModuleNameRelative(name) || name.startsWith("#") || name.startsWith("/")) {
    return true;
  }
  if (/^[a-z][a-z\d+.-]*:/iu.test(name)) return false;
  return Object.keys(options.paths ?? {}).some((pattern) => {
    const wildcard = pattern.indexOf("*");
    if (wildcard < 0) return name === pattern;
    const prefix = pattern.slice(0, wildcard);
    const suffix = pattern.slice(wildcard + 1);
    return (
      name.length >= prefix.length + suffix.length &&
      name.startsWith(prefix) &&
      name.endsWith(suffix)
    );
  });
}

export function createBindingResolver(
  program: ts.Program,
  host: ts.ModuleResolutionHost,
  sources: ReadonlyMap<ts.SourceFile, string>,
) {
  const checker = program.getTypeChecker();
  const options = program.getCompilerOptions();
  const moduleCache = ts.createModuleResolutionCache(repositoryRoot, (path) => path, options);
  const modules = new WeakMap<ts.StringLiteralLike, ModuleResult>();
  const stars = new WeakMap<ts.SourceFile, readonly ExportStar[]>();
  const commonJsExports = new WeakMap<ts.SymbolTable, boolean>();
  let steps = 0;

  function countStep() {
    steps += 1;
    if (steps > parserLimits.maxBindingSteps) throw new SourceParseError("PARSER_LIMIT");
  }

  function hasCommonJsExports(exports: ts.SymbolTable): boolean {
    const cached = commonJsExports.get(exports);
    if (cached !== undefined) return cached;
    let found = false;
    for (const symbol of exports.values()) {
      countStep();
      if (isCommonJsExport(symbol)) {
        found = true;
        break;
      }
    }
    commonJsExports.set(exports, found);
    return found;
  }

  function resolveModule(specifier: ts.StringLiteralLike): ModuleResult {
    const cached = modules.get(specifier);
    if (cached) return cached;
    const source = specifier.getSourceFile();
    const { resolvedModule } = ts.resolveModuleName(
      specifier.text,
      source.fileName,
      options,
      host,
      moduleCache,
      undefined,
      program.getModeForUsageLocation(source, specifier),
    );
    const path = resolvedModule?.resolvedFileName;
    const target = path && repositoryPath(path) ? program.getSourceFile(path) : undefined;
    const result: ModuleResult =
      target && sources.has(target)
        ? target
        : path
          ? unindexed
          : isLocalSpecifier(specifier.text, options)
            ? { status: "unresolved", reason: "missing-module" }
            : { status: "external", reason: "external-module" };
    modules.set(specifier, result);
    return result;
  }

  function exportStars(source: ts.SourceFile) {
    const cached = stars.get(source);
    if (cached) return cached;
    const declarations: ExportStar[] = [];
    for (const statement of source.statements) {
      if (ts.isExportDeclaration(statement) && !statement.exportClause) {
        const specifier = statement.moduleSpecifier;
        if (specifier && ts.isStringLiteralLike(specifier)) {
          declarations.push({ specifier, typeOnly: statement.isTypeOnly });
        }
      }
    }
    stars.set(source, declarations);
    return declarations;
  }

  // The checker flattens star exports to one symbol even when two branches conflict.
  // Follow the visible export name across the in-tree branches before accepting a target.
  function resolve(initial: Lookup, initialTypeOnly = false): BindingResult {
    const pending: { lookup: Lookup; typeOnly: boolean }[] = [];
    const seenSymbols = new Map<ts.Symbol, number>();
    const seenExports = new Map<ts.SourceFile, Map<string, number>>();
    let result: Binding | undefined;
    let unavailable: DependencyUncertainty | undefined;

    function enqueue(lookup: Lookup, typeOnly: boolean) {
      countStep();
      pending.push({ lookup, typeOnly });
    }

    function accept(target: ts.Symbol | ts.SourceFile, binding: Binding): boolean {
      if (!result) {
        result = binding;
        return true;
      }
      if (target !== ("symbol" in result ? result.symbol : result.source)) return false;
      if (!binding.typeOnly) result = binding;
      return true;
    }

    function firstVisit<Key>(seen: Map<Key, number>, key: Key, typeOnly: boolean) {
      const flag = typeOnly ? 1 : 2;
      const previous = seen.get(key) ?? 0;
      if (previous & flag) return false;
      seen.set(key, previous | flag);
      return true;
    }

    enqueue(initial, initialTypeOnly);
    while (pending.length) {
      const next = pending.pop();
      if (!next) break;
      const { lookup, typeOnly } = next;
      if ("symbol" in lookup) {
        const symbol = checker.getExportSymbolOfSymbol(lookup.symbol);
        if (!firstVisit(seenSymbols, symbol, typeOnly)) continue;
        const declarations = symbol.declarations ?? [];
        const declaration = declarations.at(0);
        // The compiler represents a parenthesized default identifier as a property.
        const defaultBinding =
          declaration &&
          ts.isExportAssignment(declaration) &&
          !declaration.isExportEquals &&
          ts.isIdentifier(unwrapExpression(declaration.expression));
        if (symbol.flags & ts.SymbolFlags.Alias || defaultBinding) {
          if (declarations.length > 1) return ambiguous;
          const target = declaration && aliasLookup(declaration, checker);
          if (target) {
            enqueue(target, typeOnly || ts.isTypeOnlyImportOrExportDeclaration(declaration));
          } else unavailable ??= unsupported;
        } else if (!accept(symbol, { status: "resolved", typeOnly, symbol })) return ambiguous;
        continue;
      }

      const source = "source" in lookup ? lookup.source : resolveModule(lookup.specifier);
      if ("status" in source) {
        unavailable ??= source;
        continue;
      }
      const { name } = lookup;
      if (name === undefined) {
        if (!accept(source, { status: "resolved", typeOnly, source })) return ambiguous;
        continue;
      }
      let names = seenExports.get(source);
      if (!names) {
        names = new Map();
        seenExports.set(source, names);
      }
      if (!firstVisit(names, name, typeOnly)) continue;

      const moduleExports = checker.getSymbolAtLocation(source)?.exports;
      const exported = moduleExports?.get(ts.escapeLeadingUnderscores(name));
      if (exported) {
        // The checker also synthesizes named exports from CommonJS assignments.
        if (isCommonJsExport(exported)) {
          unavailable ??= unsupported;
        } else enqueue({ symbol: exported }, typeOnly);
      } else if (
        moduleExports?.has(ts.InternalSymbolName.ExportEquals) ||
        (name === "default" && moduleExports && hasCommonJsExports(moduleExports))
      ) {
        unavailable ??= unsupported;
      } else if (name !== "default") {
        const exports = exportStars(source);
        for (let i = exports.length - 1; i >= 0; i -= 1) {
          const { specifier, typeOnly: exportTypeOnly } = exports[i];
          enqueue({ specifier, name }, typeOnly || exportTypeOnly);
        }
      }
    }

    if (result && unavailable) return ambiguous;
    return result ?? unavailable ?? missingSymbol;
  }

  return { checker, countStep, resolve };
}
