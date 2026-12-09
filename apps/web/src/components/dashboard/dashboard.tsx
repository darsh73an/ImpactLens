"use client";

import { ClerkFailed, ClerkLoading, UserButton, useAuth } from "@clerk/nextjs";
import { useEffect, useState } from "react";

import { analysisAuthEvent } from "../../lib/analysis-client";
import type { AnalysisJob } from "../../lib/analysis-client";
import { AnalysisScope, ComparisonForm } from "./comparison-form";
import { History } from "./history";
import { Icon } from "./icons";
import { RunDetails } from "./run-details";
import { clearRun, selectRun, useHistory, useRun, useSelectedRun } from "./use-dashboard";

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

export function Dashboard({ sessionId }: { sessionId: string }) {
  const { isLoaded, isSignedIn, sessionId: currentSession } = useAuth();
  const [authError, setAuthError] = useState<"disabled" | "session" | null>(null);

  useEffect(() => {
    const reject = (event: Event) => {
      if (event instanceof CustomEvent)
        setAuthError(event.detail === "ACCOUNT_DISABLED" ? "disabled" : "session");
    };
    window.addEventListener(analysisAuthEvent, reject);
    return () => {
      window.removeEventListener(analysisAuthEvent, reject);
    };
  }, []);

  if (!isLoaded) {
    return (
      <main className="auth-screen">
        <ClerkLoading>
          <p role="status">Loading account…</p>
        </ClerkLoading>
        <ClerkFailed>
          <p role="alert">Account controls could not load. Refresh the page to try again.</p>
        </ClerkFailed>
      </main>
    );
  }
  if (authError || !isSignedIn || currentSession !== sessionId) {
    return (
      <main className="auth-screen">
        <h1>{authError === "disabled" ? "Account access disabled" : "Sign-in required"}</h1>
        <p role="alert">
          {authError === "disabled"
            ? "This account no longer has access to ImpactLens."
            : "Your dashboard session ended or changed."}
        </p>
        {isSignedIn ? (
          <div className="workspace-account">
            <UserButton afterSwitchSessionUrl="/" />
            <a className="button button-secondary" href="/">
              Reload dashboard
            </a>
          </div>
        ) : (
          <a className="button button-primary" href="/sign-in">
            Sign in
          </a>
        )}
      </main>
    );
  }
  return <Workspace />;
}

function Workspace() {
  const id = useSelectedRun();
  const [submitted, setSubmitted] = useState<AnalysisJob | null>(null);
  const [notice, setNotice] = useState("");
  const { updateJob, removeJob, recentRepositories, ...history } = useHistory();
  const { forget, ...run } = useRun(id, submitted, updateJob);

  useEffect(() => {
    if (id && window.location.hash === "#run-details") {
      document.getElementById("run-details")?.scrollIntoView();
    }
  }, [id]);

  function onSubmit(job: AnalysisJob) {
    setNotice("");
    setSubmitted(job);
    selectRun(job.id);
    history.refresh();
  }

  function onDelete(id: string) {
    clearRun(id);
    forget(id);
    setSubmitted((job) => (job?.id === id ? null : job));
    removeJob(id);
    setNotice("Analysis deleted.");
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
            <UserButton afterSwitchSessionUrl="/" userProfileMode="modal" />
          </div>
        </header>
        <main id="compare" className="workspace-content" tabIndex={-1}>
          <div className="page-heading">
            <h1>Compare revisions</h1>
            <p>Trace the impact of code changes between two Git commits.</p>
          </div>
          <div className="setup-grid">
            <ComparisonForm onSubmit={onSubmit} recentRepositories={recentRepositories} />
            <AnalysisScope />
          </div>
          {id && <RunDetails {...run} onRerun={onSubmit} onDelete={onDelete} />}
          <div role="status">{notice && <p className="notice">{notice}</p>}</div>
          <History
            {...history}
            repositories={recentRepositories}
            selectedId={id}
            selectedJob={run.job}
          />
        </main>
      </div>
    </div>
  );
}
