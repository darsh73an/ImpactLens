import {
  buildDependencyGraph,
  DependencyGraphError,
  dependencyGraphIdentity,
  graphLimits,
  restoreDependencyGraph,
} from "@impactlens/graph-engine";
import type {
  DependencyGraph,
  DependencyGraphScope,
  GraphNode,
  GraphRelationship,
} from "@impactlens/graph-engine";
import type { DatabaseTransaction } from "@impactlens/shared/database";
import type { createDatabase } from "@impactlens/shared/database";

type Database = ReturnType<typeof createDatabase>;
type NodeRow = Awaited<ReturnType<Database["graphNode"]["findMany"]>>[number];
type RelationshipRow = Awaited<ReturnType<Database["dependencyEdge"]["findMany"]>>[number];

const batchSize = 250;
const transactionTimeout = 15_000;

async function insertBatches<T, Row>(
  records: Iterable<T>,
  row: (record: T) => Row,
  insert: (batch: Row[]) => Promise<unknown>,
) {
  let batch: Row[] = [];
  for (const record of records) {
    batch.push(row(record));
    if (batch.length === batchSize) {
      await insert(batch);
      batch = [];
    }
  }
  if (batch.length) await insert(batch);
}

function nodeRow(graphId: string, node: GraphNode) {
  const { id, key, path, kind, language } = node;
  return {
    graphId,
    id,
    key,
    path,
    kind,
    language,
    skipped: node.kind === "module" && node.skipped,
    // JSON text round-trips escaped JS code units, including NUL in computed symbol names.
    symbolData: node.kind === "symbol" ? JSON.stringify(node.symbol) : null,
  };
}

function graphNode({ id, key, path, kind, language, skipped, symbolData }: NodeRow): unknown {
  if (symbolData === null) return { id, key, path, kind, language, skipped };
  try {
    const symbol: unknown = JSON.parse(symbolData);
    return { id, key, path, kind, language, symbol };
  } catch {
    throw new DependencyGraphError("INVALID_GRAPH");
  }
}

function edgeRow(graphId: string, relationship: GraphRelationship) {
  const { id, sourceId, targetId, kind, usage, status, reason, evidence } = relationship;
  const { start, end } = evidence.range;
  return {
    graphId,
    id,
    sourceId,
    targetId,
    kind,
    usage,
    status,
    reason,
    evidenceKind: evidence.kind,
    startOffset: start.offset,
    startLine: start.line,
    startColumn: start.column,
    endOffset: end.offset,
    endLine: end.line,
    endColumn: end.column,
  };
}

function graphRelationship(row: RelationshipRow) {
  return {
    id: row.id,
    sourceId: row.sourceId,
    kind: row.kind,
    usage: row.usage,
    status: row.status,
    ...(row.targetId === null ? {} : { targetId: row.targetId }),
    ...(row.reason === null ? {} : { reason: row.reason }),
    evidence: {
      kind: row.evidenceKind,
      range: {
        start: { offset: row.startOffset, line: row.startLine, column: row.startColumn },
        end: { offset: row.endOffset, line: row.endLine, column: row.endColumn },
      },
    },
  };
}

export async function writeDependencyGraph(
  tx: DatabaseTransaction,
  graph: DependencyGraph,
  corruptGraphHash?: string,
) {
  const { id, contentHash } = graph;
  // Concurrent writers wait on the unique revision identity. Only the creator inserts children.
  const created = await tx.dependencyGraphRevision.createMany({
    data: { id, ...graph.scope, contentHash },
    skipDuplicates: true,
  });
  if (!created.count) {
    const existing = await tx.dependencyGraphRevision.findUnique({
      where: { id, ...graph.scope },
      select: { contentHash: true },
    });
    if (!existing) throw new DependencyGraphError("GRAPH_CONFLICT");
    if (!corruptGraphHash) {
      if (existing.contentHash !== contentHash) throw new DependencyGraphError("GRAPH_CONFLICT");
      return;
    }

    // Recheck under the parent lock in case another comparison already repaired this graph.
    const locked = await tx.$queryRaw<{ contentHash: string }[]>`
      SELECT content_hash AS "contentHash" FROM dependency_graph_revisions
      WHERE id = ${id}::char(64) FOR NO KEY UPDATE
    `;
    const currentHash = locked[0]?.contentHash;
    if (currentHash !== corruptGraphHash && currentHash !== contentHash)
      throw new DependencyGraphError("GRAPH_CONFLICT");
    try {
      const current = await readDependencyGraph(tx, graph.scope);
      if (current?.contentHash === contentHash) return;
      throw new DependencyGraphError("GRAPH_CONFLICT");
    } catch (error) {
      if (!(error instanceof DependencyGraphError) || error.code === "GRAPH_CONFLICT") throw error;
    }
    await tx.dependencyEdge.deleteMany({ where: { graphId: id } });
    await tx.graphNode.deleteMany({ where: { graphId: id } });
    if (currentHash !== contentHash) {
      await tx.dependencyGraphRevision.update({ where: { id }, data: { contentHash } });
    }
  }
  // Transfer one bound JSON parameter per batch and let PostgreSQL expand the typed rows.
  // symbolData is escaped JSON text, so source-derived code units survive JSONB decoding.
  await insertBatches(
    graph.nodes.values(),
    (node) => nodeRow(id, node),
    (batch) =>
      tx.$executeRaw`
      INSERT INTO source_symbols (graph_id, id, key, path, kind, language, skipped, symbol_data)
      SELECT "graphId", id, key, path, kind, language, skipped, "symbolData"
      FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS row(
        "graphId" char(64), id char(64), key char(64), path text, kind text, language text,
        skipped boolean, "symbolData" text
      )
    `,
  );
  const relationshipGroups: readonly (readonly GraphRelationship[])[] = [
    graph.edges,
    graph.uncertain,
  ];
  for (const records of relationshipGroups) {
    await insertBatches(
      records,
      (edge) => edgeRow(id, edge),
      (batch) =>
        tx.$executeRaw`
        INSERT INTO dependency_edges (
          graph_id, id, source_id, target_id, kind, usage, status, reason, evidence_kind,
          start_offset, start_line, start_column, end_offset, end_line, end_column
        )
        SELECT "graphId", id, "sourceId", "targetId", kind, usage, status, reason, "evidenceKind",
          "startOffset", "startLine", "startColumn", "endOffset", "endLine", "endColumn"
        FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS row(
          "graphId" char(64), id char(64), "sourceId" char(64), "targetId" char(64),
          kind text, usage text, status text, reason text, "evidenceKind" text,
          "startOffset" int, "startLine" int, "startColumn" int,
          "endOffset" int, "endLine" int, "endColumn" int
        )
      `,
    );
  }
}

export async function readDependencyGraph(tx: DatabaseTransaction, input: DependencyGraphScope) {
  const { id, scope } = dependencyGraphIdentity(input);
  const graph = await tx.dependencyGraphRevision.findUnique({
    where: { id, ...scope },
    select: { contentHash: true },
  });
  if (!graph) return undefined;

  // Bound metadata transfer before reading JSON text, even if rows were written outside the store.
  const [size] = await tx.$queryRaw<{ bytes: bigint }[]>`
    SELECT COALESCE(SUM(octet_length(symbol_data)), 0) AS bytes
    FROM source_symbols WHERE graph_id = ${id}::char(64)
  `;
  if (size.bytes > BigInt(graphLimits.maxBytes)) throw new DependencyGraphError("GRAPH_LIMIT");
  const nodes = await tx.graphNode.findMany({
    where: { graphId: id },
    take: graphLimits.maxModules + graphLimits.maxSymbols + 1,
  });
  const relationships = await tx.dependencyEdge.findMany({
    where: { graphId: id },
    take: graphLimits.maxRelationships + 1,
  });
  if (
    nodes.length > graphLimits.maxModules + graphLimits.maxSymbols ||
    relationships.length > graphLimits.maxRelationships
  )
    throw new DependencyGraphError("GRAPH_LIMIT");
  return restoreDependencyGraph(
    scope,
    nodes.map(graphNode),
    relationships.map(graphRelationship),
    graph.contentHash,
  );
}

export function createDependencyGraphStore(database: Database) {
  return {
    async save(scope: DependencyGraphScope, analysis: Parameters<typeof buildDependencyGraph>[1]) {
      const graph = buildDependencyGraph(scope, analysis);
      await database.$transaction(
        async (tx) => {
          await tx.$executeRaw`SET LOCAL statement_timeout = '4500ms'`;
          await writeDependencyGraph(tx, graph);
        },
        { isolationLevel: "ReadCommitted", timeout: transactionTimeout },
      );
      return graph;
    },

    async load(input: DependencyGraphScope) {
      return database.$transaction(
        async (tx) => {
          await tx.$executeRaw`SET LOCAL statement_timeout = '4500ms'`;
          return readDependencyGraph(tx, input);
        },
        { isolationLevel: "RepeatableRead", timeout: transactionTimeout },
      );
    },
  };
}
