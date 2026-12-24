/** UTF-8 text from a regular file in one repository revision. */
export type RepositoryFile = Readonly<{ path: string; text: string }>;

export type ParsedSource = {
  path: string;
  language: string;
};

export type ParseDiagnostic = {
  phase: "configuration" | "syntax";
  code: number | string;
  severity: "error" | "warning" | "suggestion" | "message";
  path?: string;
  /** One-based line and UTF-16 column. */
  line?: number;
  column?: number;
};

export type ParseResult = {
  files: readonly ParsedSource[];
  diagnostics: readonly ParseDiagnostic[];
  diagnosticsTruncated: boolean;
};

export interface LanguageAnalyzer<Result extends ParseResult = ParseResult> {
  supports: (path: string) => boolean;
  parse: (files: readonly RepositoryFile[]) => Promise<Result>;
}

export type SourceRevision = Readonly<{ repositoryId: string; commitSha: string }>;

export type SourcePosition = {
  /** Zero-based UTF-16 offset from the beginning of the file. */
  offset: number;
  /** One-based line and UTF-16 column. */
  line: number;
  column: number;
};

export type SourceRange = { start: SourcePosition; end: SourcePosition };

export type SymbolKind =
  | "function"
  | "class"
  | "method"
  | "constructor"
  | "getter"
  | "setter"
  | "variable"
  | "property"
  | "interface"
  | "typeAlias"
  | "enum"
  | "enumMember"
  | "namespace"
  | "export";

export type SourceSymbol = SourceRevision & {
  analyzerVersion: string;
  id: string;
  /** Revision-local declaration key. Use correspondence evidence for repeated declarations. */
  key: string;
  path: string;
  language: string;
  name: string;
  kind: SymbolKind;
  /** Absent in historical indexes. Describes this declaration, including erased members. */
  declarationSpace?: "type" | "runtime" | "both" | "unknown";
  /** Immediate scope and nearest recorded enclosing declaration, when one exists. */
  scope: { key: string; kind: string; symbolKey?: string } | null;
  /** Half-open declaration span, excluding leading trivia. */
  range: SourceRange;
  nameRange?: SourceRange;
  /** An ordinal-free lexical family and a digest of the bounded declaration span. */
  correspondence?: { group: string; content?: string };
  exports: readonly { name: string; typeOnly: boolean }[];
};

export type SymbolIndex = {
  revision: SourceRevision;
  analyzerVersion: string;
  symbols: readonly SourceSymbol[];
  /** Repository files omitted from extraction because of syntax errors. */
  symbolFilesSkipped: readonly string[];
};

export interface SymbolAnalyzer<
  Result extends ParseResult = ParseResult,
> extends LanguageAnalyzer<Result> {
  indexSymbols: (
    files: readonly RepositoryFile[],
    revision: SourceRevision,
  ) => Promise<Result & SymbolIndex>;
}

export type DependencyKind = "IMPORTS" | "CALLS" | "REFERENCES" | "EXTENDS" | "IMPLEMENTS";

export type DependencyEndpoint = {
  path: string;
  /** Absent for a module endpoint. */
  symbolId?: string;
};

export type DependencyEvidence = {
  kind:
    | "import"
    | "re-export"
    | "export-binding"
    | "export"
    | "import-type"
    | "dynamic-import"
    | "commonjs"
    | "reference"
    | "call"
    | "construct"
    | "jsx"
    | "heritage";
  /** Half-open span in the source endpoint's file. */
  range: SourceRange;
};

export type DependencyUncertainty =
  | {
      status: "unresolved";
      reason:
        | "missing-module"
        | "missing-symbol"
        | "unindexed-target"
        | "type-only-binding"
        | "incompatible-call-target"
        | "unsupported-syntax"
        | "outside-repository"
        | "unsupported-resolution";
    }
  | { status: "external"; reason: "external-module" }
  | { status: "dynamic"; reason: "runtime-expression" }
  | { status: "ambiguous"; reason: "multiple-targets" };

export type StaticDependency = {
  kind: DependencyKind;
  usage: "runtime" | "type-only";
  source: DependencyEndpoint;
  evidence: DependencyEvidence;
  /** Import and re-export sites visited while resolving this declaration use. */
  bindingSites?: readonly { path: string; line: number }[];
} & (
  { status: "resolved"; target: DependencyEndpoint } | (DependencyUncertainty & { target?: never })
);

export type DependencyIndex = {
  dependencyAnalyzerVersion: string;
  dependencies: readonly StaticDependency[];
  dependencyEvidence?: {
    confirmed: number;
    uncertain: number;
    omitted: number;
    maxUncertainRecords: number;
    maxUncertainBytes: number;
  };
};

export interface DependencyAnalyzer<
  Result extends ParseResult = ParseResult,
> extends SymbolAnalyzer<Result> {
  resolveDependencies: (
    files: readonly RepositoryFile[],
    revision: SourceRevision,
  ) => Promise<Result & SymbolIndex & DependencyIndex>;
}

export type RouteSource = { path: string; range: SourceRange };

export type ApiRoute = {
  category: "PUBLIC_ENTRYPOINT";
  framework: string;
  /** null means that the framework delegates method dispatch to the handler. */
  method: string | null;
  path: string;
  /** Next.js project boundary and repository evidence for this route. */
  nextProject?: { root: string; evidence: string };
  pathKind: "literal" | "parameterized";
  /** Distinguishes separate application instances in the same repository. */
  application?: { path: string; name: string };
  registration: RouteSource;
  mounts: readonly RouteSource[];
  handlers: readonly {
    symbolId: string;
    /** Confirmed named export bindings used to select this handler. */
    exportBindingIds?: readonly string[];
    role: "handler" | "middleware";
    binding: RouteSource;
    /** Present for middleware registered outside the endpoint declaration. */
    registration?: RouteSource;
  }[];
};

export type RouteObservation = {
  projectRoot?: string;
  framework: string;
  status: "dynamic" | "unresolved" | "ambiguous";
  reason:
    | "route-path"
    | "route-method"
    | "handler"
    | "mount-target"
    | "unmounted-router"
    | "mount-cycle"
    | "registration-context"
    | "duplicate-registration"
    | "middleware-order"
    | "middleware-path"
    | "framework-evidence"
    | "routing-convention";
  source: RouteSource;
  method?: string | null;
  path?: string;
};

export type MiddlewarePrefix = { path: string; registration: RouteSource };

export type RouteIndex = {
  revision: SourceRevision;
  analyzerVersion: string;
  dependencyAnalyzerVersion: string;
  routeAnalyzerVersion: string;
  routes: readonly ApiRoute[];
  routeObservations: readonly RouteObservation[];
  middlewarePrefixes?: readonly MiddlewarePrefix[];
};

export interface RouteAnalyzer<
  Result extends ParseResult = ParseResult,
> extends DependencyAnalyzer<Result> {
  identifyRoutes: (
    files: readonly RepositoryFile[],
    revision: SourceRevision,
    additionalRootPaths?: readonly string[],
    excludeTestRoutes?: boolean,
    legacyConstruction?: boolean,
  ) => Promise<Result & SymbolIndex & DependencyIndex & RouteIndex>;
}

export type TypeScriptParseResult = ParseResult & {
  config: { path: string; status: "loaded" | "fallback" } | null;
  files: readonly (ParsedSource & {
    language: "javascript" | "typescript";
    jsx: boolean;
    declaration: boolean;
    root: boolean;
  })[];
};

const errorMessages = {
  INVALID_SOURCE_TREE: "The analyzer requires unique, safe repository paths and UTF-8 text.",
  INVALID_REVISION: "Symbol extraction requires a repository ID and a full Git commit SHA.",
  PARSER_LIMIT: "The source tree exceeded an analyzer resource limit.",
  PARSER_BUSY: "The analyzer is already parsing a source tree.",
  PARSER_TIMEOUT: "The source parser exceeded its time limit.",
  PARSER_FAILED: "The source parser could not build a compiler project.",
} as const;

export class SourceParseError extends Error {
  constructor(
    readonly code: keyof typeof errorMessages,
    readonly limit?: {
      resource:
        | "dependency-records"
        | "dependency-bytes"
        | "source-files"
        | "source-path-length"
        | "source-path-bytes"
        | "source-path-segments"
        | "source-file-length"
        | "source-file-bytes"
        | "source-tree-bytes"
        | "symbol-records"
        | "symbol-bytes"
        | "binding-steps"
        | "route-records"
        | "route-bytes"
        | "route-path-length"
        | "route-mount-depth";
      observed: number;
      maximum: number;
    },
  ) {
    super(errorMessages[code]);
    this.name = "SourceParseError";
  }
}

export function sourceLimit(
  resource: NonNullable<SourceParseError["limit"]>["resource"],
  observed: number,
  maximum: number,
): never {
  throw new SourceParseError("PARSER_LIMIT", { resource, observed, maximum });
}

export type CompilerRequest = {
  files: readonly RepositoryFile[];
  revision?: SourceRevision;
  operation?: "dependencies" | "routes";
  additionalRootPaths?: readonly string[];
  excludeTestRoutes?: boolean;
  legacyConstruction?: boolean;
};

export type CompilerResult =
  | TypeScriptParseResult
  | (TypeScriptParseResult & SymbolIndex)
  | (TypeScriptParseResult & SymbolIndex & DependencyIndex)
  | (TypeScriptParseResult & SymbolIndex & DependencyIndex & RouteIndex);

export type CompilerReply =
  | { result: CompilerResult }
  | { error: SourceParseError["code"]; limit?: SourceParseError["limit"] };
