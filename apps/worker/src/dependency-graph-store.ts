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

async function insertBatches<T>(records: readonly T[], insert: (batch: T[]) => Promise<unknown>) {
  for (let start = 0; start < records.length; start += batchSize) {
    await insert(records.slice(start, start + batchSize));
  }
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

export async function writeDependencyGraph(tx: DatabaseTransaction, graph: DependencyGraph) {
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
    if (existing?.contentHash !== contentHash) throw new DependencyGraphError("GRAPH_CONFLICT");
    return;
  }
  await insertBatches([...graph.nodes.values()], (batch) =>
    tx.graphNode.createMany({ data: batch.map((node) => nodeRow(id, node)) }),
  );
  await insertBatches([...graph.edges, ...graph.uncertain], (batch) =>
    tx.dependencyEdge.createMany({ data: batch.map((edge) => edgeRow(id, edge)) }),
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
      const { id, scope } = dependencyGraphIdentity(input);
      return database.$transaction(
        async (tx) => {
          await tx.$executeRaw`SET LOCAL statement_timeout = '4500ms'`;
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
          if (size.bytes > BigInt(graphLimits.maxBytes))
            throw new DependencyGraphError("GRAPH_LIMIT");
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
        },
        { isolationLevel: "RepeatableRead", timeout: transactionTimeout },
      );
    },
  };
}
