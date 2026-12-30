import {
  contractPointer,
  humanize,
  readFinding,
  type SavedImpactReport,
} from "../../../lib/impact-report";
import { Empty, Paged, Source, Tag, type Pins } from "./evidence";

const factorLabels = {
  C: "Change complexity",
  D: "Dependency impact",
  T: "Test evidence gap",
  A: "Contract impact",
  H: "Historical failure signal",
} as const;

type Factors = NonNullable<SavedImpactReport["riskFactors"]>;
type Assessment = NonNullable<SavedImpactReport["riskAssessment"]>;
type FactorId = keyof Factors;
export type InspectFinding = (pointer: string) => void;

function points(value: number | null) {
  return value === null ? "—" : Number(value.toFixed(2));
}

function percent(value: number | null) {
  return value === null ? "—" : `${String(points(value * 100))}%`;
}

function FactorWeights({ weight }: { weight: Assessment["contributions"][number] }) {
  return (
    <span className="factor-weights">
      <span>
        <span>Score</span>
        <code>
          {points(weight.score)}
          {weight.score !== null && " / 100"}
        </code>
      </span>
      <span>
        <span>Configured</span>
        <code>{percent(weight.configuredWeight)}</code>
      </span>
      <span>
        <span>Normalized</span>
        <code>{percent(weight.normalizedWeight)}</code>
      </span>
      <span>
        <span>Contribution</span>
        <code>
          {points(weight.contribution)}
          {weight.contribution !== null && " pts"}
        </code>
      </span>
    </span>
  );
}

function RawEvidence({ id, factors, pins }: { id: FactorId; factors: Factors; pins: Pins }) {
  switch (id) {
    case "C": {
      const { additions, deletions, changedFiles, lineDiffsAvailable, lineDiffsOmitted } =
        factors.C.evidence;
      return (
        <p>
          +{additions} added lines · −{deletions} deleted lines · {lineDiffsAvailable} of{" "}
          {changedFiles} file diffs available · {lineDiffsOmitted} omitted
        </p>
      );
    }
    case "D": {
      const { maxRuntimeDepth, confirmedEndpoints, revisions } = factors.D.evidence;
      return (
        <>
          <p>
            {maxRuntimeDepth} hops on deepest confirmed shortest runtime path · {confirmedEndpoints}{" "}
            distinct endpoint shapes
          </p>
          {(["head", "base"] as const).map((side) => {
            const { affectedSymbols, affectedFiles } = revisions[side];
            return (
              <p key={side}>
                {humanize(side)} · {affectedSymbols.total} symbols and {affectedFiles.total} files ·{" "}
                {affectedSymbols.runtime + affectedFiles.runtime} runtime,{" "}
                {affectedSymbols.typeOnly + affectedFiles.typeOnly} type-only,{" "}
                {affectedSymbols.runtimeUnconfirmed + affectedFiles.runtimeUnconfirmed} runtime
                unconfirmed
              </p>
            );
          })}
        </>
      );
    }
    case "T": {
      const evidence = factors.T.evidence;
      return (
        evidence && (
          <p>
            {evidence.linkedSymbols} of {evidence.eligibleSymbols} eligible head symbols have a
            confirmed static test link · {evidence.withoutConfirmedLink} without a confirmed link
          </p>
        )
      );
    }
    case "A": {
      const { routeSurface, anchoredChanges, uncertainRouteSurface } = factors.A.evidence;
      if (!routeSurface) return null;
      const rows = (["added", "removed"] as const).flatMap((kind) =>
        routeSurface[kind].map((entry) => ({ entry, kind })),
      );
      return (
        <>
          <p>
            {routeSurface.added.length} added · {routeSurface.removed.length} removed ·{" "}
            {anchoredChanges} Git-backed edits · {uncertainRouteSurface} uncertain route
            observations
          </p>
          {rows.length > 0 && (
            <Paged items={rows}>
              {({ entry, kind }, index) => (
                <li className="report-row report-evidence-row" key={index}>
                  <div className="report-meta">
                    <Tag tone={kind === "removed" ? "danger" : "success"}>
                      {("confirmed" in entry ? !entry.confirmed : factors.A.score === null) &&
                        "Candidate "}
                      {humanize(kind)}
                    </Tag>{" "}
                    <code>
                      {entry.method ?? "Method unspecified"} <bdi>{entry.path}</bdi>
                    </code>
                  </div>
                  <Source
                    pins={pins}
                    side={entry.edit?.side ?? (kind === "removed" ? "base" : "head")}
                    path={entry.edit?.source.path ?? entry.registration.path}
                    first={entry.edit?.hunk?.start ?? entry.registration.range.start.line}
                  />
                </li>
              )}
            </Paged>
          )}
        </>
      );
    }
    case "H":
      return null;
  }
}

export function Risk({
  report,
  pins,
  inspect,
}: {
  report: SavedImpactReport;
  pins: Pins;
  inspect: InspectFinding;
}) {
  const { riskFactors: factors, riskAssessment: assessment } = report;
  if (!factors) return <Empty>This analyzer version has no saved risk breakdown.</Empty>;

  const weights = new Map(assessment?.contributions.map((weight) => [weight.factor, weight]));
  return (
    <div className="risk-report">
      {assessment ? (
        <div className="risk-lead">
          <div>
            <span className="report-muted">Weighted score</span>
            <strong className="risk-number">
              {assessment.score === null ? "Unavailable" : points(assessment.score)}
              {assessment.score !== null && <small> / 100</small>}
            </strong>
            {assessment.score !== null && (
              <meter
                className="coverage-meter"
                value={assessment.score}
                min={0}
                max={100}
                aria-label="Weighted risk score"
              />
            )}
            <span className="severity-label" data-severity={assessment.severity.toLowerCase()}>
              {assessment.severity}
            </span>
          </div>
          <div>
            <span className="report-muted">Evidence coverage</span>
            <strong className="risk-number">{percent(assessment.evidenceCoverage.ratio)}</strong>
            <meter
              className="coverage-meter"
              value={assessment.evidenceCoverage.ratio}
              min={0}
              max={1}
              aria-label="Risk evidence coverage"
            />
            <span className="report-muted">
              {humanize(assessment.evidenceCoverage.level)} coverage ·{" "}
              {humanize(assessment.evidenceCoverage.status)} evidence
            </span>
          </div>
          <div className="risk-explanation">
            <code>{assessment.modelVersion}</code>
            <p>{assessment.severityExplanation}</p>
            <p className="report-muted">
              Available factor weights normalize to 100%. Evidence coverage uses the configured
              weights.
            </p>
          </div>
        </div>
      ) : (
        <p className="report-empty">
          This analyzer version saved factor evidence. Weighted severity and normalized weights are
          unavailable.
        </p>
      )}
      <div className="report-subsection">
        <h4>Severity rules</h4>
        {assessment ? (
          <>
            <p className="report-muted">
              Score thresholds start at 30 for Moderate, 50 for High, and 75 for Critical. Low
              severity requires adequate core evidence.
            </p>
            <p className="report-muted">
              Public entry-point floor · {assessment.confirmedAffectedEntryPoints} of{" "}
              {assessment.affectedEntryPointThreshold} required confirmed entries.
            </p>
            {assessment.severityFloors.length ? (
              assessment.severityFloors.map((floor) => (
                <div className="notice notice-warning risk-floor" key={floor.reason}>
                  <Tag tone="warning">Minimum {floor.minimumSeverity}</Tag>
                  <div>
                    <strong>{floor.explanation}</strong>
                    <ul>
                      {floor.evidence.map((pointer) => {
                        const finding = readFinding(report, pointer);
                        const match = contractPointer.exec(pointer);
                        const kind = match?.[1] === "removed" ? "removed" : "added";
                        const contract =
                          match && factors.A.evidence.routeSurface?.[kind][Number(match[2])];
                        return (
                          <li key={pointer}>
                            {finding ? (
                              <button
                                className="report-text-button"
                                type="button"
                                onClick={() => {
                                  inspect(pointer);
                                }}
                              >
                                Inspect {finding.label}
                              </button>
                            ) : contract ? (
                              <Source
                                pins={pins}
                                side={kind === "removed" ? "base" : "head"}
                                path={contract.registration.path}
                                first={contract.registration.range.start.line}
                                label={`${contract.method ?? "Unspecified method"} ${contract.path} · ${kind}`}
                              />
                            ) : (
                              <code>{pointer}</code>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                </div>
              ))
            ) : (
              <p className="report-muted">No severity floor applied.</p>
            )}
          </>
        ) : (
          <p className="report-muted">Severity rules were unavailable for this run.</p>
        )}
      </div>
      <div className="report-subsection">
        <h4>Risk factors</h4>
        <ul className="report-list risk-factors">
          {(Object.keys(factorLabels) as FactorId[]).map((id) => {
            const factor = factors[id];
            const weight = weights.get(id);
            return (
              <li className="report-row factor-row" key={id}>
                <details open={id === "C" || undefined}>
                  <summary className="report-row-heading">
                    <span className="factor-name">
                      <code>{id}</code>
                      <strong>{factorLabels[id]}</strong>
                    </span>
                    {weight ? (
                      <FactorWeights weight={weight} />
                    ) : (
                      <Tag>
                        {factor.score === null
                          ? "Unavailable"
                          : `${String(points(factor.score))} / 100`}
                      </Tag>
                    )}
                  </summary>
                  <div className="report-row-detail">
                    <p>{factor.explanation}</p>
                    {factor.reasons.length > 0 && (
                      <p className="report-muted">
                        Unavailable · {factor.reasons.map(humanize).join(" · ")}
                      </p>
                    )}
                    <RawEvidence id={id} factors={factors} pins={pins} />
                  </div>
                </details>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
