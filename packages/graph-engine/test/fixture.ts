import { createHash } from "node:crypto";

import type { SourceRange, SourceSymbol, StaticDependency } from "@impactlens/code-analyzer";

import type { DependencyGraphScope } from "../src/index.js";

export const fixtureScope: DependencyGraphScope = {
  repositoryId: "day16-fixture",
  commitSha: "a".repeat(40),
  symbolAnalyzerVersion: "fixture-symbols-v1",
  dependencyAnalyzerVersion: "fixture-dependencies-v1",
  configHash: "0".repeat(64),
};

export function span(offset: number): SourceRange {
  return {
    start: { offset, line: 1, column: offset + 1 },
    end: { offset: offset + 1, line: 1, column: offset + 2 },
  };
}

function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export function graphFixture(scope = fixtureScope) {
  const { repositoryId, commitSha, symbolAnalyzerVersion, dependencyAnalyzerVersion } = scope;
  const revision = { repositoryId, commitSha };
  const files = [
    { path: "a.ts", language: "typescript" },
    { path: "b.ts", language: "typescript" },
    { path: "types.ts", language: "typescript" },
    { path: "empty.ts", language: "typescript" },
    { path: "broken.ts", language: "typescript" },
    { path: "a.py", language: "python" },
    { path: "a.java", language: "java" },
  ];
  const symbols: SourceSymbol[] = files
    .filter(({ path }) => path !== "empty.ts" && path !== "broken.ts")
    .map(({ path, language }) => {
      const key = hash(JSON.stringify([repositoryId, path]));
      return {
        ...revision,
        analyzerVersion: symbolAnalyzerVersion,
        id: hash(JSON.stringify([commitSha, symbolAnalyzerVersion, key])),
        key,
        path,
        language,
        name: path === "a.ts" ? "a\0\ud800" : path.split(".")[0],
        kind: path === "types.ts" ? "interface" : "function",
        scope: null,
        range: span(0),
        exports: path === "types.ts" ? [{ name: "T", typeOnly: true }] : [],
      };
    });
  const [a, b, type] = symbols.map(({ path, id }) => ({ path, symbolId: id }));
  const dependencies: StaticDependency[] = [
    {
      kind: "CALLS",
      usage: "runtime",
      source: a,
      target: b,
      evidence: { kind: "call", range: span(10) },
      status: "resolved",
    },
    {
      kind: "CALLS",
      usage: "runtime",
      source: a,
      target: b,
      evidence: { kind: "call", range: span(20) },
      status: "resolved",
    },
    {
      kind: "CALLS",
      usage: "runtime",
      source: b,
      target: a,
      evidence: { kind: "call", range: span(30) },
      status: "resolved",
    },
    {
      kind: "CALLS",
      usage: "runtime",
      source: a,
      target: a,
      evidence: { kind: "call", range: span(40) },
      status: "resolved",
    },
    {
      kind: "REFERENCES",
      usage: "type-only",
      source: a,
      target: type,
      evidence: { kind: "reference", range: span(50) },
      status: "resolved",
    },
    {
      kind: "IMPORTS",
      usage: "runtime",
      source: { path: a.path },
      target: { path: b.path },
      evidence: { kind: "import", range: span(60) },
      status: "resolved",
    },
    {
      kind: "IMPORTS",
      usage: "runtime",
      source: { path: a.path },
      evidence: { kind: "import", range: span(70) },
      status: "unresolved",
      reason: "missing-module",
    },
    {
      kind: "IMPORTS",
      usage: "runtime",
      source: { path: b.path },
      evidence: { kind: "import", range: span(80) },
      status: "external",
      reason: "external-module",
    },
    {
      kind: "CALLS",
      usage: "runtime",
      source: a,
      evidence: { kind: "call", range: span(90) },
      status: "dynamic",
      reason: "runtime-expression",
    },
    {
      kind: "CALLS",
      usage: "runtime",
      source: b,
      evidence: { kind: "call", range: span(100) },
      status: "ambiguous",
      reason: "multiple-targets",
    },
  ];
  return {
    files,
    symbols,
    dependencies,
    revision,
    analyzerVersion: symbolAnalyzerVersion,
    dependencyAnalyzerVersion,
    symbolFilesSkipped: ["broken.ts"],
  };
}
