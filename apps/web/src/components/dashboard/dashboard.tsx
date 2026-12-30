"use client";

import { ClerkFailed, ClerkLoading, UserButton, useAuth } from "@clerk/nextjs";
import { useEffect, useState } from "react";

import { analysisAuthEvent } from "../../lib/analysis-client";
import type { AnalysisJob } from "../../lib/analysis-client";
import { Brand, ImpactDiagram } from "../brand";
import { AnalysisScope, ComparisonForm } from "./comparison-form";
import { ThemeToggle } from "../theme-toggle";
import { History } from "./history";
import { Icon } from "./icons";
import { RunDetails } from "./run-details";
import {
  clearRun,
  selectRun,
  useHistory,
  useRun,
  useSelectedRun,
  useWorkspaceSection,
} from "./use-dashboard";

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
      <main className="auth-screen account-state">
        <ClerkLoading>
          <p role="status">
            <Icon name="spinner" spinning /> Loading account…
          </p>
        </ClerkLoading>
        <ClerkFailed>
          <p role="alert">Account controls could not load. Refresh the page to try again.</p>
        </ClerkFailed>
      </main>
    );
  }
  if (authError || !isSignedIn || currentSession !== sessionId) {
    return (
      <main className="auth-screen account-state">
        <Brand />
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
  const section = useWorkspaceSection();
  const [submitted, setSubmitted] = useState<AnalysisJob | null>(null);
  const [notice, setNotice] = useState("");
  const { updateJob, removeJob, recentRepositories, ...history } = useHistory();
  const historyJob = history.data?.analyses.find((job) => job.id === id);
  const { forget, ...run } = useRun(id, submitted, historyJob, updateJob);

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
      <header className="shell-brand">
        <Brand />
      </header>
      <aside className="sidebar">
        <nav className="sidebar-nav" aria-label="Workspace">
          <a
            className="nav-link"
            href="#compare"
            aria-current={section === "Compare" ? "location" : undefined}
          >
            <Icon name="compare" />
            Compare
          </a>
          {id && (
            <a
              className="nav-link run-link"
              href="#run-details"
              aria-current={section === "Report" ? "location" : undefined}
            >
              <Icon name="overview" />
              Report
            </a>
          )}
          <a
            className="nav-link"
            href="#history"
            aria-current={section === "History" ? "location" : undefined}
          >
            <Icon name="history" />
            History
          </a>
        </nav>
        <div className="sidebar-footer">
          <Icon name="monitor" />
          <span>Local workspace</span>
        </div>
      </aside>
      <header className="topbar">
        <div className="breadcrumb">
          <span>Workspace</span>
          <Icon name="chevron" /> <strong>{section}</strong>
        </div>
        <div className="workspace-account">
          <ThemeToggle />
          <UserButton afterSwitchSessionUrl="/" userProfileMode="modal" />
        </div>
      </header>
      <main id="compare" className="workspace-content" tabIndex={-1}>
        <section className="panel page-heading" aria-labelledby="compare-title">
          <div className="hero-copy">
            <span className="platform-label">
              <Icon name="github" /> Public GitHub repositories
            </span>
            <h1 id="compare-title">Compare revisions</h1>
            <p>Trace what changed, which code depends on it, and which tests to run.</p>
          </div>
          <ImpactDiagram />
        </section>
        <div className="setup-grid">
          <ComparisonForm onSubmit={onSubmit} recentRepositories={recentRepositories} />
          <AnalysisScope />
        </div>
        {id && <RunDetails {...run} onRerun={onSubmit} onDelete={onDelete} />}
        <div role="status">
          {notice && (
            <p className="notice notice-success">
              <Icon name="check" />
              {notice}
            </p>
          )}
        </div>
        <History
          {...history}
          repositories={recentRepositories}
          selectedId={id}
          selectedJob={run.job}
        />
      </main>
    </div>
  );
}
