# ImpactLens

### Intelligent Code Change Impact Analyzer

> Trace how a change between two public GitHub commits ripples across symbols, routes, and regression tests—with deterministic, evidence-backed risk scoring.

**ImpactLens** compares two manually selected revisions (branch, tag, or commit SHA) of a public GitHub repository. Using the TypeScript Compiler API in an isolated worker thread, it extracts JavaScript and TypeScript symbols, builds a revision-scoped dependency graph in PostgreSQL, runs bounded reverse breadth-first traversal to surface direct and transitive impact paths, recommends relevant regression tests, and computes an explainable risk score with explicit uncertainty reporting.

> **Project status** — The original local-first plan and corrective Days 31–36 are complete. Live GitHub OAuth verification is deferred to Day 40. [PROGRESS.md](PROGRESS.md) · [PLAN.md](PLAN.md)

---

## 1. Problem statement

During code review, a small edit to a shared helper, middleware, or type definition can affect callers, API endpoints, and tests far outside the modified lines. Reviewing only a line diff does not show:

- Which symbols and modules depend on the changed code directly or transitively.
- Whether a public Express or Next.js entry point is on the impact path or was removed.
- Which regression tests cover the affected code, and where test evidence is missing.
- Which relationships were statically confirmed versus dynamically uncertain.

ImpactLens makes those relationships visible and traceable to exact source locations at the pinned base and head commits.

---

## 2. Key features

- **Pinned public GitHub comparison:** Accepts canonical HTTPS `github.com/owner/repository` URLs, validates visibility and reachability, and pins branches, tags, or full SHAs to immutable commit SHAs.
- **Exact revision diffs:** Reads Git objects through a read-only bare workspace without checking out files or executing repository code; tracks additions, modifications, deletions, renames, and omitted files.
- **TypeScript Compiler API analysis (JS/TS):** Parses `.ts`, `.tsx`, `.js`, and `.jsx` (via `allowJs`) in a bounded worker thread; extracts functions, methods, classes, interfaces, imports, exports, calls, and type/value references with UTF-16 source spans.
- **Dependency graph & bounded reverse BFS:** Persists revision-scoped nodes and typed edges (`IMPORTS`, `CALLS`, `REFERENCES`, `EXTENDS`, `IMPLEMENTS`, `TESTS`, `ROUTE_HANDLES`) in PostgreSQL, loads deterministic adjacency maps into worker memory, and traces cycle-safe shortest impact paths.
- **Route & entry-point tagging:** Identifies supported Express routes and middleware chains and Next.js App Router and Pages API endpoints within projects supported by repository metadata. The comparison accounts for supported implicit methods and equivalent route templates and links confirmed removals to the base commit.
- **Explainable risk scoring (`risk-score-v2`):** Combines Change Complexity (`0.30`), Dependency Impact (`0.25`), Test Evidence Gap (`0.20`), Contract Impact (`0.15`), and Historical Failure Signal (`0.10`). It renormalizes available factors, reports evidence coverage separately, and displays **Insufficient evidence** when the score reflects only line churn.
- **Regression test recommendations:** Discovers `*.test.*` / `*.spec.*` files, ranks confirmed static test links above filename-based suggestions, and cites source evidence. Runtime test-gap scoring excludes erased declarations.
- **Interactive React Flow dashboard:** Next.js UI with light/dark themes, revision-pair history, symbol/file graph views, runtime vs. type-only edge filtering, isolated shortest-path inspection, risk factor breakdown, and GitHub commit-pinned source links.
- **Optional base-revision snapshot reuse:** Caches completed revision graphs keyed by `(repositoryUrl, commitSha, analyzerVersion, configHash)` with checksummed integrity verification and automatic full-index fallback.

---

## 3. Architecture

```mermaid
flowchart TD
    A[Public GitHub URL + Base & Head Revisions] --> B[Next.js Dashboard & Same-Origin Bridge]
    B --> C[Local Express API - Zod Validation & SHA Pinning]
    C --> D[Redis & BullMQ Queue]
    D --> E[BullMQ Analysis Worker]
    E --> F[Read-Only Bare Git Diff]
    F --> G[TypeScript Compiler API Worker Thread]
    G --> H[PostgreSQL Graph & Reverse BFS Impact]
    H --> I[Route Tagging, Test Ranking & Risk Scoring]
    I --> J[(PostgreSQL via Prisma)]
    J --> B
```

### Technical design overview

- **Express API (`apps/api`)** validates GitHub inputs with Zod, resolves refs to immutable SHAs via `api.github.com`, and persists and serves executions. Loopback-only access, rate limits, and HTTP timeouts apply to submissions and reruns.
- **Redis & BullMQ (`apps/worker`)** deliver work with bounded retries and stall recovery. Reconciliation recreates missing deliveries and assigns a fresh delivery ID when Redis has completed a delivery whose PostgreSQL execution is still pending. PostgreSQL conditionally revokes that delivery and its old attempt token before issuing the replacement.
- **PostgreSQL & Prisma (`prisma/`)** store durable executions and reports in `analysis_jobs` and keep evidence in revision-scoped graph and snapshot tables. The attempt-token check, report and graph publication remain atomic. Redis acknowledgments can be replayed without changing committed results.
- **TypeScript Compiler API (`packages/code-analyzer`):** Runs inside an isolated worker thread against an in-memory file map (`allowJs: true`) with a 5-second per-revision deadline, V8 heap/stack caps, and 20,000-record / 8 MiB serialized dependency guards. Using one parser for both JS and TS avoids dual-AST symbol-identity mismatches.
- **Graph Engine & Reverse BFS (`packages/graph-engine`):** Loads confirmed incoming and outgoing adjacency maps into memory for bounded reverse breadth-first traversal (depth, node, edge, runtime, and memory budgets), separating runtime and type-only paths while preserving cycle safety.
- **Risk Scoring & Snapshot Reuse (`apps/worker`):** Confirmed breaking HTTP contract removals or impacts that reach the public entry-point threshold enforce a minimum `High` severity. A confirmed removal can apply this floor even when an unrelated change leaves the aggregate contract factor unavailable. New comparisons use `impact-analysis-v6` and `impact-report-v3`. Saved v4/v5 analyses remain readable, and v6 fully indexes revisions whose only snapshots are from earlier analysis versions. Compatible snapshots require an exact repository, commit, analyzer version, and configuration match and must pass checksum validation.

---

### Repository selection and history

Enter a public GitHub repository URL and select **Check repository**, or choose from your 50 most recently analyzed repositories. The dashboard shows the repository owner, name and default branch. Choose a branch or tag for each revision and search the loaded results. **Load more** retrieves 25 results at a time, up to 100 branches and 100 tags per repository. For another supported revision, choose **Commit SHA** or **Enter a revision manually**. Discovery uses the public GitHub REST API with a short-lived cache for metadata and revision pages. [GitHub branches](https://docs.github.com/en/rest/branches/branches#list-branches) · [GitHub tags](https://docs.github.com/en/rest/repos/repos#list-repository-tags)

Filter **Comparison history** by repository and status. History and report detail show saved revision types and labels with abbreviated commit SHAs. The commit links open the full pinned SHA on GitHub.

### Comparison identity and reruns

The signed-in owner, canonical repository URL, ordered base/head SHAs, analyzer version and configuration hash identify a comparison. Ordinary submissions by one owner reuse the earliest surviving execution. Submitting the same comparison after deleting every execution creates a new generation and run ID. Each deliberate rerun adds a numbered execution under the same comparison with its own run ID, attempts, status and report. The owner can reopen saved executions through their links and History. New executions store the first accepted revision labels and kinds alongside the two exact pins. Repeated submissions that resolve to the same comparison return its saved labels. Reruns copy the source execution’s labels and use its stored pins.

Select **Run again** on a completed or failed run to open its successor and follow its progress. **Retry loading** refreshes the selected run's status. Requests to `POST /api/v1/analyses/:id/rerun` with the same terminal source ID return its first surviving successor or create a new generation. Target the successor once it is terminal to create the next generation. Reruns use the stored pins and existing analyzer/configuration identity. Compatible snapshots can be reused for either revision. Missing, partial or invalid snapshots fall back to indexing.

Migration `20261208010000_analysis_executions` assigns existing rows generation 1 and preserves their run IDs, reports and original Redis delivery IDs. The execution key adds the generation to the comparison fields. Apply it before starting the updated API and worker.

Migration `20261209030000_analysis_revision_labels` adds nullable labels and kinds. Earlier executions display their saved SHAs.

Migration `20261209010000_clerk_analysis_ownership` preserves existing reports as unowned rows. Signed-in history, detail and rerun requests can access only rows assigned to the requesting user.

### Account controls and analysis deletion

Use the avatar menu to manage your profile, security settings and sessions through Clerk, or to sign out. An expired or changed session hides the workspace and prompts you to sign in again or reload. History and report links are scoped to the verified account.

Open a completed or failed run and select **Delete analysis**, then **Confirm deletion**. The dashboard clears the report and refreshes History. The API requires a verified owner and `X-Confirm-Delete: true` on `DELETE /api/v1/analyses/:id`. It returns `204` on success, `409` for queued or processing executions, and `404` for unavailable runs, including runs owned by another account.

Migration `20261209020000_account_controls` adds deletion and revocation timestamps. Deletion clears the saved report and retains a terminal record to reserve its execution ID and generation. A rerun that commits first keeps its separate execution. A deletion that commits first makes the source unavailable for rerun. Worker publication requires a live attempt on a processing row. Shared revision snapshots and graphs remain available for other executions. Database backups and global retention are separate from this dashboard operation.

### Historical reports and account lifecycle

Legacy unowned reports remain in PostgreSQL, accessible through authorized database administration only. Creating an account never claims a historical report. Ownership is tied to the Clerk issuer and subject, independent of email and GitHub username.

Clerk manages account deletion. ImpactLens has no automatic deletion synchronization. A database operator records the revocation by verified issuer and subject in `users.revoked_at`, creating a revoked identity row if the account never used ImpactLens. Keep the identity row and its analysis ownership to prevent reprovisioning or reassignment. Future API requests from that identity receive `403`, even with a signed token. A new Clerk subject starts with empty history. Clerk deletion and sign-out stop session renewal, and an already issued bearer token can remain valid until it expires unless the local identity has been revoked. [Clerk session token lifecycle](https://clerk.com/docs/guides/how-clerk-works/overview)

## 4. Technology stack

| Layer | Technology | Purpose |
|---|---|---|
| Frontend | Next.js 16, React 19, TypeScript 6 | Dashboard, history, and same-origin API bridge |
| Styling & Graph | Tailwind CSS, shadcn/ui, React Flow | Responsive UI and interactive dependency graph |
| Backend API | Node.js 22.23.5+, Express, Zod | Local REST API, validation, rate limiting, SHA pinning |
| Queue & Worker | Redis 7, BullMQ | Asynchronous job delivery, retries, and crash recovery |
| Static Analysis | TypeScript Compiler API (`~6.0.3`) | JS/TS parsing, symbol extraction, reference resolution |
| Database & ORM | PostgreSQL 16, Prisma 7 | Relational graph storage, snapshots, and run history |
| Testing & Quality | Vitest 5, ESLint 10, Prettier 3 | Unit, integration, and security regression suites |
| Infrastructure | Docker Compose | Local PostgreSQL and Redis containers |

---

## 5. Project structure

```text
ImpactLens/
├── apps/
│   ├── api/                  # Local Express API, GitHub SHA pinning, admission & rate limits
│   ├── web/                  # Next.js dashboard, React Flow graph, and same-origin proxy
│   └── worker/               # BullMQ worker, Git diff, impact/risk/test engines, benchmarks
├── packages/
│   ├── code-analyzer/        # TypeScript Compiler API worker thread, symbols, routes, deps
│   ├── graph-engine/         # Adjacency graph model and bounded reverse-BFS traversal
│   └── shared/               # Shared Zod schemas, Prisma client/store, BullMQ & HTTP guards
├── prisma/                   # Schema and PostgreSQL migrations
├── docs/
│   ├── baseline-benchmark.md
│   ├── day28-benchmark-review.md
│   └── evidence/             # Day 25 dashboard screenshots & Day 26–28 raw benchmark JSON
├── docker-compose.yml        # Local PostgreSQL 16 + Redis 7 (loopback ports 15432 & 16379)
├── .env.example
├── PLAN.md                   # Original plan and corrective roadmap
├── PROGRESS.md               # Feature, milestone, and verification history
└── README.md
```

---

## 6. Dashboard screenshots

| Graph & shortest path (Desktop, Light) | Risk breakdown & severity floor (Desktop, Light) |
|---|---|
| ![Dependency graph and shortest impact path](docs/evidence/day25/desktop-graph-light.png) | ![Risk breakdown and severity floor](docs/evidence/day25/desktop-risk-light.png) |

| Graph view (Tablet, Dark) | Ranked test recommendations (Mobile, Dark) |
|---|---|
| ![Tablet dark dependency graph](docs/evidence/day25/tablet-graph-dark.png) | ![Mobile dark test recommendations](docs/evidence/day25/mobile-tests-dark.png) |

---

## 7. Local setup & verification

### Prerequisites

- **Node.js:** `^22.23.5 || ^24.22.3 || >=26.13.1` (see `package.json` `engines`)
- **Docker** with the Compose plugin
- **Git** (`2.x`)

### 1. Install dependencies & configure environment

```bash
npm ci --engine-strict --ignore-scripts
npm run db:generate
test -e .env || cp .env.example .env
test -e apps/api/.env || cp apps/api/.env.example apps/api/.env
test -e apps/web/.env.local || cp apps/web/.env.example apps/web/.env.local
```

Edit `.env` and replace both occurrences of `replace-with-local-password` with the same local password (percent-encode any URL-reserved characters in `DATABASE_URL`).

Create or select a Clerk development instance. In the Clerk Dashboard, open **SSO connections**, choose **Add connection** → **For all users** → **GitHub**, enable sign-up and sign-in, and enable the connection. Use Clerk's shared development credentials and redirect URIs. [Clerk GitHub setup](https://clerk.com/docs/guides/configure/auth-strategies/social-connections/github)

Copy the same development publishable key into `CLERK_PUBLISHABLE_KEY` in `apps/api/.env` and `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` in `apps/web/.env.local`. Set `CLERK_SECRET_KEY` from that instance in both ignored files. The app accepts Clerk sessions issued for `http://127.0.0.1:3000` or `http://localhost:3000`. Use the same origin throughout sign-in and verification.

### 2. Start PostgreSQL & Redis and apply migrations

```bash
npm run infra:up
npm run db:migrate
```

### 3. Build and start the applications

```bash
npm run build
```

Run the three services in separate terminals:

```bash
# Terminal 1 — Express API (default http://127.0.0.1:3001)
npm run start -w @impactlens/api

# Terminal 2 — BullMQ Analysis Worker
npm run start -w @impactlens/worker

# Terminal 3 — Next.js Dashboard (http://127.0.0.1:3000)
npm run start -w @impactlens/web -- -H 127.0.0.1 -p 3000
```

> If your API runs on a custom port (e.g., `PORT=3002`), set `IMPACTLENS_API_PORT=3002` for `@impactlens/web`.

### Verify GitHub sign-in

Live verification is scheduled for Day 40. Day 34 and Day 35 automated checks use signed test sessions.

1. Open `http://127.0.0.1:3000` in a fresh browser profile. Confirm the dashboard redirects to `/sign-in` and its history endpoint returns `401`.
2. Choose **Continue with GitHub** and finish the GitHub consent flow. Confirm you return to the dashboard and can create and reopen a report using the demo below.
3. Sign out from the account menu. Confirm the dashboard redirects to sign-in and the history endpoint again returns `401`.
4. In a second browser profile, sign in with a different GitHub account. Confirm the first user's report is absent from History and its detail, rerun and confirmed deletion endpoints return `404`. Submit the same comparison and verify that the second account receives a different run ID.

### Liveness and readiness

Both the API and worker require valid `DATABASE_URL` and `REDIS_URL` values in normal mode. Missing or invalid configuration exits with an error identifying the variable. The checked-in Compose service URLs use the published loopback ports.

| Process | Liveness | Readiness |
|---|---|---|
| API, default port 3001 | `GET /health` | `GET /ready` checks PostgreSQL and the Redis queue |
| Worker, default port 3003 | `GET /health` | `GET /ready` also checks that the consumer is running |

With valid configuration, both processes stay live during service outages. Readiness returns HTTP 503 with the unavailable component names and recovers when checks pass. The checks are bounded and omit service addresses and credentials. Set `WORKER_HEALTH_PORT` to change the worker's loopback listener. API readiness covers durable persistence and queue access. Worker readiness is checked on the worker itself. The API can still persist requests while Redis is down for later reconciliation.

For a one-off Redis diagnostic, run `npm run start -w @impactlens/worker -- --probe-redis`. It reports the probe result and exits without starting a consumer or a readiness listener.

### 4. Run quality checks & tests

```bash
npm run lint
npm run format:check
npm run typecheck
npm run build
git diff --check

# Unit & fixture tests (or include IMPACTLENS_TEST_DATABASE_URL & IMPACTLENS_TEST_REDIS_URL for real-service integration tests)
npm test -- --maxWorkers=1
```

Stop the containers when finished (volumes are preserved):

```bash
npm run infra:down
```

---

## 8. Reproducible placement demo workflow

1. Start PostgreSQL, Redis, the built API (`127.0.0.1:3001`), the built worker, and the built Next.js dashboard (`http://127.0.0.1:3000`).
2. Open `http://127.0.0.1:3000` in a browser and sign in.
3. Enter `https://github.com/jshttp/etag` and select **Check repository**.
4. Choose **Tag** for both revision types, select `v1.8.0` for base and `v1.8.1` for head, then select **Run analysis**.
5. Observe the pinned immutable commits (`16979f788efa8c793c8d07543b4d6aef3d2bfff8` -> `9b1e3e41df31cda4080833c187120b91a7ce8327`), queue progression (`queued` -> `processing` -> `completed` in 1 attempt), and persisted run summary.
6. Inspect the **Changes**, **Graph**, **Risk**, **Recommended tests**, and **Warnings** tabs, then reload the page and reopen the run from **History** to verify PostgreSQL persistence.

---

## 9. Security design

- **Loopback-only local surface:** Express binds `127.0.0.1` and enforces `Host`, `Origin`, and `Sec-Fetch-Site` checks on both the API and the Next.js same-origin bridge; CORS is omitted and foreign origins receive `403`.
- **Authentication and ownership** use Clerk sessions. The bridge obtains the session token server-side, and Express verifies the bearer token against the configured issuer and allowed browser origins. PostgreSQL scopes submissions, history, reports, graph evidence, reruns and deletion to the authenticated owner. Operational health and readiness routes use the loopback boundary.
- **Hardened headers & bounded budgets:** Responses set `Cache-Control: no-store`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and strict CSP. Express enforces 4 KiB uncompressed JSON limits, 10s header / 15s request timeouts, 4.5s PostgreSQL statement timeouts, and per-route rate limits (`429` + `Retry-After`).
- **Strict public GitHub validation:** Accepts only credential-free HTTPS `github.com` URLs, rejects redirects, bounds response reads to 256 KiB, and verifies public visibility and ref reachability.
- **No untrusted code execution:** Repository source, `package.json`, `tsconfig.json`, and tests are read strictly as text. Git runs with argument arrays in an isolated temporary bare directory with hooks, redirects, interactive prompts, checkouts, and submodules disabled, bounded by a 30s deadline, 10 CPU seconds, 384 MiB address space, and 64 MiB per-file write caps.

---

## 10. Verified benchmark & quality metrics

All performance figures below are from the audited [Day 28 benchmark review](docs/day28-benchmark-review.md) on local mixed JS/TS call-chain fixtures (16, 160, and 480 source files per revision) using `impact-analysis-v4`, loopback PostgreSQL 16.16 and Redis 7.4.12, and production worker resource limits (Intel Core i5-12450H, 12 logical CPUs, ~7.46 GB RAM, NVMe ext4).

### 480-source fixture comparison (32 complete warm jobs per series)

| Metric | Day 26 Full Index | Day 27 Base Reuse (2 runs) | Measured Reduction |
|---|---:|---:|---:|
| Median submit-to-commit latency | 2,774.49 ms | 1,359.43 – 1,558.32 ms | **43.8% – 51.0%** |
| Nearest-rank p95 latency | 2,990.54 ms | 1,446.95 – 1,641.20 ms | **45.1% – 51.6%** |
| Median PostgreSQL publication | 746.17 ms | 136.39 – 148.52 ms | **80.1% – 81.7%** |
| Peak worker RSS | 517.21 MiB | 380.79 – 382.84 MiB | **26.0% – 26.4%** |

- **Snapshot hit behavior:** Across all three fixture sizes in the warm reuse series, 32/32 comparisons hit the retained base snapshot and missed the head snapshot, halving compiler requests (32 vs. 64; 100% base reuse, 0% head reuse, 50% lookup hit rate).
- **160-source memory qualification:** On the 160-source fixture, base reuse peaked higher than the optimized full index (376.84–380.26 MiB vs. 325.84 MiB in the 48-job memory diagnostic), even though main-thread JS heap fell over time. Memory savings are therefore qualified by fixture size and mode.
- **Cold execution (5 jobs/series, 480 sources):** Median latency improved by 20.2% (2,893.41 ms baseline -> 2,308.30 ms optimized worker with empty snapshot store).
- **Concurrent bursts:** 144 loopback HTTP requests mapped to 48 one-attempt job executions across two worker processes with zero duplicate snapshots or label mismatches; two-hit replays required zero compiler requests.
- **Labelled fixture accuracy:** Matched 51 affected symbols, 51 affected files, and 17 endpoints across all complete serial runs with precision, recall, and F1 of `1.000` (synthetic mixed JS/TS call chains; not a general public-repository accuracy estimate).

---

## 11. Known limitations & honest boundaries

- **Express dependency-record limit (public repo diagnostic):** Replaying `expressjs/express` (`1faf228935aa0a13111f92c28ee795be64ce3f0f` -> `cd7d4397c398a3f3ecadeaf9ef6ac1377bd414c4`) preserved the exact 101-path diff, but the base revision hit the production 20,000-record per-revision dependency cap at record 20,001 (`PARSER_LIMIT`) and returned `complete: false`. The head revision indexed 142/143 files and emitted 18,551 records (4,114 resolved, 14,437 uncertain).
- **Historical compiler timeouts:** In the Day 28 warm repeat (192 jobs), 10 jobs returned partial reports due to 11 revision-level `PARSER_LIMIT`/`PARSER_TIMEOUT` events under the 5-second per-revision compiler deadline while the host experienced concurrent swap activity and load > 7. Replaying both series on Day 29 under normal load (1.82–1.94) completed all 64 jobs in 290–842 ms.
- **Supported languages & patterns:** Analyzes JavaScript, TypeScript, JSX, and TSX only. Route detection covers supported Express and Next.js App Router and Pages API conventions. Dynamic or overlapping routes and incomplete routing inputs can leave a removal indeterminate. Metadata can establish a Next.js project boundary, while custom routing and handler behavior require runtime evidence.
- **Static analysis uncertainty:** Dynamic `import()`, reflection, runtime DI containers, and unresolved calls are recorded explicitly as uncertain rather than guessed.
- **No test execution:** ImpactLens never runs repository tests or build scripts; test recommendations are static links and filename suggestions.
- **Recovery limits** include the existing analysis budgets. Persistent source or resource limits can produce another partial report. Delivery recovery keeps the three-attempt budget. An exhausted execution can be rerun from its terminal state. History and readiness remain local to the workspace.

---

## 12. Deployment readiness

ImpactLens is designed as a **local-first** application and is not deployed to a hosted environment. Moving to a shared deployment would require:

- **Runtime & services:** Node.js `>=22.23.5` (matching `engines`), PostgreSQL 16+ with Prisma migrations applied, Redis 7+ with `appendonly yes` and `maxmemory-policy noeviction`, and `git` available to the worker.
- **Security and isolation** would require adapting the loopback host and origin checks, configuring the production Clerk origin and custom GitHub credentials, and isolating worker processes with CPU, memory and disk quotas. [Clerk GitHub production setup](https://clerk.com/docs/guides/configure/auth-strategies/social-connections/github#configure-for-your-production-instance)
- **Operational tuning:** Configuring `PORT`, `IMPACTLENS_API_PORT`, `DATABASE_URL`, `REDIS_URL`, and GitHub API rate-limit handling (e.g., authenticated GitHub tokens if higher metadata throughput is needed).

---

## 13. Resume-ready project bullet points

- **Built ImpactLens**, a full-stack static code change impact analyzer (Next.js 16, Express, PostgreSQL/Prisma, Redis/BullMQ, TypeScript Compiler API) that pins public GitHub commits, builds revision-scoped dependency graphs, and traces cycle-safe reverse-BFS impact paths to Express/Next.js entry points and regression tests.
- **Reduced 480-source median analysis latency by 43.8–51.0%** (2.77 s to 1.36–1.56 s), nearest-rank p95 latency by **45.1–51.6%**, and PostgreSQL publication time by **80.1–81.7%** across 32-job benchmark series by implementing checksummed base-revision snapshot reuse with automatic full-index fallback.
- **Designed an explainable deterministic risk engine (`risk-score-v2`)** with dynamic missing-factor weight normalization, independent evidence-coverage reporting, and confirmed severity-floor guardrails, paired with an interactive React Flow graph UI.
- **Hardened local execution and API reliability** using idempotent BullMQ job deduplication, stall/outage recovery, loopback origin/fetch-metadata guards, rate limiting, and read-only bare Git with bounded compiler worker threads. Day 32 passed **483 automated Vitest tests**, including 37 service-backed integration tests.
