import type { AnalysisStatus, HistoryFilters, RevisionLabel } from "@impactlens/shared";

import { preferFreshJob, type AnalysisHistory, type AnalysisJob } from "../../lib/analysis-client";
import { Icon } from "./icons";
import { RunStatus } from "./run-status";
import { runHref, selectRun } from "./use-dashboard";

const analysisStatuses = ["queued", "processing", "completed", "failed"] satisfies AnalysisStatus[];
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

type Props = {
  data: AnalysisHistory | null;
  error: string | null;
  busy: boolean;
  refresh: () => void;
  more: () => void;
  selectedId: string | null;
  selectedJob: AnalysisJob | null;
  repositories: string[];
  filters: HistoryFilters;
  setFilters: (filters: HistoryFilters) => void;
};

export function History({
  data,
  error,
  busy,
  refresh,
  more,
  selectedId,
  selectedJob,
  repositories,
  filters,
  setFilters,
}: Props) {
  const filtered = !!(filters.repositoryUrl || filters.status);
  const analyses = (data?.analyses ?? [])
    .map((job) => (selectedJob?.id === job.id ? preferFreshJob(job, selectedJob) : job))
    .filter((job) => !filters.status || job.status === filters.status);
  const repositoryOptions = [
    ...new Set([...repositories, ...(filters.repositoryUrl ? [filters.repositoryUrl] : [])]),
  ];
  return (
    <section id="history" className="history-section" aria-labelledby="history-heading">
      <div className="section-heading">
        <div>
          <h2 id="history-heading" tabIndex={-1}>
            Comparison history
          </h2>
          <p>Reopen a run by its exact commit pair.</p>
        </div>
        <button
          type="button"
          className="button button-secondary history-refresh"
          onClick={refresh}
          disabled={busy}
        >
          <Icon name={busy ? "spinner" : "refresh"} spinning={busy} /> Refresh
        </button>
      </div>
      <div className="panel history-panel" aria-busy={busy}>
        <div className="history-filters">
          <div className="field">
            <label htmlFor="history-repository">Repository</label>
            <select
              id="history-repository"
              value={filters.repositoryUrl ?? ""}
              onChange={(event) => {
                setFilters({
                  ...filters,
                  repositoryUrl: event.target.value || undefined,
                });
              }}
            >
              <option value="">All repositories</option>
              {repositoryOptions.map((url) => (
                <option key={url} value={url}>
                  {url.slice("https://github.com/".length)}
                </option>
              ))}
            </select>
          </div>
          <div className="field history-status">
            <label htmlFor="history-status">Status</label>
            <select
              id="history-status"
              value={filters.status ?? ""}
              onChange={(event) => {
                setFilters({
                  ...filters,
                  status: (event.target.value || undefined) as AnalysisStatus | undefined,
                });
              }}
            >
              <option value="">All statuses</option>
              {analysisStatuses.map((status) => (
                <option key={status} value={status}>
                  {status[0].toUpperCase() + status.slice(1)}
                </option>
              ))}
            </select>
          </div>
          {filtered && (
            <button
              type="button"
              className="button button-secondary"
              onClick={() => {
                setFilters({});
              }}
            >
              Clear filters
            </button>
          )}
        </div>

        {error && (
          <div className="notice notice-danger history-notice" role="alert">
            <Icon name="warning" />
            <div>
              <strong>History unavailable</strong>
              <p>{error}</p>
            </div>
          </div>
        )}
        {analyses.length > 0 ? (
          <div className="table-wrap">
            <table className="history-table" aria-labelledby="history-heading">
              <thead>
                <tr>
                  <th scope="col">Repository</th>
                  <th scope="col" className="history-revisions">
                    Revisions
                  </th>
                  <th scope="col">Status</th>
                  <th scope="col" className="history-date">
                    Submitted
                  </th>
                </tr>
              </thead>
              <tbody>
                {analyses.map((job) => {
                  const active = selectedId === job.id;
                  return (
                    <tr key={job.id} data-selected={active}>
                      <th scope="row">
                        <a
                          className="repo-link"
                          href={runHref(job.id)}
                          aria-current={active ? "true" : undefined}
                          onClick={(event) => {
                            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
                              return;
                            event.preventDefault();
                            selectRun(job.id);
                          }}
                        >
                          <Icon name="github" />
                          <span>{job.repositoryUrl.slice("https://github.com/".length)}</span>
                        </a>
                        <time className="mobile-date" dateTime={job.createdAt}>
                          {dateFormat.format(new Date(job.createdAt))}
                        </time>
                        <span className="mobile-revisions">
                          <ShortPins job={job} />
                        </span>
                      </th>
                      <td className="history-revisions">
                        <ShortPins job={job} />
                      </td>
                      <td>
                        <RunStatus status={job.status} />
                      </td>
                      <td className="history-date">
                        <time dateTime={job.createdAt}>
                          {dateFormat.format(new Date(job.createdAt))}
                        </time>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : busy ? (
          <div className="empty-history" role="status">
            <Icon name="spinner" spinning />
            <p>Loading comparison history…</p>
          </div>
        ) : !error ? (
          <div className="empty-history">
            <span className="empty-icon">
              <Icon name="history" />
            </span>
            <strong>
              {filtered ? "No comparisons match these filters" : "No comparisons yet"}
            </strong>
            {!filtered && <p>Run an analysis to see it here.</p>}
          </div>
        ) : null}
        {data?.nextCursor && (
          <div className="table-footer">
            <button
              type="button"
              className="button button-secondary"
              disabled={busy}
              onClick={more}
            >
              {busy ? "Loading…" : "Load older comparisons"}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

function ShortPins({ job }: { job: AnalysisJob }) {
  return (
    <span className="short-pins">
      <ShortPin sha={job.baseSha} revision={job.baseRevision} />
      <span aria-hidden="true">→</span>
      <span className="sr-only"> to </span>
      <ShortPin sha={job.headSha} revision={job.headRevision} />
    </span>
  );
}

function ShortPin({ sha, revision }: { sha: string; revision?: RevisionLabel }) {
  return (
    <span className="short-pin">
      {revision && revision.kind !== "commit" && (
        <span className="short-revision" title={`${revision.kind} ${revision.label}`}>
          {revision.kind} {revision.label}
        </span>
      )}
      {revision?.kind === "commit" && <span>commit</span>}
      <code title={sha}>{sha.slice(0, 7)}</code>
    </span>
  );
}
