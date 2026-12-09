# Day 39 benchmark verification

## Historical v4 attribution

Day 26 recorded full indexing before graph persistence optimization. Day 27 introduced batched PostgreSQL graph writes and compatible snapshot reuse. Both builds identify their serial fixture output as `impact-analysis-v4`. The executable revisions differ. The Day 28 replay identifies the baseline as `27daf79` and the optimized build as `538e023`. Express diagnostics have their own replay versions. [Day 26 measurements](evidence/day26/baseline.json) · [Day 27 measurements](evidence/day27/reuse.json) · [Day 28 review](day28-benchmark-review.md)

The original warm comparison used 480 source files per revision, 32 complete jobs per mode and two priming jobs. Each sample ran from durable submission to commit through the local worker with PostgreSQL 16.16, Redis 7.4.12, Node 22.22.1 and bounded Git bundle reads. Recalculated from the raw sample arrays:

| Metric                      | Day 26 full | Day 27 full | Day 27 base reuse | Old full to optimized full | Old full to optimized reuse | Optimized full to reuse |
| --------------------------- | ----------: | ----------: | ----------------: | -------------------------: | --------------------------: | ----------------------: |
| Submit-to-commit median, ms |    2,735.79 |    2,309.44 |          1,513.85 |                15.6% lower |                 44.7% lower |             34.4% lower |
| Submit-to-commit p95, ms    |    2,875.30 |    2,544.99 |          1,627.05 |                11.5% lower |                 43.4% lower |             36.1% lower |
| Publication median, ms      |      748.43 |      266.68 |            151.85 |                64.4% lower |                 79.7% lower |             43.1% lower |
| Compiler stages median, ms  |    1,294.99 |    1,269.19 |            652.10 |                 2.0% lower |                 49.6% lower |             48.6% lower |
| Peak worker RSS, MiB        |      531.55 |      388.65 |            378.96 |                26.9% lower |                 28.7% lower |              2.5% lower |

Optimized full indexing shows a substantial publication improvement before any snapshot hits. Optimized base reuse cuts compiler requests from 64 to 32 per 32-job series (two to one per job) and reuses a persisted base graph. The combined improvements capture both sets of changes. The within-build comparison includes restoring the base graph and avoiding its new publication work. It measures the complete retained-base mode.

Day 28's 480-source replay used a fresh measurement of the Day 26 tree and two runs of the optimized tree, each with 32 complete observations. The original baseline remains separate.

| Day 28 series                | Submit-to-commit median / p95, ms | Publication median, ms | Peak worker RSS, MiB |
| ---------------------------- | --------------------------------: | ---------------------: | -------------------: |
| Day 26 tree, full            |               2,774.49 / 2,990.54 |                 746.17 |               517.21 |
| Optimized full, first        |               2,253.17 / 3,160.97 |                 266.15 |               367.29 |
| Optimized base reuse, first  |               1,558.32 / 1,641.20 |                 148.52 |               382.84 |
| Optimized full, repeat       |               2,021.36 / 2,127.78 |                 244.41 |               364.10 |
| Optimized base reuse, repeat |               1,359.43 / 1,446.95 |                 136.39 |               380.79 |

- Combined changes reduced median submit-to-commit by **43.8–51.0%**, p95 by **45.1–51.6%**, and median publication by **80.1–81.7%** relative to the Day 26 replay.
- Within the optimized build, the corresponding reductions from enabling base reuse were **30.8–32.7%**, **32.0–48.1%**, and **44.2%** in both rounds for publication. The optimized full-index median publication was already **64.3–67.2%** below baseline. The first optimized full-index p95 was **5.7% higher** than baseline.
- Within the optimized build, 480-source peak RSS rose **4.2–4.6%** in the two Day 28 reuse runs, even though it fell **26.0–26.4%** relative to the Day 26 replay. At 160 sources, the original optimized full/reuse peaks were **319.70/385.78 MiB** (20.7% higher with reuse). The Day 28 48-job diagnostics reached **325.84 MiB** with full indexing and **376.84–380.26 MiB** with reuse, including a no-readback process. The measurements leave native memory attribution and long-duration growth unresolved. [Day 28 warm baseline](evidence/day28/day26.json) · [First optimized run](evidence/day28/day27-warm.json) · [Repeat](evidence/day28/day27-warm-repeat.json) · [Memory diagnostics](evidence/day28/medium-memory.json)

The Day 28 cold 480-source median decreased **20.2%** (2,893.41 to 2,308.30 ms, five observations per mode) with the optimized worker and an empty snapshot store. Zero revision lookups hit. The Day 28 ledger contains **707 complete, 10 partial and zero terminal failures among 717 recorded fixture jobs** (98.6% complete). The warm repeat contributed 182 complete and 10 partial among 192 jobs. All 11 recorded revision-level timeouts in those partials were `PARSER_TIMEOUT`. The incomplete jobs belong in the reliability denominator. Published complete-report latency quantiles use only complete jobs. The two additional Express HTTPS diagnostic replays (v1 and v4) were both partial and sit outside the synthetic fixture total. The Day 38 v7 Express replay retained both graphs and the exact 101-path diff, with incomplete source mapping and omitted uncertainty. These diagnostics use single replays and provide no representative public-repository latency or accuracy distribution. [Cold samples](evidence/day28/day27-cold.json) · [Express diagnostics](evidence/day28/express.json) · [Day 38 Express replay](../PROGRESS.md#day-38-analyzer-accuracy-and-dashboard-evidence)

The Day 28 concurrency fixture used two one-slot workers and 12 loopback submissions per burst, with mocked GitHub ref responses. Its 144 requests mapped to 48 executions, including eight two-hit replays with zero compiler requests. It measured overlapping local work, deduplication and stored output parity. The archived pipeline, Node and service versions differ from Day 39, and shared-host load varied. The full historical campaign was retained as evidence without rerunning it.

## Current v7 benchmark

Day 39 used the compiled `impact-analysis-v7` worker and `impact-report-v4`, code based on `df06ef6` plus the Day 39 harness and guard. The existing deterministic 160-source fixture (40 call chains, four edited groups, 12,110 source bytes per revision) supplied identical base and head pins in both modes. The benchmark ran one job at a time through real BullMQ, a fresh bounded Git workspace using a local bundle and the production PostgreSQL publication path. Each mode used a separate process and two warmups. The full-index mode disabled snapshots and removed the graph data after each job. The reuse mode retained the base graph and snapshot and removed the head graph and snapshot between jobs. Full indexing ran first. Both modes used the same host and services without other Day 39 checks running during measurement.

| Observation                                      |          Full index |         Compatible base reuse |
| ------------------------------------------------ | ------------------: | ----------------------------: |
| Measured complete / partial / failed             |          20 / 0 / 0 |                    20 / 0 / 0 |
| Durable submit-to-commit median / p95, ms        | 1,133.04 / 1,250.81 |               716.33 / 811.73 |
| Queue and claim median / p95, ms                 |         3.17 / 4.82 |                   2.94 / 3.89 |
| Analysis preparation median / p95, ms            | 1,078.26 / 1,193.26 |               682.76 / 776.11 |
| Worker execution through commit median / p95, ms | 1,126.17 / 1,242.89 |               708.14 / 804.33 |
| Compiler stages median / p95, ms                 |     789.60 / 845.05 |               389.95 / 424.88 |
| PostgreSQL publication median / p95, ms          |       45.03 / 49.78 |                 25.75 / 29.48 |
| Compiler requests                                |      40 (2 per job) |                20 (1 per job) |
| Snapshot hits / lookups                          |            Disabled | 20 / 40 (base hit, head miss) |
| Peak worker RSS, MiB                             |              341.84 |                        350.94 |

Base reuse lowered median worker execution through commit by **37.1%**, its p95 by **35.3%**, and median PostgreSQL publication by **42.8%**. Durable submit-to-commit median and p95 fell **36.8%** and **35.1%**. Compiler requests fell **50%**, and peak RSS was **2.7% higher**. All 40 measured jobs took one attempt and yielded matching report hashes, normalized graph hashes and labelled findings for these pins. The existing v7 two-hit integration fixture verified byte-identical report JSON, matching graphs and zero compiler requests. It supplied correctness evidence without a timed two-hit series. [Raw serial evidence](evidence/day39/v7-serial.json)

The environment was Linux x86-64 (kernel 7.0.0-44-generic), 12 logical CPUs on an Intel Core i5-12450H, 7,461,339,136 bytes host RAM, Node 22.23.5, Git 2.53.0, UTC PostgreSQL 18.6, and Redis 8.0.5. Services were disposable native loopback processes. Benchmark Redis had persistence disabled. Git ingestion used local data. The timings reflect one ordered run on a shared host with normal OS caching. Percentiles are descriptive, with p95 the 19th sorted observation of 20. Medians use the mean of the two middle observations for even sample sizes. Percentage reductions use `100 × (1 − new / reference)` on unrounded values. Worker RSS is the process high-water mark, including compiler threads, priming and possibly earlier post-commit readbacks. Git subprocess, PostgreSQL and Redis memory are outside that clocked process.

### Timing boundaries

| Metric                          | Boundary                                                                                                                                                                                       |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Compiler stages                 | Elapsed compiler requests including thread startup, extraction and result transfer, summed across revisions that required compilation.                                                         |
| Queue and claim                 | From durable submission return to entry into the worker analysis callback. Includes enqueue, queue delivery and PostgreSQL claim.                                                              |
| Analysis preparation            | Worker callback entry to return of the prepared analysis. Includes snapshot validation, Git work, compiler work, traversal and report preparation.                                             |
| Worker execution through commit | Worker callback entry through durable completion. Includes output validation, serialization and publication.                                                                                   |
| PostgreSQL publication          | Worker store completion call through commit of its fenced transaction.                                                                                                                         |
| Durable submit-to-commit        | Start of the store submission to completion observed by the worker after commit. Includes queue and claim.                                                                                     |
| HTTP response latency           | Local test client request through receipt of the Express response body.                                                                                                                        |
| User submission-to-completion   | Would include browser submission, GitHub pinning, queue and analysis, polling and report fetch. The serial runner excludes HTTP, live GitHub, polling, browser and post-commit graph readback. |

### API and GitHub request fixtures

The Day 39 service-backed API test made six sequential owner-scoped requests per endpoint against one stored synthetic historical report with a 4 MiB text field. The status response was **732 bytes**, median **3.16 ms** and sample maximum **6.32 ms**. Report detail was **4,195,057 bytes**, median **53.01 ms** and sample maximum **57.61 ms**. Status omitted the report column and incurred zero raw report reads. Detail returned the stored report. The historical Day 37 pre-projection status response was 4,195,020 bytes, median 51.87 ms in a separate six-request fixture. These are distinct endpoint behaviors and test runs. [Raw API measurements](evidence/day39/v7-api-fixtures.json) · [Day 37 operational fixtures](../PROGRESS.md#day-37-checkpoint--completed)

The current test with a mocked GitHub upstream verified **3** requests for one discovery and four equivalent concurrent submissions: one metadata request and two ref reads. Day 37 recorded **13** for the previous uncached path in the equivalent scenario, giving **76.9% fewer requests** for this workload. The 13-call control was observed in the historical implementation. Simulating a branch move in the current fixture required two additional fresh ref requests and stored a new pin. This counts requests to the mock boundary. Live GitHub latency and savings in other traffic patterns remain unmeasured. [API fixture source](../apps/api/test/operational-limits.integration.test.ts)

## Disposable services

Run from a trusted ImpactLens checkout on Linux with the supported Node version, Docker Compose, Git, Bash and OpenSSL. For the restore test, put compatible PostgreSQL client tools and `redis-server` on `PATH`. Pick unused loopback ports. Use this stack exclusively for verification during the run and keep its shell variables separate from development configuration.

```bash
set -euo pipefail
verify_project="impactlens-verify-$(date +%s)-$$"
export POSTGRES_PORT=28432 REDIS_PORT=28379
export POSTGRES_USER=impactlens POSTGRES_DB=impactlens_test
export POSTGRES_PASSWORD="$(openssl rand -hex 24)"
verify_compose() { docker compose --env-file /dev/null -p "$verify_project" "$@"; }

verify_compose up -d --wait --wait-timeout 75
for db in impactlens_test impactlens_test_second impactlens_test_backup impactlens_bench; do
  if [ "$db" != "$POSTGRES_DB" ]; then
    verify_compose exec -T postgres createdb -U "$POSTGRES_USER" "$db"
  fi
  verify_compose exec -T postgres psql -U "$POSTGRES_USER" -d "$db" -v ON_ERROR_STOP=1 \
    -c "COMMENT ON DATABASE $db IS 'impactlens-disposable-verification'"
done
verify_compose exec -T redis redis-cli SET \
  impactlens-disposable-verification impactlens-disposable-verification

verify_pg="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@127.0.0.1:${POSTGRES_PORT}"
export IMPACTLENS_TEST_DATABASE_URL="$verify_pg/impactlens_test"
export IMPACTLENS_TEST_SECOND_DATABASE_URL="$verify_pg/impactlens_test_second"
export IMPACTLENS_TEST_BACKUP_DATABASE_URL="$verify_pg/impactlens_test_backup"
export IMPACTLENS_BENCH_DATABASE_URL="$verify_pg/impactlens_bench"
export IMPACTLENS_TEST_REDIS_URL="redis://127.0.0.1:${REDIS_PORT}/0"
export IMPACTLENS_BENCH_REDIS_URL="$IMPACTLENS_TEST_REDIS_URL"

npm ci --engine-strict --ignore-scripts
npm run db:generate
for db in impactlens_test impactlens_test_second impactlens_test_backup impactlens_bench; do
  DATABASE_URL="$verify_pg/$db" npm run db:migrate
done
npm run build
npm test -- --maxWorkers=1

# Run separately from the test suite and other local checks.
node apps/worker/benchmark/baseline.mjs --day39 > day39-v7-local.json

# Verify the service list before deleting only this project's disposable volumes.
verify_compose ps
verify_compose down -v
unset POSTGRES_PASSWORD verify_pg POSTGRES_USER POSTGRES_DB POSTGRES_PORT REDIS_PORT
unset IMPACTLENS_TEST_DATABASE_URL IMPACTLENS_TEST_SECOND_DATABASE_URL
unset IMPACTLENS_TEST_BACKUP_DATABASE_URL IMPACTLENS_TEST_REDIS_URL
unset IMPACTLENS_BENCH_DATABASE_URL IMPACTLENS_BENCH_REDIS_URL
```

The suite validates every supplied service URL before integration tests run. Missing fixture variables can skip service tests. Both database-backed benchmark entry points require marked loopback services with explicit ports and a benchmark database name, and start from an empty run and graph store. Guards reject the configured development targets. The database marker is a comment on an explicitly named fixture database. The Redis marker is a key on the dedicated test instance. Create markers only on the disposable stack. PostgreSQL databases for integration fixtures use the `impactlens_test` prefix, and the benchmark uses `impactlens_bench`. The backup fixture needs permission to create and drop a temporary database. Keep the benchmark database separate from the test databases and run one benchmark at a time.

The integration suite writes and deletes rows, can apply retention, and temporarily creates and drops a restore database. The benchmark removes its own executions, graph rows and cascading snapshots, and obliterates its generated BullMQ queue prefix. The Express diagnostic reads public Git objects and needs no PostgreSQL or Redis. Never flush shared Redis or apply verification cleanup to a development service. For archived reproductions, use the trusted historical commit, a new isolated stack and the migration set at that commit. Historical executables predate the current guards.

## Quality verification

On Node 22.23.5, the exact `npm test -- --maxWorkers=1` command passed **561 tests across 41 files** in **140.75 seconds**. The independent run with the JSON reporter passed the same 561 tests in 123.35 seconds and recorded **zero failures, skips and todos**. It counted 58 service-backed tests across seven files: analysis jobs (35), graph persistence (7), API operations (5), API ownership (5), queue installation and restore (3), retention (2) and the web report bridge (1). Eleven migrations applied to the isolated PostgreSQL databases.

`npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run build` and `git diff --check` passed. Preflight negative controls rejected an ordinary database name, a test database passed as a benchmark target, an unmarked benchmark database and an unmarked Redis instance. Compose configuration also validated with the isolated project settings. The full tests used native loopback PostgreSQL and Redis processes, as did the v7 measurements.

## Resume and interview evidence

**Project description.** ImpactLens is a local JS/TS static change-impact analyzer. It compares two pinned public GitHub revisions and presents supported dependency paths, route findings, ranked test suggestions and evidence-weighted risk in a Next.js dashboard.

- Built a TypeScript Compiler API pipeline that reads pinned Git objects, persists typed graphs in PostgreSQL, and traces bounded reverse-BFS paths to affected code and supported routes.
- Implemented checksummed revision reuse with full-index fallback, cutting compiler requests from 40 to 20 and median worker execution through commit from 1,126 to 708 ms across two 20-job local v7 series.
- Built owner-scoped execution history and reruns with fenced PostgreSQL publication and BullMQ recovery. Verified the project with 561 tests, including 58 service-backed integration tests.

Three defensible metrics from Day 39:

1. **50% fewer compiler requests**, 40 to 20, for 20 comparisons per mode on the 160-source-per-revision workload.
2. **37.1% lower median worker execution through commit**, 1,126.17 to 708.14 ms on the same v7 workload. Peak worker RSS increased from 341.84 to 350.94 MiB.
3. **561 passing tests across 41 files**, including **58 service-backed tests across seven files**, with zero failures, skips and todos.

Avoid claims of production-scale throughput, universal classification accuracy, complete dependency coverage, guaranteed regressions or test coverage, and constant memory or lower memory in every reuse mode. A compiler-stage duration is not a user-facing turnaround time. Attribute the archived cross-build speedup to persistence changes and reuse together. The public Express diagnostic was partial. The local API and signed-session fixtures do not establish live OAuth or hosted readiness.
