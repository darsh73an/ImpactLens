import { z } from "zod";

export const graphLimits = {
  maxModules: 2_000,
  maxSymbols: 20_000,
  maxRelationships: 20_000,
  maxBytes: 32 * 1_024 * 1_024,
} as const;

const hex = z.string().regex(/^[a-f0-9]{64}(?![\s\S])/u);
const cleanText = z
  .string()
  .refine(
    (value) =>
      value.length <= 1_024 &&
      value.trim().length > 0 &&
      !value.includes("\0") &&
      !/[\uD800-\uDFFF]/u.test(value) &&
      Buffer.byteLength(value) <= 1_024,
  );
const version = z.string().regex(/^[a-zA-Z0-9_.-]{1,128}(?![\s\S])/u);

export const scopeSchema = z.object({
  repositoryId: cleanText,
  commitSha: z.string().regex(/^[a-f0-9]{40}(?![\s\S])/u),
  symbolAnalyzerVersion: version,
  dependencyAnalyzerVersion: version,
  configHash: hex,
});

export type DependencyGraphScope = Readonly<z.infer<typeof scopeSchema>>;

export const sourcePath = cleanText.refine((path) => {
  if (path.length > 1_024) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\\:\x00-\x1f\x7f-\x9f]/u.test(path)) return false;
  const segments = path.split("/");
  return (
    segments.length <= 64 &&
    segments.every(
      (part) => part && part !== "." && part !== ".." && part !== ".git" && part !== "node_modules",
    )
  );
});

export const sourceFile = z.object({ path: sourcePath, language: cleanText });

const integer = z.int().max(2_147_483_647);
const position = z.object({
  offset: integer.min(0),
  line: integer.min(1),
  column: integer.min(1),
});
const range = z
  .object({ start: position, end: position })
  .refine(
    ({ start, end }) =>
      end.offset >= start.offset &&
      (end.line > start.line || (end.line === start.line && end.column >= start.column)),
  );
export const maxSymbolNameLength = 512 * 1_024;
const symbolName = z.string().max(maxSymbolNameLength);
const symbolData = z
  .object({
    name: symbolName,
    declarationSpace: z.enum(["type", "runtime", "both", "unknown"]).optional(),
    kind: z.enum([
      "function",
      "class",
      "method",
      "constructor",
      "getter",
      "setter",
      "variable",
      "property",
      "interface",
      "typeAlias",
      "enum",
      "enumMember",
      "namespace",
      "export",
    ]),
    scope: z
      .object({ key: hex, kind: cleanText, symbolKey: hex.optional() })
      .transform(({ key, kind, symbolKey }) =>
        symbolKey ? { key, kind, symbolKey } : { key, kind },
      )
      .nullable(),
    range,
    nameRange: range.optional(),
    correspondence: z.object({ group: hex, content: hex.optional() }).optional(),
    exports: z
      .array(z.object({ name: symbolName, typeOnly: z.boolean() }))
      .max(graphLimits.maxSymbols),
  })
  .transform(
    ({ name, kind, declarationSpace, scope, range, nameRange, correspondence, exports }) => ({
      name,
      kind,
      ...(declarationSpace && { declarationSpace }),
      scope,
      range,
      ...(nameRange ? { nameRange } : {}),
      ...(correspondence && { correspondence }),
      exports: exports.sort(
        (a, b) => compareText(a.name, b.name) || Number(a.typeOnly) - Number(b.typeOnly),
      ),
    }),
  );

const node = { id: hex, key: hex, ...sourceFile.shape };
export const nodeSchema = z.discriminatedUnion("kind", [
  z.object({ ...node, kind: z.literal("module"), skipped: z.boolean() }),
  z.object({ ...node, kind: z.literal("symbol"), symbol: symbolData }),
]);

export type GraphNode = Readonly<z.infer<typeof nodeSchema>>;

const observation = {
  kind: z.enum(["IMPORTS", "CALLS", "REFERENCES", "EXTENDS", "IMPLEMENTS"]),
  usage: z.enum(["runtime", "type-only"]),
  evidence: z.object({
    kind: z.enum([
      "import",
      "re-export",
      "export-binding",
      "export",
      "import-type",
      "dynamic-import",
      "commonjs",
      "reference",
      "call",
      "construct",
      "jsx",
      "heritage",
    ]),
    range,
  }),
};

const uncertainty = [
  {
    status: z.literal("unresolved"),
    reason: z.enum([
      "missing-module",
      "missing-symbol",
      "unindexed-target",
      "type-only-binding",
      "incompatible-call-target",
      "unsupported-syntax",
      "outside-repository",
      "unsupported-resolution",
    ]),
  },
  { status: z.literal("external"), reason: z.literal("external-module") },
  { status: z.literal("dynamic"), reason: z.literal("runtime-expression") },
  { status: z.literal("ambiguous"), reason: z.literal("multiple-targets") },
] as const;

const endpoint = z.object({ path: sourcePath, symbolId: hex.optional() });
const dependency = { ...observation, source: endpoint };
export const dependencySchema = z.discriminatedUnion("status", [
  z.object({ ...dependency, status: z.literal("resolved"), target: endpoint }),
  ...uncertainty.map((fields) =>
    z.object({ ...dependency, ...fields, target: z.never().optional() }),
  ),
]);

const relationship = { id: hex, sourceId: hex, ...observation };
export const relationshipSchema = z.discriminatedUnion("status", [
  z.object({
    ...relationship,
    status: z.literal("resolved"),
    targetId: hex,
    reason: z.never().optional(),
  }),
  ...uncertainty.map((fields) =>
    z.object({ ...relationship, ...fields, targetId: z.never().optional() }),
  ),
]);

export type GraphRelationship = Readonly<z.infer<typeof relationshipSchema>>;
export type GraphEdge = Extract<GraphRelationship, { status: "resolved" }>;
export type GraphUncertainty = Exclude<GraphRelationship, GraphEdge>;

export function compareText(left: string, right: string) {
  return left < right ? -1 : left > right ? 1 : 0;
}
