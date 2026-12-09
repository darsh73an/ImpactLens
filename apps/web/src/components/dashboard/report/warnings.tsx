import {
  humanize,
  sides,
  type ImpactRevision,
  type SavedImpactReport,
  type Side,
} from "../../../lib/impact-report";
import { Icon } from "../icons";
import { Paged, Source, Tag, type Pins } from "./evidence";

type ObservationKind = keyof ImpactRevision["observations"];
const kinds = [
  "unresolved",
  "dynamic",
  "ambiguous",
  "external",
] as const satisfies ObservationKind[];

export function EvidenceWarnings({ report, pins }: { report: SavedImpactReport; pins: Pins }) {
  return (
    <div className="report-subsection">
      <h4>
        <Icon name="warning" /> Analysis coverage and warnings
      </h4>
      <p className="report-muted">
        Dependency and endpoint findings reflect supported static relationships. Runtime dispatch,
        dynamic imports, external packages, and unsupported framework patterns can hide additional
        impact.
      </p>
      {sides.map((side) => {
        const revision = report.revisions[side];
        const { summary, inputs, traversal, unavailable } = revision;
        const omissions = [
          ...revision.mappingOmissions.map((entry) => ({ ...entry, stage: "Changed source" })),
          ...inputs.omissions.map((entry) => ({ ...entry, stage: "Source collection" })),
          ...revision.skipped.map((entry) => ({ ...entry, stage: "Indexing" })),
        ];
        const total = kinds.reduce((sum, kind) => sum + summary.observations[kind], 0);
        return (
          <details className="report-disclosure" key={side}>
            <summary>
              <strong>{humanize(side)}</strong> ·{" "}
              {revision.complete ? "Static analysis complete" : "Partial analysis"} · {total}{" "}
              observations
            </summary>
            <div className="report-row-detail">
              <p className="report-muted">
                {summary.indexedFiles} indexed files · {inputs.otherFiles} files outside source
                selection · {omissions.length} omissions
              </p>
              {unavailable && (
                <p className="notice notice-warning">
                  <Icon name="warning" /> Analyzer stage unavailable · <code>{unavailable}</code>
                </p>
              )}
              {revision.parserLimit && (
                <p className="report-muted">
                  {humanize(revision.parserLimit.resource)} reached{" "}
                  {revision.parserLimit.observed.toLocaleString()}. The configured maximum is{" "}
                  {revision.parserLimit.maximum.toLocaleString()}.
                </p>
              )}
              {!!revision.dependencyEvidence?.omitted && (
                <p className="notice notice-warning">
                  <Icon name="warning" /> The analyzer omitted{" "}
                  {revision.dependencyEvidence.omitted.toLocaleString()} uncertain dependency
                  observations at its evidence limits. Confirmed dependencies remain available.
                </p>
              )}
              {traversal && (
                <p className="report-muted">
                  Traversal visited {traversal.visitedNodes} nodes and examined{" "}
                  {traversal.examinedEdges} edges.
                  {traversal.truncated &&
                    ` Traversal reached its limits · ${traversal.limitsHit.map(humanize).join(", ")}.`}
                  {traversal.unknownStartIds.length > 0 &&
                    ` ${String(traversal.unknownStartIds.length)} unavailable change roots.`}
                </p>
              )}
              {revision.diagnosticsTruncated && (
                <p className="report-muted">The backend truncated compiler diagnostics.</p>
              )}
              <Omissions omissions={omissions} pins={pins} side={side} />
              {revision.diagnostics.length > 0 && (
                <details className="report-disclosure">
                  <summary>Compiler diagnostics · {revision.diagnostics.length}</summary>
                  <Paged items={revision.diagnostics}>
                    {({ code, phase, severity, path, line }, index) => (
                      <li className="report-row report-evidence-row" key={index}>
                        <div className="report-meta">
                          <Tag tone={severity === "error" ? "danger" : "warning"}>
                            {humanize(severity)}
                          </Tag>
                          <code>{code}</code>
                          <span>{humanize(phase)}</span>
                        </div>
                        {path && <Source pins={pins} side={side} path={path} first={line} />}
                      </li>
                    )}
                  </Paged>
                </details>
              )}
              {kinds.map((kind) => (
                <details className="report-disclosure" key={kind}>
                  <summary>
                    {humanize(kind)} relationships · {summary.observations[kind]}
                  </summary>
                  {revision.observations[kind].length ? (
                    <Paged items={revision.observations[kind]}>
                      {(item, index) => {
                        const location =
                          item.kind === "route"
                            ? item.observation.source
                            : { path: item.sourcePath, range: item.observation.evidence.range };
                        return (
                          <li className="report-row report-evidence-row" key={index}>
                            <div className="report-meta">
                              <Tag>
                                {item.kind === "route"
                                  ? item.observation.framework
                                  : humanize(item.observation.evidence.kind)}
                              </Tag>
                              <strong>{humanize(item.observation.reason)}</strong>
                              {item.kind === "dependency" && (
                                <span className="report-muted">
                                  {humanize(item.observation.usage)}
                                </span>
                              )}
                            </div>
                            <Source
                              pins={pins}
                              side={side}
                              path={location.path}
                              first={location.range.start.line}
                            />
                          </li>
                        );
                      }}
                    </Paged>
                  ) : (
                    <p className="report-empty">
                      No {kind} relationships were reported for this revision.
                    </p>
                  )}
                </details>
              ))}
            </div>
          </details>
        );
      })}
    </div>
  );
}

function Omissions({
  omissions,
  pins,
  side,
}: {
  omissions: { path: string; reason: string; stage: string }[];
  pins: Pins;
  side: Side;
}) {
  if (!omissions.length) return null;
  return (
    <details className="report-disclosure">
      <summary>Skipped or unsupported source · {omissions.length}</summary>
      <Paged items={omissions}>
        {({ path, reason, stage }, index) => (
          <li className="report-row report-evidence-row" key={index}>
            <div className="report-meta">
              <Tag>{stage}</Tag>
              <strong>{humanize(reason)}</strong>
            </div>
            <Source pins={pins} side={side} path={path} />
          </li>
        )}
      </Paged>
    </details>
  );
}
