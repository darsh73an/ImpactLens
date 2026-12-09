import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { typeScriptAnalyzer } from "./compiled-analyzer.js";
import type {
  DependencyAnalyzer,
  RepositoryFile,
  StaticDependency,
  TypeScriptParseResult,
} from "../src/index.js";
import { parserLimits } from "../src/repository-files.js";

const analyzer: DependencyAnalyzer<TypeScriptParseResult> = typeScriptAnalyzer;
const revision = { repositoryId: "dependencies-fixture", commitSha: "a".repeat(40) };

function files(sources: Record<string, string>): RepositoryFile[] {
  return Object.entries(sources).map(([path, text]) => ({ path, text }));
}

async function analyze(sources: Record<string, string>) {
  const result = await analyzer.resolveDependencies(files(sources), revision);

  function sites(path: string, kind?: StaticDependency["evidence"]["kind"]) {
    return result.dependencies
      .filter((dep) => dep.source.path === path && (!kind || dep.evidence.kind === kind))
      .map((dep) => ({
        dep,
        text: sources[path].slice(dep.evidence.range.start.offset, dep.evidence.range.end.offset),
        owner: result.symbols.find((symbol) => symbol.id === dep.source.symbolId)?.name,
        target:
          dep.status === "resolved"
            ? (result.symbols.find((symbol) => symbol.id === dep.target.symbolId)?.name ??
              dep.target.path)
            : dep.status,
      }));
  }

  return { ...result, sites };
}

describe("JS/TS dependency resolution", { timeout: 3 * parserLimits.timeoutMs + 5_000 }, () => {
  it("binds renamed and default imports to Day 12 IDs and attributes each call to its owner", async () => {
    const sources = {
      "lib.ts": `export default function primary() {}
export function perform() {}
export const count = 1;`,
      "main.ts": `import start, { perform as act, count } from "./lib";\r\nexport function run() { /* 🙂 */ act(); start(); return { count }; }\r\nact();`,
    };
    const result = await analyze(sources);
    expect(result.sites("main.ts", "import").map(({ text, target }) => [text, target])).toEqual([
      ["start", "primary"],
      ["perform as act", "perform"],
      ["count", "count"],
    ]);
    const calls = result.sites("main.ts", "call");
    expect(calls.map(({ text, owner, target }) => [text, owner, target])).toEqual([
      ["act", "run", "perform"],
      ["start", "run", "primary"],
      ["act", undefined, "perform"],
    ]);
    const offset = sources["main.ts"].indexOf("act();");
    expect(calls[0].dep.evidence.range).toEqual({
      start: { line: 2, column: offset - sources["main.ts"].indexOf("\n"), offset },
      end: { line: 2, column: offset - sources["main.ts"].indexOf("\n") + 3, offset: offset + 3 },
    });
    expect(result.sites("main.ts", "reference").map(({ target }) => target)).toEqual(["count"]);
    const index = await analyzer.indexSymbols(files(sources), revision);
    expect(result.symbols).toEqual(index.symbols);
    expect(result.revision).toEqual(revision);
    expect(result.dependencyAnalyzerVersion).toBe("typescript-dependencies-v5");
  });

  it("resolves path aliases, namespace members and re-exports through excluded roots", async () => {
    const result = await analyze({
      "tsconfig.json": JSON.stringify({
        files: ["src/main.ts"],
        compilerOptions: { paths: { "@repo/*": ["./lib/*"] } },
      }),
      "src/main.ts": `import run, * as api from "@repo/entry";
run(); api.publicRun(); api.tools.run(); api.tools["run"]();`,
      "lib/entry.ts": `import { run } from "./leaf";
export default (run);
export { run as publicRun } from "./leaf";
export * as tools from "./leaf";`,
      "lib/leaf.ts": "export const run = () => 1;",
    });
    expect(result.files).toMatchObject([
      { path: "lib/entry.ts", root: false },
      { path: "lib/leaf.ts", root: false },
      { path: "src/main.ts", root: true },
    ]);
    expect(
      result.sites("lib/entry.ts", "re-export").map(({ owner, target }) => [owner, target]),
    ).toEqual([
      ["publicRun", "run"],
      [undefined, "run"],
      [undefined, "lib/leaf.ts"],
    ]);
    expect(result.sites("src/main.ts", "import").map(({ target }) => target)).toEqual([
      "run",
      "lib/entry.ts",
    ]);
    expect(result.sites("src/main.ts", "call").map(({ text, target }) => [text, target])).toEqual([
      ["run", "run"],
      ["api.publicRun", "run"],
      ["api.tools.run", "run"],
      ['api.tools["run"]', "run"],
    ]);
  });

  it("tracks type-only syntax, erased type references and runtime heritage separately", async () => {
    const result = await analyze({
      "types.ts": `export interface Shape {}
export type Pair<T> = [T, T];
export class Base {}
export class Erased {}`,
      "barrel.ts": `export type * from "./types";`,
      "main.ts": `import { Base, type Pair, Shape } from "./types";
import { Erased } from "./barrel";
import type * as Types from "./types";
type Alias = Pair<Shape>;
type Query = typeof Base;
type ViaImport = import("./types").Shape;
interface Derived extends Types.Shape {}
class Concrete extends Base implements Shape {}
const value = new Base();
const invalid = new Erased();`,
    });
    expect(result.sites("main.ts", "import").map(({ target, dep }) => [target, dep.usage])).toEqual(
      [
        ["Base", "runtime"],
        ["Pair", "type-only"],
        ["Shape", "type-only"],
        ["Erased", "type-only"],
        ["types.ts", "type-only"],
      ],
    );
    expect(
      result.sites("main.ts", "heritage").map(({ dep, target }) => [dep.kind, dep.usage, target]),
    ).toEqual([
      ["EXTENDS", "type-only", "Shape"],
      ["EXTENDS", "runtime", "Base"],
      ["IMPLEMENTS", "type-only", "Shape"],
    ]);
    expect(result.sites("main.ts", "import-type").map(({ target }) => target)).toEqual(["Shape"]);
    const typeReferences = result.sites("main.ts", "reference");
    expect(
      typeReferences
        .filter(({ owner }) => owner === "Query")
        .map(({ target, dep }) => [target, dep.usage]),
    ).toEqual([["Base", "type-only"]]);
    expect(
      result
        .sites("main.ts", "construct")
        .map(({ target, dep }) => [target, dep.status === "resolved" ? undefined : dep.reason]),
    ).toEqual([
      ["Base", undefined],
      ["unresolved", "type-only-binding"],
    ]);
  });

  it("binds JS and JSX components, overloaded functions and methods without confusing shadowed names", async () => {
    const result = await analyze({
      "view.jsx": `export const Panel = () => <section />;
export default function () { return <div />; }`,
      "lib.ts": `export function convert(s: string): string;
export function convert(n: number): number;
export function convert(value: number | string) { return value; }
export class Client { send() {} }
export class Alternate { send() {} }
export class Special extends Client {}`,
      "page.tsx": `import Banner, { Panel } from "./view";
import { Client, Special, convert } from "./lib";
export function Page() {
  new Client().send();
  new Special().send();
  convert("x");
  { const convert = () => 1; convert(); }
  return <div><Panel></Panel><Banner /></div>;
}`,
    });
    const calls = result.sites("page.tsx", "call");
    expect(calls.map(({ text, target, owner }) => [text, target, owner])).toEqual([
      ["new Client().send", "send", "Page"],
      ["new Special().send", "send", "Page"],
      ["convert", "convert", "Page"],
      ["convert", "convert", "Page"],
    ]);
    const targets = calls.map(
      ({ dep }) =>
        dep.status === "resolved" && result.symbols.find(({ id }) => id === dep.target.symbolId),
    );
    expect(targets[0] && targets[0].scope?.symbolKey).toBe(
      result.symbols.find(({ name }) => name === "Client")?.key,
    );
    expect(targets[0]).toEqual(targets[1]);
    expect(targets[2] && targets[2].range.start.line).toBe(3);
    expect(targets[3] && targets[3].path).toBe("page.tsx");
    expect(result.sites("page.tsx", "jsx").map(({ target, owner }) => [target, owner])).toEqual([
      ["Panel", "Page"],
      ["default", "Page"],
    ]);
  });

  it("follows circular imports and star exports, accepts a diamond to one target, and terminates alias loops", async () => {
    const result = await analyze({
      "a.ts": `import { b } from "./b"; export function a() { b(); a(); }`,
      "b.ts": `import { a } from "./a"; export function b() { a(); }`,
      "cycle-a.ts": `export * from "./cycle-b"; export * from "./a";`,
      "cycle-b.ts": `export * from "./cycle-a"; export { a } from "./a";`,
      "loop-a.ts": `export { loop } from "./loop-b";`,
      "loop-b.ts": `export { loop } from "./loop-a";`,
      "main.ts": `import { a, absent } from "./cycle-a"; import { loop } from "./loop-b"; a(); loop();`,
    });
    expect(result.sites("a.ts", "call").map(({ target }) => target)).toEqual(["b", "a"]);
    expect(result.sites("b.ts", "call").map(({ target }) => target)).toEqual(["a"]);
    expect(result.sites("main.ts", "import").map(({ target }) => target)).toEqual([
      "a",
      "unresolved",
      "unresolved",
    ]);
    expect(result.sites("main.ts", "call").map(({ target }) => target)).toEqual([
      "a",
      "unresolved",
    ]);
  });

  it("marks conflicting star exports and union methods ambiguous, while explicit exports override stars", async () => {
    const result = await analyze({
      "left.ts": "export function competing() {} export class Left { send() {} }",
      "right.ts": "export function competing() {} export class Right { send() {} }",
      "barrel.ts": `export * from "./left"; export * from "./right";`,
      "forward.ts": `export { competing as other } from "./barrel";`,
      "explicit.ts": `export * from "./barrel"; export { competing } from "./right";`,
      "main.ts": `import * as names from "./barrel";
import { other } from "./forward";
import { competing } from "./explicit";
import type { Left } from "./left";
import type { Right } from "./right";
export function caller(value: Left | Right) {
  names.competing(); other(); competing(); value.send();
}`,
    });
    expect(
      result.sites("forward.ts", "re-export").map(({ owner, target }) => [owner, target]),
    ).toEqual([
      ["other", "ambiguous"],
      [undefined, "ambiguous"],
    ]);
    const calls = result.sites("main.ts", "call");
    expect(calls.map(({ target }) => target)).toEqual([
      "ambiguous",
      "ambiguous",
      "competing",
      "ambiguous",
    ]);
    expect(calls[2].dep).toMatchObject({ target: { path: "right.ts" } });
    for (const { dep } of [calls[0], calls[1], calls[3]]) {
      expect(dep).toMatchObject({ status: "ambiguous", reason: "multiple-targets" });
      expect(dep).not.toHaveProperty("target");
    }
  });

  it("reports missing, external, unsafe and unindexed targets without following outside the tree", async () => {
    const result = await analyze({
      "tsconfig.json": JSON.stringify({
        compilerOptions: { paths: { "@local/*": ["./src/*"], "@escape": ["../../outside.ts"] } },
      }),
      "src/main.ts": `import "./empty";
import { x } from "./missing";
import { absent } from "./empty";
import { bad } from "./broken";
import { local } from "@local/missing";
import { escape } from "@escape";
import pkg from "third-party";
import * as fs from "node:fs";
x(); absent(); bad(); local(); escape(); pkg(); fs.readFile(); unknownCall();`,
      "src/empty.ts": "const ignored = 42;",
      "src/broken.ts": "export function bad( {",
      "node_modules/third-party/index.ts": "export default function hidden() {}",
    });
    expect(result.symbolFilesSkipped).toEqual(["src/broken.ts"]);
    expect(
      result
        .sites("src/main.ts", "import")
        .map(({ dep }) => (dep.status === "resolved" ? dep.target.path : dep.reason)),
    ).toEqual([
      "src/empty.ts",
      "missing-module",
      "missing-symbol",
      "unindexed-target",
      "missing-module",
      "outside-repository",
      "external-module",
      "external-module",
    ]);
    expect(result.sites("src/main.ts", "call").map(({ target }) => target)).toEqual([
      "unresolved",
      "unresolved",
      "unresolved",
      "unresolved",
      "unresolved",
      "external",
      "external",
      "unresolved",
    ]);
    expect(result.symbols.some(({ name }) => name === "hidden")).toBe(false);
  });

  it("records dynamic loading, computed access and calls through runtime bindings without speculative edges", async () => {
    const result = await analyze({
      "a.ts": "export function known() {}",
      "main.ts": `import * as api from "./a";
declare const key: string;
export function caller(fn: () => void) {
  fn(); api[key](); api(); (key ? api.known : fn)();
  import("./a"); import(key);
  require("./a"); require(key);
  let mutable = () => {}; mutable();
  const callback = api.known; callback();
}`,
    });
    expect(result.sites("main.ts", "call").map(({ target }) => target)).toEqual([
      "dynamic",
      "dynamic",
      "dynamic",
      "dynamic",
      "dynamic",
      "dynamic",
    ]);
    expect(result.sites("main.ts", "dynamic-import").map(({ target }) => target)).toEqual([
      "dynamic",
      "dynamic",
    ]);
    expect(result.sites("main.ts", "commonjs").map(({ target }) => target)).toEqual([
      "a.ts",
      "dynamic",
    ]);
    expect(
      result
        .sites("main.ts", "reference")
        .filter(({ target }) => target === "known")
        .map(({ text, owner }) => [text, owner]),
    ).toEqual([
      ["api.known", "caller"],
      ["api.known", "callback"],
      ["api.known", "caller"],
    ]);
  });

  it("honors NodeNext mode, package exports and repository-local workspace files", async () => {
    const result = await analyze({
      "tsconfig.json": JSON.stringify({ compilerOptions: { module: "NodeNext" } }),
      "package.json": JSON.stringify({
        name: "fixture-workspace",
        type: "module",
        exports: { "./lib": "./src/lib.js" },
      }),
      "src/lib.ts": "export const run = () => 1;",
      "src/main.ts": `import { run as fromPath } from "./lib.js";
import { run as fromPackage } from "fixture-workspace/lib";
fromPath(); fromPackage();`,
    });
    expect(result.sites("src/main.ts", "call").map(({ target }) => target)).toEqual(["run", "run"]);
  });

  it("reports unsupported CommonJS export bindings through named, default and namespace imports", async () => {
    const result = await analyze({
      "named.cjs": "exports.run = function run() {};",
      "default.cjs": "module.exports = function run() {};",
      "main.mts": `import namedDefault, { run } from "./named.cjs";
import legacy from "./default.cjs";
import * as named from "./named.cjs";
namedDefault.run(); run(); legacy(); named.run();`,
    });
    const imports = result.sites("main.mts", "import");
    expect(imports).toHaveLength(4);
    expect(imports[3].dep).toMatchObject({ status: "resolved", target: { path: "named.cjs" } });
    const calls = result.sites("main.mts", "call");
    expect(calls.map(({ text }) => text)).toEqual([
      "namedDefault.run",
      "run",
      "legacy",
      "named.run",
    ]);
    for (const { dep } of [...imports.slice(0, 3), ...calls]) {
      expect(dep).toMatchObject({ status: "unresolved", reason: "unsupported-syntax" });
      expect(dep).not.toHaveProperty("target");
    }
  });

  it("confirms cross-file calls only when the declaration supports the call form", async () => {
    const result = await analyze({
      "library.js": `export async function asyncFn() {}
export function* generator() {}
export function Ordinary() {}
export const expression = async function () {};
export const arrow = () => {};
export class Class { method() {} }`,
      "main.js": `import { asyncFn, generator, Ordinary, expression, arrow, Class } from "./library.js";
new asyncFn(); new generator(); new expression(); new arrow();
asyncFn(); generator(); expression(); arrow(); Class();
new Ordinary(); new Class(); new Class().method(); new (new Class().method)();`,
    });
    const constructs = result.sites("main.js", "construct");
    const calls = result.sites("main.js", "call");
    expect(constructs.map(({ text, target }) => [text, target])).toEqual([
      ["asyncFn", "unresolved"],
      ["generator", "unresolved"],
      ["expression", "unresolved"],
      ["arrow", "unresolved"],
      ["Ordinary", "Ordinary"],
      ["Class", "Class"],
      ["Class", "Class"],
      ["(new Class().method)", "unresolved"],
      ["Class", "Class"],
    ]);
    expect(calls.map(({ target }) => target)).toEqual([
      "asyncFn",
      "generator",
      "expression",
      "arrow",
      "unresolved",
      "method",
    ]);
    for (const { dep, target } of [...constructs, ...calls]) {
      if (target !== "unresolved") continue;
      expect(dep).toMatchObject({ status: "unresolved", reason: "incompatible-call-target" });
      expect(dep).not.toHaveProperty("target");
    }
  });

  it("keeps output deterministic across input order and pins all symbol endpoints to the requested revision", async () => {
    const tree = files({
      "b.ts": `import { entry } from "./a"; export const go = () => entry();`,
      "a.ts": "export const entry = () => 1;",
      "unknown.ts": "unknown();",
    });
    const first = await analyzer.resolveDependencies(tree, revision);
    const reversed = await analyzer.resolveDependencies([...tree].reverse(), revision);
    expect(JSON.stringify(reversed)).toBe(JSON.stringify(first));
    const later = await analyzer.resolveDependencies(tree, {
      ...revision,
      commitSha: "b".repeat(40),
    });
    expect(later.symbols.map(({ key }) => key)).toEqual(first.symbols.map(({ key }) => key));
    expect(later.symbols.map(({ id }) => id)).not.toEqual(first.symbols.map(({ id }) => id));
    for (const { source, status, target } of later.dependencies) {
      for (const endpoint of status === "resolved" ? [source, target] : [source]) {
        if (endpoint.symbolId) {
          expect(later.symbols.find(({ id }) => id === endpoint.symbolId)).toMatchObject({
            path: endpoint.path,
            commitSha: later.revision.commitSha,
          });
          expect(first.symbols.some(({ id }) => id === endpoint.symbolId)).toBe(false);
        }
      }
    }
  });

  it("keeps repository code inert and shares input validation and the worker slot with parsing", async () => {
    const temporary = mkdtempSync(join(tmpdir(), "impactlens-dependencies-"));
    const marker = join(temporary, "ran");
    try {
      const request = analyzer.resolveDependencies(
        files({
          "attack.ts": `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(marker)}, "executed");`,
          "package.json": JSON.stringify({ scripts: { postinstall: "exit 1" } }),
        }),
        revision,
      );
      await expect(analyzer.parse([])).rejects.toMatchObject({ code: "PARSER_BUSY" });
      const result = await request;
      expect(result.dependencies.some(({ status }) => status === "external")).toBe(true);
      expect(existsSync(marker)).toBe(false);
      await expect(
        analyzer.resolveDependencies(files({ "../escape.ts": "export {};" }), revision),
      ).rejects.toMatchObject({ code: "INVALID_SOURCE_TREE" });
      await expect(
        analyzer.resolveDependencies([], { ...revision, commitSha: "short" }),
      ).rejects.toMatchObject({ code: "INVALID_REVISION" });
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  });

  it("rejects dependency record and byte overflow and releases the parsing slot", async () => {
    await expect(
      analyzer.resolveDependencies(
        files({
          "x.ts": `function x() {}\n${"x();".repeat(parserLimits.maxDependencies + 1)}`,
        }),
        revision,
      ),
    ).rejects.toMatchObject({
      code: "PARSER_LIMIT",
      limit: {
        resource: "dependency-records",
        observed: parserLimits.maxDependencies + 1,
        maximum: parserLimits.maxDependencies,
      },
    });
    const longPath = `${"x".repeat(900)}.ts`;
    await expect(
      analyzer.resolveDependencies(
        files({
          [longPath]: `function needed() {}\n${"needed();\n".repeat(5_000)}`,
        }),
        revision,
      ),
    ).rejects.toMatchObject({
      code: "PARSER_LIMIT",
      limit: { resource: "dependency-bytes", maximum: parserLimits.maxDependencyBytes },
    });
    await expect(analyzer.resolveDependencies([], revision)).resolves.toMatchObject({
      dependencies: [],
    });
  });
});

it("resolves workspace references, nested aliases and literal local require without scripts", async () => {
  const result = await analyzer.resolveDependencies(
    files({
      "tsconfig.json":
        '{"files":[],"references":[{"path":"./packages/app"},{"path":"./packages/lib/tsconfig.build.json"}]}',
      "packages/app/package.json": '{"name":"app"}',
      "packages/app/tsconfig.json":
        '{"include":["src"],"compilerOptions":{"paths":{"@lib/*":["../lib/src/*"]}}}',
      "packages/app/src/main.ts":
        'import { work } from "@lib/work"; work(); require("../../lib/src/work");',
      "packages/lib/tsconfig.build.json": '{"include":["src"]}',
      "packages/lib/src/work.ts": "export function work() {}",
    }),
    revision,
  );
  expect
    .soft(result.files.map(({ path }) => path))
    .toEqual(["packages/app/src/main.ts", "packages/lib/src/work.ts"]);
  expect(
    result.dependencies
      .filter((dependency) => dependency.status === "resolved")
      .map(({ kind, evidence, target }) => [kind, evidence.kind, target.path]),
  ).toContainEqual(["CALLS", "call", "packages/lib/src/work.ts"]);
  expect(
    result.dependencies
      .filter((dependency) => dependency.status === "resolved")
      .map(({ evidence, target }) => [evidence.kind, target]),
  ).toContainEqual(["commonjs", { path: "packages/lib/src/work.ts" }]);
});

it("keeps confirmed edges when repetitive uncertain sites exceed the old parser limit", async () => {
  const result = await analyzer.resolveDependencies(
    files({
      "calls.ts": `function local() {}\nlocal();\n${"unknown();\n".repeat(parserLimits.maxDependencies + 1)}`,
    }),
    revision,
  );
  expect(result.dependencies).toEqual(
    expect.arrayContaining([expect.objectContaining({ status: "resolved", kind: "CALLS" })]),
  );
  expect(result.dependencyEvidence).toMatchObject({
    confirmed: 1,
    uncertain: parserLimits.maxUncertainDependencies,
    omitted: parserLimits.maxDependencies + 1 - parserLimits.maxUncertainDependencies,
  });
});

it("loads a literal require target for a TypeScript root and respects shadowing and the repository boundary", async () => {
  const result = await analyze({
    "tsconfig.json": '{"files":["pkg/entry.cts"]}',
    "pkg/entry.cts": `
require("../live");
require("../types");
require("../../repository/live");
require("/repository/live");
require(name);
function shadow(require: (value: string) => void) { require("../hidden"); }
`,
    "live.ts": "export const live = 1;",
    "types.d.ts": "export declare const erased: number;",
    "hidden.ts": "export const hidden = 1;",
  });
  expect(result.files).toEqual(
    expect.arrayContaining([expect.objectContaining({ path: "live.ts", root: false })]),
  );
  expect(result.files.map(({ path }) => path)).not.toContain("hidden.ts");
  expect(
    result
      .sites("pkg/entry.cts", "commonjs")
      .map(({ target, dep }) => (dep.status === "unresolved" ? dep.reason : target)),
  ).toEqual([
    "live.ts",
    "unsupported-resolution",
    "outside-repository",
    "outside-repository",
    "dynamic",
  ]);
});
