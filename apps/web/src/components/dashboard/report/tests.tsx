import { useState } from "react";

import {
  humanize,
  nodeName,
  readFinding,
  sides,
  usageLabel,
  type EvidenceIndex,
  type SavedImpactReport,
  type Side,
} from "../../../lib/impact-report";
import { Icon } from "../icons";
import { Declaration, Empty, Paged, Source, Tag, type Pins } from "./evidence";
import type { InspectFinding } from "./risk";

const testStatus: Partial<Record<string, string>> = {
  linked: "Confirmed static test links",
  incomplete: "Test evidence incomplete",
  "no-tests-found": "No tests discovered",
  "no-reliable-relationship": "No reliable relationship",
};

const headStatus: Partial<Record<string, string>> = {
  indexed: "Indexed on head",
  unavailable: "Head evidence unavailable",
  absent: "Absent from head test inventory",
  unknown: "Head availability unknown",
};

export function Tests({
  report,
  indexes,
  pins,
  inspect,
}: {
  report: SavedImpactReport;
  indexes: Record<Side, EvidenceIndex>;
  pins: Pins;
  inspect: InspectFinding;
}) {
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const tests = report.testRecommendations;
  if (!tests)
    return <Empty>This analyzer version has no saved regression test recommendations.</Empty>;
  const rows = tests.recommendations.filter(
    ({ path, relationship }) =>
      (filter === "all" || relationship === filter) &&
      path.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <>
      <div className="report-summary-strip">
        <Tag tone={tests.complete ? "primary" : "warning"}>
          {testStatus[tests.status] ?? humanize(tests.status)}
        </Tag>
        <span>
          {tests.execution === "not-run" && "Tests were never executed"} ·{" "}
          {tests.coverageEvidence === "unavailable" && "Coverage artifacts unavailable"}
        </span>
      </div>
      <div className="report-filters">
        <label>
          Find a test
          <span className="report-search">
            <Icon name="search" />
            <input
              type="search"
              placeholder="Test file path"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
              }}
            />
          </span>
        </label>
        <label>
          Evidence
          <select
            value={filter}
            onChange={(event) => {
              setFilter(event.target.value);
            }}
          >
            <option value="all">All recommendations</option>
            <option value="confirmed">Confirmed dependency</option>
            <option value="heuristic">Filename suggestion</option>
          </select>
        </label>
      </div>
      <p className="report-count" role="status">
        {rows.length} of {tests.recommendations.length} recommendations
      </p>
      {rows.length ? (
        <Paged key={`${filter}/${query}`} items={rows}>
          {({ path, rank, relationship, reasons, headStatus: available }) => (
            <li className="report-row" key={path}>
              <details>
                <summary className="report-row-heading">
                  <span className="report-meta test-name">
                    <span className="test-rank" aria-label={`Rank ${String(rank)}`}>
                      {rank}
                    </span>
                    <code>
                      <bdi>{path}</bdi>
                    </code>
                  </span>
                  <span className="report-meta">
                    <Tag tone={relationship === "confirmed" ? "success" : "warning"}>
                      {relationship === "confirmed"
                        ? "Confirmed dependency"
                        : "Filename suggestion"}
                    </Tag>
                    <Tag>{headStatus[available] ?? humanize(available)}</Tag>
                  </span>
                </summary>
                <div className="report-row-detail">
                  {reasons.map((reason, index) => {
                    const dependency =
                      reason.relationship === "confirmed" &&
                      tests.revisions[reason.side].dependencies[reason.dependency];
                    const edge = dependency && dependency.edge;
                    const finding = readFinding(report, reason.finding);
                    return (
                      <div className="test-reason" key={index}>
                        <div className="report-meta">
                          <Tag>{humanize(reason.side)}</Tag>
                          <strong>{humanize(reason.kind)}</strong>
                        </div>
                        <p>{reason.explanation}</p>
                        {reason.relationship === "confirmed" && (
                          <p className="report-muted">
                            {reason.distance} impact {reason.distance === 1 ? "hop" : "hops"} ·{" "}
                            {usageLabel(reason.usage)}
                            {edge &&
                              ` · ${humanize(edge.kind.toLowerCase())} · ${humanize(edge.evidence.kind)}`}
                          </p>
                        )}
                        <Source
                          pins={pins}
                          side={reason.side}
                          path={dependency ? dependency.sourcePath : path}
                          first={edge ? edge.evidence.range.start.line : undefined}
                        />
                        {finding && (
                          <button
                            className="report-text-button"
                            type="button"
                            onClick={() => {
                              inspect(reason.finding);
                            }}
                          >
                            Inspect finding · <bdi>{finding.label}</bdi>
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </details>
            </li>
          )}
        </Paged>
      ) : (
        <Empty>
          {tests.recommendations.length
            ? "No recommendations match the filters."
            : "No test recommendations in the saved result."}
        </Empty>
      )}
      <div className="report-subsection">
        <h4>Test evidence gap</h4>
        <p className="report-muted">
          {tests.gap.linked} of {tests.gap.targets.length} eligible head symbols have a confirmed
          static test link · {tests.gap.withoutConfirmedLink} without a confirmed link.
        </p>
        {tests.gap.reasons.length > 0 && (
          <p className="report-muted">{tests.gap.reasons.map(humanize).join(" · ")}</p>
        )}
        {tests.gap.targets.length > 0 && (
          <details className="report-disclosure">
            <summary>Inspect eligible symbols</summary>
            <Paged items={tests.gap.targets}>
              {({ symbolId, dependency }) => {
                const node = indexes.head.nodes.get(symbolId);
                return (
                  <li className="report-row report-evidence-row" key={symbolId}>
                    <div className="report-meta">
                      <strong>{node ? nodeName(node) : symbolId}</strong>
                      <Tag tone={dependency ? "success" : "warning"}>
                        {dependency ? "Static link confirmed" : "No confirmed link"}
                      </Tag>
                    </div>
                    {node && <Declaration node={node} pins={pins} side="head" />}
                  </li>
                );
              }}
            </Paged>
          </details>
        )}
        {sides.map((side) => {
          const revision = tests.revisions[side];
          const unavailable = revision.files.filter((file) => file.status === "unavailable");
          return (
            <details key={side} className="report-disclosure">
              <summary>
                {humanize(side)} test discovery · {revision.indexed} of {revision.discovered}{" "}
                indexed{revision.discoveryComplete === false ? " · Incomplete discovery" : ""}
              </summary>
              <div className="report-row-detail">
                <p className="report-muted">
                  {revision.observations.unresolved} unresolved · {revision.observations.dynamic}{" "}
                  dynamic · {revision.observations.ambiguous} ambiguous ·{" "}
                  {revision.observations.external} external
                </p>
                {unavailable.length > 0 && (
                  <Paged items={unavailable}>
                    {(file) => (
                      <li className="report-row report-evidence-row" key={file.path}>
                        <Tag tone="warning">{humanize(file.reason)}</Tag>
                        <Source pins={pins} side={side} path={file.path} />
                      </li>
                    )}
                  </Paged>
                )}
              </div>
            </details>
          );
        })}
      </div>
    </>
  );
}
