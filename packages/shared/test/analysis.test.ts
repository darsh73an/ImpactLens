import { describe, expect, it } from "vitest";

import {
  analysisConfigHash,
  analysisIdentity,
  analysisIdPattern,
  analysisVersion,
} from "../src/analysis.js";
import { publicJob } from "../src/analysis-store.js";

const comparison = {
  repositoryUrl: "https://github.com/octocat/hello-world",
  baseSha: "a".repeat(40),
  headSha: "b".repeat(40),
};

describe("comparison identity", () => {
  it("derives a stable BullMQ-safe ID from the pinned comparison", () => {
    const identity = analysisIdentity(comparison);
    expect(identity).toMatchObject({
      ...comparison,
      analyzerVersion: analysisVersion,
      configHash: analysisConfigHash,
    });
    expect(identity.id).toMatch(analysisIdPattern);
    expect(analysisIdentity({ ...comparison })).toEqual(identity);
  });

  it("distinguishes repository, revision order, analyzer version, and config", () => {
    const { id } = analysisIdentity(comparison);
    const others = [
      analysisIdentity({ ...comparison, repositoryUrl: "https://github.com/octocat/example" }),
      analysisIdentity({ ...comparison, baseSha: comparison.headSha, headSha: comparison.baseSha }),
      analysisIdentity(comparison, "another-version"),
      analysisIdentity(comparison, analysisVersion, "f".repeat(64)),
    ];
    expect(new Set([id, ...others.map((other) => other.id)]).size).toBe(5);
  });

  it.each(["analysis-invalid", `${analysisIdentity(comparison).id}\n`, "1".repeat(64)])(
    "rejects malformed ID %j",
    (id) => {
      expect(analysisIdPattern.test(id)).toBe(false);
    },
  );
});

it("sanitizes unknown persisted error codes and leaves the lifecycle intact", () => {
  const time = new Date();
  const job = publicJob({
    ...analysisIdentity(comparison),
    generation: 1,
    ownerId: null,
    status: "failed",
    attempts: 1,
    errorCode: "unexpected driver detail",
    createdAt: time,
    updatedAt: time,
    startedAt: time,
    finishedAt: time,
  });
  expect(job).toMatchObject({
    status: "failed",
    attempts: 1,
    error: { code: "ANALYSIS_UNAVAILABLE" },
  });
  expect(job).not.toHaveProperty("errorCode");
  expect(JSON.stringify(job)).not.toContain("unexpected driver detail");
});
