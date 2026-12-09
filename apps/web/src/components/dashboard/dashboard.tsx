"use client";

import { UserButton } from "@clerk/nextjs";
import { useEffect, useState } from "react";

import type { AnalysisJob } from "../../lib/analysis-client";
import { AnalysisScope, ComparisonForm } from "./comparison-form";
import { History } from "./history";
import { Icon } from "./icons";
import { RunDetails } from "./run-details";
import { selectRun, useHistory, useRun, useSelectedRun } from "./use-dashboard";

function toggleTheme() {
  const root = document.documentElement;
  const dark = root.dataset.theme
    ? root.dataset.theme === "dark"
    : window.matchMedia("(prefers-color-scheme: dark)").matches;
  const theme = dark ? "light" : "dark";
  root.dataset.theme = theme;
  try {
    localStorage.setItem("impactlens-theme", theme);
  } catch {
    // The current tab still supports theming when persistent storage is unavailable.
  }
}

export function Dashboard() {
  const id = useSelectedRun();
  const [submitted, setSubmitted] = useState<AnalysisJob | null>(null);
  const { updateJob, ...history } = useHistory();
  const run = useRun(id, submitted, updateJob);

  useEffect(() => {
    if (id && window.location.hash === "#run-details") {
      document.getElementById("run-details")?.scrollIntoView();
    }
  }, [id]);

  function onSubmit(job: AnalysisJob) {
    setSubmitted(job);
    selectRun(job.id);
    history.refresh();
  }

  return (
    <div className="dashboard-shell">
      <a href="#compare" className="skip-link">
        Skip to main content
      </a>
      <aside className="sidebar">
        <a className="wordmark" href="/" aria-label="ImpactLens home">
          <span className="brand-mark">
            <Icon name="lens" />
          </span>
          <span>ImpactLens</span>
        </a>
        <nav className="sidebar-nav" aria-label="Workspace">
          <a className="nav-link" href="#compare">
            <Icon name="compare" />
            Compare
          </a>
          <a className="nav-link" href="#history">
            <Icon name="history" />
            History
          </a>
        </nav>
        <div className="sidebar-footer">
          <Icon name="monitor" />
          <span>Local workspace</span>
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <div className="breadcrumb">
            <span>Workspace</span>
            <Icon name="chevron" /> <strong>Analysis</strong>
          </div>
          <div className="workspace-account">
            <button
              type="button"
              className="icon-button theme-toggle"
              aria-label="Toggle color theme"
              title="Toggle color theme"
              onClick={toggleTheme}
            >
              <span className="theme-moon">
                <Icon name="moon" />
              </span>
              <span className="theme-sun">
                <Icon name="sun" />
              </span>
            </button>
            <UserButton />
          </div>
        </header>
        <main id="compare" className="workspace-content" tabIndex={-1}>
          <div className="page-heading">
            <h1>Compare revisions</h1>
            <p>Trace the impact of code changes between two Git commits.</p>
          </div>
          <div className="setup-grid">
            <ComparisonForm onSubmit={onSubmit} />
            <AnalysisScope />
          </div>
          {id && <RunDetails {...run} onRerun={onSubmit} />}
          <History {...history} selectedId={id} selectedJob={run.job} />
        </main>
      </div>
    </div>
  );
}
