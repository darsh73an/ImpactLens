import { useMemo, useState, useSyncExternalStore } from "react";
import {
  Background,
  ControlButton,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";

import {
  graphLimits,
  graphWitness,
  indexGraphFindings,
  selectGraphEvidence,
  type GraphFilter,
  type GraphFocus,
  type GraphMode,
} from "../../../lib/impact-graph";
import {
  nodeName,
  usageLabel,
  type EvidenceIndex,
  type ImpactRevision,
  type Side,
} from "../../../lib/impact-report";
import { Icon } from "../icons";
import { Declaration, Empty, PathEvidence, Tag, type Pins } from "./evidence";

type ReportNode = Node<
  { name: string; file: string; status: string; tone: string; vertical: boolean },
  "finding"
>;

function FindingNode({ data }: NodeProps<ReportNode>) {
  return (
    <div className="graph-node" data-tone={data.tone}>
      <Handle type="target" position={data.vertical ? Position.Top : Position.Left} />
      <span className="graph-node-state">
        <span />
        {data.status}
      </span>
      <strong title={data.name}>
        <bdi>{data.name}</bdi>
      </strong>
      <code title={data.file}>
        <bdi>{data.file}</bdi>
      </code>
      <Handle type="source" position={data.vertical ? Position.Bottom : Position.Right} />
    </div>
  );
}

const nodeTypes = { finding: FindingNode };
const fitOptions = { padding: { left: 24, right: 24, top: 20, bottom: 56 }, maxZoom: 1 };
const graphLabels = {
  "node.a11yDescription.default": "Press Enter or Space to inspect this node.",
  "controls.ariaLabel": "Graph viewport controls",
  "controls.zoomIn.ariaLabel": "Zoom in",
  "controls.zoomOut.ariaLabel": "Zoom out",
  "controls.fitView.ariaLabel": "Fit graph",
};

const compactViewport = "(max-width: 60rem)";

function subscribeToViewport(update: () => void) {
  const query = window.matchMedia(compactViewport);
  query.addEventListener("change", update);
  return () => {
    query.removeEventListener("change", update);
  };
}

function isCompactViewport() {
  return window.matchMedia(compactViewport).matches;
}

function PanControls() {
  const { getViewport, setViewport } = useReactFlow();
  function pan(x: number, y: number) {
    const current = getViewport();
    void setViewport({ ...current, x: current.x + x, y: current.y + y });
  }
  return (
    <details className="graph-pan">
      <summary>Pan</summary>
      <div>
        <ControlButton
          onClick={() => {
            pan(110, 0);
          }}
          title="Pan left"
          aria-label="Pan left"
        >
          ←
        </ControlButton>
        <ControlButton
          onClick={() => {
            pan(-110, 0);
          }}
          title="Pan right"
          aria-label="Pan right"
        >
          →
        </ControlButton>
        <ControlButton
          onClick={() => {
            pan(0, 110);
          }}
          title="Pan up"
          aria-label="Pan up"
        >
          ↑
        </ControlButton>
        <ControlButton
          onClick={() => {
            pan(0, -110);
          }}
          title="Pan down"
          aria-label="Pan down"
        >
          ↓
        </ControlButton>
      </div>
    </details>
  );
}

export function DependencyGraph({
  revision,
  evidence,
  side,
  pins,
  initialFocus,
}: {
  revision: ImpactRevision;
  evidence: EvidenceIndex;
  side: Side;
  pins: Pins;
  initialFocus?: GraphFocus;
}) {
  const vertical = useSyncExternalStore(subscribeToViewport, isCompactViewport, () => false);
  const [mode, setMode] = useState<GraphMode>(
    initialFocus?.mode ??
      (revision.changedSymbols.length || revision.affectedSymbols.length ? "symbols" : "files"),
  );
  const [usage, setUsage] = useState<GraphFilter>("all");
  const [query, setQuery] = useState("");
  const [focus, setFocus] = useState(initialFocus);
  const [isolate, setIsolate] = useState(initialFocus?.witness !== undefined);
  const findingById = useMemo(() => {
    const findings = mode === "symbols" ? revision.affectedSymbols : revision.affectedFiles;
    return indexGraphFindings(findings, evidence);
  }, [mode, revision, evidence]);
  const selectedFinding = focus && findingById.get(focus.nodeId);
  const finding = usage === "all" || selectedFinding?.usage === usage ? selectedFinding : undefined;
  const graph = selectGraphEvidence(revision, evidence, {
    mode,
    usage,
    query,
    focus: focus
      ? { ...focus, witness: focus.witness ?? graphWitness(finding, focus.nodeId, usage) }
      : undefined,
    isolate,
  });
  const { witness, isolated } = graph;
  const selectedNode = focus && evidence.nodes.get(focus.nodeId);
  const selectedEdges = new Set(witness?.steps);
  const pathDepths = new Map(witness ? [[witness.startId, 0]] : []);
  witness?.steps.forEach((id, index) => {
    const step = evidence.edges.get(id);
    if (step) pathDepths.set(step.edge.sourceId, index + 1);
  });

  const columns = new Map<number, string[]>();
  for (const [id, distance] of graph.nodes) {
    const depth = pathDepths.get(id) ?? distance;
    const column = columns.get(depth);
    if (column) column.push(id);
    else columns.set(depth, [id]);
  }
  const nodes: ReportNode[] = [...columns.entries()]
    .sort(([a], [b]) => a - b)
    .flatMap(([depth, ids]) =>
      ids.flatMap((id, row) => {
        const node = evidence.nodes.get(id);
        if (!node) return [];
        const changed = graph.changed.has(id);
        const affected = findingById.get(id);
        const affectedPath =
          id === focus?.nodeId && witness ? witness : graphWitness(affected, id, usage);
        const spread = row - (ids.length - 1) / 2;
        const status = changed
          ? "Changed"
          : affectedPath
            ? affectedPath.kind === "direct"
              ? "Direct"
              : "Transitive"
            : "Path step";
        return [
          {
            id,
            type: "finding" as const,
            selected: id === focus?.nodeId,
            position: vertical
              ? { x: 210 * spread, y: 108 * depth }
              : { x: 255 * depth, y: 104 * spread },
            className: pathDepths.has(id) ? "graph-path-node" : undefined,
            ariaLabel: `${nodeName(node)}, ${status}, ${node.path}`,
            data: {
              name: nodeName(node),
              file: node.path,
              status,
              tone: status.toLowerCase(),
              vertical,
            },
          },
        ];
      }),
    );
  const edges: Edge[] = [...graph.edges].flatMap((id) => {
    const step = evidence.edges.get(id);
    if (!step) return [];
    const { edge } = step;
    const onPath = selectedEdges.has(id);
    const dependency = evidence.nodes.get(edge.targetId);
    const dependent = evidence.nodes.get(edge.sourceId);
    return [
      {
        id,
        source: edge.targetId,
        target: edge.sourceId,
        type: "default",
        selectable: false,
        ariaLabel: `${usageLabel(edge.usage)} impact from ${dependency ? nodeName(dependency) : step.sourcePath} to ${dependent ? nodeName(dependent) : step.sourcePath}`,
        className: `report-edge ${edge.usage}${onPath ? " edge-highlight" : ""}${witness && !onPath ? " graph-dim" : ""}`,
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: `var(--graph-${onPath ? "active" : edge.usage})`,
        },
        zIndex: onPath ? 1 : 0,
      },
    ];
  });

  function clearFocus() {
    setFocus(undefined);
    setIsolate(false);
  }

  function selectNode(id: string) {
    if (id === focus?.nodeId) return;
    clearFocus();
    if (id) setFocus({ nodeId: id, mode });
  }

  const canvasKey = `${String(vertical)}:${mode}:${usage}:${query}:${isolated ? (witness?.steps.join() ?? "") : ""}`;
  return (
    <>
      <div className="report-filters graph-filters">
        <label>
          Find a node
          <span className="report-search">
            <Icon name="search" />
            <input
              type="search"
              value={query}
              placeholder="Symbol or file path"
              onChange={(event) => {
                setQuery(event.target.value);
                clearFocus();
              }}
            />
          </span>
        </label>
        <label>
          View
          <select
            value={mode}
            onChange={(event) => {
              setMode(event.target.value as GraphMode);
              clearFocus();
            }}
          >
            <option value="symbols">Symbols</option>
            <option value="files">Files</option>
          </select>
        </label>
        <label>
          Dependency usage
          <select
            value={usage}
            onChange={(event) => {
              setUsage(event.target.value as GraphFilter);
              clearFocus();
            }}
          >
            <option value="all">All usages</option>
            <option value="runtime">Runtime</option>
            <option value="type-only">Type-only</option>
            <option value="runtime-unconfirmed">Runtime unconfirmed</option>
          </select>
        </label>
      </div>
      <div className="graph-workbench">
        <div className="graph-view">
          <div className="graph-legend" aria-label="Graph legend">
            <Tag tone="changed">Changed</Tag>
            <Tag tone="direct">Direct</Tag>
            <Tag tone="transitive">Transitive</Tag>
            <span>
              <i />
              Runtime edge
            </span>
            <span>
              <i data-type />
              Type-only edge
            </span>
          </div>
          {nodes.length ? (
            <div
              className="graph-canvas"
              data-isolated={isolated && !vertical}
              aria-label="Dependency graph canvas"
            >
              <ReactFlow<ReportNode>
                key={canvasKey}
                nodes={nodes}
                edges={edges}
                nodeTypes={nodeTypes}
                fitView
                fitViewOptions={fitOptions}
                minZoom={0.12}
                maxZoom={1.75}
                zoomOnScroll={false}
                nodesDraggable={false}
                nodesConnectable={false}
                edgesFocusable={false}
                edgesReconnectable={false}
                deleteKeyCode={null}
                multiSelectionKeyCode={null}
                ariaLabelConfig={graphLabels}
                onNodesChange={(changes) => {
                  const selection = changes.getByType("select").find((change) => change.selected);
                  if (selection?.type === "select") selectNode(selection.id);
                }}
                onNodeClick={(_, node) => {
                  selectNode(node.id);
                }}
              >
                <Background gap={20} size={1.2} color="var(--graph-dot)" />
                <Controls position="bottom-left" showInteractive={false} orientation="horizontal" />
                <PanControls />
              </ReactFlow>
            </div>
          ) : (
            <Empty>
              {revision.unavailable
                ? "The analyzer could not build a graph for this revision."
                : "No graph findings match this view."}
            </Empty>
          )}
          <div className="graph-caption">
            <p role="status">
              {nodes.length} nodes · {edges.length} edges
              {isolated
                ? " · Selected path"
                : ` · ${String(graph.included)} of ${String(graph.candidates)} matching findings`}
            </p>
            <p>
              Canvas limit {graphLimits.nodes} nodes / {graphLimits.edges} edges. Arrows lead from
              changes to dependents.
            </p>
          </div>
        </div>
        <section className="graph-inspector" aria-labelledby="graph-inspector-title">
          <h4 id="graph-inspector-title">
            <Icon name="graph" /> Node inspector
          </h4>
          <div className="report-filters">
            <label>
              Inspect a visible node
              <select
                value={selectedNode ? focus.nodeId : ""}
                onChange={(event) => {
                  selectNode(event.target.value);
                }}
              >
                <option value="">Select a node</option>
                {nodes.map(({ id, data }) => (
                  <option key={id} value={id}>
                    {data.name} · {data.file} · {data.status}
                  </option>
                ))}
              </select>
            </label>
            {witness && (
              <label className="report-check">
                <input
                  type="checkbox"
                  checked={isolated}
                  onChange={(event) => {
                    setIsolate(event.target.checked);
                  }}
                />{" "}
                Show selected path only
              </label>
            )}
          </div>
          {!selectedNode && (
            <p className="report-muted">Select a node to see its source and saved impact path.</p>
          )}
          {selectedNode && (
            <div className="graph-selection">
              <div className="report-meta">
                <strong>
                  <bdi>{nodeName(selectedNode)}</bdi>
                </strong>
                {finding && <Tag tone={finding.usage}>{usageLabel(finding.usage)} impact</Tag>}
                {graph.changed.has(selectedNode.id) && <Tag tone="changed">Changed · 0 hops</Tag>}
              </div>
              <Declaration node={selectedNode} pins={pins} side={side} />
              {usage === "all" && finding?.runtimePath && (
                <label className="report-check">
                  <input
                    type="checkbox"
                    checked={witness === finding.runtimePath}
                    onChange={({ target }) => {
                      const path = target.checked ? finding.runtimePath : finding.shortestPath;
                      if (path) setFocus({ mode, nodeId: path.nodeId, witness: path });
                    }}
                  />{" "}
                  Show shortest all-runtime path
                </label>
              )}
              {witness && (
                <>
                  <h4>
                    {witness === finding?.runtimePath ||
                    (usage === "runtime" && witness.usage === "runtime")
                      ? "Shortest runtime path"
                      : "Shortest impact path"}
                  </h4>
                  {!graph.focused && (
                    <p className="report-muted">The complete path is unavailable on the canvas.</p>
                  )}
                  <PathEvidence pins={pins} side={side} witness={witness} evidence={evidence} />
                </>
              )}
              {!witness && !graph.changed.has(selectedNode.id) && (
                <p className="report-muted">
                  This node is an intermediate step in a saved impact path.
                </p>
              )}
            </div>
          )}
        </section>
      </div>
    </>
  );
}
