# Day 28 benchmark review

Of 717 measured fixture jobs, 707 produced complete reports. All ten partial fixture reports are preserved in the warm repeat. The two bounded Express replays are separate diagnostics and both report incomplete static analysis.

## Audit of the historical 480-source figures

| Metric                   | Day 26 full index | Day 27 base reuse | Reduction from raw samples |
| ------------------------ | ----------------- | ----------------- | -------------------------- |
| Median submit-to-commit  | 2735.79 ms        | 1513.85 ms        | 44.7%                      |
| Nearest-rank p95 latency | 2875.30 ms        | 1627.05 ms        | 43.4%                      |
| Worker high-water RSS    | 531.55 MiB        | 378.96 MiB        | 28.7%                      |

The raw files support the reported 43.4% p95 reduction. The median and RSS reductions round to 44.7% and 28.7%. Each warm series has 32 complete measurements. [Day 26 raw samples](evidence/day26/baseline.json) · [Day 27 raw samples](evidence/day27/reuse.json)

## Cold execution

| Sources | Series                      | Complete | Latency p50 / p95 (ms) | Publication p50 / p95 (ms) | Peak RSS (MiB) | Snapshot hits / lookups |
| ------- | --------------------------- | -------- | ---------------------- | -------------------------- | -------------- | ----------------------- |
| 16      | Day 26 full index           | 5/5      | 1284.99 / 1321.13      | 88.91 / 103.84             | 236.18         | Disabled                |
| 16      | Day 27 full index           | 5/5      | 1287.11 / 1474.42      | 50.39 / 65.04              | 236.35         | Disabled                |
| 16      | Day 27 empty snapshot store | 5/5      | 1275.94 / 1330.74      | 58.01 / 65.41              | 241.14         | 0 / 10                  |
| 160     | Day 26 full index           | 5/5      | 1911.74 / 1928.97      | 386.88 / 397.57            | 252.16         | Disabled                |
| 160     | Day 27 full index           | 5/5      | 1586.69 / 1595.27      | 116.58 / 122.64            | 259.60         | Disabled                |
| 160     | Day 27 empty snapshot store | 5/5      | 1642.20 / 1645.99      | 123.36 / 126.00            | 254.09         | 0 / 10                  |
| 480     | Day 26 full index           | 5/5      | 2893.41 / 2982.87      | 885.67 / 900.26            | 266.52         | Disabled                |
| 480     | Day 27 full index           | 5/5      | 2276.66 / 2426.31      | 297.82 / 361.74            | 268.06         | Disabled                |
| 480     | Day 27 empty snapshot store | 5/5      | 2308.30 / 2418.96      | 305.13 / 336.84            | 268.53         | 0 / 10                  |

Cold 480-source latency improved by 20.2% at the median with the optimized worker and empty snapshot store. It indexed both revisions. The publication median decreased from 885.67 ms to 305.13 ms. Cold worker RSS stayed within 2.01 MiB of the baseline for that size. [Day 26 cold and warm raw samples](evidence/day28/day26.json) · [Optimized cold raw samples](evidence/day28/day27-cold.json)

## Warm full indexing and base reuse

| Sources | Series                   | Complete | Latency p50 / p95 (ms) | Publication p50 / p95 (ms) | Peak RSS (MiB) | Snapshot hits / lookups |
| ------- | ------------------------ | -------- | ---------------------- | -------------------------- | -------------- | ----------------------- |
| 16      | Day 26 full index        | 32/32    | 1180.74 / 1284.91      | 48.67 / 89.87              | 284.01         | Disabled                |
| 16      | Day 27 full index, first | 32/32    | 1469.84 / 3692.53      | 37.19 / 104.76             | 230.64         | Disabled                |
| 16      | Day 27 base reuse, first | 32/32    | 726.47 / 921.29        | 21.15 / 35.01              | 283.91         | 32/64                   |
| 160     | Day 26 full index        | 32/32    | 1673.43 / 1739.21      | 258.06 / 289.71            | 384.46         | Disabled                |
| 160     | Day 27 full index, first | 32/32    | 1544.72 / 1625.17      | 102.01 / 140.75            | 312.96         | Disabled                |
| 160     | Day 27 base reuse, first | 32/32    | 920.90 / 1009.11       | 58.05 / 77.75              | 365.01         | 32/64                   |
| 480     | Day 26 full index        | 32/32    | 2774.49 / 2990.54      | 746.17 / 862.47            | 517.21         | Disabled                |
| 480     | Day 27 full index, first | 32/32    | 2253.17 / 3160.97      | 266.15 / 526.62            | 367.29         | Disabled                |
| 480     | Day 27 base reuse, first | 32/32    | 1558.32 / 1641.20      | 148.52 / 173.23            | 382.84         | 32/64                   |

The first warm replay completed all 192 Day 27 jobs. Across each reuse series, all 32 comparisons hit the base snapshot and all 32 missed the head snapshot. The corresponding full-index series issued 64 compiler requests. The retained-base series issued 32. This is 100% base reuse, 0% head reuse and a 50% hit rate across the two revision lookups. The 16-source full-index tail included delays across Git, compilation and publication, and the first replay overlapped local checkout preparation and a lint invocation. The first 480-source full-index series had a lower median but a higher p95 than Day 26. The first retained-base series lowered both latency metrics at all three sizes. [Day 26 replay](evidence/day28/day26.json) · [First optimized warm replay](evidence/day28/day27-warm.json)

### Warm repeat

| Sources | Series            | Complete | Latency p50 / p95 (ms) | Publication p50 / p95 (ms) | Peak RSS (MiB) | Snapshot hits / lookups |
| ------- | ----------------- | -------- | ---------------------- | -------------------------- | -------------- | ----------------------- |
| 16      | Day 27 full index | 32/32    | 1189.18 / 1309.68      | 26.64 / 38.72              | 278.31         | Disabled                |
| 16      | Day 27 base reuse | 29/32    | 716.82 / 5860.40       | 29.76 / 164.10             | 275.48         | 32/64                   |
| 160     | Day 27 full index | 25/32    | 10206.77 / 12461.14    | 639.17 / 814.60            | 291.14         | Disabled                |
| 160     | Day 27 base reuse | 32/32    | 787.92 / 867.59        | 52.32 / 66.16              | 381.29         | 32/64                   |
| 480     | Day 27 full index | 32/32    | 2021.36 / 2127.78      | 244.41 / 279.12            | 364.10         | Disabled                |
| 480     | Day 27 base reuse | 32/32    | 1359.43 / 1446.95      | 136.39 / 169.64            | 380.79         | 32/64                   |

The repeat preserved ten incomplete reports. The 16-source reuse series had three head compiler timeouts at samples 23–25. The 160-source full-index series had seven partial reports at samples 1, 3, 4, 5, 11, 13 and 16, including a run where both revisions timed out. These are 11 revision-level `PARSER_TIMEOUT` results under the existing five-second compiler deadline. The three 16-source base snapshots still hit. The host showed concurrent swap activity and a load average above seven during the affected portion. Git and publication intervals also widened in the slow jobs. This is evidence of shared-host sensitivity. The run order and varying host load prevent attribution to a single pipeline change.

The repeat table calculates percentiles over complete jobs. The 29- and 25-completion p95 estimates are descriptive and are omitted by the runner's own minimum-30 p95 rule. All partial timings are available in the raw file. The 16-source full-index p95 returned to 1.31 s, close to the 1.28 s baseline. The 480-source full-index p95 went from 3.16 s in the first replay to 2.13 s in the repeat. The larger base-reuse series had 32 complete jobs in both runs. [Repeat raw samples and partial reports](evidence/day28/day27-warm-repeat.json)

## 160-source RSS investigation

The original retained-base run peaked at 385.78 MiB, versus 319.70 MiB for the optimized full index and 345.40 MiB for the old full index. On the first Day 28 replay it was 365.01 MiB, versus 312.96 MiB for the optimized full index and 384.46 MiB for the old full index. The rise relative to optimized full indexing recurred. The rise relative to the old baseline depended on the process and run.

| 160-source diagnostic (48 complete jobs each) | Peak worker RSS (MiB) | Current RSS after cleanup, first / last eight medians (MiB) | Main-thread JS heap used after cleanup, first / last eight medians (MiB) |
| --------------------------------------------- | --------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------ |
| Base reuse with readback                      | 376.84                | 252.33 / 327.39                                             | 62.93 / 42.25                                                            |
| Full index with readback                      | 325.84                | 256.37 / 276.40                                             | 52.08 / 41.63                                                            |
| Base reuse without readback                   | 380.26                | 242.78 / 208.41                                             | 53.43 / 45.73                                                            |

With readback, the reuse process's after-cleanup RSS rose early and remained between 320 and 328 MiB for the last four eight-job blocks. Without readback, the corresponding block medians rose to 324.70 MiB by jobs 25–32 and then fell to 195.22 MiB and 208.41 MiB. The peak also occurred without readback, so readback alone cannot account for the higher value. Measured heap and external memory dropped in both reuse series, with the main-thread heap ending near the full-index range. This rules out a continuously rising measured JS heap in these samples. The higher resident peaks and the difference between heap and RSS remain measurable. This run did not attribute native allocations or establish a long-duration memory bound. [Per-job RSS, heap and external memory](evidence/day28/medium-memory.json)

## Concurrent requests

Across both sizes, 144 HTTP submissions mapped to 48 measured job executions, including eight deliberate two-hit replays. Every group of three requests returned HTTP 202, one run ID and the expected pins. Each execution published a complete result in one attempt. Each status GET returned 200 and the persisted report for that run. Both workers were active in every burst, with overlapping analysis intervals.

| Sources | Snapshot mode | Burst          | Submit-to-commit median / max (ms) | Publication median / max (ms) | Max worker RSS (MiB) | Hits / lookups |
| ------- | ------------- | -------------- | ---------------------------------- | ----------------------------- | -------------------- | -------------- |
| 160     | Full index    | Cold           | 3829.84 / 4692.69                  | 93.76 / 154.62                | 263.59               | Disabled       |
| 160     | Full index    | Warm 1         | 2370.88 / 3173.24                  | 63.78 / 65.07                 | 282.39               | Disabled       |
| 160     | Full index    | Warm 2         | 2526.85 / 3430.63                  | 66.87 / 83.05                 | 285.76               | Disabled       |
| 160     | Enabled       | Cold           | 3190.80 / 3805.95                  | 96.68 / 137.10                | 280.71               | 2 / 8          |
| 160     | Enabled       | Warm 1         | 1821.02 / 2377.84                  | 84.12 / 108.26                | 283.39               | 4 / 8          |
| 160     | Enabled       | Warm 2         | 1662.16 / 2197.36                  | 76.66 / 83.20                 | 286.68               | 4 / 8          |
| 160     | Enabled       | Two-hit replay | 503.33 / 663.63                    | 11.30 / 13.00                 | 286.68               | 8 / 8          |
| 480     | Full index    | Cold           | 4800.79 / 6093.14                  | 252.97 / 448.21               | 288.42               | Disabled       |
| 480     | Full index    | Warm           | 3884.67 / 5193.87                  | 216.85 / 232.39               | 313.62               | Disabled       |
| 480     | Enabled       | Cold           | 4766.67 / 5766.35                  | 342.92 / 483.00               | 295.39               | 2 / 8          |
| 480     | Enabled       | Warm           | 2623.10 / 3673.76                  | 187.57 / 211.25               | 309.14               | 4 / 8          |
| 480     | Enabled       | Two-hit replay | 1092.53 / 1461.59                  | 14.62 / 18.61                 | 309.14               | 8 / 8          |

Each table row summarizes four jobs and 12 HTTP submissions. At this sample size the nearest-rank p95 equals the maximum. Worker analysis intervals overlapped by at least 313 ms in every burst. RSS is the largest process high-water mark across the two workers.

Both cold bursts compiled the common base twice while it was missing. The remaining cold-burst jobs hit the published base. The 160-source workload retained 13 graphs and 13 snapshots for 12 head pins and one base. The 480-source workload retained nine of each for eight heads and one base. These counts and snapshot identities survived the two-hit replays. No duplicate snapshot or stale result appeared. Full-index, shared-base and two-hit jobs for the same pins had matching report and graph hashes and zero label errors. The two-hit jobs issued zero compiler requests.

Warm distinct-head latency fell in each matched burst. Publication time rose in the two 160-source warm bursts and the 480-source cold burst with snapshot writes enabled. The burst samples characterize this two-process local setup. [Raw requests, jobs, clocks and snapshot keys](evidence/day28/concurrent.json)

## Express dependency-record limit

The bounded HTTPS replay used base `1faf228935aa0a13111f92c28ee795be64ce3f0f` and head `cd7d4397c398a3f3ecadeaf9ef6ac1377bd414c4`. Each analyzer version, `impact-analysis-v1` and `impact-analysis-v4`, was replayed once. Both recorded the exact diff for all 101 changed paths and returned `complete: false`. The base attempted dependency record 20,001 and stopped with `PARSER_LIMIT` at the 20,000-record cap. The full uncapped base count and dependency breakdown are unknown. The 8 MiB serialized dependency limit is a separate guard.

The base selected 153 inputs, including 96 from `test/` and 43 from `examples/`. The head selected 143 and the compiler indexed 142, producing 18,551 dependency records. It emitted 4,114 resolved and 14,437 uncertain records, with 15,332 records from `test/`. The one available graph is the head graph with 2,186 nodes. The cap applies to dependency records, including uncertainty. It is independent of the number of files and the number of confirmed graph edges. The incomplete comparison is excluded from the fixture speed figures, and the resource limits remain at their production values. [Raw HTTPS replays](evidence/day28/express.json)

## Accuracy and comparison scope

The serial fixtures matched 51 labelled affected symbols, 51 affected files and 17 endpoints across the three inputs. All complete modes produced zero false positives and false negatives against these labels. Precision, recall and F1 were each 1.000 in all nine fixture/category combinations. Exact pins, normalized graph hashes and the persisted report SHA-256 matched the Day 26 and Day 27 evidence across both warm replays, cold runs and the memory experiment. Each head in the concurrency workload also matched its own labels and had identical full-index and reused report bytes.

These measurements cover small mixed JS/TS source files in repeated call chains, local Git bundles, loopback services and the documented cache states. The warm series excludes API pinning, network transport and browser rendering. The concurrency series includes the local HTTP path with mocked GitHub metadata. The Express replay exercises actual bounded HTTPS Git retrieval and demonstrates an incomplete public repository analysis. It supplies no representative public-repository speed or accuracy estimate.

## Resume-ready metrics

Each metric refers to the local 480-source fixture per revision with 32 complete warm jobs per series. Compare the fresh Day 26 full index with the two Day 27 retained-base series.

- Reduced median submit-to-commit time by 43.8–51.0%, from 2.77 s to 1.36–1.56 s.
- Reduced nearest-rank p95 submit-to-commit time by 45.1–51.6%, from 2.99 s to 1.45–1.64 s.
- Reduced median PostgreSQL publication time by 80.1–81.7%, from 746.17 ms to 136.39–148.52 ms.

Peak worker RSS on that fixture fell from 517.21 MiB to 380.79–382.84 MiB, a 26.0–26.4% reduction. The 160-source RSS findings illustrate why memory savings should be qualified by fixture and mode.

## Reproduce

Use a trusted ImpactLens checkout and two dedicated databases on the same local PostgreSQL instance. The archived Day 26 worker uses its three migrations. The optimized worker uses all four. Keep other verification commands outside the measured runs. The fixture path generates Git bundles outside timing and uses the bounded, bare Git object reader. The Express diagnostic uses the same reader over HTTPS. Both paths treat repository code as data.

```bash
git worktree add --detach /path/to/day26 27daf79926b5bef2d605b8cb7e621ca3a7e541f4

export POSTGRES_PASSWORD=day28-local POSTGRES_PORT=28432 REDIS_PORT=28379
export IMPACTLENS_BENCH_DATABASE_URL=postgresql://impactlens:day28-local@127.0.0.1:28432/impactlens
export IMPACTLENS_BENCH_REDIS_URL=redis://127.0.0.1:28379/0
export TMPDIR=/path/on/local/disk/impactlens-bench
mkdir -p "$TMPDIR" docs/evidence/day28
docker compose -p impactlens-day28 up -d --wait
docker compose -p impactlens-day28 exec -T postgres createdb -U impactlens day26

npm ci --ignore-scripts
npm run db:generate
DATABASE_URL="$IMPACTLENS_BENCH_DATABASE_URL" npm run db:migrate
npm run build

(
  cd /path/to/day26
  npm ci --ignore-scripts
  npm run db:generate
  export IMPACTLENS_BENCH_DATABASE_URL="${IMPACTLENS_BENCH_DATABASE_URL%/impactlens}/day26"
  DATABASE_URL="$IMPACTLENS_BENCH_DATABASE_URL" npm run db:migrate
  npm run build -w @impactlens/shared -w @impactlens/code-analyzer -w @impactlens/graph-engine -w @impactlens/worker --ignore-scripts
)

node apps/worker/benchmark/baseline.mjs --revision-reuse > docs/evidence/day28/day27-warm.json
(
  cd /path/to/day26
  IMPACTLENS_BENCH_DATABASE_URL="${IMPACTLENS_BENCH_DATABASE_URL%/impactlens}/day26" node apps/worker/benchmark/baseline.mjs
) > docs/evidence/day28/day26.json
node apps/worker/benchmark/baseline.mjs --cold-review > docs/evidence/day28/day27-cold.json
node apps/worker/benchmark/baseline.mjs --memory-review > docs/evidence/day28/medium-memory.json
node apps/worker/benchmark/express.mjs > docs/evidence/day28/express.json
node apps/worker/benchmark/concurrent.mjs > docs/evidence/day28/concurrent.json
node apps/worker/benchmark/baseline.mjs --revision-reuse > docs/evidence/day28/day27-warm-repeat.json

export IMPACTLENS_TEST_DATABASE_URL="$IMPACTLENS_BENCH_DATABASE_URL"
export IMPACTLENS_TEST_REDIS_URL="$IMPACTLENS_BENCH_REDIS_URL"
npm test -- --maxWorkers=1
npm run lint
npm run typecheck
npm run format:check
npm run build
git diff --check
docker compose -p impactlens-day28 down -v
```

The Day 28 run obtained the Day 26 tree through `git archive` and used a local Git ref for its benchmark metadata. The optimized application build uses `538e0235181273d069b449aa180532f06fb2ccd5`. Day 28 adds benchmark-only controls and evidence collection.

## Measurement design

- Run the original warm workload for all three fixture sizes with 32 recorded comparisons after two priming comparisons in each fresh worker process. The Day 26 full-index run writes fresh graph rows. Day 27 full index disables snapshot lookups and also starts each job with fresh graph rows. The optimized reuse run retains only the base graph and its snapshot between comparisons. It measures a fresh head index and a base restore. The priming jobs in the reuse series are retained separately.
- Collect five cold jobs in five independent processes per fixture and mode. Day 27 has both disabled snapshot lookups and enabled lookups against an empty cache. Cold latency starts at submission with services available. OS caches, PostgreSQL and Redis remain live across processes. The nearest-rank p95 for five jobs is the maximum and is useful only as the observed upper end of these five jobs.
- Use durable submission to transaction completion for end-to-end latency. Compute medians from the middle sample or the average of the two middle samples. Compute p95 by sorting and selecting rank `ceil(0.95 × n)`. Use `100 × (1 − optimized / baseline)` for percentage reductions. Peak RSS is the highest completion-time `maxRSS` for the series, converted from KiB to MiB. It includes compiler threads and can reflect previous post-publication reads. The graph reload runs after the analysis timer. The publication timer wraps the PostgreSQL completion transaction.
- For 160-source memory diagnostics use three fresh worker processes, 48 measured jobs and two priming jobs each. Run reuse with readback first to reverse the warm-series order, then full index with readback and reuse without post-publication readback. Capture current RSS, JS heap, external memory and ArrayBuffer usage at completion, after optional readback and after deleting the run and applicable graphs. Capture the cumulative high-water mark again after cleanup. No forced GC is used. The readback-free series still checks report parity and labels. Its write and snapshot behavior is identical to the reuse series with readback.
- For concurrency, use real loopback Express POST/GET requests, BullMQ and two separate Node worker processes with the production one-job concurrency per worker. The API resolves deterministic fixture branches through a scoped GitHub metadata mock. Each burst sends three requests for each of four heads sharing a base. Distinct heads change different groups, giving separate labels and report digests. The first burst starts with an empty cache. Following bursts use new heads with the shared base already present. Replaying the last burst deletes only the completed job and its queue delivery in the isolated benchmark. That replay exercises two-hit analysis against retained revisions. The normal API returns existing terminal runs without doing this replay. Per-job timestamps record overlap and measure burst start to database commit. The request and worker timing share one host clock.
- Compare report hashes for identical pins and graph content hashes for both revisions. Compare file, symbol and endpoint predictions to the fixture's independently specified call chains. All serialized findings contribute to the report digest, including pinned evidence, risk, uncertainty and recommendations. Compare the exact durable report to the status API response in the concurrency test. The raw files contain completion, failure and accuracy evidence. Incomplete results are separate from complete-run latency statistics.

See the fixture generator and original latency boundary definitions for details. [Day 26 methodology](baseline-benchmark.md)

## Environment and bounds

Ubuntu 26.04.1 LTS, Linux 7.0.0-44-generic, x86-64, Intel Core i5-12450H, 12 available logical CPUs, 7,461,351,424 bytes system RAM, and ext4 scratch on NVMe. Node.js 22.22.1, TypeScript 6.0.3, Git 2.53.0, Docker Engine 29.1.3, PostgreSQL 16.16 and Redis 7.4.12. The databases ran on one loopback PostgreSQL container. Redis used append-only persistence and the configured `noeviction` policy. The OS kept its normal caching and swap behavior on a shared host.

The fixture runs use `impact-analysis-v4`, configuration hash `44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a`, and one active job per worker process. The compiler still has five seconds per revision, 128 MiB V8 old-generation heap, 16 MiB young-generation heap and a 4 MiB stack. It still limits dependency output to 20,000 records and 8 MiB of serialized records per revision. The Git workspace has a 30-second deadline. The bounded graph and traversal settings retain their production defaults.
