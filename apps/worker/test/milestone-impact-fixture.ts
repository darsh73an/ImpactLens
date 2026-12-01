import type { ImpactReport } from "../src/impact-report.js";
import { activeRoute, reportFixture } from "./impact-report-fixture.js";

const cycles = [
  {
    path: "cycle-a.ts",
    text: 'import { cycleB } from "./cycle-b";\nimport { value } from "./logic";\nexport function cycleA(n: number): number { return n ? cycleB(n - 1) : value(); }\n',
  },
  {
    path: "cycle-b.ts",
    text: 'import { cycleA } from "./cycle-a";\nexport function cycleB(n: number): number { return cycleA(n); }\n',
  },
  {
    path: "app/api/chain/route.ts",
    text: 'import { cycleB } from "../../../cycle-b";\nexport function GET() { return cycleB(2); }\n',
  },
];
export const milestoneFixture = {
  base: [...reportFixture.base, ...cycles],
  head: [...reportFixture.head, ...cycles],
};

// Labels come from the fixture source. Include both revision sides and count a wrong
// distance, usage, or endpoint status as both a missed label and an extra prediction.
const groundTruth = {
  symbols: [
    ["base", "retired.ts", "formerCaller", 1, "runtime"],
    ["head", "runtime.ts", "direct", 1, "runtime"],
    ["head", "runtime.ts", "indirect", 2, "runtime"],
    ["head", activeRoute, "GET", 3, "runtime"],
    ["head", "types.ts", "Alias", 1, "type-only"],
    ["head", "cycle-a.ts", "cycleA", 1, "runtime"],
    ["head", "cycle-b.ts", "cycleB", 2, "runtime"],
    ["head", "app/api/chain/route.ts", "GET", 3, "runtime"],
  ],
  files: [
    ["base", "retired.ts", 1, "runtime"],
    ["head", "runtime.ts", 1, "runtime"],
    ["head", activeRoute, 3, "runtime"],
    ["head", "types.ts", 1, "type-only"],
    ["head", "cycle-a.ts", 1, "runtime"],
    ["head", "cycle-b.ts", 2, "runtime"],
    ["head", "app/api/chain/route.ts", 3, "runtime"],
  ],
  endpoints: [
    ["base", "DELETE", "/api/legacy", "removed", 0],
    ["head", "GET", "/api/current", "observed", 3],
    ["head", "GET", "/api/chain", "observed", 3],
  ],
};

export function evaluateMilestoneReport(report: ImpactReport) {
  const predictions = { symbols: [], files: [], endpoints: [] } as Record<
    keyof typeof groundTruth,
    unknown[][]
  >;
  for (const side of ["base", "head"] as const) {
    const revision = report.revisions[side];
    const nodes = new Map(revision.evidence.nodes.map((node) => [node.id, node]));
    for (const { path, shortestPath, usage } of revision.affectedSymbols) {
      const node = nodes.get(shortestPath.nodeId);
      if (node?.kind !== "symbol") throw new Error("Missing affected symbol evidence");
      predictions.symbols.push([side, path, node.symbol.name, shortestPath.distance, usage]);
    }
    for (const { path, shortestPath, usage } of revision.affectedFiles) {
      predictions.files.push([side, path, shortestPath.distance, usage]);
    }
    for (const { route, status, handlerImpact } of revision.affectedEndpoints) {
      predictions.endpoints.push([side, route.method, route.path, status, handlerImpact?.distance]);
    }
  }
  return {
    symbols: measure(groundTruth.symbols, predictions.symbols),
    files: measure(groundTruth.files, predictions.files),
    endpoints: measure(groundTruth.endpoints, predictions.endpoints),
  };
}

function measure(labels: unknown[][], predictions: unknown[][]) {
  const missing = labels.map((label) => JSON.stringify(label));
  const extra: unknown[][] = [];
  for (const prediction of predictions) {
    const index = missing.indexOf(JSON.stringify(prediction));
    if (index === -1) extra.push(prediction);
    else missing.splice(index, 1);
  }
  const tp = labels.length - missing.length;
  const fp = extra.length;
  const fn = missing.length;
  return {
    tp,
    fp,
    fn,
    precision: tp / (tp + fp),
    recall: tp / (tp + fn),
    f1: (2 * tp) / (2 * tp + fp + fn),
    extra,
    missing,
  };
}
