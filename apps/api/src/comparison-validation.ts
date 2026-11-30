import { json, Router } from "express";
import type { ErrorRequestHandler, RequestHandler, Response } from "express";

import { comparisonInputSchema } from "./comparison-input.js";
import { githubDeadline } from "./github-api.js";
import { checkPublicRepository } from "./public-repository.js";
import { createRevisionResolver } from "./revision-resolution.js";

export const comparisonValidation = Router();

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

function checkComparison(pinRevisions: boolean): RequestHandler {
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

    const { repositoryUrl, base, head } = parsed.data;
    const signal = githubDeadline();
    const result = await checkPublicRepository(repositoryUrl, signal);
    if (result.status !== "public") {
      const [status, code, message] = repositoryErrors[result.status];
      sendError(response, status, code, message);
      return;
    }

    if (!pinRevisions) {
      response.json({ repositoryUrl: repositoryUrl.url, base, head });
      return;
    }

    const resolve = createRevisionResolver(repositoryUrl, signal, result.defaultBranch);
    const pinnedBase = await resolve(base);
    if (pinnedBase.status !== "resolved") {
      sendRevisionError(response, "base", pinnedBase.status);
      return;
    }
    const pinnedHead =
      base.kind === head.kind && base.value === head.value ? pinnedBase : await resolve(head);
    if (pinnedHead.status !== "resolved") {
      sendRevisionError(response, "head", pinnedHead.status);
      return;
    }

    response.json({
      repositoryUrl: repositoryUrl.url,
      baseSha: pinnedBase.sha,
      headSha: pinnedHead.sha,
    });
  };
}

type ResolutionError = Exclude<
  Awaited<ReturnType<ReturnType<typeof createRevisionResolver>>>["status"],
  "resolved"
>;

function sendRevisionError(response: Response, field: "base" | "head", reason: ResolutionError) {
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
      const [status, code, message] = repositoryErrors[reason];
      sendError(response, status, code, message);
    }
  }
}

comparisonValidation.post(
  "/api/v1/analyses/validate",
  parseJson,
  handleJsonError,
  checkComparison(false),
);
comparisonValidation.post(
  "/api/v1/analyses/resolve",
  parseJson,
  handleJsonError,
  checkComparison(true),
);
