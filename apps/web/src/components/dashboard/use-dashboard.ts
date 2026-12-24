"use client";

import { useCallback, useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";

import type { HistoryFilters } from "@impactlens/shared";

import {
  AnalysisRequestError,
  getAnalysis,
  getAnalysisStatus,
  getHistory,
  getRecentRepositories,
  isPending,
  preferFreshJob,
  runIdPattern,
} from "../../lib/analysis-client";
import type { AnalysisHistory, AnalysisJob } from "../../lib/analysis-client";

const selectionEvent = "impactlens:run-selection";

function subscribeToRun(listener: () => void) {
  window.addEventListener("popstate", listener);
  window.addEventListener(selectionEvent, listener);
  return () => {
    window.removeEventListener("popstate", listener);
    window.removeEventListener(selectionEvent, listener);
  };
}

export function useSelectedRun() {
  return useSyncExternalStore(
    subscribeToRun,
    () => new URLSearchParams(window.location.search).get("run"),
    () => null,
  );
}

function subscribeToViewport(listener: () => void) {
  window.addEventListener("scroll", listener, { passive: true });
  window.addEventListener("resize", listener);
  const resize = new ResizeObserver(listener);
  resize.observe(document.body);
  return () => {
    window.removeEventListener("scroll", listener);
    window.removeEventListener("resize", listener);
    resize.disconnect();
  };
}

function visibleSection() {
  const history = document.getElementById("history");
  const run = document.getElementById("run-details");
  const threshold = Math.min(180, window.innerHeight / 3);
  const atEnd =
    window.scrollY > 0 &&
    window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
  if (history && (history.getBoundingClientRect().top <= threshold || atEnd)) return "History";
  if (run && run.getBoundingClientRect().top <= threshold) return "Report";
  return "Compare";
}

export function useWorkspaceSection() {
  return useSyncExternalStore(subscribeToViewport, visibleSection, () => "Compare");
}

export function runHref(id: string) {
  return `?run=${encodeURIComponent(id)}#run-details`;
}

export function selectRun(id: string) {
  if (new URLSearchParams(window.location.search).get("run") !== id) {
    window.history.pushState(null, "", runHref(id));
    window.dispatchEvent(new Event(selectionEvent));
  }
  requestAnimationFrame(() => {
    document.getElementById("run-heading")?.focus({ preventScroll: true });
    document.getElementById("run-details")?.scrollIntoView();
  });
}

export function clearRun(id: string) {
  const url = new URL(window.location.href);
  if (url.searchParams.get("run") !== id) return;
  url.searchParams.delete("run");
  url.hash = "history";
  window.history.replaceState(null, "", url);
  window.dispatchEvent(new Event(selectionEvent));
  requestAnimationFrame(() => {
    document.getElementById("history-heading")?.focus({ preventScroll: true });
    document.getElementById("history")?.scrollIntoView();
  });
}

export function requestMessage(error: unknown) {
  return error instanceof AnalysisRequestError
    ? error.message
    : "Could not connect to the local analysis service. Try again.";
}

type RunSnapshot = {
  id: string;
  job: AnalysisJob | null;
  error: string | null;
  notFound?: boolean;
  reportLoading?: boolean;
  reportError?: string;
};

export function useRun(
  id: string | null,
  submitted: AnalysisJob | null,
  historyJob: AnalysisJob | undefined,
  updateHistory: (job: AnalysisJob) => void,
) {
  const [snapshot, setSnapshot] = useState<RunSnapshot | null>(null);
  const [revision, setRevision] = useState(0);
  const seed = submitted?.id === id ? submitted : null;
  const invalid = id !== null && !runIdPattern.test(id);
  const reconcileHistory = useEffectEvent((job: AnalysisJob) =>
    historyJob?.id === job.id ? preferFreshJob(historyJob, job) : job,
  );

  useEffect(() => {
    if (!id || invalid) return;
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let current = seed;
    let consecutiveErrors = 0;

    async function readReport(runId: string, status: AnalysisJob) {
      try {
        const job = await getAnalysis(runId, controller.signal);
        if (!controller.signal.aborted) setSnapshot({ id: runId, job, error: null });
      } catch (error) {
        if (controller.signal.aborted) return;
        const notFound =
          error instanceof AnalysisRequestError && error.code === "ANALYSIS_NOT_FOUND";
        setSnapshot({
          id: runId,
          job: notFound ? null : status,
          notFound,
          error: notFound ? requestMessage(error) : null,
          reportError: notFound ? undefined : requestMessage(error),
        });
      }
    }

    async function readRun(runId: string) {
      try {
        const response = await getAnalysisStatus(runId, controller.signal);
        if (controller.signal.aborted) return;
        const job = reconcileHistory(current ? preferFreshJob(current, response) : response);
        current = job;
        consecutiveErrors = 0;
        setSnapshot({ id: runId, job, error: null, reportLoading: job.status === "completed" });
        updateHistory(job);
        if (job.status === "completed") void readReport(runId, job);
        if (isPending(job)) timeout = setTimeout(() => void readRun(runId), 1500);
      } catch (error) {
        if (controller.signal.aborted) return;
        const notFound =
          error instanceof AnalysisRequestError && error.code === "ANALYSIS_NOT_FOUND";
        setSnapshot((previous) => ({
          id: runId,
          job: notFound ? null : (current ?? (previous?.id === runId ? previous.job : null)),
          error: requestMessage(error),
          notFound,
        }));
        if (!notFound && current && isPending(current) && ++consecutiveErrors <= 3) {
          timeout = setTimeout(() => void readRun(runId), 3000);
        }
      }
    }

    void readRun(id);
    return () => {
      controller.abort();
      clearTimeout(timeout);
    };
  }, [id, invalid, revision, seed, updateHistory]);

  const selected = snapshot?.id === id ? snapshot : null;
  return {
    job: selected ? selected.job : seed,
    error: invalid ? "Use a link from comparison history." : (selected?.error ?? null),
    notFound: invalid || selected?.notFound === true,
    reportLoading: selected?.reportLoading === true || (!selected && seed?.status === "completed"),
    reportError: selected?.reportError,
    forget: (deletedId: string) => {
      setSnapshot((value) => (value?.id === deletedId ? null : value));
    },
    retry: () => {
      setSnapshot((value) =>
        value?.id === id
          ? {
              ...value,
              error: null,
              notFound: false,
              reportError: undefined,
              reportLoading: value.job?.status === "completed",
            }
          : value,
      );
      setRevision((value) => value + 1);
    },
  };
}

export function useHistory() {
  const [data, setData] = useState<AnalysisHistory | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [request, setRequest] = useState<{ cursor: string | null; filters: HistoryFilters }>(
    () => ({ cursor: null, filters: {} }),
  );
  const [repositoryRevision, setRepositoryRevision] = useState(0);
  const [recentRepositories, setRecentRepositories] = useState<string[]>([]);
  const [completed, setCompleted] = useState<typeof request | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void getRecentRepositories(controller.signal)
      .then((repositories) => {
        if (!controller.signal.aborted) setRecentRepositories(repositories);
      })
      .catch(() => {
        // History and manual repository entry are independently available.
      });
    return () => {
      controller.abort();
    };
  }, [repositoryRevision]);

  useEffect(() => {
    const controller = new AbortController();
    const { cursor, filters } = request;
    void getHistory(cursor, controller.signal, filters)
      .then((page) => {
        if (controller.signal.aborted) return;
        setData((previous) => {
          if (!previous) return page;
          const stored = new Map(previous.analyses.map((job) => [job.id, job]));
          const fresh = page.analyses.map((job) => {
            const known = stored.get(job.id);
            return known ? preferFreshJob(known, job) : job;
          });
          if (!cursor) return { ...page, analyses: fresh };
          for (const job of fresh) stored.set(job.id, job);
          return { ...page, analyses: [...stored.values()] };
        });
        setError(null);
        setCompleted(request);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setError(requestMessage(reason));
        setCompleted(request);
      });
    return () => {
      controller.abort();
    };
  }, [request]);

  const updateJob = useCallback(
    ({ id, updatedAt, status, attempts, startedAt, finishedAt, error }: AnalysisJob) => {
      setData((previous) => {
        const row = previous?.analyses.find((job) => job.id === id);
        if (!previous || !row) return previous;
        const incoming = { ...row, updatedAt, status, attempts, startedAt, finishedAt, error };
        if (preferFreshJob(row, incoming) === row) return previous;
        return {
          ...previous,
          analyses: previous.analyses.map((job) => (job.id === id ? incoming : job)),
        };
      });
    },
    [],
  );

  const busy = completed !== request;
  function refresh() {
    setRequest(({ filters }) => ({ cursor: null, filters }));
    setRepositoryRevision((revision) => revision + 1);
  }

  return {
    recentRepositories,
    filters: request.filters,
    setFilters: (filters: HistoryFilters) => {
      setData(null);
      setRequest({ cursor: null, filters });
    },
    updateJob,
    removeJob: (id: string) => {
      setData(
        (value) => value && { ...value, analyses: value.analyses.filter((job) => job.id !== id) },
      );
      refresh();
    },
    data,
    error: busy ? null : error,
    busy,
    refresh,
    more: () => {
      if (data?.nextCursor) setRequest(({ filters }) => ({ cursor: data.nextCursor, filters }));
    },
  };
}
