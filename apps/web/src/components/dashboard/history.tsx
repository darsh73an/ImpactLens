import type { AnalysisHistory, AnalysisJob } from "../../lib/analysis-client";
import { Icon } from "./icons";
import { RunStatus } from "./run-status";
import { runHref, selectRun } from "./use-dashboard";

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

type Props = {
  data: AnalysisHistory | null;
  error: string | null;
  busy: boolean;
  refresh: () => void;
  more: () => void;
  selectedId: string | null;
  selectedJob: AnalysisJob | null;
};

export function History({ data, error, busy, refresh, more, selectedId, selectedJob }: Props) {
  return (
    <section id="history" className="history-section" aria-labelledby="history-heading">
      <div className="section-heading">
        <div>
          <h2 id="history-heading">Comparison history</h2>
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
        {error && (
          <div className="notice notice-danger history-notice" role="alert">
            <Icon name="warning" />
            <div>
              <strong>History unavailable</strong>
              <p>{error}</p>
            </div>
          </div>
        )}
        {data && data.analyses.length > 0 ? (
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
                {data.analyses.map((stored) => {
                  const job = selectedJob?.id === stored.id ? selectedJob : stored;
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
            <strong>No comparisons yet</strong>
            <p>Run an analysis to see it here.</p>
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
      <code title={job.baseSha}>{job.baseSha.slice(0, 7)}</code>
      <span aria-hidden="true">→</span>
      <span className="sr-only"> to </span>
      <code title={job.headSha}>{job.headSha.slice(0, 7)}</code>
    </span>
  );
}
