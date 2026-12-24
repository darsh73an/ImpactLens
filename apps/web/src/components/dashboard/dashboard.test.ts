import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  analysisConfigurationHash,
  dependencyImpactAnalysisVersion,
  labelledImpactAnalysisVersion,
  analysisVersion,
  testImpactAnalysisVersion,
} from "@impactlens/shared/analysis";

import {
  getAnalysis,
  getHistory,
  preferFreshJob,
  rerunAnalysis,
  submitComparison,
  validateComparison,
} from "../../lib/analysis-client";
import type { AnalysisJob } from "../../lib/analysis-client";
import { buildImpactReport } from "../../../../worker/src/impact-report";
import { emptyReportRevision } from "../../../../worker/test/impact-report-fixture";
import { readSavedReport } from "../../lib/impact-report";
import type { SavedImpactReport } from "../../lib/impact-report";
import { History } from "./history";
import { Endpoints } from "./report/endpoints";
import { Risk } from "./report/risk";
import { RunDetails } from "./run-details";

const job: AnalysisJob = {
  id: `analysis-${"a".repeat(64)}`,
  status: "queued",
  repositoryUrl: "https://github.com/owner/repo",
  baseSha: "a".repeat(40),
  headSha: "b".repeat(40),
  analyzerVersion: "impact-analysis-v4",
  configHash: "c".repeat(64),
  generation: 1,
  previousRunId: null,
  attempts: 0,
  error: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  startedAt: null,
  finishedAt: null,
};
const input = { repositoryUrl: job.repositoryUrl, base: "main", head: "feature" };
const pinnedReport = {
  runId: job.id,
  reportVersion: "impact-report-v2",
  repositoryUrl: job.repositoryUrl,
  baseSha: job.baseSha,
  headSha: job.headSha,
  configHash: job.configHash,
  analyzerVersion: job.analyzerVersion,
  exactDiffComplete: true,
  complete: false,
  files: [{ analysis: { status: "skipped", reason: "unsupported_extension" } }],
  riskAssessment: {
    score: 0,
    severity: "Insufficient evidence",
    evidenceCoverage: { ratio: 0.3, status: "partial" },
  },
};

const renderRun = (run: AnalysisJob | null, error: string | null = null, notFound = false) =>
  renderToStaticMarkup(
    createElement(RunDetails, {
      job: run,
      error,
      notFound,
      reportLoading: false,
      retry: vi.fn(),
      onRerun: vi.fn(),
      onDelete: vi.fn(),
    }),
  );
const renderHistory = (
  data: Parameters<typeof History>[0]["data"],
  busy: boolean,
  error: string | null = null,
  overrides: Partial<Parameters<typeof History>[0]> = {},
) =>
  renderToStaticMarkup(
    createElement(History, {
      data,
      busy,
      error,
      refresh: vi.fn(),
      more: vi.fn(),
      filters: {},
      setFilters: vi.fn(),
      repositories: [],
      selectedId: job.id,
      selectedJob: { ...job, status: "processing" },
      ...overrides,
    }),
  );

describe("dashboard state rendering", () => {
  it.each(["2026-12-01T00:00:01.000Z", job.updatedAt])(
    "keeps a completed history row when the selected processing response predates or ties %s",
    (updatedAt) => {
      const data = {
        analyses: [{ ...job, status: "completed" as const, updatedAt }],
        nextCursor: null,
      };
      expect(renderHistory(data, false)).toContain('data-status="completed"');
      const completed = renderHistory(data, false, null, { filters: { status: "completed" } });
      expect(completed).toContain('data-status="completed"');
      expect(completed).toContain('aria-current="true"');
      expect(renderHistory(data, false, null, { filters: { status: "processing" } })).toContain(
        "No comparisons match these filters",
      );
    },
  );

  it("also filters out a processing row when the selected run completed at the same instant", () => {
    const processing = { ...job, status: "processing" as const };
    const completed = { ...job, status: "completed" as const };
    const data = { analyses: [processing], nextCursor: null };
    expect(renderHistory(data, false, null, { selectedJob: completed })).toContain(
      'data-status="completed"',
    );
    expect(
      renderHistory(data, false, null, {
        filters: { status: "processing" },
        selectedJob: completed,
      }),
    ).toContain("No comparisons match these filters");
  });

  it("offers deletion only for terminal executions", () => {
    for (const status of ["queued", "processing"] as const) {
      expect(renderRun({ ...job, status })).not.toContain("Delete analysis");
    }
    for (const status of ["completed", "failed"] as const) {
      const markup = renderRun({ ...job, status });
      expect(markup).toContain("Delete analysis");
      expect(markup).not.toContain("Confirm deletion");
    }
  });

  it("escapes markup in dashboard error text", () => {
    const text = '<img alt="repository text">';
    const html = renderRun(job, text);
    expect(html).toContain("&lt;img alt=&quot;repository text&quot;&gt;");
    expect(html).not.toContain(text);
  });

  it.each([
    testImpactAnalysisVersion,
    dependencyImpactAnalysisVersion,
    labelledImpactAnalysisVersion,
    analysisVersion,
  ])(
    "renders a backend-generated %s report and keeps exact-diff history browsable",
    (analyzerVersion) => {
      const { baseSha, headSha, repositoryUrl } = job;
      const result = buildImpactReport(
        { baseSha, headSha, repositoryUrl, complete: true, files: [] },
        {
          base: emptyReportRevision(
            repositoryUrl,
            baseSha,
            analysisConfigurationHash(analyzerVersion),
          ),
          head: emptyReportRevision(
            repositoryUrl,
            headSha,
            analysisConfigurationHash(analyzerVersion),
          ),
        },
        undefined,
        analyzerVersion,
      );
      const completed = {
        ...job,
        id: result.runId,
        configHash: result.configHash,
        analyzerVersion,
        status: "completed" as const,
        result,
      };
      const completeHtml = renderRun(completed);
      expect(completeHtml).toContain("Recommended tests");
      expect(completeHtml).toContain("Analysis coverage and warnings");
      expect(completeHtml).toContain("The two pinned commits have no file changes.");
      expect(readSavedReport({ ...completed, headSha: baseSha })).toBeNull();

      const exactDiff = {
        ...job,
        status: "completed" as const,
        analyzerVersion: "exact-diff-v1",
        result: { baseSha, headSha, repositoryUrl, complete: true, files: [] },
      };
      expect(readSavedReport(exactDiff)).toEqual({ kind: "diff", files: [] });
      const oldHtml = renderRun(exactDiff);
      expect(oldHtml).toContain("Inspect the saved comparison and exact file changes.");
      expect(oldHtml).not.toContain("Recommended tests");
    },
  );

  it("renders head availability notes and separates confirmed removals from candidate deltas", () => {
    const { baseSha, headSha, repositoryUrl } = job;
    const baseReport = buildImpactReport(
      { baseSha, headSha, repositoryUrl, complete: true, files: [] },
      {
        base: emptyReportRevision(repositoryUrl, baseSha),
        head: emptyReportRevision(repositoryUrl, headSha),
      },
    ) as unknown as SavedImpactReport;
    const registration = {
      path: "server.ts",
      range: { start: { offset: 0, line: 3, column: 1 }, end: { offset: 20, line: 3, column: 21 } },
    };
    if (!baseReport.riskFactors) throw new Error("Missing base risk factors");
    const report: SavedImpactReport = {
      ...baseReport,
      revisions: {
        ...baseReport.revisions,
        base: {
          ...baseReport.revisions.base,
          affectedEndpoints: [
            {
              status: "observed",
              route: {
                category: "PUBLIC_ENTRYPOINT",
                framework: "express",
                method: "GET",
                path: "/x",
                pathKind: "literal",
                registration,
                mounts: [],
                handlers: [],
              },
              registrationChanges: [{ side: "base", source: registration }],
              headAvailability: { via: "all-methods", registration },
            },
          ],
        },
      },
      riskFactors: {
        ...baseReport.riskFactors,
        A: {
          ...baseReport.riskFactors.A,
          score: null,
          reasons: ["changed-files-outside-analysis"],
          evidence: {
            anchoredChanges: 1,
            uncertainRouteSurface: 0,
            routeSurface: {
              added: [],
              removed: [
                {
                  framework: "express",
                  method: "GET",
                  path: "/gone",
                  registration,
                  edit: { side: "base", source: registration },
                  confirmed: true,
                },
                {
                  framework: "express",
                  method: "POST",
                  path: "/maybe",
                  registration,
                  edit: { side: "base", source: registration },
                  confirmed: false,
                },
              ],
            },
          },
        },
      },
    };
    const pins = { repositoryUrl, baseSha, headSha };
    const indexes = {
      base: { nodes: new Map(), edges: new Map() },
      head: { nodes: new Map(), edges: new Map() },
    };
    const endpointsHtml = renderToStaticMarkup(
      createElement(Endpoints, { report, indexes, pins, openGraph: vi.fn() }),
    );
    expect(endpointsHtml).toContain("Head availability is supported by all methods evidence.");
    const riskHtml = renderToStaticMarkup(createElement(Risk, { report, pins, inspect: vi.fn() }));
    expect(riskHtml).toContain(">Removed<");
    expect(riskHtml).toContain(">Candidate Removed<");
  });

  it("shows loading separately from empty history and API failure", () => {
    expect(renderHistory(null, true)).toContain("Loading comparison history");
    expect(renderHistory({ analyses: [], nextCursor: null }, false)).toContain(
      "No comparisons yet",
    );
    const error = renderHistory(null, false, "Local analysis is temporarily unavailable.");
    expect(error).toContain("History unavailable");
    expect(error).not.toContain("No comparisons yet");
  });

  it("links history to the pinned run and uses the newest selected job status", () => {
    const html = renderHistory({ analyses: [job], nextCursor: job.id }, false);
    expect(html).toContain(`?run=${job.id}#run-details`);
    expect(html).toContain("Processing");
    expect(html).toContain("Load older comparisons");
  });

  it("shows pins and the real queue state before any analytics are available", () => {
    const html = renderRun(job);
    expect(html).toContain(`/commit/${job.baseSha}`);
    expect(html).toContain(`/commit/${job.headSha}`);
    expect(html).toContain('aria-current="step"');
    expect(html).toContain("Waiting for a local analysis worker");
    expect(html).not.toContain("Risk score");
  });

  it("renders only the published score, severity and coverage, including numeric zero and omissions", () => {
    const html = renderRun({ ...job, status: "completed", result: pinnedReport });
    expect(html).toContain("Changed files</dt><dd>1");
    expect(html).toContain("Risk score</dt><dd>0");
    expect(html).toContain("30%");
    expect(html).toContain("Insufficient evidence");
    expect(html).toContain("Static impact analysis is incomplete");
    expect(html).toContain("1 changed file has omitted analysis or line evidence.");
  });

  it("preserves committed empty and legacy results and hides mismatched report data", () => {
    const legacy = renderRun({
      ...job,
      analyzerVersion: "exact-diff-v1",
      status: "completed",
      result: {
        repositoryUrl: job.repositoryUrl,
        baseSha: job.baseSha,
        headSha: job.headSha,
        complete: true,
        files: [],
      },
    });
    expect(legacy).toContain("The two pinned commits have no file changes");
    expect(legacy).toContain("Unavailable");
    const mismatched = renderRun({
      ...job,
      status: "completed",
      result: { ...pinnedReport, headSha: job.baseSha },
    });
    expect(mismatched).toContain("Summary unavailable for this saved run");
    expect(mismatched).not.toContain("Risk score");
  });

  it("distinguishes a terminal analysis failure from a failed status request with retry", () => {
    expect(
      renderRun({
        ...job,
        status: "failed",
        error: {
          code: "DIFF_LIMIT",
          message: "The selected revisions exceed the diff size or changed path limit.",
        },
      }),
    ).toContain("DIFF_LIMIT");
    expect(renderRun(null, "Could not reach the API.")).toContain("Retry loading");
    expect(renderRun(null, "Analysis not found.", true)).not.toContain("Retry loading");
  });

  it("offers Run again on terminal executions and links a pending rerun to its original", () => {
    expect(renderRun({ ...job, status: "failed" })).toContain(">Run again<");
    expect(renderRun({ ...job, status: "completed", result: pinnedReport })).toContain(
      ">Run again<",
    );
    const rerun = renderRun({
      ...job,
      id: `analysis-${"b".repeat(64)}`,
      generation: 2,
      previousRunId: job.id,
    });
    expect(rerun).toContain(`href="?run=${job.id}#run-details"`);
    expect(rerun).toContain("Previous execution");
    expect(rerun).toContain("Waiting for a local analysis worker");
    expect(rerun).not.toContain("Run again");
    expect(renderRun(null, "Network error")).not.toContain("Run again");
  });
});

describe("dashboard API client", () => {
  it("posts the terminal run ID and rejects a response for another pinned comparison", async () => {
    const source = { ...job, status: "failed" } satisfies AnalysisJob;
    const child = {
      ...job,
      id: `analysis-${"b".repeat(64)}`,
      generation: 2,
      previousRunId: job.id,
    };
    const api = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json(child, { status: 202 }))
      .mockResolvedValueOnce(Response.json({ ...child, headSha: "c".repeat(40) }));
    const signal = AbortSignal.timeout(5_000);
    await expect(rerunAnalysis(source, signal)).resolves.toEqual(child);
    expect(api).toHaveBeenLastCalledWith(
      `/api/v1/analyses/${job.id}/rerun`,
      expect.objectContaining({ method: "POST", body: "{}", signal }),
    );
    await expect(rerunAnalysis(source, signal)).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });

  it("validates, submits, and reads the returned pins through the existing API paths", async () => {
    const fetchApi = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ repositoryUrl: job.repositoryUrl }))
      .mockResolvedValueOnce(Response.json(job, { status: 202 }))
      .mockResolvedValueOnce(Response.json({ ...job, status: "processing" }))
      .mockResolvedValueOnce(Response.json({ analyses: [job], nextCursor: null }));
    const { signal } = new AbortController();

    await expect(validateComparison(input, signal)).resolves.toBe(job.repositoryUrl);
    await expect(submitComparison(input, signal)).resolves.toMatchObject({
      baseSha: job.baseSha,
      headSha: job.headSha,
    });
    await expect(getAnalysis(job.id, signal)).resolves.toMatchObject({ status: "processing" });
    await expect(getHistory(job.id, signal)).resolves.toEqual({
      analyses: [job],
      nextCursor: null,
    });
    expect(fetchApi.mock.calls.map(([path]) => path)).toEqual([
      "/api/v1/analyses/validate",
      "/api/v1/analyses",
      `/api/v1/analyses/${job.id}`,
      `/api/v1/analyses?cursor=${job.id}`,
    ]);
    expect(fetchApi.mock.calls[1][1]).toMatchObject({
      body: JSON.stringify(input),
      method: "POST",
      signal,
    });
  });

  it("surfaces actionable API errors and rejects an unrelated run returned by the API", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        Response.json(
          { error: { code: "AMBIGUOUS_REVISION", message: "Use a qualified revision." } },
          { status: 422 },
        ),
      )
      .mockResolvedValueOnce(Response.json(job));
    const { signal } = new AbortController();

    await expect(submitComparison(input, signal)).rejects.toMatchObject({
      code: "AMBIGUOUS_REVISION",
      message: "Use a qualified revision.",
    });
    await expect(getAnalysis(`analysis-${"b".repeat(64)}`, signal)).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });
});

describe("job freshness", () => {
  const processing = { ...job, status: "processing" as const };

  it.each(["completed", "failed"] as const)("prefers %s on a timestamp tie", (status) => {
    const terminal = { ...job, status, updatedAt: "2026-12-01T01:00:00+01:00" };
    expect(preferFreshJob(terminal, processing)).toBe(terminal);
    expect(preferFreshJob(processing, terminal)).toBe(terminal);
  });

  it("compares timestamps before status and accepts newer pending updates", () => {
    const terminal = { ...job, status: "completed" as const };
    const newer = { ...processing, updatedAt: "2026-12-01T00:00:01.000Z" };
    expect(preferFreshJob(newer, terminal)).toBe(newer);
    expect(preferFreshJob(terminal, newer)).toBe(newer);
  });
});
