import { buildDependencyGraph } from "@impactlens/graph-engine";
import { analysisConfigHash } from "@impactlens/shared/analysis";

import type { RepositoryFile } from "@impactlens/code-analyzer";
import type { ReportRevision } from "../src/impact-report.js";

export const legacyRoute = "app/api/legacy/route.ts";
export const activeRoute = "app/api/current/route.ts";

const shared: RepositoryFile[] = [
  {
    path: "runtime.ts",
    text: 'import { value } from "./logic";\nexport function direct() { return value(); }\nexport function indirect() { return direct(); }\n',
  },
  { path: "types.ts", text: 'import type { Shape } from "./logic";\nexport type Alias = Shape;\n' },
  {
    path: "retired.ts",
    text: 'import { removed } from "./logic";\nexport function formerCaller() { return removed(); }\n',
  },
  {
    path: activeRoute,
    text: 'import { indirect } from "../../../runtime";\nexport function GET() { return indirect(); }\n',
  },
  { path: "left.ts", text: "export function competing() {}\n" },
  { path: "right.ts", text: "export function competing() {}\n" },
  { path: "barrel.ts", text: 'export * from "./left";\nexport * from "./right";\n' },
  {
    path: "uncertain.ts",
    text: 'import "./missing";\nimport "external-fixture";\nimport * as names from "./barrel";\nexport function load(path: string) { names.competing(); return import(path); }\n',
  },
  // The pipeline reads this inert metadata without running package scripts.
  {
    path: "package.json",
    text: '{"dependencies":{"next":"16.0.0"},"scripts":{"prepare":"exit 77"}}\n',
  },
];

const baseLogic =
  'export function value() { return 1; }\nexport function removed() { return 2; }\nexport interface Shape { "\\u0000": number; }\n';
const headLogic =
  'export function value() { return 3; }\nexport interface Shape { "\\u0000": string; }\n';

export const reportFixture = {
  base: [
    ...shared,
    { path: "logic.ts", text: baseLogic },
    {
      path: legacyRoute,
      text: 'import { removed } from "../../../logic";\nexport function DELETE() { return removed(); }\n',
    },
  ],
  head: [...shared, { path: "logic.ts", text: headLogic }],
};

export function emptyReportRevision(
  repositoryId: string,
  commitSha: string,
  configHash = analysisConfigHash,
): ReportRevision {
  const revision = { repositoryId, commitSha };
  const index = {
    revision,
    analyzerVersion: "fixture-symbols",
    dependencyAnalyzerVersion: "fixture-dependencies",
    routeAnalyzerVersion: "fixture-routes",
    files: [],
    symbols: [],
    symbolFilesSkipped: [],
    dependencies: [],
    routes: [],
    routeObservations: [],
  };
  return {
    inputs: { selectedFiles: 0, omissions: [], otherFiles: 0 },
    skipped: [],
    diagnostics: [],
    diagnosticsTruncated: false,
    routes: index,
    graph: buildDependencyGraph(
      {
        ...revision,
        configHash,
        symbolAnalyzerVersion: index.analyzerVersion,
        dependencyAnalyzerVersion: index.dependencyAnalyzerVersion,
      },
      index,
    ),
  };
}
