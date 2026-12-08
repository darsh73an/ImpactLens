import type { RepositoryFile } from "@impactlens/code-analyzer";

import type { ExactDiff } from "../src/diff-types.js";
import type { ImpactReport } from "../src/impact-report.js";
import { changedFile, fileVersion } from "./impact-fixture.js";

const common: RepositoryFile[] = [
  {
    path: "tsconfig.json",
    text: '{"files":["src/core.test.d.ts"],"include":["src/**/*","app/**/*"],"exclude":["**/*.test.*","**/*.spec.*"]}\n',
  },
  {
    path: "package.json",
    text: '{"dependencies":{"next":"16.0.0"},"scripts":{"test":"exit 77","prepare":"exit 78"}}\n',
  },
  {
    path: "src/wrapper.ts",
    text: 'import { value } from "./core";\nexport function wrap() { return value(); }\n',
  },
  {
    path: "src/deep.ts",
    text: 'import { wrap } from "./wrapper";\nexport function deep() { return wrap(); }\n',
  },
  {
    path: "app/api/value/route.ts",
    text: 'import { wrap } from "../../../src/wrapper";\nexport function GET() { return wrap(); }\n',
  },
  {
    path: "tests/a.test.ts",
    text: 'import { value } from "../src/core";\nif (value() < 0) throw 77;\nthrow 78;\n',
  },
  { path: "tests/b.spec.js", text: 'import { value } from "../src/core";\nvalue();\n' },
  { path: "tests/file.spec.jsx", text: 'import "../src/module";\n' },
  { path: "tests/near.spec.tsx", text: 'import { wrap } from "../src/wrapper";\nwrap();\n' },
  {
    path: "tests/route.test.mjs",
    text: 'import { GET } from "../app/api/value/route";\nGET();\n',
  },
  {
    path: "tests/types.test.ts",
    text: 'import type { Shape } from "../src/core";\nexport type TestShape = Shape;\n',
  },
  {
    path: "tests/unrelated.spec.ts",
    text: 'import { unchanged } from "../src/core";\nunchanged();\n',
  },
  { path: "src/core.spec.ts", text: "if (2 + 2 !== 4) throw 77;\n" },
  { path: "src/core.test.d.ts", text: "declare const metadata: string;\n" },
];

export const regressionFixture = {
  base: [
    ...common,
    {
      path: "src/core.ts",
      text: "export function value() { return 1; }\nexport type Shape = number;\nexport function unchanged() {}\n",
    },
    { path: "src/module.ts", text: "// before\n" },
    { path: "src/retired.ts", text: "export function oldValue() { return 0; }\n" },
    {
      path: "tests/old.test.ts",
      text: 'import { oldValue } from "../src/retired";\noldValue();\n',
    },
  ],
  head: [
    ...common,
    {
      path: "src/core.ts",
      text: "export function value() { return 2; }\nexport type Shape = string;\nexport function unchanged() {}\n",
    },
    { path: "src/module.ts", text: "// after\n" },
  ],
};

export const regressionDiff: ExactDiff = {
  repositoryUrl: "https://github.com/impactlens/regression-fixture",
  baseSha: "a".repeat(40),
  headSha: "b".repeat(40),
  complete: true,
  files: [
    ...(["src/core.ts", "src/module.ts"] as const).map((path, index) =>
      changedFile({ kind: "modified", old: fileVersion(path, "1"), new: fileVersion(path, "2") }, [
        { old: { start: 1, count: 2 - index }, new: { start: 1, count: 2 - index } },
      ]),
    ),
    ...(["src/retired.ts", "tests/old.test.ts"] as const).map((path, index) =>
      changedFile({ kind: "deleted", old: fileVersion(path, "3"), new: null }, [
        { old: { start: 1, count: index + 1 }, new: { start: 0, count: 0 } },
      ]),
    ),
  ],
};

// Derived by reading the fixture source. Include the retired test as historical evidence.
// The colocated arithmetic test and the unrelated named import have no relevant behavior.
export const relevantTests = [
  "tests/a.test.ts",
  "tests/b.spec.js",
  "tests/file.spec.jsx",
  "tests/near.spec.tsx",
  "tests/old.test.ts",
  "tests/route.test.mjs",
  "tests/types.test.ts",
];

type Recommendations = NonNullable<ImpactReport["testRecommendations"]>;

export function measureRecommendations(report: Recommendations, labels: readonly string[]) {
  const expected = new Set(labels);
  const confirmed = report.recommendations
    .filter(({ relationship }) => relationship === "confirmed")
    .map(({ path }) => path);
  const all = report.recommendations.map(({ path }) => path);
  function measure(found: readonly string[]) {
    const predicted = new Set(found);
    const tp = found.filter((path) => expected.has(path)).length;
    const fp = found.length - tp;
    const fn = labels.filter((path) => !predicted.has(path)).length;
    return {
      tp,
      fp,
      fn,
      precision: tp / (tp + fp),
      recall: tp / (tp + fn),
      f1: (2 * tp) / (2 * tp + fp + fn),
    };
  }
  return { confirmed: measure(confirmed), all: measure(all) };
}
