import dynamic from "next/dynamic";
import { useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";

import type { AnalysisJob } from "../../../lib/analysis-client";
import type { GraphFocus } from "../../../lib/impact-graph";
import {
  humanize,
  indexEvidence,
  readFinding,
  type ImpactRevision,
  type readSavedReport,
  type Side,
} from "../../../lib/impact-report";
import { Feedback } from "../../feedback";
import { Icon } from "../icons";
import { Changes, RevisionPicker } from "./changes";
import { Endpoints } from "./endpoints";
import { Empty, Tag } from "./evidence";
import { Risk } from "./risk";
import { Tests } from "./tests";
import { EvidenceWarnings } from "./warnings";

const Graph = dynamic(() => import("./graph").then((module) => module.DependencyGraph), {
  ssr: false,
  loading: () => <Feedback icon="spinner" title="Loading dependency graph…" loading />,
});

const sections = {
  overview: {
    title: "Overview",
    icon: "overview",
    description: "Compare the evidence collected at each pinned revision.",
  },
  graph: {
    title: "Graph",
    icon: "graph",
    description: "Explore dependency distances and trace saved paths from changed code.",
  },
  changes: {
    title: "Changes",
    icon: "files",
    description: "Inspect the exact file diff and revision-specific symbol and file findings.",
  },
  endpoints: {
    title: "Endpoints",
    icon: "endpoints",
    description: "Review affected, removed, and indeterminate API endpoints.",
  },
  risk: {
    title: "Risk",
    icon: "shield",
    description: "See how the saved evidence contributes to the score and severity.",
  },
  tests: {
    title: "Recommended tests",
    icon: "tests",
    description: "Review ranked regression candidates and the evidence behind each one.",
  },
} as const;

type Section = keyof typeof sections;
type Target = NonNullable<ReturnType<typeof readFinding>>;

const revisionMetrics = [
  ["Changed symbols", (summary) => summary.changedSymbols],
  ["Affected symbols", (summary) => summary.affectedSymbols.total],
  ["Affected files", (summary) => summary.affectedFiles.total],
  [
    "Endpoint findings",
    ({ endpoints }) => endpoints.observed + endpoints.removed + endpoints.indeterminate,
  ],
] satisfies [string, (summary: ImpactRevision["summary"]) => number][];

export function Report({
  job,
  saved,
  overview,
}: {
  job: AnalysisJob;
  saved: NonNullable<ReturnType<typeof readSavedReport>>;
  overview: ReactNode;
}) {
  const [section, setSection] = useState<Section>("overview");
  const [side, setSide] = useState<Side>("head");
  const [focus, setFocus] = useState<GraphFocus>();
  const [target, setTarget] = useState<Target>();
  const heading = useRef<HTMLHeadingElement>(null);
  const report = saved.kind === "impact" ? saved.data : undefined;
  const indexes = useMemo(
    () =>
      report
        ? { head: indexEvidence(report.revisions.head), base: indexEvidence(report.revisions.base) }
        : undefined,
    [report],
  );

  function navigate(next: Section, moveFocus = false) {
    setSection(next);
    setTarget(undefined);
    setFocus(undefined);
    if (moveFocus) requestAnimationFrame(() => heading.current?.focus());
  }

  function inspect(pointer: string) {
    if (!report) return;
    const finding = readFinding(report, pointer);
    if (!finding) return;
    navigate(finding.kind === "affectedEndpoints" ? "endpoints" : "changes", true);
    setTarget(finding);
  }

  function openGraph(revision: Side, next: GraphFocus) {
    navigate("graph", true);
    setSide(revision);
    setFocus(next);
  }

  const { title, description } = sections[section];
  const menu = (Object.keys(sections) as Section[]).filter(
    (key) => report || key === "overview" || key === "changes",
  );

  return (
    <div className="report">
      <nav className="report-nav" aria-label="Analysis report">
        {menu.map((key) => (
          <button
            key={key}
            type="button"
            aria-pressed={section === key}
            aria-label={key === "tests" ? sections.tests.title : undefined}
            onClick={() => {
              if (section !== key) navigate(key);
            }}
          >
            <Icon name={sections[key].icon} />
            {key === "tests" ? (
              <span>
                <span className="report-nav-full-label">{sections.tests.title}</span>
                <span className="report-nav-compact-label" aria-hidden="true">
                  Tests
                </span>
              </span>
            ) : (
              sections[key].title
            )}
          </button>
        ))}
      </nav>
      <section className="report-pane" aria-labelledby="report-pane-title">
        <div className="report-pane-heading">
          <div>
            <h3 id="report-pane-title" ref={heading} tabIndex={-1}>
              {section === "graph" ? "Dependency graph" : title}
            </h3>
            <p>
              {section === "overview" && !report
                ? "Inspect the saved comparison and exact file changes."
                : description}
            </p>
          </div>
          {report && section === "graph" && (
            <RevisionPicker
              side={side}
              onChange={(next) => {
                setSide(next);
                setFocus(undefined);
              }}
            />
          )}
          {report && section === "overview" && (
            <Tag tone={report.complete ? "success" : "warning"}>
              {report.complete ? "Static analysis complete" : "Partial analysis"}
            </Tag>
          )}
        </div>

        {section === "overview" && (
          <>
            {overview}
            {report && (
              <>
                <div className="revision-comparison">
                  <table aria-label="Evidence by pinned revision">
                    <thead>
                      <tr>
                        <th scope="col">Revision evidence</th>
                        {(["base", "head"] as const).map((at) => (
                          <th scope="col" key={at}>
                            {humanize(at)}{" "}
                            <a
                              className="commit-link"
                              href={`${job.repositoryUrl}/commit/${report.revisions[at].commitSha}`}
                              title={report.revisions[at].commitSha}
                              aria-label={`${report.revisions[at].commitSha.slice(0, 7)} · ${humanize(at)} commit`}
                            >
                              <code>{report.revisions[at].commitSha.slice(0, 7)}</code>
                            </a>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {revisionMetrics.map(([label, count]) => {
                        const base = count(report.revisions.base.summary);
                        const head = count(report.revisions.head.summary);
                        const maximum = Math.max(base, head, 1);
                        return (
                          <tr key={label}>
                            <th scope="row">{label}</th>
                            <RevisionCount side="base" value={base} maximum={maximum} />
                            <RevisionCount side="head" value={head} maximum={maximum} />
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <EvidenceWarnings report={report} pins={job} />
              </>
            )}
          </>
        )}
        {section === "graph" && report && indexes && (
          <Graph
            key={`${side}/${report.revisions[side].commitSha}/${focus?.nodeId ?? ""}/${focus?.witness?.steps.join() ?? ""}`}
            revision={report.revisions[side]}
            evidence={indexes[side]}
            side={side}
            pins={job}
            initialFocus={focus}
          />
        )}
        {section === "changes" && (
          <Changes
            key={`${target?.kind ?? ""}/${target?.side ?? ""}/${String(target?.index ?? "")}`}
            files={report?.files ?? (saved.kind === "diff" ? saved.files : [])}
            report={report}
            indexes={indexes}
            pins={job}
            initialSide={target?.side ?? side}
            initialView={target?.kind === "affectedEndpoints" ? undefined : target?.kind}
            initialIndex={target?.index}
            openGraph={openGraph}
          />
        )}
        {section === "endpoints" && report && indexes && (
          <Endpoints
            report={report}
            indexes={indexes}
            pins={job}
            openGraph={openGraph}
            target={target}
          />
        )}
        {section === "risk" && report && <Risk report={report} pins={job} inspect={inspect} />}
        {section === "tests" && report && indexes && (
          <Tests report={report} indexes={indexes} pins={job} inspect={inspect} />
        )}
        {section !== "overview" && section !== "changes" && !report && (
          <Empty>Detailed impact evidence is unavailable for this saved comparison.</Empty>
        )}
      </section>
    </div>
  );
}

function RevisionCount({ side, value, maximum }: { side: Side; value: number; maximum: number }) {
  return (
    <td>
      {value.toLocaleString()}
      <span className="revision-count-bar" data-side={side} aria-hidden="true">
        <span style={{ inlineSize: `${String((value / maximum) * 100)}%` }} />
      </span>
    </td>
  );
}
