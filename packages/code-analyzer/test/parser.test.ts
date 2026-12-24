import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

import { createTypeScriptProject } from "../src/compiler-project.js";
import { identifyRoutesWithCompilerQueue, typeScriptAnalyzer } from "./compiled-analyzer.js";
import type { LanguageAnalyzer, RepositoryFile } from "../src/index.js";
import { parserLimits } from "../src/repository-files.js";

const analyzer: LanguageAnalyzer = typeScriptAnalyzer;
const parse = typeScriptAnalyzer.parse;
const testTimeout = 2 * parserLimits.timeoutMs + 5_000;

function fixture(name: string): RepositoryFile[] {
  const root = fileURLToPath(new URL(`./fixtures/${name}/`, import.meta.url));
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".fixture"))
    .map((entry) => {
      const file = join(entry.parentPath, entry.name);
      return {
        path: relative(root, file).slice(0, -".fixture".length),
        text: readFileSync(file, "utf8"),
      };
    });
}

describe("TypeScript Compiler API foundation", { timeout: testTimeout }, () => {
  it("classifies JS/JSX, TS/TSX, and Node module variants through the analyzer interface", () => {
    const paths = ["a.js", "a.jsx", "a.ts", "a.tsx", "a.d.ts", "a.mts", "a.cts", "a.mjs", "a.cjs"];
    expect(paths.every((path) => analyzer.supports(path))).toBe(true);
    expect(
      ["tsconfig.json", "script.py", "Class.java", "a.ts.txt"].some((path) =>
        analyzer.supports(path),
      ),
    ).toBe(false);
  });

  it("builds a Program from mixed fixture files and loads relative and aliased imports from the tree", async () => {
    const files = fixture("mixed");
    const result = await parse(files);
    expect(result).toEqual({
      config: { path: "tsconfig.json", status: "loaded" },
      diagnostics: [],
      diagnosticsTruncated: false,
      files: [
        {
          path: "shared/helper.js",
          language: "javascript",
          jsx: false,
          declaration: false,
          root: false,
        },
        {
          path: "shared/value.ts",
          language: "typescript",
          jsx: false,
          declaration: false,
          root: false,
        },
        {
          path: "src/legacy.js",
          language: "javascript",
          jsx: false,
          declaration: false,
          root: true,
        },
        {
          path: "src/types.d.ts",
          language: "typescript",
          jsx: false,
          declaration: true,
          root: true,
        },
        { path: "src/view.tsx", language: "typescript", jsx: true, declaration: false, root: true },
        {
          path: "src/widget.jsx",
          language: "javascript",
          jsx: true,
          declaration: false,
          root: true,
        },
      ],
    });
    expect(await parse([...files].reverse())).toEqual(result);
  });

  it("keeps actual compiler ASTs for subsequent analyzer work", () => {
    const { program } = createTypeScriptProject(fixture("mixed"));
    expect(program.getCompilerOptions()).toMatchObject({ allowJs: true, noEmit: true });
    const jsx = program.getSourceFile("/repository/src/widget.jsx");
    expect(jsx?.impliedNodeFormat).toBe(ts.ModuleKind.ESNext);
    const firstStatement = jsx?.statements[0];
    expect(firstStatement && ts.isVariableStatement(firstStatement)).toBe(true);
    if (firstStatement && ts.isVariableStatement(firstStatement)) {
      const initializer = firstStatement.declarationList.declarations[0].initializer;
      expect(initializer && ts.isJsxElement(initializer)).toBe(true);
    }
  });

  it("uses jsconfig when tsconfig is absent and preserves an explicit file list", async () => {
    const files = [
      { path: "a.js", text: "export const a = 1;" },
      { path: "b.ts", text: "export const b = 2;" },
      { path: "jsconfig.json", text: '{ "files": ["a.js"] }' },
    ];
    const result = await parse(files);
    expect(result.config).toEqual({ path: "jsconfig.json", status: "loaded" });
    expect(result.files.map(({ path }) => path)).toEqual(["a.js"]);
    expect(result.diagnostics).toEqual([]);

    const tsconfig = { path: "tsconfig.json", text: '{ "files": ["b.ts"] }' };
    const both = await parse([...files, tsconfig]);
    expect(both.config?.path).toBe("tsconfig.json");
    expect(both.files.map(({ path }) => path)).toEqual(["b.ts"]);
  });

  it("uses every supported source as a root without config and ignores other languages", async () => {
    const result = await analyzer.parse([
      { path: "main.mjs", text: "export const main = true;" },
      { path: "src/main.cts", text: "export const main: boolean = true;" },
      { path: "other.py", text: "raise Exception()" },
      { path: "Other.java", text: "class Other {}" },
    ]);
    expect(result).toMatchObject({
      config: null,
      diagnostics: [],
      files: [
        { path: "main.mjs", language: "javascript" },
        { path: "src/main.cts", language: "typescript" },
      ],
    });
  });

  it("returns a valid empty program for trees without supported files", async () => {
    await expect(parse([{ path: "README.md", text: "# Empty" }])).resolves.toEqual({
      config: null,
      files: [],
      diagnostics: [],
      diagnosticsTruncated: false,
    });
  });

  it("returns syntax diagnostics with one-based locations and keeps valid and malformed files", async () => {
    const result = await parse(fixture("malformed"));
    expect(result.files.map(({ path }) => path)).toEqual(["broken.jsx", "broken.ts", "ok.tsx"]);
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([
        { phase: "syntax", code: 1109, severity: "error", path: "broken.ts", line: 2, column: 23 },
        expect.objectContaining({ phase: "syntax", path: "broken.jsx" }),
      ]),
    );
    expect(JSON.stringify(result)).not.toContain("untrusted-source-text");
    expect(result.diagnostics.some(({ path }) => path === "ok.tsx")).toBe(false);
  });

  it("reports malformed config and falls back to supported source roots", async () => {
    const result = await parse([
      { path: "tsconfig.json", text: '{ "files": ["untrusted-config-text" }' },
      { path: "src/main.ts", text: "export const main = true;" },
    ]);
    expect(result.config).toEqual({ path: "tsconfig.json", status: "fallback" });
    expect(result.files).toEqual([expect.objectContaining({ path: "src/main.ts", root: true })]);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        phase: "configuration",
        severity: "error",
        path: "tsconfig.json",
        line: 1,
      }),
    ]);
    expect(JSON.stringify(result)).not.toContain("untrusted-config-text");
  });

  it("reports missing and cyclic config inheritance without losing valid roots", async () => {
    const result = await parse([
      {
        path: "tsconfig.json",
        text: '{ "extends": ["./config", "./missing"], "include": ["src"] }',
      },
      { path: "config.json", text: '{ "extends": "./tsconfig.json" }' },
      { path: "src/main.ts", text: "export const main = true;" },
    ]);
    expect(result.files.map(({ path }) => path)).toEqual(["src/main.ts"]);
    expect(result.diagnostics.map(({ code }) => code)).toEqual(
      expect.arrayContaining([18000, 6053]),
    );
  });

  it("reports invalid compiler options and missing explicit inputs", async () => {
    const result = await parse([
      {
        path: "tsconfig.json",
        text: '{ "files": ["main.ts", "missing.ts"], "compilerOptions": { "private-setting": true } }',
      },
      { path: "main.ts", text: "export const main = true;" },
    ]);
    expect(result.files.map(({ path }) => path)).toEqual(["main.ts"]);
    expect(result.diagnostics.map(({ code }) => code)).toEqual(
      expect.arrayContaining([5023, 6053]),
    );
    expect(JSON.stringify(result)).not.toContain("private-setting");
  });
});

describe("compiler safety and resource limits", { timeout: testTimeout }, () => {
  it("uses only virtual files for config inheritance and module resolution", async () => {
    const directory = mkdtempSync(join(tmpdir(), "impactlens-parser-test-"));
    try {
      const externalSource = join(directory, "outside.ts");
      const externalConfig = join(directory, "outside.json");
      writeFileSync(externalSource, "export const onDisk = true;");
      writeFileSync(externalConfig, '{ "files": [] }');
      const files: RepositoryFile[] = [
        {
          path: "tsconfig.json",
          text: JSON.stringify({ extends: externalConfig, include: ["src"] }),
        },
        {
          path: "src/main.ts",
          text: `import "${externalSource}"; import "typescript"; import "untrusted";`,
        },
        {
          path: "node_modules/untrusted/index.ts",
          text: "throw new Error('dependency executed');",
        },
      ];
      const result = await parse(files);
      expect(result.files.map(({ path }) => path)).toEqual(["src/main.ts"]);
      expect(result.diagnostics).toEqual([
        expect.objectContaining({ phase: "configuration", code: 5083 }),
      ]);
      expect(JSON.stringify(result)).not.toContain(directory);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("treats scripts, plugins and source as text and follows local project references", async () => {
    const directory = mkdtempSync(join(tmpdir(), "impactlens-parser-test-"));
    try {
      const marker = join(directory, "executed");
      const sideEffect = `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "executed");`;
      const result = await parse([
        {
          path: "package.json",
          text: JSON.stringify({ type: "module", scripts: { postinstall: "node main.js" } }),
        },
        {
          path: "tsconfig.json",
          text: JSON.stringify({
            files: ["main.js"],
            references: [{ path: "./sub" }],
            compilerOptions: { plugins: [{ name: "./plugin.js" }], traceResolution: true },
          }),
        },
        { path: "main.js", text: sideEffect },
        { path: "plugin.js", text: sideEffect },
        { path: "sub/tsconfig.json", text: '{ "files": ["nested.ts"] }' },
        { path: "sub/nested.ts", text: "export const nested = true;" },
      ]);
      expect(result.files.map(({ path }) => path)).toEqual(["main.js", "sub/nested.ts"]);
      expect(result.diagnostics).toContainEqual({
        phase: "configuration",
        code: "COMPILER_PLUGINS_IGNORED",
        severity: "warning",
        path: "tsconfig.json",
      });
      expect(existsSync(marker)).toBe(false);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each([
    "../escape.ts",
    "/absolute.ts",
    "dir\\source.ts",
    "C:/source.ts",
    "a/../source.ts",
    "a//source.ts",
    "a\n.ts",
  ])("rejects unsafe input paths (%s) with a fixed error", async (path) => {
    await expect(parse([{ path, text: "private payload" }])).rejects.toMatchObject({
      code: "INVALID_SOURCE_TREE",
      message: "The analyzer requires unique, safe repository paths and UTF-8 text.",
    });
  });

  it("rejects duplicate and conflicting paths and binary text", async () => {
    for (const inputs of [
      ["a.ts", "a.ts"],
      ["a.ts/child.js", "a.ts"],
    ]) {
      await expect(parse(inputs.map((path) => ({ path, text: "" })))).rejects.toMatchObject({
        code: "INVALID_SOURCE_TREE",
      });
    }
    await expect(parse([{ path: "a.ts", text: "binary\0data" }])).rejects.toMatchObject({
      code: "INVALID_SOURCE_TREE",
    });
  });

  it("enforces file count, path depth, UTF-8 byte, config and aggregate limits before parsing", async () => {
    const largeSource = "x".repeat(parserLimits.maxFileBytes);
    const oversizedInputs = [
      Array.from({ length: parserLimits.maxFiles + 1 }, (_, i) => ({
        path: `${String(i)}.ts`,
        text: "",
      })),
      [{ path: "a/".repeat(parserLimits.maxPathSegments) + "b.ts", text: "" }],
      [{ path: "行".repeat(parserLimits.maxPathBytes / 2) + ".ts", text: "" }],
      [{ path: "file.ts", text: "é".repeat(parserLimits.maxFileBytes / 2 + 1) }],
      [{ path: "tsconfig.json", text: " ".repeat(parserLimits.maxJsonBytes + 1) }],
      Array.from({ length: parserLimits.maxTreeBytes / parserLimits.maxFileBytes + 1 }, (_, i) => ({
        path: `${String(i)}.ts`,
        text: largeSource,
      })),
    ];
    for (const files of oversizedInputs) {
      await expect(parse(files)).rejects.toMatchObject({ code: "PARSER_LIMIT" });
    }
  });

  it("bounds emitted diagnostics while retaining the source inventory", async () => {
    const result = await parse([
      { path: "a.ts", text: "let broken = ;\n".repeat(parserLimits.maxDiagnostics + 5) },
      { path: "b.ts", text: "export const ok = true;" },
    ]);
    expect(result.files.map(({ path }) => path)).toEqual(["a.ts", "b.ts"]);
    expect(result.diagnosticsTruncated).toBe(true);
    expect(result.diagnostics).toHaveLength(parserLimits.maxDiagnostics);
  });

  it("rejects overlapping parser calls and accepts a later call", async () => {
    const first = parse([]);
    await expect(parse([])).rejects.toMatchObject({ code: "PARSER_BUSY" });
    await first;
    await expect(parse([])).resolves.toMatchObject({ files: [] });
  });

  it("terminates the compiler at the wall deadline and releases its slot", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const pending = parse([{ path: "main.ts", text: "export const main = true;" }]);
      const timedOut = expect(pending).rejects.toMatchObject({ code: "PARSER_TIMEOUT" });
      vi.advanceTimersByTime(parserLimits.timeoutMs);
      await timedOut;
    } finally {
      vi.useRealTimers();
    }
    await expect(parse([])).resolves.toMatchObject({ files: [] });
  });

  it("hands a timed-out compiler slot to a waiting revision with its own deadline", async () => {
    const revision = { repositoryId: "fixture", commitSha: "a".repeat(40) };
    const files = [{ path: "main.ts", text: "export const main = true;" }];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const active = identifyRoutesWithCompilerQueue(files, revision);
    const waiting = identifyRoutesWithCompilerQueue(files, revision);
    try {
      const timedOut = expect(active).rejects.toMatchObject({ code: "PARSER_TIMEOUT" });
      vi.advanceTimersByTime(parserLimits.timeoutMs);
      // Restore the real clock before the first thread exits and hands off the slot.
      vi.useRealTimers();
      await timedOut;
    } finally {
      vi.useRealTimers();
      await expect(waiting).resolves.toMatchObject({ revision, files: [{ path: "main.ts" }] });
    }
  });

  it("bounds the compiler queue and releases each slot in order after input errors", async () => {
    const revision = { repositoryId: "fixture", commitSha: "a".repeat(40) };
    const active = identifyRoutesWithCompilerQueue([], revision);
    const order: number[] = [];
    const waiting = Array.from({ length: 7 }, async (_, index) => {
      // Reject during input validation so only the active request needs a compiler thread.
      await expect(
        identifyRoutesWithCompilerQueue([{ path: "../invalid.ts", text: "" }], revision),
      ).rejects.toMatchObject({ code: "INVALID_SOURCE_TREE" });
      order.push(index);
    });
    await expect(identifyRoutesWithCompilerQueue([], revision)).rejects.toMatchObject({
      code: "PARSER_BUSY",
    });
    await Promise.all([active, ...waiting]);
    expect(order).toEqual([0, 1, 2, 3, 4, 5, 6]);
    await expect(parse([])).resolves.toMatchObject({ files: [] });
  });
});

it("bounds nested config selection and diagnoses unsafe aliases and project references", async () => {
  const files = [
    {
      path: "tsconfig.json",
      text: '{"files":[],"references":[{"path":"./pkg00"},{"path":"../repository/pkg31"},{"path":"./missing"}]}',
    },
    ...Array.from({ length: 34 }, (_, index) => {
      const dir = `pkg${String(index).padStart(2, "0")}`;
      return [
        {
          path: `${dir}/tsconfig.json`,
          text:
            index === 0
              ? '{"include":["a.ts"],"references":[{"path":".."}],"compilerOptions":{"paths":{"@escape":["../../outside"]}}}'
              : '{"include":["a.ts"]}',
        },
        { path: `${dir}/a.ts`, text: "export {};" },
      ];
    }).flat(),
  ];
  const result = await parse(files);
  expect(result.files).toHaveLength(31);
  expect(result.files.some(({ path }) => path.startsWith("pkg31/"))).toBe(false);
  expect(result.diagnostics).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ code: "PROJECT_SELECTION_LIMIT" }),
      expect.objectContaining({ code: "PROJECT_REFERENCE_CYCLE", path: "tsconfig.json" }),
      expect.objectContaining({ code: "PROJECT_REFERENCE_UNAVAILABLE", path: "tsconfig.json" }),
      expect.objectContaining({
        code: "PROJECT_ALIAS_OUTSIDE_REPOSITORY",
        path: "pkg00/tsconfig.json",
      }),
    ]),
  );
  expect(await parse([...files].reverse())).toEqual(result);
});
