import { json, Router } from "express";
import type { ErrorRequestHandler, Request, RequestHandler, Response } from "express";
import type { ParamsDictionary } from "express-serve-static-core";
import { z } from "zod";

import type { RevisionLabel } from "@impactlens/shared";

import { analysisDeliveryId, analysisIdPattern } from "@impactlens/shared/analysis";
import type { AnalysisQueue, PinnedComparison } from "@impactlens/shared/analysis";
import {
  AdmissionLimit,
  analysisHistoryPageSize,
  publicJob,
} from "@impactlens/shared/analysis-store";
import type { AnalysisStore } from "@impactlens/shared/analysis-store";

import type { VerifySession } from "./authentication.js";
import { limitAnalysisRequests } from "./analysis-admission.js";
import { comparisonInputSchema, repositoryUrlSchema } from "./comparison-input.js";
import type { ComparisonInput } from "./comparison-input.js";
import { createGitHubClient, githubDeadline } from "./github-api.js";
import type { GitHubRead } from "./github-api.js";
import { checkPublicRepository } from "./public-repository.js";
import { createRevisionResolver } from "./revision-resolution.js";
import {
  createRepositoryDiscovery,
  repositoryInput,
  revisionPageInput,
} from "./repository-discovery.js";

const inputMessages = {
  repositoryUrl:
    "Use an HTTPS GitHub repository URL in the form https://github.com/owner/repository.",
  base: "Use a branch or tag name, refs/heads/<branch>, refs/tags/<tag>, or a full 40-character commit SHA for base.",
  head: "Use a branch or tag name, refs/heads/<branch>, refs/tags/<tag>, or a full 40-character commit SHA for head.",
};

const repositoryErrors = {
  unavailable: [
    404,
    "PUBLIC_REPOSITORY_UNAVAILABLE",
    "Check that the repository exists and is public on GitHub.",
  ],
  redirect: [422, "REPOSITORY_REDIRECTED", "Use the repository's current GitHub URL."],
  rate_limited: [
    503,
    "GITHUB_RATE_LIMITED",
    "GitHub is rate limiting repository checks. Try again later.",
  ],
  bad_gateway: [
    502,
    "GITHUB_UNAVAILABLE",
    "GitHub could not verify the repository. Try again later.",
  ],
  timeout: [
    504,
    "GITHUB_TIMEOUT",
    "GitHub took too long to verify the repository. Try again later.",
  ],
} as const;

const revisionErrors = {
  missing: [404, "REVISION_NOT_FOUND", "Check that it exists in the selected repository."],
  verification_limit: [
    422,
    "REVISION_VERIFICATION_LIMIT",
    "Could not verify the commit within the public ref lookup limit. Try a qualified branch or tag.",
  ],
  ambiguous: [
    422,
    "AMBIGUOUS_REVISION",
    "Both a branch and a tag match. Use refs/heads/<name> or refs/tags/<name>.",
  ],
  not_commit: [422, "REVISION_NOT_A_COMMIT", "Select a revision that points to a commit."],
} as const;

function sendError(response: Response, status: number, code: string, message: string) {
  response.status(status).json({ error: { code, message } });
}

const parseJson = json({ limit: "4kb", inflate: false });
const requireJsonIfPresent: RequestHandler = (request, response, next) => {
  const empty = request.get("content-length") === "0" && !request.get("transfer-encoding");
  if (!empty && request.is("application/json") === false) {
    sendError(response, 415, "UNSUPPORTED_MEDIA_TYPE", "Send an application/json request.");
    return;
  }
  next();
};

const handleJsonError: ErrorRequestHandler = (error: unknown, _request, response, next) => {
  const type =
    typeof error === "object" && error !== null && "type" in error ? error.type : undefined;
  switch (type) {
    case "entity.parse.failed":
    case "request.size.invalid":
    case "request.aborted":
      sendError(response, 400, "INVALID_JSON", "Send a valid JSON object.");
      return;
    case "entity.too.large":
      sendError(response, 413, "REQUEST_TOO_LARGE", "The JSON request must be at most 4 KiB.");
      return;
    case "charset.unsupported":
    case "encoding.unsupported":
      sendError(
        response,
        415,
        "UNSUPPORTED_MEDIA_TYPE",
        "Send an uncompressed JSON request in UTF-8.",
      );
      return;
    default:
      next(error);
  }
};

type AnalysisLocals = { ownerId: string };
type AnalysisResponse = Response<unknown, AnalysisLocals>;
type PinnedHandler = (
  comparison: PinnedComparison & { baseRevision: RevisionLabel; headRevision: RevisionLabel },
  response: AnalysisResponse,
) => void | Promise<void>;

function checkComparison(
  readGitHub: GitHubRead,
  onPinned?: PinnedHandler,
): RequestHandler<ParamsDictionary, unknown, unknown, Request["query"], AnalysisLocals> {
  return async (request, response) => {
    if (!request.is("application/json")) {
      sendError(response, 415, "UNSUPPORTED_MEDIA_TYPE", "Send an application/json request.");
      return;
    }

    const parsed = comparisonInputSchema.safeParse(request.body);
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path[0];
      const message =
        field === "repositoryUrl" || field === "base" || field === "head"
          ? inputMessages[field]
          : "Send a JSON object with repositoryUrl, base, and head.";
      sendError(response, 400, "INVALID_COMPARISON_INPUT", message);
      return;
    }

    const disconnect = new AbortController();
    const onClose = () => {
      disconnect.abort();
    };
    response.once("close", onClose);
    try {
      // The schema has already accepted exactly these string fields.
      const { base, head } = request.body as z.input<typeof comparisonInputSchema>;
      await verifyComparison(
        readGitHub,
        parsed.data,
        { base, head },
        response,
        disconnect.signal,
        onPinned,
      );
    } catch (error) {
      if (!disconnect.signal.aborted) throw error;
    } finally {
      response.off("close", onClose);
    }
  };
}

async function verifyComparison(
  readGitHub: GitHubRead,
  { repositoryUrl, base, head }: ComparisonInput,
  labels: { base: string; head: string },
  response: AnalysisResponse,
  disconnect: AbortSignal,
  onPinned?: PinnedHandler,
) {
  const signal = AbortSignal.any([githubDeadline(), disconnect]);
  const result = await checkPublicRepository(readGitHub, repositoryUrl, signal);
  disconnect.throwIfAborted();
  if (result.status !== "public") {
    sendRepositoryError(response, result);
    return;
  }

  if (!onPinned) {
    response.json({ repositoryUrl: repositoryUrl.url, base, head });
    return;
  }

  const resolve = createRevisionResolver(readGitHub, repositoryUrl, signal, result.defaultBranch);
  const pinnedBase = await resolve(base);
  disconnect.throwIfAborted();
  if (pinnedBase.status !== "resolved") {
    sendRevisionError(
      response,
      "base",
      pinnedBase.status,
      "retryAfter" in pinnedBase ? pinnedBase.retryAfter : undefined,
    );
    return;
  }
  const pinnedHead =
    base.kind === head.kind && base.value === head.value ? pinnedBase : await resolve(head);
  disconnect.throwIfAborted();
  if (pinnedHead.status !== "resolved") {
    sendRevisionError(
      response,
      "head",
      pinnedHead.status,
      "retryAfter" in pinnedHead ? pinnedHead.retryAfter : undefined,
    );
    return;
  }

  await onPinned(
    {
      repositoryUrl: repositoryUrl.url,
      baseSha: pinnedBase.sha,
      headSha: pinnedHead.sha,
      baseRevision: {
        kind: pinnedBase.kind,
        label: pinnedBase.kind === "commit" ? labels.base : base.value,
      },
      headRevision: {
        kind: pinnedHead.kind,
        label: pinnedHead.kind === "commit" ? labels.head : head.value,
      },
    },
    response,
  );
}

type ResolutionError = Exclude<
  Awaited<ReturnType<ReturnType<typeof createRevisionResolver>>>["status"],
  "resolved"
>;

function sendRevisionError(
  response: Response,
  field: "base" | "head",
  reason: ResolutionError,
  retryAfter?: number,
) {
  switch (reason) {
    case "missing":
    case "ambiguous":
    case "not_commit":
    case "verification_limit": {
      const [status, code, message] = revisionErrors[reason];
      sendError(response, status, code, `Could not resolve ${field}. ${message}`);
      return;
    }
    case "bad_gateway":
      sendError(
        response,
        502,
        "GITHUB_UNAVAILABLE",
        "GitHub could not resolve the revision. Try again later.",
      );
      return;
    case "timeout":
      sendError(
        response,
        504,
        "GITHUB_TIMEOUT",
        "GitHub took too long to resolve the revision. Try again later.",
      );
      return;
    default: {
      sendRepositoryError(response, { status: reason, retryAfter });
    }
  }
}

const analysesPath = "/api/v1/analyses";
const historyFilters = z.object({
  repositoryUrl: repositoryUrlSchema.optional(),
  status: z.enum(["queued", "processing", "completed", "failed"]).optional(),
});

async function browseRepository<T>(response: Response, read: (signal: AbortSignal) => Promise<T>) {
  const disconnect = new AbortController();
  const onClose = () => {
    disconnect.abort();
  };
  response.once("close", onClose);
  try {
    const result = await read(AbortSignal.any([githubDeadline(), disconnect.signal]));
    if (!disconnect.signal.aborted) return result;
  } finally {
    response.off("close", onClose);
  }
}

function sendRepositoryError(
  response: Response,
  result: { status: keyof typeof repositoryErrors; retryAfter?: number },
) {
  const [status, code, message] = repositoryErrors[result.status];
  if (result.retryAfter !== undefined) {
    response.set("Retry-After", String(result.retryAfter));
    sendError(
      response,
      status,
      code,
      `GitHub is rate limiting repository requests. Try again in ${String(result.retryAfter)} seconds.`,
    );
  } else {
    sendError(response, status, code, message);
  }
}

const analysisUnavailable: RequestHandler = (_request, response) => {
  sendAnalysisUnavailable(response);
};

function sendAnalysisUnavailable(response: Response) {
  sendError(response, 503, "ANALYSIS_UNAVAILABLE", "Local analysis is temporarily unavailable.");
}

export function createComparisonRouter(
  store?: AnalysisStore,
  queue?: AnalysisQueue,
  verifySession?: VerifySession,
  githubToken?: string,
) {
  const router = Router();
  const writeLimit = limitAnalysisRequests(60, 16);
  const readLimit = limitAnalysisRequests(180, 8);
  const readGitHub = createGitHubClient(githubToken);
  const discovery = createRepositoryDiscovery(readGitHub);

  function sendWriteError(response: Response, error: unknown) {
    if (!(error instanceof AdmissionLimit)) {
      sendAnalysisUnavailable(response);
      return;
    }
    response.set("Retry-After", String(error.retryAfter));
    const messages = {
      USER_ANALYSIS_CAPACITY:
        "Your analysis limit is reached. Wait for one of your runs to finish.",
      GLOBAL_ANALYSIS_CAPACITY:
        "The analysis queue is full. Wait for a run to finish and try again.",
      GLOBAL_ANALYSIS_RATE_LIMITED: `The installation is creating analyses too quickly. Try again in ${String(error.retryAfter)} seconds.`,
      ANALYSIS_RATE_LIMITED: `Too many submissions or reruns. Try again in ${String(error.retryAfter)} seconds.`,
    };
    sendError(response, 429, error.code, messages[error.code]);
  }

  const limitAnalysisWrite: RequestHandler = async (_request, response, next) => {
    try {
      const ownerId: unknown = response.locals.ownerId;
      if (store && typeof ownerId === "string") await store.limitAnalysisWrite(ownerId);
      next();
    } catch (error) {
      sendWriteError(response, error);
    }
  };

  router.use(
    analysesPath,
    (request, response, next) => {
      const limit =
        request.method === "POST" || request.method === "DELETE" ? writeLimit : readLimit;
      limit(request, response, next);
    },
    async (request, response, next) => {
      const identity = await verifySession?.(request.get("authorization"));
      if (!identity) {
        response.set("WWW-Authenticate", "Bearer");
        sendError(response, 401, "SIGN_IN_REQUIRED", "Sign in to ImpactLens to continue.");
        return;
      }
      if (store) {
        const user = await store
          .provisionUser(identity.issuer, identity.subject)
          .catch(() => undefined);
        if (!user) {
          sendAnalysisUnavailable(response);
          return;
        }
        if (user.revokedAt) {
          sendError(
            response,
            403,
            "ACCOUNT_DISABLED",
            "This account no longer has access to ImpactLens.",
          );
          return;
        }
        response.locals.ownerId = user.id;
      }
      next();
    },
  );

  async function respondWithExecution(
    response: Response,
    { deliveryToken, ...job }: Awaited<ReturnType<AnalysisStore["submit"]>>,
    previousRunId: string | null = null,
  ) {
    const pending = job.status === "queued" || job.status === "processing";
    if (pending) {
      await queue?.enqueue(analysisDeliveryId({ id: job.id, deliveryToken })).catch(() => {
        // The run itself is a durable delivery record. The worker will reconcile it.
        console.warn(JSON.stringify({ service: "api", event: "enqueue_deferred", id: job.id }));
      });
    }
    response
      .location(`${analysesPath}/${job.id}`)
      .status(pending ? 202 : 200)
      .json(publicJob({ ...job, previousRunId }));
  }
  router.post(
    `${analysesPath}/repository`,
    requireJsonIfPresent,
    parseJson,
    handleJsonError,
    async (request: Request, response: Response) => {
      const parsed = repositoryInput.safeParse(request.body);
      if (!parsed.success) {
        sendError(response, 400, "INVALID_REPOSITORY_URL", inputMessages.repositoryUrl);
        return;
      }
      const result = await browseRepository(response, (signal) =>
        discovery.metadata(parsed.data.repositoryUrl, signal),
      );
      if (!result) return;
      if (result.status !== "public") {
        sendRepositoryError(response, result);
        return;
      }
      response.json({
        repositoryUrl: parsed.data.repositoryUrl.url,
        owner: result.owner,
        name: result.name,
        defaultBranch: result.defaultBranch ?? null,
      });
    },
  );

  router.post(
    `${analysesPath}/revisions`,
    requireJsonIfPresent,
    parseJson,
    handleJsonError,
    async (request: Request, response: Response) => {
      const parsed = revisionPageInput.safeParse(request.body);
      if (!parsed.success) {
        sendError(
          response,
          400,
          "INVALID_REVISION_PAGE",
          "Use a valid GitHub repository URL and branch or tag page.",
        );
        return;
      }
      const result = await browseRepository(response, (signal) =>
        discovery.revisions(parsed.data, signal),
      );
      if (!result) return;
      if (result.status !== "listed") {
        sendRepositoryError(response, result);
        return;
      }
      response.json(result.data);
    },
  );

  router.post(`${analysesPath}/validate`, parseJson, handleJsonError, checkComparison(readGitHub));
  router.post(
    `${analysesPath}/resolve`,
    parseJson,
    handleJsonError,
    checkComparison(readGitHub, ({ repositoryUrl, baseSha, headSha }, response) => {
      response.json({ repositoryUrl, baseSha, headSha });
    }),
  );

  router.post(
    analysesPath,
    limitAnalysisWrite,
    parseJson,
    handleJsonError,
    store && queue
      ? checkComparison(readGitHub, async (comparison, response) => {
          try {
            const job = await store.submit(comparison, response.locals.ownerId);
            await respondWithExecution(response, job);
          } catch (error) {
            sendWriteError(response, error);
          }
        })
      : analysisUnavailable,
  );

  router.post(
    `${analysesPath}/:id/rerun`,
    limitAnalysisWrite,
    requireJsonIfPresent,
    parseJson,
    handleJsonError,
    async (request: Request<{ id: string }>, response: AnalysisResponse) => {
      const { id } = request.params;
      if (typeof id !== "string" || !analysisIdPattern.test(id)) {
        sendError(
          response,
          400,
          "INVALID_ANALYSIS_ID",
          "Use the analysis ID returned at submission.",
        );
        return;
      }
      let rerun;
      try {
        rerun = queue && (await store?.rerun(id, response.locals.ownerId));
      } catch (error) {
        sendWriteError(response, error);
        return;
      }
      if (!rerun) {
        sendAnalysisUnavailable(response);
      } else if (rerun.status === "missing") {
        sendError(response, 404, "ANALYSIS_NOT_FOUND", "Analysis not found.");
      } else if (rerun.status === "pending") {
        sendError(
          response,
          409,
          "ANALYSIS_IN_PROGRESS",
          "Wait for this analysis to finish before rerunning it.",
        );
      } else {
        await respondWithExecution(response, rerun.job, id);
      }
    },
  );

  router.get(`${analysesPath}/repositories`, async (_request, response: AnalysisResponse) => {
    const repositories = await store
      ?.listRepositories(response.locals.ownerId)
      .catch(() => undefined);
    if (!repositories) {
      sendAnalysisUnavailable(response);
      return;
    }
    response.json({ repositories });
  });

  router.get(analysesPath, async (request, response: AnalysisResponse) => {
    const { cursor } = request.query;
    if (cursor !== undefined && (typeof cursor !== "string" || !analysisIdPattern.test(cursor))) {
      sendError(
        response,
        400,
        "INVALID_HISTORY_CURSOR",
        "Use the cursor returned by the history endpoint.",
      );
      return;
    }
    const filters = historyFilters.safeParse(request.query);
    if (!filters.success) {
      sendError(
        response,
        400,
        "INVALID_HISTORY_FILTER",
        "Use a GitHub repository URL or an analysis status.",
      );
      return;
    }
    const { repositoryUrl, status } = filters.data;
    const jobs = await store
      ?.list(cursor, response.locals.ownerId, {
        repositoryUrl: repositoryUrl?.url,
        status,
      })
      .catch(() => undefined);
    if (!jobs) {
      sendAnalysisUnavailable(response);
      return;
    }
    response.json({
      analyses: jobs.slice(0, analysisHistoryPageSize).map(publicJob),
      nextCursor:
        jobs.length > analysisHistoryPageSize ? jobs[analysisHistoryPageSize - 1].id : null,
    });
  });

  function readExecution(
    full: boolean,
  ): RequestHandler<ParamsDictionary, unknown, unknown, Request["query"], AnalysisLocals> {
    return async (request, response: AnalysisResponse) => {
      const { id } = request.params;
      if (typeof id !== "string" || !analysisIdPattern.test(id)) {
        sendError(
          response,
          400,
          "INVALID_ANALYSIS_ID",
          "Use the analysis ID returned at submission.",
        );
        return;
      }
      if (!store) {
        sendAnalysisUnavailable(response);
        return;
      }
      const job = await (
        full
          ? store.getReport(id, response.locals.ownerId)
          : store.getStatus(id, response.locals.ownerId)
      ).catch(() => undefined);
      if (job === undefined) {
        sendAnalysisUnavailable(response);
      } else if (!job) {
        sendError(response, 404, "ANALYSIS_NOT_FOUND", "Analysis not found.");
      } else if (job === "oversized") {
        sendError(response, 413, "REPORT_LIMIT", "The saved report exceeds the report size limit.");
      } else {
        response.json(publicJob(job));
      }
    };
  }

  router.get<ParamsDictionary, unknown, unknown, Request["query"], AnalysisLocals>(
    `${analysesPath}/:id/status`,
    readExecution(false),
  );
  router.get<ParamsDictionary, unknown, unknown, Request["query"], AnalysisLocals>(
    `${analysesPath}/:id`,
    readExecution(true),
  );

  router.delete(`${analysesPath}/:id`, async (request, response: AnalysisResponse) => {
    const { id } = request.params;
    if (typeof id !== "string" || !analysisIdPattern.test(id)) {
      sendError(
        response,
        400,
        "INVALID_ANALYSIS_ID",
        "Use the analysis ID returned at submission.",
      );
      return;
    }
    if (request.get("x-confirm-delete") !== "true") {
      sendError(response, 400, "CONFIRM_DELETE_REQUIRED", "Confirm deletion of this analysis.");
      return;
    }
    const deletion = await store?.delete(id, response.locals.ownerId).catch(() => undefined);
    if (deletion === "deleted") {
      response.status(204).end();
    } else if (deletion === "missing") {
      sendError(response, 404, "ANALYSIS_NOT_FOUND", "Analysis not found.");
    } else if (deletion === "pending") {
      sendError(
        response,
        409,
        "ANALYSIS_IN_PROGRESS",
        "Wait for this analysis to finish before deleting it.",
      );
    } else {
      sendAnalysisUnavailable(response);
    }
  });

  return router;
}
