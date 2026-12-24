import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import { Queue } from "bullmq";
import { Redis } from "ioredis";

export type PinnedComparison = {
  repositoryUrl: string;
  baseSha: string;
  headSha: string;
};

export const legacyAnalysisVersion = "exact-diff-v1";
export const previousImpactAnalysisVersion = "impact-analysis-v1";
export const factorImpactAnalysisVersion = "impact-analysis-v2";
export const scoringImpactAnalysisVersion = "impact-analysis-v3";
export const testImpactAnalysisVersion = "impact-analysis-v4";
export const dependencyImpactAnalysisVersion = "impact-analysis-v5";
export const labelledImpactAnalysisVersion = "impact-analysis-v6";
export const projectImpactAnalysisVersion = "impact-analysis-v7";
export const bindingImpactAnalysisVersion = "impact-analysis-v8";
export const testRouteImpactAnalysisVersion = "impact-analysis-v9";
export const analysisVersion = "impact-analysis-v10";
export const previousImpactReportVersion = "impact-report-v1";
export const testImpactReportVersion = "impact-report-v2";
export const labelledImpactReportVersion = "impact-report-v3";
export const impactReportVersion = "impact-report-v4";
export const defaultTestDiscovery = {
  suffixes: [
    ".integration.test",
    ".integration.spec",
    ".integration-test",
    ".integration-spec",
    "-integration-test",
    "-integration-spec",
    ".test",
    ".spec",
  ],
  directories: ["__tests__"],
} as const;
const legacyAnalysisConfigHash = sha256(JSON.stringify({}));
const projectAnalysisConfigHash = sha256(JSON.stringify({ testDiscovery: defaultTestDiscovery }));
const testRouteConfigHash = sha256(
  JSON.stringify({ testDiscovery: defaultTestDiscovery, excludeTestRoutes: true }),
);

export const analysisConfigHash = sha256(
  JSON.stringify({
    testDiscovery: defaultTestDiscovery,
    excludeTestRoutes: true,
    constructionImpact: true,
  }),
);

export function usesTestRouteExclusions(version: string) {
  return version === analysisVersion || version === testRouteImpactAnalysisVersion;
}

export function usesProjectAnalysis(version: string) {
  return (
    usesTestRouteExclusions(version) ||
    version === bindingImpactAnalysisVersion ||
    version === projectImpactAnalysisVersion
  );
}

export function analysisConfigurationHash(version: string) {
  if (version === analysisVersion) return analysisConfigHash;
  if (version === testRouteImpactAnalysisVersion) return testRouteConfigHash;
  return usesProjectAnalysis(version) ? projectAnalysisConfigHash : legacyAnalysisConfigHash;
}
export const analysisIdPattern = /^analysis-[0-9a-f]{64}(?![\s\S])/;
export const analysisQueueName = "analysis";
export const maxReportBytes = 32 * 1024 * 1024;

export function parseQueueNamespace(value: string | undefined) {
  if (!value || !/^[a-z0-9][a-z0-9_-]{0,47}(?![\s\S])/.test(value)) {
    throw new Error(
      "Set a valid ANALYSIS_QUEUE_NAMESPACE (1–48 lowercase letters, digits, underscores or hyphens).",
    );
  }
  return value;
}

export class QueueNamespaceMismatch extends Error {}

export function redisEndpointHash(redisUrl: string) {
  const url = new URL(redisUrl);
  // Hash the endpoint and logical database only. Credentials may rotate independently.
  const logicalDb = Number(url.pathname.slice(1) || "0");
  if (
    !["redis:", "rediss:"].includes(url.protocol) ||
    !url.hostname ||
    !/^\/?\d*$/.test(url.pathname) ||
    !Number.isSafeInteger(logicalDb) ||
    url.search ||
    url.hash
  ) {
    throw new Error("Set a valid REDIS_URL with an optional logical database path.");
  }
  return sha256(
    JSON.stringify([url.protocol, url.hostname.toLowerCase(), url.port || "6379", logicalDb]),
  );
}
export const analysisJobName = "compare-pinned-revisions";
export const analysisAttempts = 3;
export const analysisRetryDelayMs = 1_000;

function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export function analysisIdentity(
  { repositoryUrl, baseSha, headSha }: PinnedComparison,
  analyzerVersion = analysisVersion,
  configHash = analysisConfigurationHash(analyzerVersion),
) {
  const id = `analysis-${sha256(JSON.stringify([repositoryUrl, baseSha, headSha, analyzerVersion, configHash]))}`;
  return { id, repositoryUrl, baseSha, headSha, analyzerVersion, configHash };
}

export function analysisExecution(
  comparison: PinnedComparison,
  analyzerVersion: string,
  configHash: string,
  generation: number,
  ownerId: string | null = null,
) {
  const identity = analysisIdentity(comparison, analyzerVersion, configHash);
  const id =
    ownerId !== null
      ? `analysis-${sha256(JSON.stringify([identity.id, generation, ownerId]))}`
      : generation === 1
        ? identity.id
        : `analysis-${sha256(JSON.stringify([identity.id, generation]))}`;
  return { ...identity, id, generation };
}

export function analysisDeliveryId({
  id,
  deliveryToken,
}: {
  id: string;
  deliveryToken: string | null;
}) {
  return deliveryToken ? `${id}-${deliveryToken}` : id;
}

export function analysisRunId(deliveryId: string) {
  const id = deliveryId.slice(0, "analysis-".length + 64);
  return analysisIdPattern.test(id) ? id : undefined;
}

export const analysisErrors = {
  INVALID_COMPARISON: "The stored repository URL or commit SHAs are invalid.",
  REPOSITORY_LIMIT: "The selected revisions exceed the repository resource limits.",
  DIFF_LIMIT: "The selected revisions exceed the diff size or changed path limit.",
  DIFF_TIMEOUT: "The comparison exceeded the time limit.",
  GIT_FAILED: "Git could not retrieve or read the selected commits.",
  GIT_TRANSIENT: "GitHub could not serve the selected commits. Try again later.",
  INCOMPLETE_DIFF: "The selected commits could not be compared completely.",
  UNSUPPORTED_PATH: "The repository contains a path the worker cannot represent safely.",
  WORKSPACE_FAILED: "The worker could not prepare or clean up the temporary workspace.",
  ANALYSIS_INTERRUPTED: "The worker was interrupted too many times to complete the comparison.",
  ANALYSIS_UNAVAILABLE: "The worker or a required service could not complete the comparison.",
  ANALYSIS_VERSION_UNAVAILABLE: "The worker does not support this comparison version.",
  REPORT_LIMIT: "The impact report exceeded its storage size limit.",
} as const;

export type AnalysisErrorCode = keyof typeof analysisErrors;

export function isAnalysisErrorCode(code: string): code is AnalysisErrorCode {
  return Object.hasOwn(analysisErrors, code);
}

const redisTimeoutMs = 2_000;

export function createAnalysisQueue(
  redisUrl: string,
  { prefix, retryDelayMs = analysisRetryDelayMs }: { prefix?: string; retryDelayMs?: number } = {},
) {
  let client: ReturnType<typeof initialize> | undefined;
  let closed = false;

  function initialize() {
    const connection = new Redis(redisUrl, {
      lazyConnect: true,
      connectTimeout: redisTimeoutMs,
      commandTimeout: redisTimeoutMs,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      retryStrategy: (attempt) => Math.min(attempt * 250, redisTimeoutMs),
    });
    // BullMQ propagates Redis errors to the queue; callers receive bounded command failures.
    connection.on("error", () => {});
    const queue = new Queue<Record<string, never>, void, typeof analysisJobName>(
      analysisQueueName,
      {
        connection,
        prefix,
        skipMetasUpdate: true,
        defaultJobOptions: {
          attempts: analysisAttempts,
          backoff: { type: "exponential", delay: retryDelayMs },
          removeOnComplete: { age: 86_400, count: 1_000 },
          removeOnFail: { age: 86_400, count: 1_000 },
          stackTraceLimit: 0,
        },
      },
    );
    queue.on("error", () => {});

    const deadline = new AbortController();
    let closing: Promise<void> | undefined;
    function close() {
      return (closing ??= (async () => {
        deadline.abort();
        connection.disconnect();
        await queue.close();
      })());
    }

    // The TCP timeout ends when the socket connects. Bound the Redis and BullMQ handshakes too.
    const ready = Promise.race([
      queue.waitUntilReady(),
      delay(redisTimeoutMs, undefined, { signal: deadline.signal }).then(() => {
        throw new Error("Analysis queue readiness timed out");
      }),
    ])
      .catch(async (error: unknown) => {
        try {
          await close();
        } finally {
          client = undefined;
        }
        throw error;
      })
      .finally(() => {
        deadline.abort();
      });
    return { connection, queue, ready, close };
  }

  function checkOpen() {
    if (closed) throw new Error("Analysis queue is closed");
  }

  async function open() {
    checkOpen();
    const current = (client ??= initialize());
    await current.ready;
    checkOpen();
    // Established clients keep reconnecting in the background. Commands still fail fast in outages.
    if (current.connection.status !== "ready") {
      throw new Error("Analysis queue is unavailable");
    }
    return current.queue;
  }

  return {
    async enqueue(id: string) {
      const queue = await open();
      await queue.add(analysisJobName, {}, { jobId: id });
    },
    async getJob(id: string) {
      return (await open()).getJob(id);
    },
    checkConnection: async () => {
      await (await open()).getJobCounts("waiting");
    },
    async close() {
      closed = true;
      await client?.close();
    },
  };
}

export type AnalysisQueue = ReturnType<typeof createAnalysisQueue>;

export function createInstallationQueue(
  redisUrl: string,
  resolvePrefix: () => Promise<string>,
): AnalysisQueue {
  let queue: AnalysisQueue | undefined;
  let opening: Promise<AnalysisQueue> | undefined;
  let closed = false;

  function checkOpen() {
    if (closed) throw new Error("Analysis queue is closed");
  }

  async function open() {
    checkOpen();
    return (opening ??= (async () => {
      const prefix = await resolvePrefix();
      checkOpen();
      return (queue = createAnalysisQueue(redisUrl, { prefix }));
    })().catch((error: unknown) => {
      opening = undefined;
      throw error;
    }));
  }

  return {
    enqueue: async (id) => (await open()).enqueue(id),
    getJob: async (id) => (await open()).getJob(id),
    checkConnection: async () => (await open()).checkConnection(),
    async close() {
      closed = true;
      await queue?.close();
    },
  };
}
