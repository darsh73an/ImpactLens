import { useState } from "react";

import type { GraphFocus } from "../../../lib/impact-graph";
import {
  humanize,
  nodeName,
  sides,
  usageLabel,
  type EvidenceIndex,
  type Finding,
  type SavedImpactReport,
  type Side,
} from "../../../lib/impact-report";
import { Icon } from "../icons";
import {
  Declaration,
  Distance,
  Empty,
  FileHunks,
  Paged,
  PathEvidence,
  Source,
  Tag,
  type Pins,
} from "./evidence";

type ChangeView =
  "files" | "changedSymbols" | "changedModules" | "affectedFiles" | "affectedSymbols";
const views: Record<ChangeView, string> = {
  files: "Changed files",
  changedSymbols: "Changed symbols",
  affectedFiles: "Affected files",
  affectedSymbols: "Affected symbols",
  changedModules: "Changed modules",
};
export type OpenGraph = (side: Side, focus: GraphFocus) => void;

export function RevisionPicker({ side, onChange }: { side: Side; onChange: (side: Side) => void }) {
  return (
    <label>
      Revision
      <select
        value={side}
        onChange={(event) => {
          onChange(event.target.value as Side);
        }}
      >
        <option value="head">Head</option>
        <option value="base">Base · includes removed code</option>
      </select>
    </label>
  );
}

type File = SavedImpactReport["files"][number];

function ChangedFile({ file, pins, expanded }: { file: File; pins: Pins; expanded: boolean }) {
  const path = (file.new ?? file.old).path;
  const { lines, analysis } = file;
  return (
    <li className="report-row">
      <details open={expanded || undefined}>
        <summary className="report-row-heading">
          <code>
            <bdi>{path}</bdi>
          </code>
          <span className="report-meta">
            <Tag
              tone={
                file.kind === "deleted" ? "danger" : file.kind === "added" ? "success" : undefined
              }
            >
              {humanize(file.kind)}
            </Tag>
            {lines.status === "available" ? (
              <span className="line-stats">
                <span>+{lines.additions}</span>
                <span>−{lines.deletions}</span>
              </span>
            ) : (
              <Tag tone="warning">Line ranges omitted</Tag>
            )}
          </span>
        </summary>
        <div className="report-row-detail">
          {file.old && <Source pins={pins} side="base" path={file.old.path} />}
          {file.new && <Source pins={pins} side="head" path={file.new.path} />}
          {file.old && file.new && file.old.mode !== file.new.mode && (
            <p className="report-muted">
              Git file mode changed from <code>{file.old.mode}</code> to{" "}
              <code>{file.new.mode}</code>.
            </p>
          )}
          {file.kind === "renamed" && (
            <p className="report-muted">Git similarity {file.similarity}%</p>
          )}
          {analysis.status === "skipped" && (
            <p className="report-muted">Source analysis skipped · {humanize(analysis.reason)}</p>
          )}
          {lines.status === "omitted" && (
            <p className="report-muted">Line evidence omitted · {humanize(lines.reason)}</p>
          )}
          {lines.status === "available" && lines.hunks.length > 0 && (
            <FileHunks
              hunks={lines.hunks.length}
              render={(index) => {
                const hunk = lines.hunks[index];
                return (
                  <li key={index}>
                    {(["base", "head"] as const).map((side) => {
                      const entry = side === "base" ? file.old : file.new;
                      const range = side === "base" ? hunk.old : hunk.new;
                      return entry && range.count ? (
                        <Source
                          key={side}
                          pins={pins}
                          side={side}
                          path={entry.path}
                          first={range.start}
                          last={range.start + range.count - 1}
                          label={`${humanize(side)} · ${range.count === 1 ? "line" : "lines"} ${String(range.start)}${range.count > 1 ? `–${String(range.start + range.count - 1)}` : ""}`}
                        />
                      ) : (
                        <span key={side} className="report-muted">
                          {humanize(side)} · no changed lines
                        </span>
                      );
                    })}
                  </li>
                );
              }}
            />
          )}
        </div>
      </details>
    </li>
  );
}

function Affected({
  finding,
  evidence,
  pins,
  side,
  view,
  openGraph,
  expanded,
}: {
  finding: Finding;
  evidence: EvidenceIndex;
  pins: Pins;
  side: Side;
  view: "affectedSymbols" | "affectedFiles";
  openGraph: OpenGraph;
  expanded: boolean;
}) {
  const { shortestPath, runtimePath, path, usage } = finding;
  const node = evidence.nodes.get(shortestPath.nodeId);
  const name = view === "affectedSymbols" && node ? nodeName(node) : path;
  const mode = view === "affectedSymbols" ? "symbols" : "files";
  return (
    <li className="report-row">
      <details open={expanded || undefined}>
        <summary className="report-row-heading">
          <code>
            <bdi>{name}</bdi>
          </code>
          <span className="report-meta">
            <Distance witness={shortestPath} />
            <Tag tone={usage}>{usageLabel(usage)} impact</Tag>
          </span>
        </summary>
        <div className="report-row-detail">
          {node && view === "affectedSymbols" ? (
            <Declaration node={node} pins={pins} side={side} />
          ) : (
            <Source pins={pins} side={side} path={path} />
          )}
          <div className="report-inline-actions">
            <button
              className="button button-secondary"
              type="button"
              onClick={() => {
                openGraph(side, { nodeId: shortestPath.nodeId, mode, witness: shortestPath });
              }}
            >
              <Icon name="graph" /> View shortest path
            </button>
            {runtimePath && (
              <button
                className="button button-secondary"
                type="button"
                onClick={() => {
                  openGraph(side, { nodeId: runtimePath.nodeId, mode, witness: runtimePath });
                }}
              >
                <Icon name="graph" /> View all-runtime path
              </button>
            )}
          </div>
          <h4>Shortest impact path</h4>
          <PathEvidence pins={pins} side={side} evidence={evidence} witness={shortestPath} />
          {runtimePath && (
            <>
              <h4>Shortest all-runtime path</h4>
              <PathEvidence pins={pins} side={side} evidence={evidence} witness={runtimePath} />
            </>
          )}
        </div>
      </details>
    </li>
  );
}

export function Changes({
  files,
  report,
  indexes,
  pins,
  initialSide,
  initialView = "files",
  initialIndex,
  openGraph,
}: {
  files: readonly File[];
  report?: SavedImpactReport;
  indexes?: Record<Side, EvidenceIndex>;
  pins: Pins;
  initialSide: Side;
  initialView?: ChangeView;
  initialIndex?: number;
  openGraph: OpenGraph;
}) {
  const [view, setView] = useState(initialView);
  const [side, setSide] = useState(initialSide);
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState(initialIndex);
  const revision = report?.revisions[side];
  const evidence = indexes?.[side];
  const term = query.trim().toLowerCase();
  const items = (view === "files" ? files : (revision?.[view] ?? [])).filter((item) => {
    if (!term) return true;
    if ("lines" in item)
      return [item.old?.path, item.new?.path].some((path) => path?.toLowerCase().includes(term));
    if (item.path.toLowerCase().includes(term)) return true;
    const node = evidence?.nodes.get("id" in item ? item.id : item.shortestPath.nodeId);
    return node && nodeName(node).toLowerCase().includes(term);
  });

  return (
    <>
      <div className="report-filters">
        <label>
          Find a change
          <span className="report-search">
            <Icon name="search" />
            <input
              type="search"
              value={query}
              placeholder="File path or symbol"
              onChange={(event) => {
                setQuery(event.target.value);
                setTarget(undefined);
              }}
            />
          </span>
        </label>
        {report && (
          <label>
            Findings
            <select
              value={view}
              onChange={(event) => {
                setView(event.target.value as ChangeView);
                setTarget(undefined);
              }}
            >
              {Object.entries(views).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
        {view !== "files" && (
          <RevisionPicker
            side={side}
            onChange={(next) => {
              setSide(next);
              setTarget(undefined);
            }}
          />
        )}
      </div>
      <p className="report-count" role="status">
        {items.length} {views[view].toLowerCase()}
      </p>
      {!items.length ? (
        <Empty>
          {revision && view !== "files" && !revision.complete
            ? "No matching findings in the available revision evidence."
            : "No matching findings."}
        </Empty>
      ) : (
        <Paged key={`${view}/${side}/${query}`} items={items} initialIndex={target}>
          {(item, index) => {
            if ("lines" in item)
              return (
                <ChangedFile key={index} file={item} pins={pins} expanded={index === target} />
              );
            if (!evidence) return null;
            if ("shortestPath" in item) {
              return (
                <Affected
                  key={index}
                  finding={item}
                  evidence={evidence}
                  pins={pins}
                  side={side}
                  view={view === "affectedSymbols" ? "affectedSymbols" : "affectedFiles"}
                  openGraph={openGraph}
                  expanded={index === target}
                />
              );
            }
            const node = evidence.nodes.get(item.id);
            return (
              <li key={item.id} className="report-row">
                <details open={index === target || undefined}>
                  <summary className="report-row-heading">
                    <code>
                      <bdi>{node ? nodeName(node) : item.path}</bdi>
                    </code>
                    <span className="report-meta">
                      {node?.kind === "symbol" && (
                        <Tag>
                          {node.symbol.kind === "typeAlias"
                            ? "Type alias"
                            : humanize(node.symbol.kind)}
                        </Tag>
                      )}
                      <Tag tone="changed">{side === "base" ? "Base change" : "Head change"}</Tag>
                    </span>
                  </summary>
                  <div className="report-row-detail">
                    {node && <Declaration node={node} pins={pins} side={side} />}
                    {node?.kind === "symbol" && node.symbol.exports.length > 0 && (
                      <p className="report-muted">
                        Exports ·{" "}
                        {node.symbol.exports
                          .slice(0, 12)
                          .map(({ name, typeOnly }) => `${name}${typeOnly ? " (type-only)" : ""}`)
                          .join(", ")}
                        {node.symbol.exports.length > 12 &&
                          ` · ${String(node.symbol.exports.length - 12)} more`}
                      </p>
                    )}
                    {sides.map((at) => {
                      const edit = item.evidence[at];
                      if (!edit) return null;
                      const range = edit.range;
                      return (
                        <Source
                          key={at}
                          pins={pins}
                          side={at}
                          path={edit.path}
                          first={range?.start}
                          last={range && range.start + range.count - 1}
                          label={`${humanize(at)} change evidence${range ? ` · L${String(range.start)}–L${String(range.start + range.count - 1)}` : ""}`}
                        />
                      );
                    })}
                    <div className="report-inline-actions">
                      <button
                        className="button button-secondary"
                        type="button"
                        onClick={() => {
                          openGraph(side, {
                            nodeId: item.id,
                            mode: item.kind === "symbol" ? "symbols" : "files",
                          });
                        }}
                      >
                        <Icon name="graph" /> Inspect graph node
                      </button>
                    </div>
                  </div>
                </details>
              </li>
            );
          }}
        </Paged>
      )}
    </>
  );
}
