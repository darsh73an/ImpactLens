const factorWeights = [
  ["C", 30],
  ["D", 25],
  ["T", 20],
  ["A", 15],
  ["H", 10],
] as const;
const totalWeight = factorWeights.reduce((sum, [, weight]) => sum + weight, 0);

type RiskFactorId = (typeof factorWeights)[number][0];
type RiskFactors = Readonly<Record<RiskFactorId, { readonly score: number | null }>>;

const floorRules = {
  "breaking-public-api": "A supported public HTTP contract was removed.",
  "destructive-schema-change": "A destructive schema change was confirmed.",
  "affected-public-entry-points": "Confirmed impacts reached the public entry point threshold.",
} as const;

type FloorReason = keyof typeof floorRules;
/** References point to confirmed evidence in the report using JSON Pointer. */
export type ConfirmedRiskEvidence = Partial<Record<FloorReason, readonly string[]>>;

const riskModel = { version: "risk-score-v2", affectedEntryPointThreshold: 5 } as const;
type RiskModel = Readonly<{ version: string; affectedEntryPointThreshold: number }>;
type RiskSeverity = "Low" | "Moderate" | "High" | "Critical" | "Insufficient evidence";

export function scoreRisk(
  factors: RiskFactors,
  { analysisComplete, confirmed }: { analysisComplete: boolean; confirmed: ConfirmedRiskEvidence },
  model: RiskModel = riskModel,
) {
  const { version: modelVersion, affectedEntryPointThreshold } = model;
  if (!Number.isSafeInteger(affectedEntryPointThreshold) || affectedEntryPointThreshold < 1) {
    throw new RangeError("The public entry point threshold must be a positive integer.");
  }

  let availableWeight = 0;
  let weightedScore = 0;
  for (const [id, weight] of factorWeights) {
    const { score } = factors[id];
    if (score === null) continue;
    if (!Number.isFinite(score) || score < 0 || score > 100) {
      throw new RangeError(`Risk factor ${id} must be in the range 0–100.`);
    }
    availableWeight += weight;
    weightedScore += weight * score;
  }

  const contributions = factorWeights.map(([id, weight]) => {
    const { score } = factors[id];
    return {
      factor: id,
      score,
      configuredWeight: weight / totalWeight,
      normalizedWeight: score === null ? null : weight / availableWeight,
      contribution: score === null ? null : (weight * score) / availableWeight,
    };
  });
  const score = availableWeight ? weightedScore / availableWeight : null;
  const coverage = availableWeight / totalWeight;
  const coreEvidenceIncomplete =
    !analysisComplete ||
    factors.C.score === null ||
    factors.D.score === null ||
    factors.A.score === null;

  const severityFloors = (Object.keys(floorRules) as FloorReason[]).flatMap((reason) => {
    const evidence = confirmed[reason] ?? [];
    const required = reason === "affected-public-entry-points" ? affectedEntryPointThreshold : 1;
    return evidence.length >= required
      ? [{ reason, minimumSeverity: "High" as const, explanation: floorRules[reason], evidence }]
      : [];
  });

  let severity: RiskSeverity;
  let severityExplanation: string;
  const semanticEvidence =
    factors.D.score !== null || factors.A.score !== null || factors.T.score !== null;
  const criticalEvidence = !coreEvidenceIncomplete;
  if (score !== null && score >= 75 && criticalEvidence) {
    severity = "Critical";
    severityExplanation = "The weighted score is in the Critical range.";
  } else if (severityFloors.length) {
    severity = "High";
    severityExplanation = "Confirmed evidence requires at least High severity.";
  } else if (score === null) {
    severity = "Insufficient evidence";
    severityExplanation = "No risk factors are available.";
  } else if (!semanticEvidence || (score >= 75 && !criticalEvidence)) {
    severity = "Insufficient evidence";
    severityExplanation = !semanticEvidence
      ? "Behavioral severity requires dependency, contract or runtime test evidence. The numerical score reflects the available factors."
      : "Critical severity requires complete core analysis with verified churn, dependency and contract factors.";
  } else if (score >= 50) {
    severity = "High";
    severityExplanation = "The weighted score is in the High range.";
  } else if (score >= 30) {
    severity = "Moderate";
    severityExplanation = "The weighted score is in the Moderate range.";
  } else if (coreEvidenceIncomplete) {
    severity = "Insufficient evidence";
    severityExplanation = "Assigning Low severity requires adequate coverage of the core analysis.";
  } else {
    severity = "Low";
    severityExplanation =
      "The weighted score is in the Low range with core analysis evidence available.";
  }

  return {
    modelVersion,
    score,
    severity,
    severityExplanation,
    severityFloors,
    affectedEntryPointThreshold,
    confirmedAffectedEntryPoints: confirmed["affected-public-entry-points"]?.length ?? 0,
    evidenceCoverage: {
      ratio: coverage,
      level: coverage >= 0.8 ? "high" : coverage >= 0.5 ? "partial" : "low",
      status:
        score === null
          ? "unavailable"
          : coreEvidenceIncomplete || coverage < 1
            ? "partial"
            : "complete",
    },
    contributions,
  };
}
