import { setTimeout as delay } from "node:timers/promises";

import { UnrecoverableError, Worker } from "bullmq";
import type { Job } from "bullmq";
import { Redis } from "ioredis";

import { identifyRoutesWithCompilerQueue, typeScriptAnalyzer } from "@impactlens/code-analyzer";
import {
  analysisAttempts,
  analysisConfigurationHash,
  analysisDeliveryId,
  analysisExecution,
  analysisIdentity,
  analysisJobName,
  analysisQueueName,
  analysisRunId,
  analysisVersion,
  createAnalysisQueue,
  dependencyImpactAnalysisVersion,
  factorImpactAnalysisVersion,
  impactReportVersion,
  labelledImpactAnalysisVersion,
  labelledImpactReportVersion,
  testImpactReportVersion,
  isAnalysisErrorCode,
  legacyAnalysisVersion,
  maxReportBytes,
  previousImpactAnalysisVersion,
  previousImpactReportVersion,
  QueueNamespaceMismatch,
  scoringImpactAnalysisVersion,
  testImpactAnalysisVersion,
} from "@impactlens/shared/analysis";
import type { AnalysisErrorCode } from "@impactlens/shared/analysis";
import type { AnalysisStore } from "@impactlens/shared/analysis-store";

import { classifyAnalysisFailure, ReportLimitError } from "./analysis-errors.js";
import { preparePinnedImpact } from "./analysis-pipeline.js";
import type { PreparedImpact } from "./analysis-pipeline.js";
import type { ImpactReport } from "./impact-report.js";
import type { DependencyGraph } from "@impactlens/graph-engine";
import type { PinnedComparison } from "@impactlens/shared/analysis";
import type { withGitWorkspace } from "./diff-git.js";
import { comparePinnedRevisions, DiffError } from "./exact-diff.js";
import { writeRevisionEvidence } from "./revision-snapshot-store.js";
import type { RevisionSnapshotStore, SnapshotPublication } from "./revision-snapshot-store.js";

const maxStalledCount = 1;
// Each active delivery requests one revision at a time and keeps its Redis lock while waiting.
const workerAnalyzer = { ...typeScriptAnalyzer, identifyRoutes: identifyRoutesWithCompilerQueue };

type Delivery = Job<Record<string, never>, void>;

function deliveryFailure(job: Delivery): AnalysisErrorCode {
  if (job.stalledCounter > maxStalledCount) return "ANALYSIS_INTERRUPTED";
  return isAnalysisErrorCode(job.failedReason) ? job.failedReason : "ANALYSIS_UNAVAILABLE";
}

class RetryableAnalysisError extends Error {}

export function startAnalysisWorker({
  redisUrl,
  store,
  snapshots,
  workspace,
  concurrency = 1,
  analyze = (comparison, version) =>
    preparePinnedImpact(comparison, workerAnalyzer, version, { snapshots, workspace }),
  prefix,
  lockDuration = 30_000,
  stalledInterval = 5_000,
  reconcileInterval = 2_000,
}: {
  redisUrl: string;
  store: AnalysisStore;
  snapshots?: RevisionSnapshotStore;
  workspace?: typeof withGitWorkspace;
  concurrency?: number;
  analyze?: (
    comparison: PinnedComparison,
    version: string,
  ) => Promise<PreparedImpact | ImpactReport>;
  prefix?: string;
  lockDuration?: number;
  stalledInterval?: number;
  reconcileInterval?: number;
}) {
  const connection = new Redis(redisUrl, {
    connectTimeout: 2_000,
    commandTimeout: 12_000,
    maxRetriesPerRequest: null,
    retryStrategy: (attempt) => Math.min(attempt * 250, 2_000),
  });
  connection.on("error", () => {});
  const queue = createAnalysisQueue(redisUrl, { prefix });

  async function processDelivery(job: Delivery, redisToken?: string) {
    const id = job.id && analysisRunId(job.id);
    if (!id || job.name !== analysisJobName) {
      throw new UnrecoverableError("INVALID_COMPARISON");
    }

    const run = await store.readDelivery(id);
    if (!run) throw new UnrecoverableError("INVALID_COMPARISON");
    // A reconciliation may have replaced this delivery while Redis still retained it.
    if (analysisDeliveryId(run) !== job.id) return;
    if (run.status === "completed") return;
    if (run.status === "failed") {
      const code =
        run.errorCode && isAnalysisErrorCode(run.errorCode)
          ? run.errorCode
          : "ANALYSIS_UNAVAILABLE";
      throw new UnrecoverableError(code);
    }

    // Read the snapshot before checking the lock so an old delivery cannot reclaim a newer claim.
    if (!redisToken || !(await job.extendLock(redisToken, lockDuration))) {
      throw new RetryableAnalysisError("ANALYSIS_UNAVAILABLE");
    }

    const { repositoryUrl, baseSha, headSha, analyzerVersion, configHash } = run;
    const pinned = { repositoryUrl, baseSha, headSha };
    const comparisonId = analysisIdentity(pinned, analyzerVersion, configHash).id;
    const legacy = analyzerVersion === legacyAnalysisVersion;
    const previousImpact = analyzerVersion === previousImpactAnalysisVersion;
    const factorImpact = analyzerVersion === factorImpactAnalysisVersion;
    const scoringImpact = analyzerVersion === scoringImpactAnalysisVersion;
    const testImpact =
      analyzerVersion === analysisVersion ||
      analyzerVersion === labelledImpactAnalysisVersion ||
      analyzerVersion === dependencyImpactAnalysisVersion ||
      analyzerVersion === testImpactAnalysisVersion;
    const expectedReportVersion =
      analyzerVersion === analysisVersion
        ? impactReportVersion
        : analyzerVersion === labelledImpactAnalysisVersion
          ? labelledImpactReportVersion
          : testImpact
            ? testImpactReportVersion
            : previousImpactReportVersion;
    let failure: AnalysisErrorCode | undefined;
    if (
      (!legacy && !previousImpact && !factorImpact && !scoringImpact && !testImpact) ||
      configHash !== analysisConfigurationHash(analyzerVersion)
    ) {
      failure = "ANALYSIS_VERSION_UNAVAILABLE";
    } else if (
      analysisExecution(pinned, analyzerVersion, configHash, run.generation, run.ownerId).id !== id
    ) {
      failure = "INVALID_COMPARISON";
    } else if (run.attempts >= analysisAttempts) {
      failure = "ANALYSIS_INTERRUPTED";
    }
    if (failure) {
      if (!(await store.failPending(run, failure))) {
        throw new RetryableAnalysisError("ANALYSIS_UNAVAILABLE");
      }
      throw new UnrecoverableError(failure);
    }

    const token = await store.claim(run);
    if (!token) throw new RetryableAnalysisError("ANALYSIS_UNAVAILABLE");

    let result;
    let graphs: DependencyGraph[] = [];
    let publications: ReadonlyMap<string, SnapshotPublication> | undefined;
    try {
      const output = legacy
        ? await comparePinnedRevisions(pinned, workspace)
        : await analyze(pinned, analyzerVersion);
      const analysis = "report" in output ? output.report : output;
      if ("report" in output) {
        graphs = output.graphs;
        publications = output.publications;
      }
      if (
        analysis.repositoryUrl !== repositoryUrl ||
        analysis.baseSha !== baseSha ||
        analysis.headSha !== headSha
      ) {
        throw new DiffError("INCOMPLETE_DIFF");
      }
      if ("reportVersion" in analysis) {
        if (
          analysis.reportVersion !== expectedReportVersion ||
          analysis.runId !== comparisonId ||
          analysis.analyzerVersion !== analyzerVersion ||
          analysis.configHash !== configHash
        )
          throw new DiffError("INVALID_COMPARISON");
        const { riskAssessment, riskFactors, testRecommendations, ...impact } = analysis;
        const report = {
          ...impact,
          runId: id,
          analyzerVersion,
          ...(!previousImpact && { riskFactors }),
          ...(!previousImpact && !factorImpact && { riskAssessment }),
          ...(testImpact && { testRecommendations }),
        };
        // JSONB rejects escaped NULs and unpaired UTF-16 units in source-derived string values.
        // Keep the canonical report JSON as text inside the existing result object.
        const reportJson = JSON.stringify(report);
        if (Buffer.byteLength(reportJson) > maxReportBytes) throw new ReportLimitError();
        result = { reportJson };
      } else {
        result = analysis;
      }
    } catch (error) {
      const { code, retry } = classifyAnalysisFailure(error);
      const terminal = !retry || run.attempts + 1 >= analysisAttempts;
      if (!(await store.recordAttemptFailure(id, token, terminal ? code : undefined))) {
        throw new RetryableAnalysisError("ANALYSIS_UNAVAILABLE");
      }
      if (terminal) throw new UnrecoverableError(code);
      throw new RetryableAnalysisError(code);
    }

    // Commit the result before acknowledging Redis. A replay sees the terminal row and exits.
    const publish = graphs.length
      ? store.complete(id, token, result, async (tx) => {
          for (const graph of graphs)
            await writeRevisionEvidence(tx, graph, publications?.get(graph.id));
        })
      : store.complete(id, token, result);
    if (!(await publish)) {
      throw new RetryableAnalysisError("ANALYSIS_UNAVAILABLE");
    }
  }

  const worker = new Worker<Record<string, never>, void>(
    analysisQueueName,
    async (job, token) => {
      try {
        await processDelivery(job, token);
      } catch (error) {
        if (error instanceof UnrecoverableError || error instanceof RetryableAnalysisError) {
          throw error;
        }
        throw new RetryableAnalysisError("ANALYSIS_UNAVAILABLE");
      }
    },
    {
      connection,
      prefix,
      autorun: false,
      concurrency,
      lockDuration,
      stalledInterval,
      maxStalledCount,
      maxStartedAttempts: analysisAttempts,
      runRetryDelay: 1_000,
    },
  );

  let lastQueueError = -Infinity;
  worker.on("error", () => {
    if (Date.now() - lastQueueError < 10_000) return;
    lastQueueError = Date.now();
    console.warn(JSON.stringify({ service: "worker", event: "queue_error" }));
  });
  worker.on("stalled", (id) => {
    const runId = analysisRunId(id);
    if (runId) {
      console.warn(JSON.stringify({ service: "worker", event: "analysis_stalled", id: runId }));
    }
  });
  const stop = new AbortController();
  let started = false;
  const stopped = new Promise<void>((resolve) => {
    stop.signal.addEventListener(
      "abort",
      () => {
        resolve();
      },
      { once: true },
    );
  });
  const done = Promise.race([worker.waitUntilReady(), stopped]).then(async () => {
    if (stop.signal.aborted) return;
    started = true;
    await worker.run();
  });

  let reconciliationFailed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reconciliation: Promise<void>;

  async function reconcile() {
    let cursor: string | undefined;
    while (!stop.signal.aborted) {
      const pending = await store.unsettled(cursor);
      for (const run of pending) {
        stop.signal.throwIfAborted();
        const deliveryId = analysisDeliveryId(run);
        const delivery = await queue.getJob(deliveryId);
        const state = await delivery?.getState();
        if (run.status === "completed" || run.status === "failed") {
          if (delivery && (state === "completed" || state === "failed") && state !== run.status) {
            // PostgreSQL may have committed after a delivery lost its lock. Discard the stale marker.
            await delivery.remove();
          }
          if (!delivery || state === "completed" || state === "failed") {
            await store.settleDelivery(run);
          }
        } else if (!delivery) {
          await queue.enqueue(deliveryId);
        } else if (state === "completed") {
          // Fence the completed delivery in PostgreSQL before issuing a fresh Redis job.
          // If enqueue fails, the next reconciliation uses the saved token.
          const deliveryToken = await store.replaceCompletedDelivery(run);
          if (deliveryToken) await queue.enqueue(analysisDeliveryId({ id: run.id, deliveryToken }));
        } else if (state === "failed") {
          // Refresh the counters after observing the terminal queue state.
          const failed = await queue.getJob(deliveryId);
          if (failed) await store.failPending(run, deliveryFailure(failed));
        }
        cursor = run.id;
      }
      if (pending.length < 50) return;
    }
  }

  function scheduleReconciliation() {
    reconciliation = reconcile()
      .then(() => {
        reconciliationFailed = false;
      })
      .catch(() => {
        if (!stop.signal.aborted && !reconciliationFailed) {
          console.warn(JSON.stringify({ service: "worker", event: "analysis_reconcile_deferred" }));
        }
        reconciliationFailed = true;
      })
      .finally(() => {
        if (!stop.signal.aborted) timer = setTimeout(scheduleReconciliation, reconcileInterval);
      });
  }
  scheduleReconciliation();

  let closing: Promise<void> | undefined;
  return {
    done,
    isConsuming: () => {
      return !stop.signal.aborted && worker.isRunning() && connection.status === "ready";
    },
    checkQueue: queue.checkConnection,
    close() {
      closing ??= (async () => {
        stop.abort();
        clearTimeout(timer);
        try {
          await worker.close(!started);
        } finally {
          connection.disconnect();
          await reconciliation;
          await queue.close();
        }
      })();
      return closing;
    },
  };
}

export function startInstalledAnalysisWorker(
  options: Omit<Parameters<typeof startAnalysisWorker>[0], "prefix">,
) {
  const stop = new AbortController();
  const isStopped = () => stop.signal.aborted;
  let worker: ReturnType<typeof startAnalysisWorker> | undefined;
  const done = (async () => {
    while (!isStopped()) {
      let prefix: string;
      try {
        prefix = await options.store.queuePrefix();
      } catch (error) {
        if (error instanceof QueueNamespaceMismatch) throw error;
        await delay(2_000, undefined, { signal: stop.signal }).catch(() => undefined);
        continue;
      }
      if (isStopped()) return;
      worker = startAnalysisWorker({ ...options, prefix });
      return worker.done;
    }
  })();

  return {
    done,
    async checkQueue() {
      if (!worker) throw new Error("Analysis queue is unavailable");
      await worker.checkQueue();
    },
    isConsuming: () => worker?.isConsuming() ?? false,
    async close() {
      stop.abort();
      await worker?.close();
      await done.catch(() => undefined);
    },
  };
}
