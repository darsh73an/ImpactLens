import { expect, it } from "vitest";

import { scoreRisk } from "../src/risk-scoring.js";
import type { ConfirmedRiskEvidence } from "../src/risk-scoring.js";

const complete = { analysisComplete: true, confirmed: {} };

function factors(C: number | null, D = C, T = C, A = C, H = C) {
  return { C: { score: C }, D: { score: D }, T: { score: T }, A: { score: A }, H: { score: H } };
}

it("normalizes weights for missing historical evidence and reconciles each contribution", () => {
  const result = scoreRisk(factors(10, 20, 30, 40, null), complete);
  expect(result).toMatchObject({
    modelVersion: "risk-score-v2",
    score: 2000 / 90,
    evidenceCoverage: { ratio: 0.9, level: "high", status: "partial" },
  });
  expect(result.contributions).toEqual([
    {
      factor: "C",
      score: 10,
      configuredWeight: 0.3,
      normalizedWeight: 30 / 90,
      contribution: 300 / 90,
    },
    {
      factor: "D",
      score: 20,
      configuredWeight: 0.25,
      normalizedWeight: 25 / 90,
      contribution: 500 / 90,
    },
    {
      factor: "T",
      score: 30,
      configuredWeight: 0.2,
      normalizedWeight: 20 / 90,
      contribution: 600 / 90,
    },
    {
      factor: "A",
      score: 40,
      configuredWeight: 0.15,
      normalizedWeight: 15 / 90,
      contribution: 600 / 90,
    },
    { factor: "H", score: null, configuredWeight: 0.1, normalizedWeight: null, contribution: null },
  ]);
  expect(
    result.contributions.reduce((sum, factor) => sum + (factor.normalizedWeight ?? 0), 0),
  ).toBeCloseTo(1);
  expect(
    result.contributions.reduce((sum, factor) => sum + (factor.contribution ?? 0), 0),
  ).toBeCloseTo(2000 / 90);
  expect(scoreRisk(factors(100, 100, 100, 100, null), complete).score).toBe(100);
});

it("counts verified zeroes and reports partial evidence when tests and history are unavailable", () => {
  const result = scoreRisk(factors(0, 0, null, 0, null), complete);
  expect(result).toMatchObject({
    score: 0,
    severity: "Low",
    evidenceCoverage: { ratio: 0.7, level: "partial", status: "partial" },
  });
  expect(result.contributions[1]).toMatchObject({
    score: 0,
    normalizedWeight: 25 / 70,
    contribution: 0,
  });
  expect(result.contributions[2]).toMatchObject({
    score: null,
    normalizedWeight: null,
    contribution: null,
  });
});

it("returns insufficient evidence when no factor is available", () => {
  const result = scoreRisk(factors(null), complete);
  expect(result).toMatchObject({
    score: null,
    severity: "Insufficient evidence",
    evidenceCoverage: { ratio: 0, level: "low", status: "unavailable" },
  });
  expect(result.contributions.every(({ contribution }) => contribution === null)).toBe(true);
});

it("keeps large changes visible when dependency evidence is unavailable", () => {
  expect(scoreRisk(factors(100, null, null, 0, null), complete)).toMatchObject({
    score: 3000 / 45,
    severity: "High",
    evidenceCoverage: { ratio: 0.45, level: "low", status: "partial" },
  });
});

it.each([false, true])(
  "withholds Low when core evidence is missing (analysis complete: %s)",
  (analysisComplete) => {
    expect(
      scoreRisk(factors(4, 0, null, null, null), { ...complete, analysisComplete }),
    ).toMatchObject({
      score: 120 / 55,
      severity: "Insufficient evidence",
      severityFloors: [],
      evidenceCoverage: { ratio: 0.55, level: "partial", status: "partial" },
    });
  },
);

it.each([
  [0, "Low"],
  [29.5, "Low"],
  [30, "Moderate"],
  [49.5, "Moderate"],
  [50, "High"],
  [74.5, "High"],
  [75, "Critical"],
  [100, "Critical"],
])("classifies the unrounded score %s as %s", (score, severity) => {
  expect(scoreRisk(factors(score), complete)).toMatchObject({
    score,
    severity,
    evidenceCoverage: { ratio: 1, level: "high", status: "complete" },
  });
});

it("applies a confirmed destructive schema floor and preserves a Critical score", () => {
  const evidence = ["/schemaChanges/0"];
  const input = { ...complete, confirmed: { "destructive-schema-change": evidence } };
  expect(scoreRisk(factors(10), input)).toMatchObject({
    score: 10,
    severity: "High",
    severityFloors: [{ reason: "destructive-schema-change", minimumSeverity: "High", evidence }],
  });
  expect(scoreRisk(factors(90), input)).toMatchObject({ score: 90, severity: "Critical" });
});

it("records the model version and uses its configured entry point threshold on replay", () => {
  const confirmed: ConfirmedRiskEvidence = {
    "affected-public-entry-points": ["/revisions/head/affectedEndpoints/0"],
  };
  const input = { ...complete, confirmed };
  const evidence = factors(5);
  const result = scoreRisk(evidence, input);
  expect(result).toMatchObject({
    severity: "Low",
    severityFloors: [],
    affectedEntryPointThreshold: 5,
  });
  expect(JSON.stringify(scoreRisk(evidence, input))).toBe(JSON.stringify(result));
  expect(
    scoreRisk(evidence, input, { version: "risk-score-fixture", affectedEntryPointThreshold: 1 }),
  ).toMatchObject({
    modelVersion: "risk-score-fixture",
    score: 5,
    severity: "High",
    severityFloors: [{ reason: "affected-public-entry-points" }],
    affectedEntryPointThreshold: 1,
  });
});

it("requires semantic evidence through every churn-only severity boundary", () => {
  for (const score of [0, 30, 50, 75, 100]) {
    const input = factors(score, null, null, null, null);
    const result = scoreRisk(input, complete);
    expect(result).toMatchObject({
      score,
      severity: "Insufficient evidence",
      evidenceCoverage: { ratio: 0.3 },
    });
    expect(result.contributions[0].normalizedWeight).toBe(1);
    expect(scoreRisk(input, complete)).toEqual(result);
  }
});

it("reserves Critical for covered core analysis and independently honors a verified floor", () => {
  const input = factors(100, 100, null, null, null);
  expect(scoreRisk(input, complete)).toMatchObject({
    score: 100,
    severity: "Insufficient evidence",
  });
  expect(scoreRisk(factors(90), { ...complete, analysisComplete: false }).severity).toBe(
    "Insufficient evidence",
  );
  expect(
    scoreRisk(input, { ...complete, confirmed: { "breaking-public-api": ["/verified"] } }),
  ).toMatchObject({ score: 100, severity: "High" });
  expect(scoreRisk(factors(90, 90, null, 90, null), complete)).toMatchObject({
    score: 90,
    severity: "Critical",
  });
});
