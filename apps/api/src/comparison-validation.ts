import { json, Router } from "express";
import type { ErrorRequestHandler, RequestHandler, Response } from "express";

import { comparisonInputSchema } from "./comparison-input.js";
import { checkPublicRepository } from "./public-repository.js";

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

comparisonValidation.post("/api/v1/analyses/validate", parseJson, handleJsonError, (async (
  request,
  response,
) => {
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
  const result = await checkPublicRepository(repositoryUrl);
  if (result !== "public") {
    const [status, code, message] = repositoryErrors[result];
    sendError(response, status, code, message);
    return;
  }

  response.json({ repositoryUrl: repositoryUrl.url, base, head });
}) satisfies RequestHandler);
