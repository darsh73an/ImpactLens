"use client";

import { useEffect, useRef, useState } from "react";

import type { RepositorySelection, RevisionNamespace } from "@impactlens/shared";

import { getRepository, getRevisions, submitComparison } from "../../lib/analysis-client";
import type { AnalysisJob } from "../../lib/analysis-client";
import { Icon } from "./icons";
import { RevisionPicker, revisionInput } from "./revision-picker";
import type { RevisionChoice, RevisionList } from "./revision-picker";
import { requestMessage } from "./use-dashboard";

const initialList: RevisionList = {
  names: [],
  nextPage: 1,
  limited: false,
  empty: false,
  loading: false,
  error: null,
};
const initialLists = { branches: initialList, tags: initialList };
const initialChoice: RevisionChoice = { kind: "branch", value: "" };

export function ComparisonForm({
  onSubmit,
  recentRepositories,
}: {
  onSubmit: (job: AnalysisJob) => void;
  recentRepositories: string[];
}) {
  const [url, setUrl] = useState("");
  const [repository, setRepository] = useState<RepositorySelection | null>(null);
  const [lists, setLists] = useState(initialLists);
  const [base, setBase] = useState(initialChoice);
  const [head, setHead] = useState(initialChoice);
  const [checking, setChecking] = useState(false);
  const [revisionReset, setRevisionReset] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null);
  const loadingLists = useRef(new Set<RevisionNamespace>());
  const urlInput = useRef<HTMLInputElement>(null);

  useEffect(() => () => active.current?.abort(), []);

  function reset(value = "") {
    active.current?.abort();
    active.current = null;
    loadingLists.current.clear();
    setUrl(value);
    setRepository(null);
    setLists(initialLists);
    setBase(initialChoice);
    setHead(initialChoice);
    setChecking(false);
    setError(null);
  }

  async function loadList(
    namespace: RevisionNamespace,
    page: number,
    url: string,
    controller: AbortController,
  ) {
    if (loadingLists.current.has(namespace)) return;
    loadingLists.current.add(namespace);
    setLists((current) => ({
      ...current,
      [namespace]: { ...current[namespace], loading: true, error: null },
    }));
    try {
      const result = await getRevisions(url, namespace, page, controller.signal);
      if (controller.signal.aborted) return;
      setLists((current) => ({
        ...current,
        [namespace]: {
          ...result,
          names: [...new Set([...current[namespace].names, ...result.names])],
          empty: page === 1 && result.empty,
          loading: false,
          error: null,
        },
      }));
    } catch (reason) {
      if (controller.signal.aborted) return;
      setLists((current) => ({
        ...current,
        [namespace]: { ...current[namespace], loading: false, error: requestMessage(reason) },
      }));
    } finally {
      if (!controller.signal.aborted) loadingLists.current.delete(namespace);
    }
  }

  async function chooseRepository(value: string) {
    reset(value);
    const controller = new AbortController();
    active.current = controller;
    setChecking(true);
    try {
      const selected = await getRepository(value.trim(), controller.signal);
      if (controller.signal.aborted) return;
      setRepository(selected);
      setUrl(selected.repositoryUrl);
      void loadList("branches", 1, selected.repositoryUrl, controller);
      void loadList("tags", 1, selected.repositoryUrl, controller);
    } catch (reason) {
      if (!controller.signal.aborted) setError(requestMessage(reason));
    } finally {
      if (!controller.signal.aborted) setChecking(false);
    }
  }

  function more(namespace: RevisionNamespace, page: number) {
    if (repository && active.current) {
      void loadList(namespace, page, repository.repositoryUrl, active.current);
    }
  }

  async function submit() {
    const controller = active.current;
    if (!repository || !controller || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const job = await submitComparison(
        {
          repositoryUrl: repository.repositoryUrl,
          base: revisionInput(base),
          head: revisionInput(head),
        },
        controller.signal,
      );
      if (!controller.signal.aborted) onSubmit(job);
    } catch (reason) {
      if (!controller.signal.aborted) setError(requestMessage(reason));
    } finally {
      if (!controller.signal.aborted) setSubmitting(false);
    }
  }

  const empty = lists.branches.empty && lists.tags.empty;

  return (
    <section className="panel comparison-panel" aria-labelledby="configuration-title">
      <div className="panel-heading">
        <span className="panel-heading-icon">
          <Icon name="compare" />
        </span>
        <div>
          <h2 id="configuration-title">New comparison</h2>
          <p>Start with a repository, then choose a base and head revision.</p>
        </div>
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (repository) void submit();
          else if (!checking) void chooseRepository(url);
        }}
        aria-busy={checking || submitting}
      >
        <fieldset disabled={submitting} className="comparison-fields">
          <div className="repository-fields">
            <div className="field">
              <label htmlFor="repository-url">Repository URL</label>
              <div className="field-input">
                <Icon name="github" />
                <input
                  id="repository-url"
                  ref={urlInput}
                  value={url}
                  onChange={(event) => {
                    reset(event.target.value);
                  }}
                  type="url"
                  placeholder="https://github.com/owner/repository"
                  required
                  maxLength={512}
                  spellCheck={false}
                  autoCapitalize="none"
                  autoComplete="off"
                />
              </div>
            </div>
            {recentRepositories.length > 0 && (
              <div className="field">
                <label htmlFor="recent-repository">Recent repositories</label>
                <select
                  id="recent-repository"
                  value={recentRepositories.includes(url) ? url : ""}
                  onChange={(event) => {
                    if (event.target.value) void chooseRepository(event.target.value);
                    else reset();
                  }}
                >
                  <option value="">Choose from history</option>
                  {recentRepositories.map((url) => (
                    <option key={url} value={url}>
                      {url.slice("https://github.com/".length)}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
          <div className="action-buttons repository-actions">
            {repository ? (
              <p className="repository-summary" role="status">
                <Icon name="check" />
                <span>
                  <strong>
                    {repository.owner}/{repository.name}
                  </strong>{" "}
                  · Public repository
                  {repository.defaultBranch && (
                    <>
                      {" "}
                      · Default branch <code>{repository.defaultBranch}</code>
                    </>
                  )}
                </span>
              </p>
            ) : (
              <button
                type="button"
                className="button button-primary"
                disabled={checking || !url}
                onClick={() => {
                  if (urlInput.current?.reportValidity()) void chooseRepository(url);
                }}
              >
                {checking ? "Checking repository…" : "Check repository"}
                <Icon name={checking ? "spinner" : "arrow"} spinning={checking} />
              </button>
            )}
            <button
              type="button"
              className="button button-quiet"
              disabled={!url}
              onClick={() => {
                reset();
                urlInput.current?.focus();
              }}
            >
              Clear selection
            </button>
          </div>
          {checking && (
            <p className="sr-only" role="status">
              Checking GitHub repository…
            </p>
          )}
          {!repository && (
            <div className="revision-fields revision-preview">
              {(["Base", "Head"] as const).map((side) => (
                <div className="field" key={side}>
                  <label htmlFor={`pending-${side}`} className="revision-title">
                    <Icon name="branch" /> {side} revision
                  </label>
                  <select id={`pending-${side}`} disabled>
                    <option>Awaiting repository</option>
                  </select>
                </div>
              ))}
            </div>
          )}
          {empty && (
            <p className="notice notice-warning" role="status">
              This repository has no commits to compare.
            </p>
          )}
          {repository && !empty && (
            <>
              <div className="revision-fields">
                <RevisionPicker
                  key={`base-${String(revisionReset)}`}
                  side="Base"
                  choice={base}
                  onChange={(choice) => {
                    setBase(choice);
                    setError(null);
                  }}
                  lists={lists}
                  load={more}
                />
                <RevisionPicker
                  key={`head-${String(revisionReset)}`}
                  side="Head"
                  choice={head}
                  onChange={(choice) => {
                    setHead(choice);
                    setError(null);
                  }}
                  lists={lists}
                  load={more}
                />
              </div>
              <p className="field-help">
                Branch and tag names resolve to exact commits when you run the analysis.
              </p>
            </>
          )}
        </fieldset>
        {repository && !empty && (
          <div className="comparison-actions">
            <button
              type="button"
              disabled={submitting}
              className="button button-secondary reset-revisions"
              onClick={() => {
                setBase(initialChoice);
                setHead(initialChoice);
                setRevisionReset((value) => value + 1);
                setError(null);
              }}
            >
              Reset revisions
            </button>
            <span className="action-note" role="status">
              {submitting ? "Resolving revisions and submitting…" : ""}
            </span>
            <button
              type="submit"
              className="button button-primary"
              disabled={submitting || !base.value.trim() || !head.value.trim()}
            >
              <Icon name={submitting ? "spinner" : "run"} spinning={submitting} /> Run analysis
            </button>
          </div>
        )}
        {error && (
          <p className="notice notice-danger form-notice" role="alert">
            <Icon name="warning" />
            {error}
          </p>
        )}
      </form>
    </section>
  );
}

export function AnalysisScope() {
  return (
    <aside className="panel scope-panel" aria-labelledby="scope-heading">
      <div className="scope-heading">
        <span className="scope-icon">
          <Icon name="shield" />
        </span>
        <h2 id="scope-heading">Analysis scope</h2>
      </div>
      <ul className="scope-list">
        <li>
          <span className="scope-item-icon">
            <Icon name="code" />
          </span>
          <div>
            <strong>JavaScript and TypeScript</strong>
            <span>Static dependencies and supported Express and Next.js routes.</span>
          </div>
        </li>
        <li>
          <span className="scope-item-icon">
            <Icon name="branch" />
          </span>
          <div>
            <strong>Exact commit comparison</strong>
            <span>Branches and tags resolve to immutable commits.</span>
          </div>
        </li>
        <li>
          <span className="scope-item-icon">
            <Icon name="lock" />
          </span>
          <div>
            <strong>Read-only analysis</strong>
            <span>The worker reads source without running repository scripts or tests.</span>
          </div>
        </li>
      </ul>
    </aside>
  );
}
