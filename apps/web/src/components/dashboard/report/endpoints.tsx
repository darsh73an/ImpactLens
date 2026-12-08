import { useState } from "react";

import {
  humanize,
  nodeName,
  sides,
  type EvidenceIndex,
  type SavedImpactReport,
  type Side,
} from "../../../lib/impact-report";
import { Icon } from "../icons";
import type { OpenGraph } from "./changes";
import { Distance, Empty, Paged, PathEvidence, Source, Tag, type Pins } from "./evidence";

export const endpointStatus = {
  observed: "Affected",
  removed: "Removed",
  indeterminate: "Indeterminate",
} as const;

export function Endpoints({
  report,
  indexes,
  pins,
  openGraph,
  target,
}: {
  report: SavedImpactReport;
  indexes: Record<Side, EvidenceIndex>;
  pins: Pins;
  openGraph: OpenGraph;
  target?: { side: Side; index: number };
}) {
  const [status, setStatus] = useState("all");
  const [query, setQuery] = useState("");
  const rows = sides
    .flatMap((side) =>
      report.revisions[side].affectedEndpoints.map((finding, index) => ({ finding, side, index })),
    )
    .filter(
      ({ finding: { status: state, route } }) =>
        (status === "all" || status === state) &&
        `${route.method ?? ""} ${route.path}`.toLowerCase().includes(query.trim().toLowerCase()),
    );
  const initialIndex = target
    ? rows.findIndex(({ index, side }) => index === target.index && side === target.side)
    : 0;

  return (
    <>
      <div className="report-filters">
        <label>
          Find an endpoint
          <span className="report-search">
            <Icon name="search" />
            <input
              type="search"
              placeholder="HTTP method or route"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
              }}
            />
          </span>
        </label>
        <label>
          Status
          <select
            value={status}
            onChange={(event) => {
              setStatus(event.target.value);
            }}
          >
            <option value="all">All findings</option>
            {Object.entries(endpointStatus).map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="report-count" role="status">
        {rows.length} endpoint findings
      </p>
      {rows.length ? (
        <Paged key={`${status}/${query}`} items={rows} initialIndex={Math.max(0, initialIndex)}>
          {({ finding, side, index }) => {
            const { route, handlerImpact } = finding;
            const evidence = indexes[side];
            const witness = handlerImpact?.path;
            const handler = handlerImpact && evidence.nodes.get(handlerImpact.handler.symbolId);
            return (
              <li className="report-row" key={`${side}-${String(index)}`}>
                <details open={(target?.index === index && target.side === side) || undefined}>
                  <summary className="report-row-heading">
                    <span className="report-meta">
                      <Tag tone="direct">{route.method ?? "Method unspecified"}</Tag>
                      <code>
                        <bdi>{route.path}</bdi>
                      </code>
                    </span>
                    <span className="report-meta">
                      <Tag
                        tone={
                          finding.status === "removed"
                            ? "danger"
                            : finding.status === "indeterminate"
                              ? "warning"
                              : undefined
                        }
                      >
                        {endpointStatus[finding.status]}
                      </Tag>
                      <Tag>{humanize(side)}</Tag>
                      {witness && <Distance witness={witness} />}
                    </span>
                  </summary>
                  <div className="report-row-detail">
                    <p className="report-muted">
                      {route.framework} · {humanize(route.pathKind)} route
                      {route.application && ` · ${route.application.name}`}
                    </p>
                    <Source
                      pins={pins}
                      side={side}
                      path={route.registration.path}
                      first={route.registration.range.start.line}
                    />
                    {route.mounts.map(({ path, range }, position) => (
                      <Source
                        key={position}
                        pins={pins}
                        side={side}
                        path={path}
                        first={range.start.line}
                        label={`Mount · ${path}:${String(range.start.line)}`}
                      />
                    ))}
                    {finding.registrationChanges.map(({ side: at, source, hunk }, position) => (
                      <Source
                        key={position}
                        pins={pins}
                        side={at}
                        path={source.path}
                        first={hunk?.start ?? source.range.start.line}
                        last={hunk && hunk.start + hunk.count - 1}
                        label={`${humanize(at)} registration edit · ${source.path}:${String(hunk?.start ?? source.range.start.line)}`}
                      />
                    ))}
                    {route.handlers.map(({ symbolId, role, binding }, position) => {
                      const node = evidence.nodes.get(symbolId);
                      return (
                        <Source
                          key={position}
                          pins={pins}
                          side={side}
                          path={binding.path}
                          first={binding.range.start.line}
                          label={`${humanize(role)} · ${node ? nodeName(node) : binding.path} · ${binding.path}:${String(binding.range.start.line)}`}
                        />
                      );
                    })}
                    {finding.headAvailability && (
                      <p className="report-muted">
                        Head availability is supported by{" "}
                        {humanize(finding.headAvailability.via).toLowerCase()} evidence. Handler
                        behavior may differ.{" "}
                        <Source
                          pins={pins}
                          side="head"
                          path={finding.headAvailability.registration.path}
                          first={finding.headAvailability.registration.range.start.line}
                        />
                      </p>
                    )}
                    {finding.status === "indeterminate" && (
                      <p className="report-muted">
                        Available route evidence cannot confirm whether this endpoint was removed.
                      </p>
                    )}
                    {handlerImpact && (
                      <>
                        <h4>
                          {handlerImpact.distance === 0
                            ? "Changed handler · 0 hops"
                            : `Handler impact${handler ? ` · ${nodeName(handler)}` : ""}`}
                        </h4>
                        {sides.map((at) => {
                          const edit = handlerImpact.change[at];
                          return (
                            edit && (
                              <Source
                                key={at}
                                pins={pins}
                                side={at}
                                path={edit.path}
                                first={edit.range?.start}
                                last={edit.range && edit.range.start + edit.range.count - 1}
                              />
                            )
                          );
                        })}
                        {witness && (
                          <>
                            <div className="report-inline-actions">
                              <button
                                type="button"
                                className="button button-secondary"
                                onClick={() => {
                                  openGraph(side, {
                                    mode: "symbols",
                                    nodeId: witness.nodeId,
                                    witness,
                                  });
                                }}
                              >
                                <Icon name="graph" /> View handler path
                              </button>
                            </div>
                            <PathEvidence
                              pins={pins}
                              side={side}
                              witness={witness}
                              evidence={evidence}
                            />
                          </>
                        )}
                      </>
                    )}
                  </div>
                </details>
              </li>
            );
          }}
        </Paged>
      ) : (
        <Empty>
          {report.complete
            ? "No endpoint findings match this view."
            : "No matching endpoints in the available analysis."}
        </Empty>
      )}
    </>
  );
}
