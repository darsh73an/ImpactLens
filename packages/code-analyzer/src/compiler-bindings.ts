import ts from "typescript";

import { matchesModulePattern } from "./compiler-config.js";
import type { createTypeScriptProject } from "./compiler-project.js";
import { unwrapExpression } from "./compiler-symbols.js";
import { parserLimits, repositoryPath } from "./repository-files.js";
import { sourceLimit } from "./types.js";
import type { DependencyUncertainty } from "./types.js";

export const missingSymbol = { status: "unresolved", reason: "missing-symbol" } as const;
export const unsupported = { status: "unresolved", reason: "unsupported-syntax" } as const;
export const unindexed = { status: "unresolved", reason: "unindexed-target" } as const;
export const dynamic = { status: "dynamic", reason: "runtime-expression" } as const;
export const ambiguous = { status: "ambiguous", reason: "multiple-targets" } as const;

export type CompilerResolutionHost = ReturnType<typeof createTypeScriptProject>["host"];

export function isCommonJsRequire(callee: ts.Expression, checker: ts.TypeChecker) {
  const expression = unwrapExpression(callee);
  // The checker can synthesize a CommonJS require symbol without a declaration.
  return (
    ts.isIdentifier(expression) &&
    expression.text === "require" &&
    !checker.getSymbolAtLocation(expression)?.declarations?.length
  );
}

type Lookup =
  | { symbol: ts.Symbol }
  | { source: ts.SourceFile; name?: string }
  | { specifier: ts.StringLiteralLike; name?: string; commonjs?: boolean };

type NamedExport = { declaration: ts.ExportSpecifier; typeOnly: boolean };
type Binding = {
  status: "resolved";
  typeOnly: boolean;
  namedExports?: readonly NamedExport[];
  sites?: readonly ts.Node[];
} & ({ symbol: ts.Symbol } | { source: ts.SourceFile });
type BindingResult = Binding | DependencyUncertainty;
type ModuleResult = ts.SourceFile | DependencyUncertainty;
type ExportStar = { specifier: ts.StringLiteralLike; typeOnly: boolean };

function sameTarget(left: Binding, right: Binding) {
  return (
    ("symbol" in left ? left.symbol : left.source) ===
    ("symbol" in right ? right.symbol : right.source)
  );
}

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
  return Object.keys(options.paths ?? {}).some((pattern) => matchesModulePattern(name, pattern));
}

export function createBindingResolver(
  program: ts.Program,
  host: CompilerResolutionHost,
  sources: ReadonlyMap<ts.SourceFile, string>,
  trackNamedExports = false,
) {
  const checker = program.getTypeChecker();
  const modules = new WeakMap<ts.StringLiteralLike, ModuleResult>();
  const stars = new WeakMap<ts.SourceFile, readonly ExportStar[]>();
  const commonJsExports = new WeakMap<ts.SymbolTable, boolean>();
  const namedTargets = new WeakMap<ts.Symbol, BindingResult>();
  let steps = 0;

  function countStep() {
    steps += 1;
    if (steps > parserLimits.maxBindingSteps)
      sourceLimit("binding-steps", steps, parserLimits.maxBindingSteps);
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

  function resolveModule(specifier: ts.StringLiteralLike, commonjs = false): ModuleResult {
    const cached = modules.get(specifier);
    if (cached) return cached;
    const source = specifier.getSourceFile();
    const { options, resolution, failure } = host.resolveRepositoryModule(
      specifier.text,
      source.fileName,
      commonjs ? ts.ModuleKind.CommonJS : host.moduleMode(source, specifier),
    );
    const path = resolution.resolvedModule?.resolvedFileName;
    const target = path && repositoryPath(path) ? program.getSourceFile(path) : undefined;
    const result: ModuleResult =
      target && commonjs && target.isDeclarationFile
        ? { status: "unresolved", reason: "unsupported-resolution" }
        : target && sources.has(target)
          ? target
          : failure
            ? { status: "unresolved", reason: failure }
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
  function resolve(
    initial: Lookup,
    initialTypeOnly = false,
    collectNamedExports = trackNamedExports,
  ): BindingResult {
    const sites = new Set<ts.Node>();
    const pending: { lookup: Lookup; typeOnly: boolean; pastNamedExport: boolean }[] = [];
    const seenSymbols = new Map<ts.Symbol, number>();
    const seenExports = new Map<ts.SourceFile, Map<string, number>>();
    const candidates = new Map<ts.ExportSpecifier, { symbol: ts.Symbol; typeOnly: boolean }>();
    let result: Binding | undefined;
    let unavailable: DependencyUncertainty | undefined;

    function enqueue(lookup: Lookup, typeOnly: boolean, pastNamedExport: boolean) {
      countStep();
      pending.push({ lookup, typeOnly, pastNamedExport });
    }

    function accept(binding: Binding): boolean {
      if (!result) {
        result = binding;
        return true;
      }
      if (!sameTarget(binding, result)) return false;
      if (!binding.typeOnly) result = binding;
      return true;
    }

    function firstVisit<Key>(
      seen: Map<Key, number>,
      key: Key,
      typeOnly: boolean,
      pastNamedExport: boolean,
    ) {
      const flag = 1 << (Number(typeOnly) + 2 * Number(pastNamedExport));
      const previous = seen.get(key) ?? 0;
      if (previous & flag) return false;
      seen.set(key, previous | flag);
      return true;
    }

    enqueue(initial, initialTypeOnly, !collectNamedExports);
    while (pending.length) {
      const next = pending.pop();
      if (!next) break;
      const { lookup, typeOnly, pastNamedExport } = next;
      if ("symbol" in lookup) {
        const symbol = checker.getExportSymbolOfSymbol(lookup.symbol);
        if (!firstVisit(seenSymbols, symbol, typeOnly, pastNamedExport)) continue;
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
            const nextTypeOnly = typeOnly || ts.isTypeOnlyImportOrExportDeclaration(declaration);
            const namedExport = ts.isExportSpecifier(declaration);
            if (collectNamedExports && ts.isImportSpecifier(declaration)) sites.add(declaration);
            if (!pastNamedExport && namedExport) {
              const previous = candidates.get(declaration);
              candidates.set(declaration, {
                symbol,
                typeOnly: nextTypeOnly && (previous?.typeOnly ?? true),
              });
            }
            enqueue(target, nextTypeOnly, pastNamedExport || namedExport);
          } else unavailable ??= unsupported;
        } else if (!accept({ status: "resolved", typeOnly, symbol })) return ambiguous;
        continue;
      }

      if (collectNamedExports && "specifier" in lookup) {
        const parent = lookup.specifier.parent;
        // Named re-exports have their own graph nodes and export-binding paths.
        if (
          !ts.isExportDeclaration(parent) ||
          !parent.exportClause ||
          ts.isNamespaceExport(parent.exportClause)
        )
          sites.add(lookup.specifier);
      }
      const source =
        "source" in lookup ? lookup.source : resolveModule(lookup.specifier, lookup.commonjs);
      if ("status" in source) {
        unavailable ??= source;
        continue;
      }
      const { name } = lookup;
      if (name === undefined) {
        if (!accept({ status: "resolved", typeOnly, source })) return ambiguous;
        continue;
      }
      let names = seenExports.get(source);
      if (!names) {
        names = new Map();
        seenExports.set(source, names);
      }
      if (!firstVisit(names, name, typeOnly, pastNamedExport)) continue;

      const moduleExports = checker.getSymbolAtLocation(source)?.exports;
      const exported = moduleExports?.get(ts.escapeLeadingUnderscores(name));
      if (exported) {
        // The checker also synthesizes named exports from CommonJS assignments.
        if (isCommonJsExport(exported)) {
          unavailable ??= unsupported;
        } else enqueue({ symbol: exported }, typeOnly, pastNamedExport);
      } else if (
        moduleExports?.has(ts.InternalSymbolName.ExportEquals) ||
        (name === "default" && moduleExports && hasCommonJsExports(moduleExports))
      ) {
        unavailable ??= unsupported;
      } else if (name !== "default") {
        const exports = exportStars(source);
        for (let i = exports.length - 1; i >= 0; i -= 1) {
          const { specifier, typeOnly: exportTypeOnly } = exports[i];
          enqueue({ specifier, name }, typeOnly || exportTypeOnly, pastNamedExport);
        }
      }
    }

    if (result && unavailable) return ambiguous;
    if (result && sites.size) result = { ...result, sites: [...sites] };
    if (result && candidates.size) {
      const namedExports: NamedExport[] = [];
      for (const [declaration, { symbol, typeOnly }] of candidates) {
        // A star branch can encounter a named alias in a cycle with no target.
        // Confirm that the alias itself resolves to the same declaration.
        let target = namedTargets.get(symbol);
        if (!target) {
          target = resolve({ symbol }, false, false);
          namedTargets.set(symbol, target);
        }
        if (target.status === "resolved" && sameTarget(result, target)) {
          namedExports.push({ declaration, typeOnly: typeOnly || target.typeOnly });
        }
      }
      return { ...result, namedExports };
    }
    return result ?? unavailable ?? missingSymbol;
  }

  function resolveNamespaceMember(binding: Binding & { source: ts.SourceFile }, name: string) {
    let member = resolve({ source: binding.source, name }, binding.typeOnly);
    if (member.status === "resolved" && binding.sites) {
      member = { ...member, sites: [...binding.sites, ...(member.sites ?? [])] };
    }
    if (member.status !== "resolved" || !binding.namedExports?.length) return member;
    const aliases = new Map<ts.ExportSpecifier, NamedExport>();
    for (const list of [binding.namedExports, member.namedExports ?? []]) {
      for (const alias of list) {
        countStep();
        const previous = aliases.get(alias.declaration);
        if (!previous || !alias.typeOnly) aliases.set(alias.declaration, alias);
      }
    }
    return { ...member, namedExports: [...aliases.values()] };
  }

  return { checker, countStep, resolve, resolveNamespaceMember };
}
