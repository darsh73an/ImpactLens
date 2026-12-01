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
  PARSER_LIMIT: "The source tree exceeded an analyzer resource limit.",
  PARSER_BUSY: "The analyzer is already parsing a source tree.",
  PARSER_TIMEOUT: "The source parser exceeded its time limit.",
  PARSER_FAILED: "The source parser could not build a compiler project.",
} as const;

export class SourceParseError extends Error {
  constructor(readonly code: keyof typeof errorMessages) {
    super(errorMessages[code]);
    this.name = "SourceParseError";
  }
}
