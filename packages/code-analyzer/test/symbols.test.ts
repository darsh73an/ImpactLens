import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { typeScriptAnalyzer } from "./compiled-analyzer.js";
import type { RepositoryFile, SourceSymbol, SymbolAnalyzer } from "../src/index.js";
import { parserLimits } from "../src/repository-files.js";

const analyzer: SymbolAnalyzer = typeScriptAnalyzer;
const revision = { repositoryId: "fixture-repository", commitSha: "a".repeat(40) };
const later = { ...revision, commitSha: "b".repeat(40) };

function file(text: string, path = "src/main.ts"): RepositoryFile {
  return { path, text };
}

function find(symbols: readonly SourceSymbol[], name: string): SourceSymbol {
  const matches = symbols.filter((symbol) => symbol.name === name);
  if (matches.length !== 1) throw new Error(`Expected one declaration for ${name}`);
  return matches[0];
}

function exported(name: string, typeOnly = false) {
  return { name, typeOnly };
}

describe("JS/TS symbol index", { timeout: 4 * parserLimits.timeoutMs + 5_000 }, () => {
  it("extracts declaration kinds, member ownership, destructured variables and explicit exports", async () => {
    const { symbols } = await analyzer.indexSymbols(
      [
        file(`
export interface Store { readonly count: number; load(): number }
export type Result = { ok: boolean };
export enum Mode { Ready, 'on-hold' }
export namespace Settings { export const enabled = true; }
export function run() { return 1; }
export class Client {
  #size = 0;
  constructor() {}
  get size() { return this.#size; }
  set size(value: number) { this.#size = value; }
  ['reset']() { this.#size = 0; }
}
export const plain = 3, { source: { value: local }, ...rest } = data;
const [first, , last] = list;
const calculate = ((n: number) => n + 1) satisfies (n: number) => number;
const Named = class Internal {};
`),
      ],
      revision,
    );
    expect(symbols.map(({ kind, name }) => [kind, name])).toEqual([
      ["interface", "Store"],
      ["property", "count"],
      ["method", "load"],
      ["typeAlias", "Result"],
      ["property", "ok"],
      ["enum", "Mode"],
      ["enumMember", "Ready"],
      ["enumMember", "on-hold"],
      ["namespace", "Settings"],
      ["variable", "enabled"],
      ["function", "run"],
      ["class", "Client"],
      ["property", "#size"],
      ["constructor", "constructor"],
      ["getter", "size"],
      ["setter", "size"],
      ["method", "reset"],
      ["variable", "plain"],
      ["variable", "local"],
      ["variable", "rest"],
      ["variable", "first"],
      ["variable", "last"],
      ["function", "calculate"],
      ["class", "Named"],
      ["class", "Internal"],
    ]);
    expect(find(symbols, "load").scope?.symbolKey).toBe(find(symbols, "Store").key);
    expect(find(symbols, "Ready").scope?.symbolKey).toBe(find(symbols, "Mode").key);
    expect(find(symbols, "enabled").scope?.symbolKey).toBe(find(symbols, "Settings").key);
    expect(find(symbols, "reset").scope?.symbolKey).toBe(find(symbols, "Client").key);
    expect(find(symbols, "Internal").scope?.symbolKey).toBe(find(symbols, "Named").key);
    expect(find(symbols, "Store").exports).toEqual([exported("Store", true)]);
    expect(find(symbols, "local").exports).toEqual([exported("local")]);
    expect(find(symbols, "rest").exports).toEqual([exported("rest")]);
    expect(find(symbols, "reset").exports).toEqual([]);
  });

  it("binds named and default export aliases to local declarations through the checker", async () => {
    const { symbols } = await analyzer.indexSymbols(
      [
        file(`
import { outside } from './outside';
export const visible = true;
export { visible as renamed, visible as "flag-name", outside as imported, missing as unknown };
export { outside as forwarded } from './outside';
export * from './outside';
interface Shape { n: number }
type Label = string;
export type { Shape as PublicShape };
export { type Label as PublicLabel };
function local() { function visible() {} return visible; }
const { item } = source;
export { item as publicItem };
export default (local);
`),
        file("export function outside() {}", "src/outside.ts"),
        file("class Local {}\nexport { Local as default };", "src/alias.ts"),
        file("interface LocalType {}\nexport default LocalType;", "src/types.ts"),
      ],
      revision,
    );
    const visible = symbols.filter(({ name }) => name === "visible");
    expect(visible.map(({ exports }) => exports)).toEqual([
      [exported("visible"), exported("renamed"), exported("flag-name")],
      [],
    ]);
    expect(find(symbols, "local").exports).toEqual([exported("default")]);
    expect(find(symbols, "Local").exports).toEqual([exported("default")]);
    expect(find(symbols, "LocalType").exports).toEqual([exported("default", true)]);
    expect(find(symbols, "Shape").exports).toEqual([exported("PublicShape", true)]);
    expect(find(symbols, "Label").exports).toEqual([exported("PublicLabel", true)]);
    expect(find(symbols, "item").exports).toEqual([exported("publicItem")]);
    expect(find(symbols, "outside").exports).toEqual([exported("outside")]);
    expect(
      symbols.filter(({ name }) => name === "default").map(({ path, kind }) => [path, kind]),
    ).toEqual([["src/alias.ts", "export"]]);
  });

  it("captures JSX/TSX component declarations and anonymous defaults using source syntax", async () => {
    const { diagnostics, symbols } = await analyzer.indexSymbols(
      [
        file("export default function Page() { return <main />; }", "app/page.tsx"),
        file("export const Panel = () => <section />;", "app/panel.jsx"),
        file(
          "export default class extends React.Component { render() { return <div />; } }",
          "app/class.jsx",
        ),
        file("export default () => <aside />;", "app/aside.tsx"),
        file("export default function () { return <span />; }", "app/inline.jsx"),
        file("export const Wrapped = React.memo(() => <p />);", "app/wrapped.tsx"),
        file("export default React.memo(function Card() { return <article />; });", "app/card.tsx"),
      ],
      revision,
    );
    expect(diagnostics).toEqual([]);
    expect(symbols.map(({ path, name, kind, exports }) => [path, name, kind, exports])).toEqual([
      ["app/aside.tsx", "default", "function", [exported("default")]],
      ["app/card.tsx", "default", "export", [exported("default")]],
      ["app/card.tsx", "Card", "function", []],
      ["app/class.jsx", "default", "class", [exported("default")]],
      ["app/class.jsx", "render", "method", []],
      ["app/inline.jsx", "default", "function", [exported("default")]],
      ["app/page.tsx", "Page", "function", [exported("default")]],
      ["app/panel.jsx", "Panel", "function", [exported("Panel")]],
      ["app/wrapped.tsx", "Wrapped", "variable", [exported("Wrapped")]],
    ]);
  });

  it("separates duplicate names across nested blocks, functions, callbacks, classes and files", async () => {
    const { symbols } = await analyzer.indexSymbols(
      [
        file(`
const item = 0;
function owner() {
  const item = 1;
  { const item = 2; }
  { const item = 3; }
  callback(() => { const item = 4; });
  for (let item of items) { use(item); }
  try {} catch (item) { use(item); }
}
class First { same() {} static same() {} }
class Second { same() {} }
`),
        file("const item = 8;", "src/other.ts"),
      ],
      revision,
    );
    expect(new Set(symbols.map(({ key }) => key)).size).toBe(symbols.length);
    expect(new Set(symbols.map(({ id }) => id)).size).toBe(symbols.length);
    const owner = find(symbols, "owner");
    const items = symbols.filter(({ name }) => name === "item");
    expect(items.map(({ scope }) => scope?.kind ?? null)).toEqual([
      null,
      "function",
      "block",
      "block",
      "function",
      "loop",
      "catch",
      null,
    ]);
    expect(items.slice(1, -1).map(({ scope }) => scope?.symbolKey)).toEqual(
      Array(6).fill(owner.key),
    );
    expect(items[2].scope?.key).not.toBe(items[3].scope?.key);
    const methods = symbols.filter(({ name }) => name === "same");
    const first = find(symbols, "First").key;
    expect(methods.map(({ scope }) => scope?.symbolKey)).toEqual([
      first,
      first,
      find(symbols, "Second").key,
    ]);
  });

  it("keeps separate ranges and stable keys for overload signatures and implementations", async () => {
    const original = [
      "function pick(value: string): string;",
      "function pick(value: number): number;",
      "function pick(value: string | number) { return value; }",
      "export { pick as publicPick };",
      "class Picker {",
      "  constructor(value: string);",
      "  constructor(value: string | number) {}",
      "  pick(value: string): string;",
      "  pick(value: string | number) { return value; }",
      "}",
    ];
    const base = await analyzer.indexSymbols([file(original.join("\n"))], revision);
    const head = await analyzer.indexSymbols(
      [
        file(
          [
            "function pick(value: boolean): boolean;",
            original[1],
            "function pick( value : string ): string;",
            ...original.slice(2),
          ].join("\n"),
        ),
      ],
      later,
    );
    expect(
      base.symbols.slice(0, 3).map(({ range, exports }) => [range.start.line, exports]),
    ).toEqual([
      [1, [exported("publicPick")]],
      [2, [exported("publicPick")]],
      [3, [exported("publicPick")]],
    ]);
    expect(new Set(head.symbols.map(({ key }) => key)).size).toBe(head.symbols.length);
    expect(base.symbols.map(({ key }) => key)).toEqual([
      head.symbols[2].key,
      head.symbols[1].key,
      ...head.symbols.slice(3).map(({ key }) => key),
    ]);
    expect(base.symbols.map(({ id }) => id)).not.toEqual(head.symbols.slice(1).map(({ id }) => id));
    expect(base.symbols.filter(({ kind }) => kind === "constructor")).toHaveLength(2);
    expect(base.symbols.filter(({ kind }) => kind === "method")).toHaveLength(2);
  });

  it("keeps separate records for merged declarations and identical same-scope redeclarations", async () => {
    const { symbols } = await analyzer.indexSymbols(
      [
        file(`
export interface Config { host: string }
export interface Config { port: number }
var reuse = 1;
var reuse = 2;
function repeat(): void;
function repeat(): void;
function repeat() {}
`),
      ],
      revision,
    );
    expect(new Set(symbols.map(({ key }) => key)).size).toBe(symbols.length);
    const interfaces = symbols.filter(({ name }) => name === "Config");
    expect(interfaces.map(({ exports }) => exports)).toEqual([
      [exported("Config", true)],
      [exported("Config", true)],
    ]);
    expect(find(symbols, "host").scope?.symbolKey).toBe(interfaces[0].key);
    expect(find(symbols, "port").scope?.symbolKey).toBe(interfaces[1].key);
    expect(symbols.filter(({ name }) => name === "reuse")).toHaveLength(2);
    expect(symbols.filter(({ name }) => name === "repeat")).toHaveLength(3);
  });

  it("records exact declaration and name spans with CRLF and UTF-16 coordinates", async () => {
    const text =
      "// leading trivia\r\nexport function sum() {\r\n  const emoji = '😀', n = 2;\r\n  return n;\r\n}\r\nexport const {\r\n  a: renamed,\r\n  b\r\n} = source;";
    const { symbols } = await analyzer.indexSymbols([file(text, "lib/位置.ts")], revision);
    const sum = find(symbols, "sum");
    const n = find(symbols, "n");
    const renamed = find(symbols, "renamed");
    expect(sum.path).toBe("lib/位置.ts");
    expect(sum.range).toEqual({
      start: { offset: text.indexOf("export function"), line: 2, column: 1 },
      end: { offset: text.indexOf("}\r\n") + 1, line: 5, column: 2 },
    });
    expect(n.range.start).toEqual({ offset: text.indexOf("n = 2"), line: 3, column: 23 });
    expect(n.range.end.offset).toBe(text.indexOf(";"));
    expect(renamed.range).toEqual(find(symbols, "b").range);
    expect([renamed.range.start.line, renamed.range.end.line]).toEqual([6, 9]);
    expect(renamed.nameRange).toEqual({
      start: { offset: text.indexOf("renamed"), line: 7, column: 6 },
      end: { offset: text.indexOf("renamed") + "renamed".length, line: 7, column: 13 },
    });
  });

  it("returns deterministic output and scopes IDs to a repository, revision and analyzer version", async () => {
    const files = [
      file("export const value = () => 12;", "a.mjs"),
      file("export const value = 12;", "b.cts"),
      file("export declare function declared(): void;", "types.d.ts"),
    ];
    const base = await analyzer.indexSymbols(files, revision);
    const repeated = await analyzer.indexSymbols([...files].reverse(), {
      ...revision,
      commitSha: revision.commitSha.toUpperCase(),
    });
    const head = await analyzer.indexSymbols(
      files.map((entry) => ({ ...entry, text: `\n// unrelated edit\n${entry.text}` })),
      later,
    );
    const foreign = await analyzer.indexSymbols(files, {
      ...revision,
      repositoryId: "other-repository",
    });
    expect(repeated).toEqual(base);
    expect(base.symbols.map(({ key }) => key)).toEqual(head.symbols.map(({ key }) => key));
    expect(base.symbols.every((symbol, i) => symbol.id !== head.symbols[i].id)).toBe(true);
    expect(
      base.symbols.every(
        (symbol, i) => symbol.key !== foreign.symbols[i].key && symbol.id !== foreign.symbols[i].id,
      ),
    ).toBe(true);
    expect(head.symbols.map(({ language }) => language)).toEqual([
      "javascript",
      "typescript",
      "typescript",
    ]);
    expect(
      head.symbols.every(
        ({ commitSha, repositoryId, analyzerVersion }) =>
          commitSha === later.commitSha &&
          repositoryId === later.repositoryId &&
          analyzerVersion === head.analyzerVersion,
      ),
    ).toBe(true);
    expect(head.revision).toEqual(later);
  });

  it("skips syntax-invalid files even after diagnostic truncation and ignores unsupported names and files", async () => {
    const { symbols, files, diagnostics, diagnosticsTruncated, symbolFilesSkipped } =
      await analyzer.indexSymbols(
        [
          file(
            "export const recovered = 1;\n" +
              "let broken = ;\n".repeat(parserLimits.maxDiagnostics + 1),
            "a.ts",
          ),
          file("export function () {}\nexport default (", "b.ts"),
          file("export class Valid { [factory()]() {} ['literal']() {} }", "c.ts"),
          file("def python(): pass", "other.py"),
          file("class Java {}", "Other.java"),
          file("export const outsideIndex = true;", "node_modules/module/index.ts"),
        ],
        revision,
      );
    expect(files.map(({ path }) => path)).toEqual(["a.ts", "b.ts", "c.ts"]);
    expect(diagnosticsTruncated).toBe(true);
    expect(diagnostics).toHaveLength(parserLimits.maxDiagnostics);
    expect(symbolFilesSkipped).toEqual(["a.ts", "b.ts"]);
    expect(symbols.map(({ name }) => name)).toEqual(["Valid", "literal"]);
  });

  it("uses the isolated virtual project and keeps repository code inert during indexing", async () => {
    const directory = mkdtempSync(join(tmpdir(), "impactlens-symbol-test-"));
    try {
      const marker = join(directory, "executed");
      const outsidePath = join(directory, "outside.ts");
      writeFileSync(outsidePath, "export const onDisk = true;");
      const { symbols } = await analyzer.indexSymbols(
        [
          file('{ "files": ["src/main.ts"] }', "tsconfig.json"),
          file(`import { writeFileSync } from 'node:fs';
export { onDisk } from ${JSON.stringify(outsidePath)};
export { inTree } from './selected';
writeFileSync(${JSON.stringify(marker)}, 'executed');
export const inMain = true;`),
          file("export const inTree = true;", "src/selected.ts"),
          file("export const excluded = true;", "src/excluded.ts"),
        ],
        revision,
      );
      expect(symbols.map(({ name, kind, path }) => [name, kind, path])).toEqual([
        ["onDisk", "export", "src/main.ts"],
        ["inTree", "export", "src/main.ts"],
        ["inMain", "variable", "src/main.ts"],
        ["inTree", "variable", "src/selected.ts"],
      ]);
      expect(existsSync(marker)).toBe(false);
      expect(JSON.stringify(symbols)).not.toContain(directory);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("validates the revision and shares parser input budgets and the concurrency slot", async () => {
    await expect(
      analyzer.indexSymbols([], { ...revision, commitSha: "main" }),
    ).rejects.toMatchObject({ code: "INVALID_REVISION" });
    await expect(
      analyzer.indexSymbols([], { ...revision, repositoryId: " " }),
    ).rejects.toMatchObject({ code: "INVALID_REVISION" });
    await expect(analyzer.indexSymbols([file("", "../escape.ts")], revision)).rejects.toMatchObject(
      { code: "INVALID_SOURCE_TREE" },
    );
    await expect(
      analyzer.indexSymbols([file(" ".repeat(parserLimits.maxFileBytes + 1))], revision),
    ).rejects.toMatchObject({ code: "PARSER_LIMIT" });
    const active = analyzer.indexSymbols([], revision);
    await expect(analyzer.parse([])).rejects.toMatchObject({ code: "PARSER_BUSY" });
    await expect(active).resolves.toMatchObject({ revision, symbols: [], symbolFilesSkipped: [] });
  });

  it("rejects symbol output beyond the record limit and releases the parser slot", async () => {
    const declarations = Array.from(
      { length: parserLimits.maxSymbols + 1 },
      (_, i) => `v${String(i)}`,
    );
    await expect(
      analyzer.indexSymbols([file(`let ${declarations.join(",")};`)], revision),
    ).rejects.toMatchObject({ code: "PARSER_LIMIT" });
    await expect(
      analyzer.indexSymbols([file("const valid = true;")], revision),
    ).resolves.toMatchObject({ symbols: [{ name: "valid" }] });
  });

  it("rejects oversized export metadata while below the symbol count limit", async () => {
    const alias = "a".repeat(96 * 1_024);
    const overloads = "declare function many(): void;\n".repeat(200);
    const source = `${overloads}export { many as ${JSON.stringify(alias)} };`;
    await expect(analyzer.indexSymbols([file(source)], revision)).rejects.toMatchObject({
      code: "PARSER_LIMIT",
    });
  });
});

it("preserves declaration-level evidence for erased signatures, ambient members and dual-space values", async () => {
  const { symbols } = await analyzer.indexSymbols(
    [
      file(`
interface Contract { onlyProp: number; onlyMethod(): void }
type Alias = { optional?: string };
declare class Ambient { declared(): void; }
abstract class Concrete {
  abstract erased: string;
  declare external: number;
  active = 1;
  implemented() { return this.active; }
}
function overload(x: string): string;
function overload(x: string) { return x; }
enum Mode { Ready }
const enum Inline { Erased }
export type { Concrete as TypeExport };
export { Concrete as ValueExport };
`),
    ],
    revision,
  );
  const spaces = Object.fromEntries(symbols.map((s) => [s.name, s.declarationSpace]));
  expect(spaces).toMatchObject({
    onlyProp: "type",
    onlyMethod: "type",
    optional: "type",
    declared: "type",
    erased: "type",
    external: "type",
    active: "runtime",
    implemented: "runtime",
    Concrete: "both",
    Mode: "both",
    Ready: "both",
    Inline: "type",
    Erased: "type",
    TypeExport: "type",
    ValueExport: "both",
  });
  expect(symbols.filter((s) => s.name === "overload").map((s) => s.declarationSpace)).toEqual([
    "type",
    "runtime",
  ]);
});
