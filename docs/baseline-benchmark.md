# Day 26 full-index benchmark

The benchmark runs one pinned comparison at a time through BullMQ and the compiled analysis worker. It uses the production Git object reader, compiler workers, graph engine, risk scorer and PostgreSQL transaction. [Raw baseline samples and summaries](evidence/day26/baseline.json) · [Express replay](evidence/day26/express.json)

## Reproduce

Run from the ImpactLens root on Linux with Node.js 22, Docker Compose, Git, `timeout` and `prlimit`. Use dedicated, empty benchmark services. The runner removes its own jobs and graphs after each comparison.

```bash
npm ci
npm run db:generate
npm run build

export POSTGRES_PASSWORD=day26-local POSTGRES_PORT=25432 REDIS_PORT=26379
export IMPACTLENS_BENCH_DATABASE_URL=postgresql://impactlens:day26-local@127.0.0.1:25432/impactlens
export IMPACTLENS_BENCH_REDIS_URL=redis://127.0.0.1:26379/0
docker compose -p impactlens-day26 up -d --wait
DATABASE_URL="$IMPACTLENS_BENCH_DATABASE_URL" npm run db:migrate

mkdir -p /path/on/local/disk/impactlens-bench
export TMPDIR=/path/on/local/disk/impactlens-bench
node apps/worker/benchmark/baseline.mjs > baseline.json
node apps/worker/benchmark/express.mjs > express.json

docker compose -p impactlens-day26 down -v
```

Replace the example scratch path with a writable directory on local disk. The Express replay uses unauthenticated HTTPS Git access to the pinned public repository. The fixture benchmark is offline after local services and dependencies are ready. For a setup check, append `--smoke` to the fixture command to collect one cold and one warm sample per size.

## Workloads and accuracy

Each fixture consists of independent groups of four source files. An exported TypeScript function is called by a JavaScript module, then by a TypeScript caller, then by a Next.js route handler. The head edits the function body in every tenth group beginning with group zero. The three sizes have 4, 40 and 120 groups, and 1, 4 and 12 edited functions, respectively. Fixed source text, Git author, timestamps, and commit order give repeatable SHA-1 pins. The runner creates the two commits and a Git bundle outside the measured interval. A fresh bounded bare workspace imports that bundle for both cold and warm runs. The advertised repository URL is a synthetic identity used for the report and graph scope.

Independent labels specify the three callers and affected files at distances one, two and three, and the affected GET endpoint at handler distance three. Each match checks the revision side and finding identity plus distance, runtime usage where applicable, and endpoint status. Unedited groups and the base revision supply negative cases. The runner checks one attempt, exact JSON round-trip, and restored graph hashes. Complete reports must match the labels and have identical saved report SHA-256 across both modes. The accuracy fields include TP, FP, FN, precision, recall, and F1. These labels cover supported static calls in this workload. Broader constructs, including cycles, type-only use and deletion, are covered by the existing correctness fixtures.

## Measurement boundaries

| Metric                      | Measured interval                                                                                                                                                       |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| End to end                  | Start of durable submission through committed report and graphs. This includes the job insert, BullMQ delivery, worker claim, indexing and persistence.                 |
| Accepted to persisted       | Return of durable submission through committed report and graphs.                                                                                                       |
| Queue and claim             | Return of durable submission through entry into the analysis callback.                                                                                                  |
| Git ingestion               | Fresh workspace, bundle import, pinned tree reads, exact diff, source selection and blob reads, then workspace cleanup.                                                 |
| Source parsing and indexing | Both production compiler requests, including worker startup, TypeScript Program and diagnostics, symbol and dependency extraction, route detection and result transfer. |
| Graph construction          | Normalization and adjacency construction for both revision graphs in memory.                                                                                            |
| Reverse traversal           | Both bounded reverse traversal calls, including witness construction.                                                                                                   |
| Risk scoring                | Factor calculation, collection of confirmed severity evidence, and score calculation.                                                                                   |
| Report generation           | Change mapping, route and report projection, and recommendation generation. The nested traversal and risk intervals are subtracted.                                     |
| Publication preparation     | Return of prepared analysis through entry into the persistence call. Includes validation and JSON serialization.                                                        |
| Database write              | The attempt-token-guarded transaction to publish the report and both new graphs, including commit.                                                                      |
| Database reload             | Load both normalized graphs through the production store, verify stored checksums and reconstruct adjacency maps. Runs after the measured analysis.                     |

Cold samples use five separate Node worker processes per size. Warm samples use one process per size with two unrecorded priming jobs followed by 32 recorded jobs. Both modes run a full index with fresh compiler threads and fresh graph rows each time. Cold refers to the application process. OS, database and Redis caches follow their normal behavior throughout the series. Job wall time excludes starting the host process, setting up services, network revision pinning, browser rendering, polling and post-commit readback. Samples run serially. Latency summaries use complete comparisons. The JSON preserves every measured partial report with its stage timings, limit codes and graph availability evidence alongside completion counts. Medians use the middle observation or the mean of the middle pair. Warm p95 uses nearest rank when at least 30 comparisons complete. It is a descriptive statistic for this series. Cold sample counts support reporting medians. Stage summaries are calculated independently from their own sample arrays.

RSS is the worker Node process high-water mark at BullMQ completion, in KiB. The compiler threads are included. Git subprocesses, PostgreSQL and Redis are outside this process measurement. Cold high-water marks are per process. The warm value is cumulative across the series and can include priming, prior readbacks and garbage-collection effects. Graph size records nodes, confirmed edges and uncertain observations per revision. Storage records the sum of PostgreSQL `pg_column_size` for graph metadata, node and relationship rows across both revisions. This is a row-size measurement. Disk allocation, indexes, WAL, and the report row are outside that count. Report JSON bytes are available separately.

The fixtures isolate the local full-index path. Their compact sources, repeated topology, local Git bundle, idle queue and loopback database limit what can be inferred about other repositories, network latency, concurrency, or maximum repository size. The fixtures increase graph size and the number of edited functions together.

## Express diagnostic

The public replay was run once for each of the Day 20 and current analyzer versions. Its Git stage uses the production HTTPS fetch and used the host's default `/tmp` scratch filesystem. Its report timing includes nested traversal and risk. Treat these one-off timings as diagnostic context.

Both versions reached the configured 20,000 dependency-record maximum on the base revision and rejected the attempted 20,001st record. The limit diagnostic records the first breached resource and a numeric threshold and observation. The attempted record count establishes where indexing stopped. The full uncapped count is unknown. The replay preserved the intentionally incomplete base analysis and the complete exact diff. The head succeeded with 18,551 dependency records. The job and report contracts retain the generic `PARSER_LIMIT` code.

## Configured limits

The existing compiler has a five-second deadline per revision and V8 old-generation, young-generation and stack limits of 128 MiB, 16 MiB and 4 MiB. Dependency output is bounded by 20,000 records and 8 MiB of serialized records per revision. The Git workspace has a 30-second deadline, and reverse traversal uses a one-second cooperative deadline per revision alongside its depth, node, edge and memory limits. These are configuration values. Whole-process RSS, measured latencies and observed stopping points are recorded in the evidence files.
