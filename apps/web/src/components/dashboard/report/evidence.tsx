import { useState } from "react";
import type { ReactNode } from "react";

import type { AnalysisJob } from "../../../lib/analysis-client";
import {
  humanize,
  nodeName,
  sourceHref,
  usageLabel,
  type EvidenceIndex,
  type EvidenceNode,
  type Side,
  type Witness,
} from "../../../lib/impact-report";
import { Icon } from "../icons";

export type Pins = Pick<AnalysisJob, "repositoryUrl" | "baseSha" | "headSha">;
export const pageSize = 16;

export function Tag({ children, tone }: { children: ReactNode; tone?: string }) {
  return (
    <span className="report-tag" data-tone={tone}>
      {children}
    </span>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="report-empty">{children}</p>;
}

export function Source({
  pins,
  side,
  path,
  first,
  last = first,
  label,
}: {
  pins: Pins;
  side: Side;
  path: string;
  first?: number;
  last?: number;
  label?: string;
}) {
  const href = sourceHref(pins, side, path, first, last);
  const text =
    label ??
    `${humanize(side)} · ${path}${first ? `:${String(first)}` : ""}${last && first && last > first ? `–${String(last)}` : ""}`;
  return href ? (
    <a className="source-link" href={href} title={path}>
      <Icon name="external" />
      <span>{text}</span>
    </a>
  ) : (
    <span className="report-muted">{text}</span>
  );
}

export function Declaration({ node, pins, side }: { node: EvidenceNode; pins: Pins; side: Side }) {
  const range = node.kind === "symbol" ? node.symbol.range : undefined;
  return (
    <Source
      pins={pins}
      side={side}
      path={node.path}
      first={range?.start.line}
      last={range && Math.max(range.start.line, range.end.line - Number(range.end.column === 1))}
    />
  );
}

export function Distance({ witness }: { witness: Witness }) {
  return (
    <span className="report-distance">
      {witness.distance} {witness.distance === 1 ? "hop" : "hops"} · {humanize(witness.kind)}
    </span>
  );
}

export function PathEvidence({
  pins,
  side,
  witness,
  evidence,
}: {
  pins: Pins;
  side: Side;
  witness: Witness;
  evidence: EvidenceIndex;
}) {
  const start = evidence.nodes.get(witness.startId);
  return (
    <div className="path-evidence">
      <div className="report-meta">
        <Distance witness={witness} />
        <Tag tone={witness.usage}>{usageLabel(witness.usage)}</Tag>
      </div>
      <ol className="path-steps">
        {start && (
          <li>
            <strong>
              <bdi>{nodeName(start)}</bdi>
            </strong>
            <span className="report-muted">Changed dependency</span>
            <Declaration node={start} pins={pins} side={side} />
          </li>
        )}
        {witness.steps.map((id) => {
          const step = evidence.edges.get(id);
          if (!step) return <li key={id}>Relationship evidence unavailable.</li>;
          const { edge, sourcePath } = step;
          const node = evidence.nodes.get(edge.sourceId);
          return (
            <li key={id} data-usage={edge.usage}>
              <strong>
                <bdi>{node ? nodeName(node) : sourcePath}</bdi>
              </strong>
              <span className="report-muted">
                {humanize(edge.kind.toLowerCase())} · {humanize(edge.evidence.kind)} ·{" "}
                {usageLabel(edge.usage)}
              </span>
              <Source
                pins={pins}
                side={side}
                path={sourcePath}
                first={edge.evidence.range.start.line}
              />
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export function Paged<T>({
  items,
  children,
  initialIndex = 0,
}: {
  items: readonly T[];
  children: (item: T, index: number) => ReactNode;
  initialIndex?: number;
}) {
  const [requestedPage, setPage] = useState(() => Math.floor(initialIndex / pageSize));
  const pages = Math.ceil(items.length / pageSize);
  const page = Math.min(requestedPage, Math.max(0, pages - 1));
  const start = page * pageSize;
  return (
    <>
      <ul className="report-list">
        {items.slice(start, start + pageSize).map((item, index) => children(item, index + start))}
      </ul>
      {pages > 1 && (
        <div className="report-pages">
          <span role="status">
            {start + 1}–{Math.min(start + pageSize, items.length)} of {items.length}
          </span>
          <button
            type="button"
            className="button button-secondary"
            disabled={page === 0}
            onClick={() => {
              setPage(page - 1);
            }}
          >
            Previous
          </button>
          <button
            type="button"
            className="button button-secondary"
            disabled={page + 1 === pages}
            onClick={() => {
              setPage(page + 1);
            }}
          >
            Next
          </button>
        </div>
      )}
    </>
  );
}

export function FileHunks({
  hunks,
  render,
}: {
  hunks: number;
  render: (index: number) => ReactNode;
}) {
  const [limit, setLimit] = useState(pageSize);
  return (
    <>
      <ol className="hunk-list">
        {Array.from({ length: Math.min(hunks, limit) }, (_, index) => render(index))}
      </ol>
      {limit < hunks && (
        <button
          type="button"
          className="button button-secondary"
          onClick={() => {
            setLimit(limit + pageSize);
          }}
        >
          Show more ranges ({limit} of {hunks} shown)
        </button>
      )}
    </>
  );
}
