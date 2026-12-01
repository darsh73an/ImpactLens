import { UnrecoverableError, Worker } from "bullmq";
import type { Job } from "bullmq";
import { Redis } from "ioredis";

import {
  analysisAttempts,
  analysisConfigHash,
  analysisIdentity,
  analysisIdPattern,
  analysisJobName,
  analysisQueueName,
  analysisVersion,
  createAnalysisQueue,
  isAnalysisErrorCode,
} from "@impactlens/shared/analysis";
import type { AnalysisErrorCode } from "@impactlens/shared/analysis";
import type { AnalysisStore } from "@impactlens/shared/analysis-store";

import { classifyAnalysisFailure } from "./analysis-errors.js";
import { comparePinnedRevisions, DiffError } from "./exact-diff.js";

const maxStalledCount = 1;

type Delivery = Job<Record<string, never>, void>;

function deliveryFailure(job: Delivery): AnalysisErrorCode {
  if (job.stalledCounter > maxStalledCount) return "ANALYSIS_INTERRUPTED";
  return isAnalysisErrorCode(job.failedReason) ? job.failedReason : "ANALYSIS_UNAVAILABLE";
}

class RetryableAnalysisError extends Error {}

export function startAnalysisWorker({
  redisUrl,
  store,
  compare = comparePinnedRevisions,
  prefix,
  lockDuration = 30_000,
  stalledInterval = 5_000,
  reconcileInterval = 2_000,
}: {
  redisUrl: string;
  store: AnalysisStore;
  compare?: typeof comparePinnedRevisions;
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
    const id = job.id;
    if (!id || !analysisIdPattern.test(id) || job.name !== analysisJobName) {
      throw new UnrecoverableError("INVALID_COMPARISON");
    }

    const run = await store.readDelivery(id);
    if (!run) throw new UnrecoverableError("INVALID_COMPARISON");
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

    const { repositoryUrl, baseSha, headSha } = run;
    const pinned = { repositoryUrl, baseSha, headSha };
    let failure: AnalysisErrorCode | undefined;
    if (run.analyzerVersion !== analysisVersion || run.configHash !== analysisConfigHash) {
      failure = "ANALYSIS_VERSION_UNAVAILABLE";
    } else if (analysisIdentity(pinned).id !== id) {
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
    try {
      result = await compare(pinned);
      if (
        result.repositoryUrl !== repositoryUrl ||
        result.baseSha !== baseSha ||
        result.headSha !== headSha
      ) {
        throw new DiffError("INCOMPLETE_DIFF");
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
    if (!(await store.complete(id, token, result))) {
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
      concurrency: 1,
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
    if (analysisIdPattern.test(id)) {
      console.warn(JSON.stringify({ service: "worker", event: "analysis_stalled", id }));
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
        const delivery = await queue.getJob(run.id);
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
          await queue.enqueue(run.id);
        } else if (state === "failed") {
          // Refresh the counters after observing the terminal queue state.
          const failed = await queue.getJob(run.id);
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
