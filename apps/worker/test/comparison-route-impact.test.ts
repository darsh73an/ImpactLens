import { buildDependencyGraph } from "@impactlens/graph-engine";
import { beforeAll, expect, it } from "vitest";

import type { RepositoryFile } from "@impactlens/code-analyzer";
import { typeScriptAnalyzer } from "../../../packages/code-analyzer/test/compiled-analyzer.js";
import { routeFixture, routeIdentity } from "../../../packages/code-analyzer/test/day18-fixture.js";
import { analyzeComparisonRouteImpact } from "../src/comparison-route-impact.js";
import type { ExactDiff } from "../src/diff-types.js";
import { changedFile, fileVersion } from "./impact-fixture.js";

const repositoryUrl = "https://github.com/impactlens/day18-fixture";
const baseSha = "a".repeat(40);
const headSha = "b".repeat(40);
const legacy = "src/app/api/legacy/route.ts";
const pages = "src/pages/api/files/[[...parts]].js";
const renamedPages = "src/pages/api/archive/[[...parts]].js";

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
      [{ old: { start: 2, count: 1 }, new: { start: 2, count: 1 } }],
    ),
    changedFile(
      {
        kind: "modified",
        old: fileVersion("server.js", "3"),
        new: fileVersion("server.js", "4"),
      },
      [{ old: { start: 10, count: 1 }, new: { start: 9, count: 0 } }],
    ),
    changedFile({ kind: "deleted", old: fileVersion(legacy, "5"), new: null }, [
      { old: { start: 1, count: 1 }, new: { start: 0, count: 0 } },
    ]),
    changedFile({
      kind: "renamed",
      old: fileVersion(pages, "6"),
      new: fileVersion(renamedPages, "6"),
      similarity: 100,
    }),
  ],
};

async function prepare(files: readonly RepositoryFile[], commitSha: string) {
  const index = await typeScriptAnalyzer.identifyRoutes(files, {
    repositoryId: repositoryUrl,
    commitSha,
  });
  const graph = buildDependencyGraph(
    {
      ...index.revision,
      symbolAnalyzerVersion: index.analyzerVersion,
      dependencyAnalyzerVersion: index.dependencyAnalyzerVersion,
      configHash: "0".repeat(64),
    },
    index,
  );
  return { graph, index };
}

let base: Awaited<ReturnType<typeof prepare>>;
let head: Awaited<ReturnType<typeof prepare>>;
beforeAll(async () => {
  base = await prepare(routeFixture, baseSha);
  head = await prepare(
    routeFixture
      .filter(({ path }) => path !== legacy)
      .map(({ path, text }) => ({
        path: path === pages ? renamedPages : path,
        text: text.replace('app.get("/gone", steady);\n', "").replace('"before"', '"after"'),
      })),
    headSha,
  );
});

function run(input = diff, options?: Parameters<typeof analyzeComparisonRouteImpact>[3]) {
  return analyzeComparisonRouteImpact(
    input,
    { base: base.graph, head: head.graph },
    { base: base.index, head: head.index },
    options,
  );
}

it("matches all labelled impacts and retains exact evidence for shared handlers, deleted routes and renames", () => {
  const result = run();
  expect(result.impact.complete).toBe(true);
  const label = ({ route, status, handlerImpact }: (typeof result.routes.head.findings)[number]) =>
    [routeIdentity(route), status, handlerImpact ? (handlerImpact.path?.distance ?? 0) : "-"].join(
      " ",
    );
  expect(result.routes.base.findings.map(label).sort()).toEqual([
    // The unchanged dynamic GET in server.js can still match /gone.
    "express GET /gone indeterminate -",
    "next-app DELETE /api/legacy removed 0",
    "next-pages unspecified /api/files/[[...parts]] removed 0",
  ]);
  expect(result.routes.head.findings.map(label).sort()).toEqual([
    "express GET /alt/items/:id observed 1",
    "express GET /shared observed 1",
    "express GET /v1/items/:id observed 1",
    "express PATCH /v1/items/:id observed 1",
    "express POST /inline observed 2",
    "express POST /shared observed 1",
    "next-app GET /api/items/[id] observed 1",
    "next-app POST /api/items/[id] observed 2",
    "next-pages unspecified /api/archive/[[...parts]] observed 0",
  ]);
  const inline = result.routes.head.findings.find(({ route }) => route.path === "/inline");
  expect(inline?.handlerImpact?.change).toEqual({
    base: { path: "service.ts", range: { start: 2, count: 1 } },
    head: { path: "service.ts", range: { start: 2, count: 1 } },
  });
  expect(
    inline?.handlerImpact?.path?.steps.map(({ sourcePath, edge }) => [
      sourcePath,
      edge.evidence.range.start.line,
      edge.kind,
    ]),
  ).toEqual([
    ["handlers.ts", 2, "CALLS"],
    ["server.js", 10, "CALLS"],
  ]);
  expect(
    result.routes.head.findings.find(
      ({ route }) => route.method === "PATCH" && route.path.startsWith("/v1"),
    )?.handlerImpact?.handler.role,
  ).toBe("middleware");
  expect(
    result.routes.base.findings.find(({ route }) => route.path === "/gone")?.registrationChanges,
  ).toMatchObject([{ side: "base", source: { path: "server.js" }, hunk: { start: 10, count: 1 } }]);
  expect(result.routes.head.observations.some(({ reason }) => reason === "unmounted-router")).toBe(
    true,
  );
  expect(result.impact.head.impact.scope.commitSha).toBe(headSha);
});

it("retains deterministic evidence under reordering and respects traversal depth", () => {
  const reversed = { ...diff, files: [...diff.files].reverse() };
  expect(JSON.stringify(run(reversed))).toEqual(JSON.stringify(run()));
  const result = run(diff, { limits: { maxDepth: 1 } });
  expect(result.impact.head.impact.limitsHit).toContain("depth");
  expect(result.routes.head.findings.some(({ route }) => route.path === "/inline")).toBe(false);
  expect(result.routes.base.findings.some(({ status }) => status === "removed")).toBe(true);
});

it("rejects a foreign route catalog and unknown handler symbol IDs", () => {
  const graphs = { base: base.graph, head: head.graph };
  for (const index of [
    base.index,
    { ...head.index, revision: { ...head.index.revision, repositoryId: "another" } },
    { ...head.index, routeAnalyzerVersion: "unmatched" },
    {
      ...head.index,
      routes: [
        {
          ...head.index.routes[0],
          handlers: [
            {
              ...head.index.routes[0].handlers[0],
              symbolId: base.index.routes[0].handlers[0].symbolId,
            },
          ],
        },
      ],
    },
  ])
    expect(() =>
      analyzeComparisonRouteImpact(diff, graphs, { base: base.index, head: index }),
    ).toThrow(/pinned dependency graph/);
});

it("preserves old-only mount and middleware edits, qualified by the source revision", async () => {
  const original = `import express from "express";
const app = express(), router = express.Router();
const auth = () => {};
const handler = () => {};
app.use("/v1", auth);
app.use("/v1", router);
router.get("/items", handler);
`;
  const source = "app.js";
  const moved = "main.js";
  const old = await prepare([{ path: source, text: original }], baseSha);
  const next = await prepare(
    [
      {
        path: moved,
        text: original.replace('app.use("/v1", auth);\n', ""),
      },
    ],
    headSha,
  );
  const files = [
    changedFile(
      {
        kind: "renamed",
        old: fileVersion(source, "1"),
        new: fileVersion(moved, "2"),
        similarity: 90,
      },
      [{ old: { start: 5, count: 1 }, new: { start: 4, count: 0 } }],
    ),
  ];
  const result = analyzeComparisonRouteImpact(
    { ...diff, files },
    { base: old.graph, head: next.graph },
    { base: old.index, head: next.index },
  );
  expect(result.routes.base.findings).toMatchObject([{ status: "observed" }]);
  expect(result.routes.head.findings).toMatchObject([
    {
      status: "observed",
      route: { path: "/v1/items", registration: { path: moved }, handlers: [{ role: "handler" }] },
      registrationChanges: [
        { side: "base", source: { path: source } },
        { side: "head", source: { path: moved } },
      ],
    },
  ]);
});

it("keeps a replacement with a dynamic path indeterminate and ignores type-only graph paths", async () => {
  const project = [
    { path: "model.ts", text: "export type Model = string;\n" },
    {
      path: "server.ts",
      text: `import express from "express";
import type { Model } from "./model";
const app = express();
function update(value: Model) { return value; }
function stable() {}
app.get("/fixed", stable);
app.post("/types", update);
`,
    },
  ];
  const old = await prepare(project, baseSha);
  const next = await prepare(
    project.map(({ path, text }) => ({
      path,
      text: text.replace("= string", "= number").replace('"/fixed"', "runtimePath"),
    })),
    headSha,
  );
  const files = [
    changedFile(
      {
        kind: "modified",
        old: fileVersion("model.ts", "1"),
        new: fileVersion("model.ts", "2"),
      },
      [{ old: { start: 1, count: 1 }, new: { start: 1, count: 1 } }],
    ),
    changedFile(
      {
        kind: "modified",
        old: fileVersion("server.ts", "3"),
        new: fileVersion("server.ts", "4"),
      },
      [{ old: { start: 6, count: 1 }, new: { start: 6, count: 1 } }],
    ),
  ];
  const result = analyzeComparisonRouteImpact(
    { ...diff, files },
    { base: old.graph, head: next.graph },
    { base: old.index, head: next.index },
  );
  expect(result.routes.base.findings).toMatchObject([
    { status: "indeterminate", route: { path: "/fixed" } },
  ]);
  expect(result.routes.head.findings).toEqual([]);
  expect(result.routes.head.observations).toMatchObject([
    { status: "dynamic", reason: "route-path" },
  ]);
  expect(
    result.impact.head.impact.affectedSymbols.some(
      ({ shortestPath }) => shortestPath.usage === "type-only",
    ),
  ).toBe(true);
});
