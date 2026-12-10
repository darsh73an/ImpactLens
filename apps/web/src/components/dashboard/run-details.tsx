import { useEffect, useMemo, useRef, useState } from "react";

import { deleteAnalysis, isPending, rerunAnalysis } from "../../lib/analysis-client";
import type { RevisionLabel } from "@impactlens/shared";

import type { AnalysisJob } from "../../lib/analysis-client";
import { comparisonSummary } from "../../lib/comparison-summary";
import { readSavedReport } from "../../lib/impact-report";
import { Icon } from "./icons";
import { Tag } from "./report/evidence";
import { Report } from "./report/report";
import { RunStatus } from "./run-status";
import { requestMessage, runHref, selectRun } from "./use-dashboard";

type Props = {
  job: AnalysisJob | null;
  error: string | null;
  notFound: boolean;
  reportLoading: boolean;
  reportError?: string;
  retry: () => void;
  onRerun: (job: AnalysisJob) => void;
  onDelete: (id: string) => void;
};

export function RunDetails({
  job,
  error,
  notFound,
  reportLoading,
  reportError,
  retry,
  onRerun,
  onDelete,
}: Props) {
  const status = job?.status;
  const summary = useMemo(() => job && comparisonSummary(job), [job]);
  const saved = useMemo(() => job && readSavedReport(job), [job]);
  return (
    <section id="run-details" className="run-section" aria-labelledby="run-heading">
      <div className="section-heading">
        <div>
          <h2 id="run-heading" tabIndex={-1}>
            Analysis run
          </h2>
          {job && (
            <a className="subtle-link" href={job.repositoryUrl}>
              {job.repositoryUrl.slice("https://github.com/".length)}
            </a>
          )}
        </div>
        {status && (
          <div role="status">
            <RunStatus status={status} />
          </div>
        )}
      </div>
      <div className="panel run-panel" aria-busy={(!job && !error) || reportLoading}>
        {error && (
          <div className="notice notice-danger" role="alert">
            <Icon name="warning" />
            <div>
              <strong>{notFound ? "Comparison not found" : "Could not read run status"}</strong>
              <p>{error}</p>
            </div>
            {!notFound && (
              <button type="button" className="button button-secondary" onClick={retry}>
                Retry loading
              </button>
            )}
          </div>
        )}
        {!job && !error && (
          <div className="run-loading" role="status">
            <Icon name="spinner" spinning /> Loading comparison…
          </div>
        )}
        {job && (
          <>
            <dl className="pin-grid">
              <Pin
                role="Base"
                sha={job.baseSha}
                revision={job.baseRevision}
                repositoryUrl={job.repositoryUrl}
              />
              <Pin
                role="Head"
                sha={job.headSha}
                revision={job.headRevision}
                repositoryUrl={job.repositoryUrl}
              />
            </dl>
            <div className="execution-bar">
              <div className="run-meta">
                <span>
                  Analyzer <code>{job.analyzerVersion}</code>
                </span>
                <span>
                  Attempts <strong>{job.attempts}</strong>
                </span>
                {job.generation > 1 && (
                  <span>
                    Execution <strong>{job.generation}</strong>
                  </span>
                )}
                {job.previousRunId && (
                  <a
                    className="subtle-link"
                    href={runHref(job.previousRunId)}
                    onClick={(event) => {
                      if (
                        event.button ||
                        event.metaKey ||
                        event.ctrlKey ||
                        event.shiftKey ||
                        event.altKey
                      )
                        return;
                      event.preventDefault();
                      if (job.previousRunId) selectRun(job.previousRunId);
                    }}
                  >
                    Previous execution
                  </a>
                )}
                {saved?.kind === "impact" && !saved.data.complete && (
                  <Tag tone="warning">Partial static analysis</Tag>
                )}
              </div>
              {!isPending(job) && (
                <RunActions key={job.id} job={job} onRerun={onRerun} onDelete={onDelete} />
              )}
            </div>
            {status !== "completed" && (
              <ol className="run-steps" aria-label="Analysis progress">
                <Step label="Queued" state={status === "queued" ? "current" : "done"} />
                <Step
                  label="Processing"
                  state={
                    status === "processing"
                      ? "current"
                      : status !== "queued" && job.startedAt
                        ? "done"
                        : "waiting"
                  }
                />
                <Step
                  label={status === "failed" ? "Failed" : "Completed"}
                  state={status === "failed" ? "failed" : "waiting"}
                />
              </ol>
            )}
            {isPending(job) && (
              <p className="run-description">
                {status === "queued"
                  ? job.attempts
                    ? "Waiting for the worker to retry this pinned comparison."
                    : "Waiting for a local analysis worker."
                  : "The worker is analyzing the pinned revisions."}
              </p>
            )}
            {status === "failed" && (
              <div className="notice notice-danger" role="alert">
                <Icon name="warning" />
                <div>
                  <strong>Analysis failed</strong>
                  <p>{job.error?.message ?? "The worker could not complete this comparison."}</p>
                  {job.error && <code>{job.error.code}</code>}
                </div>
              </div>
            )}
            {status === "completed" &&
              (reportLoading ? (
                <div className="run-loading" role="status">
                  <Icon name="spinner" spinning /> Loading saved report…
                </div>
              ) : reportError ? (
                <div className="notice notice-danger" role="alert">
                  <Icon name="warning" />
                  <p>{reportError}</p>
                  <button type="button" className="button button-secondary" onClick={retry}>
                    Retry loading report
                  </button>
                </div>
              ) : summary ? (
                saved ? (
                  <Report
                    key={job.id}
                    job={job}
                    saved={saved}
                    overview={<CompletedSummary summary={summary} />}
                  />
                ) : (
                  <div className="report-pane">
                    <CompletedSummary summary={summary} />
                    <p className="run-description">
                      Detailed report evidence is unavailable for this saved run.
                    </p>
                  </div>
                )
              ) : (
                <p className="notice">
                  <Icon name="warning" />
                  Summary unavailable for this saved run.
                </p>
              ))}
          </>
        )}
      </div>
    </section>
  );
}

function RunActions({
  job,
  onRerun,
  onDelete,
}: Pick<Props, "onRerun" | "onDelete"> & { job: AnalysisJob }) {
  const active = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState<"rerun" | "delete" | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    if (confirm) dialog.current?.showModal();
  }, [confirm]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => () => active.current?.abort(), []);

  async function runAction(action: "rerun" | "delete") {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(action);
    setError(null);
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
      if (action === "delete") {
        await deleteAnalysis(job.id, signal);
        if (!controller.signal.aborted) onDelete(job.id);
      } else {
        const next = await rerunAnalysis(job, signal);
        if (!controller.signal.aborted) onRerun(next);
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        const message =
          action === "delete" ? "Could not delete the analysis." : "Could not start the rerun.";
        setError(`${message} ${requestMessage(error)}`);
      }
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setBusy(null);
    }
  }

  return (
    <div className="run-actions">
      <div className="run-action-buttons">
        <button
          type="button"
          className="button button-secondary"
          disabled={!!busy}
          onClick={() => void runAction("rerun")}
        >
          <Icon name={busy === "rerun" ? "spinner" : "refresh"} spinning={busy === "rerun"} />
          {busy === "rerun" ? "Starting rerun…" : "Run again"}
        </button>
        <button
          type="button"
          className="button button-secondary delete-action"
          disabled={!!busy}
          aria-haspopup="dialog"
          onClick={() => {
            setError(null);
            setConfirm(true);
          }}
        >
          Delete analysis
        </button>
      </div>
      {confirm && (
        <dialog
          className="confirm-dialog"
          ref={dialog}
          aria-labelledby="delete-title"
          aria-describedby="delete-description"
          onCancel={(event) => {
            if (busy) event.preventDefault();
          }}
          onClose={() => {
            setConfirm(false);
            setError(null);
          }}
        >
          <div className="dialog-body">
            <h2 id="delete-title">
              <Icon name="warning" />
              Delete analysis?
            </h2>
            <p id="delete-description">
              This permanently deletes the saved report for this comparison.
            </p>
            <div className="dialog-comparison">
              <strong>
                <bdi>{job.repositoryUrl.slice("https://github.com/".length)}</bdi>
              </strong>
              <span>
                <code>{job.baseSha.slice(0, 7)}</code> → <code>{job.headSha.slice(0, 7)}</code>
              </span>
            </div>
            {error && (
              <p className="notice notice-danger" role="alert">
                {error}
              </p>
            )}
          </div>
          <div className="dialog-actions">
            <button
              type="button"
              className="button button-secondary"
              disabled={!!busy}
              onClick={() => dialog.current?.close()}
            >
              Cancel
            </button>
            <button
              type="button"
              className="button button-danger"
              disabled={!!busy}
              onClick={() => void runAction("delete")}
            >
              {busy === "delete" && <Icon name="spinner" spinning />}
              {busy === "delete" ? "Deleting…" : "Confirm deletion"}
            </button>
          </div>
        </dialog>
      )}
      {busy && (
        <span className="sr-only" role="status">
          {busy === "delete" ? "Deleting this analysis." : "Starting a new execution."}
        </span>
      )}
      {error && !confirm && (
        <p className="notice notice-danger" role="alert">
          <Icon name="warning" />
          <span>{error}</span>
        </p>
      )}
    </div>
  );
}

function Pin({
  role,
  sha,
  repositoryUrl,
  revision,
}: {
  role: string;
  sha: string;
  repositoryUrl: string;
  revision?: RevisionLabel;
}) {
  return (
    <div>
      <dt>
        <Icon name="branch" />
        {role} {revision?.kind ?? "commit"}
      </dt>
      <dd>
        {revision && revision.kind !== "commit" && (
          <span className="revision-label">{revision.label}</span>
        )}
        <a
          href={`${repositoryUrl}/commit/${sha}`}
          className="commit-link"
          title={sha}
          aria-label={`${sha.slice(0, 7)} · ${role} commit`}
        >
          <code>{sha.slice(0, 7)}</code>
        </a>
      </dd>
    </div>
  );
}

function Step({
  label,
  state,
}: {
  label: string;
  state: "done" | "current" | "failed" | "waiting";
}) {
  return (
    <li data-step={state} aria-current={state === "current" ? "step" : undefined}>
      <span className="step-icon">
        {state === "done" ? (
          <Icon name="check" />
        ) : state === "failed" ? (
          <Icon name="warning" />
        ) : state === "current" ? (
          <span />
        ) : null}
      </span>
      {label}
    </li>
  );
}

type Summary = NonNullable<ReturnType<typeof comparisonSummary>>;

function CompletedSummary({ summary }: { summary: Summary }) {
  const { changedFiles, skipped, staticComplete, score, severity, coverage, partialCoverage } =
    summary;
  return (
    <div className="completed-summary">
      <dl className="metric-grid">
        <div>
          <dt>
            <Icon name="shield" />
            Risk score
          </dt>
          <dd>
            {score === null ? (
              <span className="metric-label">Unavailable</span>
            ) : (
              <>
                {Number(score.toFixed(2))}
                <span className="metric-unit"> / 100</span>
              </>
            )}
            <span className="sr-only"> Severity </span>
            <span className="severity-label" data-severity={severity?.toLowerCase()}>
              {severity ?? "Unavailable"}
            </span>
          </dd>
        </div>
        <div>
          <dt>
            <Icon name="overview" />
            Evidence coverage
          </dt>
          <dd>
            {coverage === null ? (
              <span className="metric-label">Unavailable</span>
            ) : (
              <>
                {Math.round(coverage * 100)}%
                {partialCoverage && <span className="metric-unit"> · Partial</span>}
              </>
            )}
            {coverage !== null && (
              <meter
                className="coverage-meter"
                aria-label="Configured factor weight covered"
                min={0}
                max={1}
                value={coverage}
              />
            )}
          </dd>
        </div>
        <div>
          <dt>
            <Icon name="files" />
            Changed files
          </dt>
          <dd>{changedFiles}</dd>
        </div>
      </dl>
      {(staticComplete === false || skipped > 0) && (
        <p className="notice notice-warning">
          <Icon name="warning" />
          <span>
            {staticComplete === false ? "Static impact analysis is incomplete. " : ""}
            {skipped > 0 &&
              `${String(skipped)} changed ${skipped === 1 ? "file has" : "files have"} omitted analysis or line evidence.`}
          </span>
        </p>
      )}
      {staticComplete === null && (
        <p className="run-description">
          This saved run contains an exact diff. Static impact and risk were unavailable in its
          analyzer version.
        </p>
      )}
      {changedFiles === 0 && (
        <p className="run-description">The two pinned commits have no file changes.</p>
      )}
    </div>
  );
}
