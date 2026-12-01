"use client";

import { useEffect, useRef, useState } from "react";

import { submitComparison, validateComparison } from "../../lib/analysis-client";
import type { AnalysisJob, ComparisonInput } from "../../lib/analysis-client";
import { Icon } from "./icons";
import { requestMessage } from "./use-dashboard";

type Operation = "validate" | "submit";
const initialInput: ComparisonInput = { repositoryUrl: "", base: "", head: "" };

export function ComparisonForm({ onSubmit }: { onSubmit: (job: AnalysisJob) => void }) {
  const [input, setInput] = useState(initialInput);
  const [operation, setOperation] = useState<Operation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [validated, setValidated] = useState<string | null>(null);
  const pending = useRef<AbortController | null>(null);

  useEffect(() => () => pending.current?.abort(), []);

  function update(field: keyof ComparisonInput, value: string) {
    setInput((current) => ({ ...current, [field]: value }));
    setError(null);
    setValidated(null);
  }

  async function runOperation(operation: Operation) {
    if (pending.current) return;
    const checkOnly = operation === "validate";
    const controller = new AbortController();
    pending.current = controller;
    setError(null);
    setValidated(null);
    setOperation(operation);

    const comparison = {
      repositoryUrl: input.repositoryUrl.trim(),
      base: input.base.trim(),
      head: input.head.trim(),
    };
    try {
      if (checkOnly) {
        const url = await validateComparison(comparison, controller.signal);
        if (!controller.signal.aborted) setValidated(url);
      } else {
        const job = await submitComparison(comparison, controller.signal);
        if (!controller.signal.aborted) onSubmit(job);
      }
    } catch (reason) {
      if (!controller.signal.aborted) setError(requestMessage(reason));
    } finally {
      if (!controller.signal.aborted) {
        pending.current = null;
        setOperation(null);
      }
    }
  }

  return (
    <section className="panel comparison-panel" aria-labelledby="configuration-title">
      <div className="panel-heading">
        <span className="panel-heading-icon">
          <Icon name="branch" />
        </span>
        <div>
          <h2 id="configuration-title">Comparison setup</h2>
          <p>Choose a public repository and the revisions to compare.</p>
        </div>
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void runOperation("submit");
        }}
        aria-busy={operation !== null}
      >
        <fieldset disabled={operation !== null} className="comparison-fields">
          <div className="field">
            <label htmlFor="repository-url">Repository URL</label>
            <div className="field-input">
              <Icon name="github" />
              <input
                id="repository-url"
                value={input.repositoryUrl}
                onChange={(event) => {
                  update("repositoryUrl", event.target.value);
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
          <div className="revision-fields">
            <div className="field">
              <label htmlFor="base-revision">Base revision</label>
              <div className="field-input">
                <Icon name="branch" />
                <input
                  id="base-revision"
                  value={input.base}
                  onChange={(event) => {
                    update("base", event.target.value);
                  }}
                  placeholder="e.g. main"
                  required
                  maxLength={512}
                  spellCheck={false}
                  autoCapitalize="none"
                  autoComplete="off"
                  aria-describedby="revision-help"
                />
              </div>
            </div>
            <div className="field">
              <label htmlFor="head-revision">Head revision</label>
              <div className="field-input">
                <Icon name="branch" />
                <input
                  id="head-revision"
                  value={input.head}
                  onChange={(event) => {
                    update("head", event.target.value);
                  }}
                  placeholder="e.g. feature/auth"
                  required
                  maxLength={512}
                  spellCheck={false}
                  autoCapitalize="none"
                  autoComplete="off"
                  aria-describedby="revision-help"
                />
              </div>
            </div>
          </div>
          <p id="revision-help" className="field-help">
            Use branch names, tags, or full commit SHAs.
          </p>
        </fieldset>
        <div className="comparison-actions">
          <div className="action-note" role="status">
            <Icon name="lock" />
            <span>
              {operation === "submit"
                ? "Resolving revisions and submitting…"
                : operation === "validate"
                  ? "Checking repository visibility…"
                  : "Read-only GitHub access"}
            </span>
          </div>
          <div className="action-buttons">
            <button
              type="button"
              className="button button-secondary"
              disabled={operation !== null}
              onClick={(event) => {
                if (event.currentTarget.form?.reportValidity()) void runOperation("validate");
              }}
            >
              <Icon
                name={operation === "validate" ? "spinner" : "shield"}
                spinning={operation === "validate"}
              />
              Validate
            </button>
            <button type="submit" className="button button-primary" disabled={operation !== null}>
              <Icon
                name={operation === "submit" ? "spinner" : "run"}
                spinning={operation === "submit"}
              />
              Run analysis
            </button>
          </div>
        </div>
        {error && (
          <p className="notice notice-danger form-notice" role="alert">
            <Icon name="warning" />
            {error}
          </p>
        )}
        {validated && (
          <p className="notice notice-success form-notice" role="status">
            <Icon name="check" />
            <span>Public repository verified. Revision availability is checked at submission.</span>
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
          <Icon name="code" />
        </span>
        <h2 id="scope-heading">Analysis scope</h2>
      </div>
      <ul className="scope-list">
        <li>
          <Icon name="files" />
          <div>
            <strong>JavaScript and TypeScript</strong>
            <span>Static dependencies and supported Express and Next.js routes.</span>
          </div>
        </li>
        <li>
          <Icon name="branch" />
          <div>
            <strong>Exact commit comparison</strong>
            <span>Branches and tags resolve to immutable commits.</span>
          </div>
        </li>
        <li>
          <Icon name="terminal" />
          <div>
            <strong>Static, read-only analysis</strong>
            <span>
              Runtime imports can be unresolved. The worker never executes repository scripts or
              tests.
            </span>
          </div>
        </li>
      </ul>
    </aside>
  );
}
