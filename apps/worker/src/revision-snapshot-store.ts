import { createHash } from "node:crypto";
import { z } from "zod";

import type { SourceRevision } from "@impactlens/code-analyzer";
import { parserLimits } from "@impactlens/code-analyzer";
import { DependencyGraphError, dependencyGraphIdentity } from "@impactlens/graph-engine";
import type { DependencyGraph } from "@impactlens/graph-engine";
import { usesTestRouteExclusions } from "@impactlens/shared/analysis";
import type { createDatabase, DatabaseTransaction } from "@impactlens/shared/database";

import { validateRouteIndex } from "./comparison-route-impact.js";
import { readDependencyGraph, writeDependencyGraph } from "./dependency-graph-store.js";
import { coverageComplete } from "./impact-report.js";
import type { ReportRevision } from "./impact-report.js";

export type RevisionSnapshotKey = SourceRevision & { analyzerVersion: string; configHash: string };
type CompleteRevision = Extract<ReportRevision, { graph: DependencyGraph }>;
type SnapshotMetadata = Pick<
  CompleteRevision,
  | "inputs"
  | "testFiles"
  | "testStems"
  | "dependencyEvidence"
  | "bindingUses"
  | "skipped"
  | "diagnostics"
  | "diagnosticsTruncated"
  | "routes"
>;
type SnapshotRow = RevisionSnapshotKey & {
  graphId: string;
  contentHash: string;
  metadata: string;
};
type InvalidSnapshot = {
  contentHash: string;
  corruptGraphHash?: string;
};
export type SnapshotLookup =
  | { status: "hit"; revision: CompleteRevision }
  | { status: "miss" }
  | { status: "invalid"; invalid: InvalidSnapshot };

export type SnapshotPublication = { row: SnapshotRow; invalid?: InvalidSnapshot };

const bindingUsesSchema = z.array(
  z.object({
    sourceId: z.string(),
    start: z.int().nonnegative(),
    end: z.int().positive(),
    sites: z.array(z.object({ path: z.string(), line: z.int().positive() })).min(1),
  }),
);

const maxMetadataBytes = 8 * 1024 * 1024;

function metadataChecksum(key: RevisionSnapshotKey, graph: DependencyGraph, metadata: string) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        usesTestRouteExclusions(key.analyzerVersion)
          ? "revision-snapshot-v2"
          : "revision-snapshot-v1",
        key.repositoryId,
        key.commitSha,
        key.analyzerVersion,
        key.configHash,
        graph.id,
        graph.contentHash,
      ]),
    )
    .update("\n")
    .update(metadata)
    .digest("hex");
}

function whereKey({ repositoryId, commitSha, analyzerVersion, configHash }: RevisionSnapshotKey) {
  return {
    repositoryId_commitSha_analyzerVersion_configHash: {
      repositoryId,
      commitSha,
      analyzerVersion,
      configHash,
    },
  };
}

function matchesRevision(key: RevisionSnapshotKey, graph: DependencyGraph["scope"]) {
  return (
    graph.repositoryId === key.repositoryId &&
    graph.commitSha === key.commitSha &&
    graph.configHash === key.configHash
  );
}

export function prepareRevisionSnapshot(
  key: RevisionSnapshotKey,
  revision: ReportRevision,
  lookup: SnapshotLookup,
): SnapshotPublication | undefined {
  if (
    !("graph" in revision) ||
    !coverageComplete(revision) ||
    !matchesRevision(key, revision.graph.scope)
  )
    return;
  const { graph, ...metadata } = revision;
  const json = JSON.stringify(metadata);
  if (Buffer.byteLength(json) > maxMetadataBytes) return;
  return {
    row: {
      ...key,
      graphId: graph.id,
      contentHash: metadataChecksum(key, graph, json),
      metadata: json,
    },
    invalid: lookup.status === "invalid" ? lookup.invalid : undefined,
  };
}

async function readRevisionSnapshot(
  tx: DatabaseTransaction,
  key: RevisionSnapshotKey,
): Promise<SnapshotLookup> {
  const saved = await tx.revisionSnapshot.findUnique({
    where: whereKey(key),
    select: { contentHash: true, metadata: true, graph: true },
  });
  if (!saved) return { status: "miss" };
  const invalid: InvalidSnapshot = { contentHash: saved.contentHash };
  const { id, contentHash, ...scope } = saved.graph;
  if (!matchesRevision(key, scope) || dependencyGraphIdentity(scope).id !== id)
    return { status: "invalid", invalid };

  let graph;
  try {
    graph = await readDependencyGraph(tx, scope);
  } catch (error) {
    if (!(error instanceof DependencyGraphError)) throw error;
    invalid.corruptGraphHash = contentHash;
    return { status: "invalid", invalid };
  }
  if (!graph || metadataChecksum(key, graph, saved.metadata) !== saved.contentHash)
    return { status: "invalid", invalid };

  try {
    // The versioned checksum covers the producer's exact JSON bytes and normalized graph.
    const metadata = JSON.parse(saved.metadata) as SnapshotMetadata;
    const revision = { ...metadata, graph };
    if (
      (usesTestRouteExclusions(key.analyzerVersion) &&
        (!metadata.bindingUses ||
          metadata.routes.routeAnalyzerVersion !== "typescript-routes-v4" ||
          !Array.isArray(metadata.routes.middlewarePrefixes))) ||
      (metadata.bindingUses !== undefined &&
        (!bindingUsesSchema.safeParse(metadata.bindingUses).success ||
          metadata.bindingUses.some(
            (use) => graph.nodes.get(use.sourceId)?.kind !== "symbol" || use.end <= use.start,
          ))) ||
      !Array.isArray(metadata.inputs.omissions) ||
      !Array.isArray(metadata.skipped) ||
      !Array.isArray(metadata.diagnostics) ||
      !coverageComplete(revision) ||
      !Number.isSafeInteger(metadata.inputs.selectedFiles) ||
      metadata.inputs.selectedFiles < 0 ||
      metadata.inputs.selectedFiles > parserLimits.maxFiles ||
      !Number.isSafeInteger(metadata.inputs.otherFiles) ||
      metadata.inputs.otherFiles < 0 ||
      !Array.isArray(metadata.testFiles) ||
      metadata.testFiles.length > metadata.inputs.selectedFiles ||
      metadata.testFiles.some((path: unknown) => typeof path !== "string")
    ) {
      return { status: "invalid", invalid };
    }
    validateRouteIndex(graph, revision.routes);
    return { status: "hit", revision };
  } catch {
    return { status: "invalid", invalid };
  }
}

export function createRevisionSnapshotStore(database: ReturnType<typeof createDatabase>) {
  return {
    async load(key: RevisionSnapshotKey): Promise<SnapshotLookup> {
      return database.$transaction(
        async (tx) => {
          await tx.$executeRaw`SET LOCAL statement_timeout = '4500ms'`;
          return readRevisionSnapshot(tx, key);
        },
        { isolationLevel: "RepeatableRead", timeout: 15_000 },
      );
    },
  };
}

export type RevisionSnapshotStore = ReturnType<typeof createRevisionSnapshotStore>;

export async function writeRevisionEvidence(
  tx: DatabaseTransaction,
  graph: DependencyGraph,
  publication?: SnapshotPublication,
) {
  await writeDependencyGraph(tx, graph, publication?.invalid?.corruptGraphHash);
  if (!publication) return;
  const { row, invalid } = publication;
  const created = await tx.revisionSnapshot.createMany({ data: row, skipDuplicates: true });
  if (created.count) return;
  if (invalid) {
    // Replace only the snapshot observed by this attempt. A concurrent repair can win first.
    const replaced = await tx.revisionSnapshot.updateMany({
      where: {
        ...whereKey(row).repositoryId_commitSha_analyzerVersion_configHash,
        contentHash: invalid.contentHash,
      },
      data: { graphId: row.graphId, contentHash: row.contentHash, metadata: row.metadata },
    });
    if (replaced.count) return;
  }
  const current = await tx.revisionSnapshot.findUnique({
    where: whereKey(row),
    select: { graphId: true, contentHash: true },
  });
  if (current?.graphId !== row.graphId || current.contentHash !== row.contentHash)
    throw new DependencyGraphError("GRAPH_CONFLICT");
}
