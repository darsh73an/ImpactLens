import { expect, it } from "vitest";

import { classifyAnalysisFailure } from "../src/analysis-errors.js";
import { classifyGitFailure } from "../src/diff-git.js";
import { DiffError } from "../src/diff-types.js";

it.each([
  ["INVALID_COMPARISON", false],
  ["REPOSITORY_LIMIT", false],
  ["DIFF_LIMIT", false],
  ["DIFF_TIMEOUT", false],
  ["UNSUPPORTED_PATH", false],
  ["INCOMPLETE_DIFF", false],
  ["GIT_FAILED", false],
  ["WORKSPACE_FAILED", false],
  ["GIT_TRANSIENT", true],
] as const)("classifies %s for the queue", (code, retry) => {
  expect(classifyAnalysisFailure(new DiffError(code))).toEqual({ code, retry });
});

it.each([new Error("local path and password"), new DiffError("DIFF_BUSY")])(
  "maps an internal error to a fixed transient code",
  (error) => {
    expect(classifyAnalysisFailure(error)).toEqual({ code: "ANALYSIS_UNAVAILABLE", retry: true });
  },
);

it.each([
  ["fetch", 128, null, "fatal: The requested URL returned error: 503", "GIT_TRANSIENT"],
  ["fetch", 128, null, "fatal: The requested URL returned error: 429", "GIT_TRANSIENT"],
  ["fetch", 128, null, "fatal: The requested URL returned error: 404", "GIT_FAILED"],
  ["fetch", 128, null, "fatal: Could not resolve host: github.com", "GIT_TRANSIENT"],
  ["fetch", 128, null, "error: RPC failed; curl 56 Connection reset by peer", "GIT_TRANSIENT"],
  ["fetch", 128, null, "remote: fatal: The requested URL returned error: 503", "GIT_FAILED"],
  ["diff", 128, null, "fatal: Could not resolve host: github.com", "GIT_FAILED"],
  ["fetch", 128, null, "fatal: index-pack died of signal 25", "REPOSITORY_LIMIT"],
  ["diff", null, "SIGXCPU", "", "REPOSITORY_LIMIT"],
  ["fetch", 124, null, "", "DIFF_TIMEOUT"],
] as const)(
  "classifies bounded Git diagnostics for %s (%s %s %s) as %s",
  (command, code, signal, stderr, expected) => {
    expect(classifyGitFailure(command, code, signal, stderr)).toBe(expected);
  },
);
