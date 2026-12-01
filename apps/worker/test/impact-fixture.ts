import { createHash } from "node:crypto";

import type { SourceRange, SourceSymbol, StaticDependency } from "@impactlens/code-analyzer";
import type { DependencyGraphScope } from "@impactlens/graph-engine";

import type { DiffHunk, ExactDiff, FileVersion, TreeChange } from "../src/diff-types.js";

type Declaration = [
  path: string,
  name: string,
  firstLine: number,
  endLine?: number,
  endColumn?: number,
];
type Link = [source: string, target: string, line: number, usage?: "type-only"];

function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function span(first: number, last = first, endColumn = 11): SourceRange {
  return {
    start: { line: first, column: 1, offset: (first - 1) * 100 },
    end: { line: last, column: endColumn, offset: (last - 1) * 100 + endColumn - 1 },
  };
}

const common: Declaration[] = [
  ["caller.ts", "caller", 2],
  ["upstream.ts", "upstream", 2],
  ["type-client.ts", "typeClient", 2],
  ["removed-client.ts", "removedClient", 2],
];

function revision(scope: DependencyGraphScope, declarations: Declaration[], links: Link[]) {
  const language = "typescript";
  const { repositoryId, commitSha, symbolAnalyzerVersion, dependencyAnalyzerVersion } = scope;
  const symbols: SourceSymbol[] = [...common, ...declarations].map(
    ([path, name, line, endLine, endColumn]) => {
      const key = hash(JSON.stringify([repositoryId, path, name]));
      return {
        repositoryId,
        commitSha,
        analyzerVersion: symbolAnalyzerVersion,
        id: hash(JSON.stringify([commitSha, symbolAnalyzerVersion, key])),
        key,
        path,
        name,
        language,
        kind: "function",
        scope: null,
        exports: [],
        range: span(line, endLine, endColumn),
      };
    },
  );
  function endpoint(name: string) {
    if (name.endsWith(".ts")) return { path: name };
    const symbol = symbols.find((entry) => entry.name === name);
    if (!symbol) throw new Error(`Invalid fixture label ${name}`);
    return { path: symbol.path, symbolId: symbol.id };
  }
  const dependencies: StaticDependency[] = links.map(([source, target, line, usage]) => ({
    status: "resolved",
    source: endpoint(source),
    target: endpoint(target),
    kind: source.endsWith(".ts") ? "IMPORTS" : usage ? "REFERENCES" : "CALLS",
    usage: usage ?? "runtime",
    evidence: {
      kind: source.endsWith(".ts") ? "import" : usage ? "reference" : "call",
      range: span(line),
    },
  }));
  const paths = [
    ...symbols.map(({ path }) => path),
    ...links.flatMap(([source, target]) => [endpoint(source).path, endpoint(target).path]),
  ];
  return {
    revision: { repositoryId, commitSha },
    analyzerVersion: symbolAnalyzerVersion,
    dependencyAnalyzerVersion,
    files: [...new Set(paths)].map((path) => ({ path, language })),
    symbols,
    dependencies,
    symbolFilesSkipped: [],
  };
}

export function fileVersion(path: string, marker: string): FileVersion {
  return { path, objectId: marker.repeat(40), mode: "100644", bytes: 500 };
}

export function changedFile(change: TreeChange, hunks: DiffHunk[] = []) {
  return {
    ...change,
    lines: {
      status: "available",
      additions: hunks.reduce((total, { new: range }) => total + range.count, 0),
      deletions: hunks.reduce((total, { old }) => total + old.count, 0),
      hunks,
    },
    analysis: { status: "eligible" },
  } as const;
}

export function comparisonFixture(repo = "day17-fixture") {
  const repositoryUrl = `https://github.com/impactlens/${repo}`;
  const baseSha = "a".repeat(40);
  const headSha = "b".repeat(40);
  const baseScope = {
    repositoryId: repositoryUrl,
    commitSha: baseSha,
    symbolAnalyzerVersion: "fixture-symbols-v1",
    dependencyAnalyzerVersion: "fixture-dependencies-v1",
    configHash: "0".repeat(64),
  };
  const headScope = { ...baseScope, commitSha: headSha, configHash: "1".repeat(64) };
  const base = revision(
    baseScope,
    [
      ["service.ts", "survivor", 2, 5],
      ["service.ts", "untouched", 7, 8, 1],
      ["service.ts", "removed", 8, 9],
      ["retired.ts", "retired", 1],
      ["moved.ts", "moved", 1],
      ["edited.ts", "adjacent", 2],
      ["edited.ts", "edited", 3],
    ],
    [
      ["removedClient", "removed", 3],
      ["uses-retired.ts", "retired.ts", 1],
      ["uses-old-name.ts", "moved.ts", 1],
    ],
  );
  const head = revision(
    headScope,
    [
      ["service.ts", "survivor", 2, 4],
      ["service.ts", "untouched", 6, 7, 1],
      ["new-name.ts", "moved", 1],
      ["added.ts", "addition", 1],
      ["edited.ts", "adjacent", 2],
      ["edited.ts", "edited", 3, 4],
    ],
    [
      ["caller", "survivor", 3],
      ["upstream", "caller", 4],
      ["typeClient", "survivor", 2, "type-only"],
      ["imports-service.ts", "service.ts", 1],
    ],
  );
  const diff: ExactDiff = {
    repositoryUrl,
    baseSha,
    headSha,
    complete: true,
    files: [
      changedFile(
        {
          kind: "modified",
          old: fileVersion("service.ts", "1"),
          new: fileVersion("service.ts", "2"),
        },
        [
          { old: { start: 3, count: 1 }, new: { start: 2, count: 0 } },
          { old: { start: 8, count: 2 }, new: { start: 6, count: 0 } },
        ],
      ),
      changedFile({ kind: "deleted", old: fileVersion("retired.ts", "3"), new: null }, [
        { old: { start: 1, count: 1 }, new: { start: 0, count: 0 } },
      ]),
      changedFile({
        kind: "renamed",
        old: fileVersion("moved.ts", "4"),
        new: fileVersion("new-name.ts", "4"),
        similarity: 100,
      }),
      changedFile({ kind: "added", old: null, new: fileVersion("added.ts", "5") }, [
        { old: { start: 0, count: 0 }, new: { start: 1, count: 1 } },
      ]),
      changedFile(
        {
          kind: "modified",
          old: fileVersion("edited.ts", "6"),
          new: fileVersion("edited.ts", "7"),
        },
        [{ old: { start: 2, count: 0 }, new: { start: 3, count: 1 } }],
      ),
    ],
  };
  return { diff, baseScope, headScope, base, head };
}
