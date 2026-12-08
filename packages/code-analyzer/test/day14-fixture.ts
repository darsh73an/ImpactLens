import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { DependencyIndex, SymbolIndex } from "../src/index.js";

const fixtureRoot = fileURLToPath(new URL("./fixtures/day14/", import.meta.url));
export const fixtureFiles = readdirSync(fixtureRoot, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith(".fixture"))
  .map((entry) => {
    const file = join(entry.parentPath, entry.name);
    return {
      path: file.slice(fixtureRoot.length, -".fixture".length).replaceAll("\\", "/"),
      text: readFileSync(file, "utf8"),
    };
  })
  .sort((left, right) => left.path.localeCompare(right.path));

export const fixtureRevision = { repositoryId: "day14-fixture", commitSha: "e".repeat(40) };

// Hand-labelled from the source. Lines identify each declaration, including overloads.
export const expectedSymbols = [
  "app/api/summary/route.ts:3 GET function exports=GET",
  "app/page.tsx:4 Page function exports=default",
  "app/page.tsx:5 makeSummary function in Page",
  "core/cycle-a.ts:3 first function exports=first",
  "core/cycle-b.ts:3 second function exports=second",
  "core/format.js:1 format function exports=formatLabel",
  "core/format.js:5 formatLabel export exports=formatLabel",
  "core/index.ts:1 display export exports=display",
  "core/index.ts:2 Base export exports=Base",
  "core/index.ts:2 label export exports=label",
  "core/index.ts:3 Summary export exports=Summary:type",
  "core/model.ts:1 Item interface exports=Item:type",
  "core/model.ts:2 label property in Item",
  "core/model.ts:5 Base class exports=Base",
  "core/model.ts:7 label function exports=label",
  "core/model.ts:8 label function exports=label",
  "core/model.ts:9 label function exports=label",
  "express/handler.ts:3 Report class exports=Report",
  "express/handler.ts:4 label property in Report",
  "express/handler.ts:7 summary function exports=summary",
  "express/server.js:4 app variable",
  "legacy.cjs:1 model variable",
  "legacy.cjs:3 fallback function",
  "legacy.cjs:9 shadowed function",
  "legacy.cjs:10 require function in shadowed",
  "react/badge.jsx:3 Badge function exports=default",
  "uncertain.ts:5 runtime function exports=runtime",
];

// All confirmed cross-file sites, including import/re-export edges and distinct uses
// of the same symbol. A bare path denotes a module endpoint.
export const expectedEdges = [
  'app/api/summary/route.ts:1 IMPORTS/import "display" -> core/format.js:1 format',
  'app/api/summary/route.ts:1 IMPORTS/export-binding "display" -> core/index.ts:1 display',
  'app/api/summary/route.ts:1 IMPORTS/import "first" -> core/cycle-a.ts:3 first',
  'app/api/summary/route.ts:4 GET CALLS/call "display" -> core/format.js:1 format',
  'app/api/summary/route.ts:4 GET REFERENCES/export-binding "display" -> core/index.ts:1 display',
  'app/api/summary/route.ts:4 GET CALLS/call "first" -> core/cycle-a.ts:3 first',
  'app/page.tsx:1 IMPORTS/import "Badge" -> react/badge.jsx:3 Badge',
  'app/page.tsx:2 IMPORTS/import "label" -> core/model.ts:9 label',
  'app/page.tsx:2 IMPORTS/export-binding "label" -> core/index.ts:2 label',
  'app/page.tsx:2 IMPORTS/import type-only "type Summary" -> core/model.ts:1 Item',
  'app/page.tsx:2 IMPORTS/export-binding type-only "type Summary" -> core/index.ts:3 Summary',
  'app/page.tsx:5 makeSummary REFERENCES/reference type-only "Summary" -> core/model.ts:1 Item',
  'app/page.tsx:5 makeSummary REFERENCES/export-binding type-only "Summary" -> core/index.ts:3 Summary',
  'app/page.tsx:6 makeSummary CALLS/call "label" -> core/model.ts:9 label',
  'app/page.tsx:6 makeSummary REFERENCES/export-binding "label" -> core/index.ts:2 label',
  'app/page.tsx:9 Page REFERENCES/jsx "Badge" -> react/badge.jsx:3 Badge',
  'app/page.tsx:9 Page REFERENCES/reference "makeSummary().label" -> core/model.ts:2 label',
  'core/cycle-a.ts:1 IMPORTS/import "second" -> core/cycle-b.ts:3 second',
  'core/cycle-a.ts:4 first CALLS/call "second" -> core/cycle-b.ts:3 second',
  'core/cycle-b.ts:1 IMPORTS/import "first" -> core/cycle-a.ts:3 first',
  'core/cycle-b.ts:4 second CALLS/call "first" -> core/cycle-a.ts:3 first',
  'core/index.ts:1 display IMPORTS/re-export "formatLabel as display" -> core/format.js:1 format',
  'core/index.ts:1 IMPORTS/re-export "formatLabel as display" -> core/format.js:1 format',
  'core/index.ts:1 display IMPORTS/export-binding "formatLabel as display" -> core/format.js:5 formatLabel',
  'core/index.ts:2 Base IMPORTS/re-export "Base" -> core/model.ts:5 Base',
  'core/index.ts:2 label IMPORTS/re-export "label" -> core/model.ts:9 label',
  'core/index.ts:3 Summary IMPORTS/re-export type-only "Item as Summary" -> core/model.ts:1 Item',
  'core/index.ts:2 IMPORTS/re-export "Base" -> core/model.ts:5 Base',
  'core/index.ts:2 IMPORTS/re-export "label" -> core/model.ts:9 label',
  'core/index.ts:3 IMPORTS/re-export type-only "Item as Summary" -> core/model.ts:1 Item',
  String.raw`core/index.ts:4 IMPORTS/re-export "\"./cycle-a\"" -> core/cycle-a.ts`,
  'express/handler.ts:1 IMPORTS/import "Base" -> core/model.ts:5 Base',
  'express/handler.ts:1 IMPORTS/export-binding "Base" -> core/index.ts:2 Base',
  'express/handler.ts:1 IMPORTS/import "display" -> core/format.js:1 format',
  'express/handler.ts:1 IMPORTS/export-binding "display" -> core/index.ts:1 display',
  'express/handler.ts:1 IMPORTS/import type-only "type Summary" -> core/model.ts:1 Item',
  'express/handler.ts:1 IMPORTS/export-binding type-only "type Summary" -> core/index.ts:3 Summary',
  'express/handler.ts:3 Report EXTENDS/heritage "Base" -> core/model.ts:5 Base',
  'express/handler.ts:3 Report REFERENCES/export-binding "Base" -> core/index.ts:2 Base',
  'express/handler.ts:3 Report IMPLEMENTS/heritage type-only "Summary" -> core/model.ts:1 Item',
  'express/handler.ts:3 Report REFERENCES/export-binding type-only "Summary" -> core/index.ts:3 Summary',
  'express/handler.ts:4 label CALLS/call "display" -> core/format.js:1 format',
  'express/handler.ts:4 label REFERENCES/export-binding "display" -> core/index.ts:1 display',
  'express/server.js:2 IMPORTS/import "summary as handler" -> express/handler.ts:7 summary',
  'express/server.js:5 REFERENCES/reference "handler" -> express/handler.ts:7 summary',
  'react/badge.jsx:1 IMPORTS/import "formatLabel as format" -> core/format.js:1 format',
  'react/badge.jsx:1 IMPORTS/export-binding "formatLabel as format" -> core/format.js:5 formatLabel',
  'react/badge.jsx:4 Badge CALLS/call "format" -> core/format.js:1 format',
  'react/badge.jsx:4 Badge REFERENCES/export-binding "format" -> core/format.js:5 formatLabel',
];

export const expectedUncertainties = [
  'express/server.js:1 IMPORTS/import "express" -> external/external-module',
  'express/server.js:4 app CALLS/call "express" -> external/external-module',
  'express/server.js:5 CALLS/call "app.get" -> dynamic/runtime-expression',
  String.raw`legacy.cjs:1 model IMPORTS/commonjs "require(\"./core/model\")" -> unresolved/unsupported-syntax`,
  'uncertain.ts:1 IMPORTS/import "broken" -> unresolved/unindexed-target',
  'uncertain.ts:2 IMPORTS/import "ghost" -> unresolved/missing-module',
  'uncertain.ts:3 IMPORTS/import "absent" -> unresolved/missing-symbol',
  'uncertain.ts:6 runtime CALLS/call "broken" -> unresolved/unindexed-target',
  'uncertain.ts:7 runtime CALLS/call "ghost" -> unresolved/missing-module',
  'uncertain.ts:8 runtime CALLS/call "absent" -> unresolved/missing-symbol',
  'uncertain.ts:9 runtime CALLS/call "registry[key]" -> dynamic/runtime-expression',
  String.raw`uncertain.ts:10 runtime IMPORTS/dynamic-import "import(\"./core/model\")" -> dynamic/runtime-expression`,
];

export function describeFixture(result: SymbolIndex & DependencyIndex) {
  const sourceText = new Map(fixtureFiles.map(({ path, text }) => [path, text]));
  const byId = new Map(result.symbols.map((symbol) => [symbol.id, symbol]));
  const byKey = new Map(result.symbols.map((symbol) => [symbol.key, symbol]));
  const symbols = result.symbols.map((symbol) => {
    const parent = symbol.scope?.symbolKey && byKey.get(symbol.scope.symbolKey)?.name;
    const exports = symbol.exports.map(({ name, typeOnly }) => (typeOnly ? `${name}:type` : name));
    return `${symbol.path}:${String(symbol.range.start.line)} ${symbol.name} ${symbol.kind}${parent ? ` in ${parent}` : ""}${exports.length ? ` exports=${exports.join(",")}` : ""}`;
  });
  const edges: string[] = [];
  const uncertainties: string[] = [];

  function symbolFor(id: string, path: string) {
    const symbol = byId.get(id);
    if (!symbol || symbol.path !== path) throw new Error(`Invalid symbol endpoint in ${path}`);
    return symbol;
  }

  for (const edge of result.dependencies) {
    const { source, evidence } = edge;
    const { start, end } = evidence.range;
    const text = sourceText.get(source.path);
    if (!text) throw new Error(`Missing fixture source ${source.path}`);
    const site = JSON.stringify(text.slice(start.offset, end.offset));
    const owner = source.symbolId ? ` ${symbolFor(source.symbolId, source.path).name}` : "";
    const usage = edge.usage === "type-only" ? " type-only" : "";
    const label = `${source.path}:${String(start.line)}${owner} ${edge.kind}/${evidence.kind}${usage} ${site}`;
    if (edge.status === "resolved") {
      const target = edge.target.symbolId && symbolFor(edge.target.symbolId, edge.target.path);
      if (source.path !== edge.target.path) {
        edges.push(
          `${label} -> ${edge.target.path}${target ? `:${String(target.range.start.line)} ${target.name}` : ""}`,
        );
      }
    } else {
      if (Object.hasOwn(edge, "target")) throw new Error(`Unexpected target on ${label}`);
      if (
        evidence.kind === "import" ||
        evidence.kind === "commonjs" ||
        evidence.kind === "dynamic-import" ||
        (evidence.kind === "call" && ["express/server.js", "uncertain.ts"].includes(source.path))
      ) {
        uncertainties.push(`${label} -> ${edge.status}/${edge.reason}`);
      }
    }
  }
  return { symbols, edges, uncertainties };
}

export function measureAccuracy(expected: readonly string[], actual: readonly string[]) {
  const unmatched = new Map<string, number>();
  for (const item of expected) unmatched.set(item, (unmatched.get(item) ?? 0) + 1);
  const falsePositives = actual.filter((item) => {
    const count = unmatched.get(item) ?? 0;
    if (count === 0) return true;
    if (count === 1) unmatched.delete(item);
    else unmatched.set(item, count - 1);
    return false;
  });
  const truePositives = actual.length - falsePositives.length;
  const falseNegatives = [...unmatched].flatMap(([item, count]) => Array<string>(count).fill(item));
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
    f1:
      actual.length + expected.length
        ? (2 * truePositives) / (actual.length + expected.length)
        : null,
  };
}
