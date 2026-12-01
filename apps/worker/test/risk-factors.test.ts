import { expect, it } from "vitest";

import type { ChangedFile, ExactDiff } from "../src/diff-types.js";
import { buildImpactReport } from "../src/impact-report.js";
import type { ReportRevision } from "../src/impact-report.js";
import { changedFile, fileVersion } from "./impact-fixture.js";
import { emptyReportRevision } from "./impact-report-fixture.js";

const diff: ExactDiff = {
  repositoryUrl: "https://github.com/impactlens/risk-factors",
  baseSha: "a".repeat(40),
  headSha: "b".repeat(40),
  complete: true,
  files: [],
};
const revisions = {
  base: emptyReportRevision(diff.repositoryUrl, diff.baseSha),
  head: emptyReportRevision(diff.repositoryUrl, diff.headSha),
};
const unavailable: ReportRevision = {
  inputs: { selectedFiles: 0, omissions: [], otherFiles: 0 },
  skipped: [],
  diagnostics: [],
  diagnosticsTruncated: false,
  unavailable: "PARSER_TIMEOUT",
};

function unsupportedText(path: string, count: number): ChangedFile {
  return {
    ...changedFile({ kind: "added", old: null, new: fileVersion(path, "3") }, [
      { old: { start: 0, count: 0 }, new: { start: 1, count } },
    ]),
    analysis: { status: "skipped", reason: "unsupported_extension" },
  };
}

it("records genuine zeroes for equal Git trees even when their source analysis is unavailable", () => {
  const report = buildImpactReport(diff, { base: unavailable, head: unavailable });
  expect(report.complete).toBe(false);
  expect(report.riskFactors).toMatchObject({
    C: { score: 0, reasons: [], evidence: { changedFiles: 0 } },
    D: { score: 0, reasons: [], evidence: { maxRuntimeDepth: 0, confirmedEndpoints: 0 } },
    A: { score: 0, reasons: [], evidence: { routeSurface: { added: [], removed: [] } } },
    T: { score: null },
    H: { score: null },
  });
});

it("measures text churn for unsupported files without inferring their dependencies or contracts", () => {
  const files = [unsupportedText("db/migration.sql", 6)];
  const report = buildImpactReport({ ...diff, files }, revisions);
  const { C, D, A } = report.riskFactors;
  expect(C).toMatchObject({ score: 6, evidence: { additions: 6, deletions: 0 } });
  expect(D).toMatchObject({ score: null, reasons: ["changed-files-outside-analysis"] });
  expect(A).toMatchObject({ score: null, reasons: ["changed-files-outside-analysis"] });
  expect(report.riskAssessment).toMatchObject({
    score: 6,
    severity: "Insufficient evidence",
    severityFloors: [],
    evidenceCoverage: { ratio: 0.3, level: "low", status: "partial" },
  });
});

it("preserves known churn when one Git line diff is omitted without assigning a factor value", () => {
  const binary: ChangedFile = {
    kind: "added",
    old: null,
    new: fileVersion("binary.ts", "4"),
    lines: { status: "omitted", reason: "binary" },
    analysis: { status: "skipped", reason: "binary" },
  };
  const files = [unsupportedText("readme.txt", 9), binary];
  const report = buildImpactReport({ ...diff, files }, revisions);
  const { C, D, A, T, H } = report.riskFactors;
  expect(C).toMatchObject({
    score: null,
    reasons: ["line-diff-omitted"],
    evidence: {
      changedFiles: 2,
      lineDiffsAvailable: 1,
      lineDiffsOmitted: 1,
      additions: 9,
      deletions: 0,
    },
  });
  expect([D.score, A.score, T.score, H.score]).toEqual([null, null, null, null]);
  expect(report.riskAssessment).toMatchObject({
    score: null,
    severity: "Insufficient evidence",
    evidenceCoverage: { ratio: 0, status: "unavailable" },
  });
});

it("caps a large verified change while retaining unsaturated counts", () => {
  const files = Array.from({ length: 1_000 }, (_, index) =>
    unsupportedText(`${String(index)}.txt`, 25),
  );
  const { C } = buildImpactReport({ ...diff, files }, revisions).riskFactors;
  expect(C).toMatchObject({
    score: 100,
    reasons: [],
    evidence: { changedFiles: 1_000, lineDiffsAvailable: 1_000, additions: 25_000 },
  });
});
