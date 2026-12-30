# ImpactLens

### Intelligent Code Change Impact Analyzer

> Trace how a change between two public GitHub commits ripples across symbols, routes, and regression tests—with deterministic, evidence-backed risk scoring.

**ImpactLens** compares two manually selected revisions (branch, tag, or commit SHA) of a public GitHub repository. Using the TypeScript Compiler API in an isolated worker thread, it extracts JavaScript and TypeScript symbols, builds a revision-scoped dependency graph in PostgreSQL, runs bounded reverse breadth-first traversal to surface direct and transitive impact paths, recommends relevant regression tests, and computes an explainable risk score with explicit uncertainty reporting.

> **Project status** — Days 1–39 and 41–46 are complete. Day 47 is **IN PROGRESS** with live GitHub OAuth acceptance deferred. Automated account isolation passed. Day 40’s original live two-account acceptance remains open. The supported deployment is Linux loopback. [Day 47 verification](docs/day47-verification.md) · [PROGRESS.md](PROGRESS.md) · [PLAN.md](PLAN.md)

---

## 1. Problem statement

During code review, a small edit to a shared helper, middleware, or type definition can affect callers, API endpoints, and tests far outside the modified lines. Reviewing only a line diff does not show:

- Which symbols and modules depend on the changed code directly or transitively.
- Whether a public Express or Next.js entry point is on the impact path or was removed.
- Which regression tests have a static relationship to affected code, and where that evidence is missing.
- Which relationships were statically confirmed versus dynamically uncertain.

ImpactLens makes those relationships visible and traceable to exact source locations at the pinned base and head commits.

---

## 2. Key features

- **Pinned public GitHub comparison:** Accepts canonical HTTPS `github.com/owner/repository` URLs, validates visibility and reachability, and pins branches, tags, or full SHAs to immutable commit SHAs.
- **Exact revision diffs:** Reads Git objects through a read-only bare workspace without checking out files or executing repository code; tracks additions, modifications, deletions, renames, and omitted files.
- **TypeScript Compiler API analysis (JS/TS):** Parses `.ts`, `.tsx`, `.js`, and `.jsx` (via `allowJs`) in a bounded worker thread; extracts functions, methods, classes, interfaces, imports, exports, calls, and type/value references with UTF-16 source spans.
- **Dependency graph & bounded reverse BFS:** Persists revision-scoped nodes and typed edges (`IMPORTS`, `CALLS`, `REFERENCES`, `EXTENDS`, `IMPLEMENTS`) in PostgreSQL, loads deterministic adjacency maps into worker memory, and traces cycle-safe shortest impact paths.
- **Route & entry-point tagging:** Identifies supported Express routes and middleware chains and Next.js App Router and Pages API endpoints within projects supported by repository metadata. The comparison accounts for supported implicit methods and equivalent route templates and links confirmed removals to the base commit.
- **Explainable risk scoring (`risk-score-v2`):** Combines Change Complexity (`0.30`), Dependency Impact (`0.25`), Test Evidence Gap (`0.20`), Contract Impact (`0.15`), and Historical Failure Signal (`0.10`). It renormalizes available factors, reports evidence coverage separately, and displays **Insufficient evidence** when the score reflects only line churn.
- **Regression test recommendations:** Discovers conventional JS/TS tests, ranks confirmed static links above filename-based suggestions, and cites pinned evidence. Runtime test-gap scoring uses confirmed links to eligible runtime declarations.
- **Interactive React Flow dashboard:** Responsive Next.js workspace with Midnight Bento and Misty Violet themes, revision-pair history, symbol/file graph views, runtime vs. type-only edge filtering, isolated shortest-path inspection, risk factor breakdown, and GitHub commit-pinned source links.
- **Revision snapshot reuse:** Reuses eligible complete indexes for either exact commit keyed by `(repositoryUrl, commitSha, analyzerVersion, configHash)` with checksummed integrity verification and automatic full-index fallback.

---

## 3. Architecture

```mermaid
flowchart TD
    Browser[Next.js dashboard] --> Bridge[Same-origin server bridge with Clerk session]
    Bridge --> API[Loopback Express API]
    API --> GitHub[Public GitHub metadata and commit pins]
    API --> DB[(PostgreSQL: owners, executions, graphs, snapshots)]
    API --> Queue[Redis and BullMQ delivery]
    Queue --> Worker[Analysis worker]
    Worker --> Git[Bounded bare Git object reader]
    Worker --> Index[TypeScript compiler threads or compatible revision indexes]
    Worker --> Report[Reverse BFS, route and test evidence, risk]
    Worker --> DB
    Worker --> Queue
```

### Technical design overview

- **Express API (`apps/api`)** validates GitHub inputs with Zod, resolves refs to immutable SHAs via `api.github.com`, and persists and serves executions. Loopback-only access, rate limits, and HTTP timeouts apply to submissions and reruns.
- **Redis & BullMQ (`apps/worker`)** deliver work with bounded retries and stall recovery. Reconciliation recreates missing deliveries and assigns a fresh delivery ID when Redis has completed a delivery whose PostgreSQL execution is still pending. PostgreSQL conditionally revokes that delivery and its old attempt token before issuing the replacement.
- **PostgreSQL & Prisma (`prisma/`)** store durable executions and reports in `analysis_jobs` and keep evidence in revision-scoped graph and snapshot tables. The attempt-token check, report and graph publication remain atomic. Redis acknowledgments can be replayed without changing committed results.
- **TypeScript Compiler API (`packages/code-analyzer`):** Runs inside an isolated worker thread against an in-memory file map (`allowJs: true`) with a 5-second per-revision deadline, V8 heap/stack caps, and 20,000-record / 8 MiB serialized dependency guards. Using one parser for both JS and TS avoids dual-AST symbol-identity mismatches.
- **Graph Engine & Reverse BFS (`packages/graph-engine`):** Loads confirmed incoming and outgoing adjacency maps into memory for bounded reverse breadth-first traversal (depth, node, edge, runtime, and memory budgets), separating runtime and type-only paths while preserving cycle safety.
- **Risk Scoring & Snapshot Reuse (`apps/worker`):** Confirmed breaking HTTP contract removals or impacts that reach the public entry-point threshold enforce a minimum `High` severity. A confirmed removal can apply this floor even when an unrelated change leaves the aggregate contract factor unavailable. New comparisons use `impact-analysis-v10`, `typescript-dependencies-v7`, `typescript-routes-v4` and `impact-report-v4`. Historical reports and execution IDs remain readable under the original ownership rules. Compatible snapshots require the same repository, commit, analyzer version and configuration hash plus a valid checksum. New comparisons fully index revisions when only earlier snapshots exist.

### Storage and execution

`users` owns `analysis_jobs` through nullable `owner_id`. Each execution stores its ordered pins, labels, version/configuration, generation, attempts, timestamps, state and JSON result or error. `organizations` and `organization_members` are legacy schema tables. Report ownership uses the signed-in user. `queue_installation` binds PostgreSQL to its Redis prefix and endpoint.

A `dependency_graph_revisions` row scopes its `source_symbols` (module and declaration nodes) and `dependency_edges`. Edges point from the consumer to its dependency. Unresolved observations retain provenance and may have no target. Reverse BFS follows resolved incoming edges and keeps runtime and type-only witnesses. `revision_snapshots` references a graph and stores checksummed route, test inventory and coverage metadata. Route findings and ranked tests are report evidence in `analysis_jobs.result`. The status endpoint returns execution metadata and the report endpoint serves the embedded graph.

The API persists an accepted execution before queue delivery. The worker claims it as processing, then publishes a fenced result and graph writes in one PostgreSQL transaction or records a failure after terminal error or retry exhaustion. BullMQ supplies delivery and retry/stall handling. Reconciliation repairs missing or stale deliveries from PostgreSQL. A `completed` execution can contain a partial report (`complete: false`). Its exact diff can still be complete. Limits, unsupported input and missing evidence can leave a graph, path or factor unavailable. The report retains available evidence and warns about omissions. A `failed` execution carries a terminal error.

---

### Repository selection and history

Enter a public GitHub repository URL and select **Check repository**, or choose from your 50 most recently analyzed repositories. The dashboard shows the repository owner, name and default branch. Choose a branch or tag for each revision and search the loaded results. **Load more** retrieves 25 results at a time, up to 100 branches and 100 tags per repository. For another supported revision, choose **Commit SHA** or **Enter a revision manually**. Discovery uses the public GitHub REST API with a short-lived cache for metadata and revision pages. [GitHub branches](https://docs.github.com/en/rest/branches/branches#list-branches) · [GitHub tags](https://docs.github.com/en/rest/repos/repos#list-repository-tags)

Filter **Comparison history** by repository and status. History and report detail show saved revision types and labels with abbreviated commit SHAs. The commit links open the full pinned SHA on GitHub.

### Comparison identity and reruns

The signed-in owner, canonical repository URL, ordered base/head SHAs, analyzer version and configuration hash identify a comparison. Ordinary submissions by one owner reuse the earliest surviving execution. Submitting the same comparison after deleting every execution creates a new generation and run ID. Each deliberate rerun adds a numbered execution under the same comparison with its own run ID, attempts, status and report. History, status and report detail return the ID of the nearest surviving earlier generation of that comparison, even when history filters or pagination hide it. New executions store the first accepted revision labels and kinds alongside the two exact pins. Repeated submissions that resolve to the same comparison return its saved labels. Reruns copy the source execution’s labels and use its stored pins.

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

### Static analysis coverage

| Input | Supported behavior |
| --- | --- |
| Project selection | Conventional `tsconfig.json` or `jsconfig.json` at the root and in nested directories. TypeScript config takes precedence within a directory. The root and its local references have priority, followed by package directories and then other nested configs. Each revision can select up to 32 projects and read up to 256 distinct repository config files. |
| Configuration files | TypeScript's JSON-with-comments parser handles local `extends`, `files`, `include` and `exclude`. The nearest selected config owns overlapping source roots. A local reference can point to a directory containing `tsconfig.json` or to an explicit JSON config. References select source inputs without a build. |
| Module resolution | TypeScript uses the importing file's nearest selected config for resolution, including supported `paths` and `baseUrl` aliases. Root settings govern the shared compiler Program. Nested options that need a separate compiler context can produce warnings. |
| Workspaces | Root npm workspace arrays or `workspaces.packages` support literal directories or a single trailing `/*`. An exact package name can resolve to a unique package with an in-tree source `main` or `index`. Conditional export maps, workspace subpaths without a configured alias, complex globs and generated entry points can remain unresolved. |
| CommonJS | Literal, unshadowed `require` can link to a repository module. TypeScript follows JavaScript requires and ImpactLens adds a bounded pass for literal requires in indexed TypeScript files. Export member inference, declaration-only targets, deeper TypeScript-only chains excluded by configuration, and dynamic calls can remain uncertain. |
| Unsupported input | Configuration warnings and dependency observations cover missing or cyclic references, unsupported workspace resolution, repository-boundary violations and indexing limits. The worker reads a pinned virtual tree of regular files and skips compiler plugins, installed packages, target scripts and tests. |

Apply migration `20261209050000_dependency_resolution_reasons` before starting the updated worker. It extends the unresolved-reason constraint and retains graph rows and endpoint constraints.

ImpactLens maps Git hunks to half-open declaration ranges, using bounded declaration text fingerprints and lexical families to match versions. Unique declarations and distinguishable sibling text can be matched across revisions. Equivalent sibling declarations with uncertain correspondence produce a mapping warning while module-level evidence stays available. For an affected file with two paths, the Graph tab can select either the shortest path or the all-runtime path with its own pinned endpoint and source link.

A resolved `new` expression links the caller to the class, its executable constructor and initialized instance fields. The reverse traversal can follow a changed helper through those members to the caller and its HTTP endpoint. A method call needs its own dependency. Static fields run at class evaluation, and deferred callback bodies require separate execution evidence.

For an import retarget, ImpactLens matches the use within an unchanged declaration across both pins. It compares resolved target keys and runtime or type-only usage. The report links the use to the edited import or barrel hunk and records both resolved targets. Named exports retain their existing graph paths. Namespace member access follows the selected member, so a sibling that still resolves to the same declaration stays outside the impact set.

Confirmed dependency records retain the 20,000-record and 8 MiB budgets. Uncertain observations are deduplicated at identical evidence sites and can retain up to 4,000 records or 2 MiB within the aggregate ceilings. The report shows when uncertainty was omitted. Quantified parser limits retain the resource, observed value and maximum. The existing worker timeout and heap isolation still apply.

### Test discovery

Discovery accepts JS/TS extensions including JSX, TSX, CommonJS and ESM variants. It recognizes the `.test`, `.spec`, `.integration.test`, `.integration.spec`, `.integration-test`, `.integration-spec`, `-integration-test` and `-integration-spec` suffixes and ordinary test files under `__tests__`. Directory-based matching excludes declarations and common helpers, fixtures, mocks, snapshots, setup files and barrel indexes.

A repository can add up to eight literal suffixes and eight literal directory names in its root `impactlens.tests.json`. Entries are bounded to 32 characters. For example, `{"suffixes":[".verify"],"directories":["checks"]}` adds those conventions. The analysis configuration hash includes the default patterns. The exact Git pins identify repository-specific settings. An invalid config or one skipped during collection produces an incomplete-discovery warning and uses the defaults.

Each revision’s pinned test inventory excludes test applications, registrations and mounts from public API analysis. The same inventory excludes test declarations and modules from recommendation targets and the runtime test-gap denominator. Test files remain in the dependency graph and can supply links to production code. A production router mounted by the application keeps its public routes when tests also import or exercise it.

The report distinguishes discovered and indexed test files, heuristic suggestions, confirmed static relationships and incomplete coverage. A confirmed static link means ImpactLens traced a supported code relationship from the test file. Runtime execution and coverage data are unavailable.

### Risk, routes and evidence

`risk-score-v2` divides the weighted sum of available factor scores by their available weight. The available weight divided by the configured total is evidence coverage, with levels at 50% and 80%. Coverage describes factor availability. Change complexity is Git churn, dependency impact uses resolved witnesses, the test gap uses eligible runtime declarations with confirmed static links, and the contract factor uses supported HTTP route evidence. The historical factor is unavailable in current analyses, so at most 90% of configured factor weight can be available. Churn-only scores yield **Insufficient evidence**. Low and Critical require complete core evidence. A confirmed supported endpoint removal or five confirmed affected public entry points can raise severity to at least High. The removal check can succeed independently of aggregate contract coverage. Database schema and general API signature compatibility are outside the active evidence producer.

Supported route evidence includes statically recognizable Express method/path registration and middleware, Next.js App Router route handlers with supported method exports, and Pages API files within recognized projects. When a reachable Express middleware prefix overlaps a removed registration, the report can cite the head `.use` call and mark the removal indeterminate. The middleware may respond or call `next()`. The explicit registration delta remains visible with `confirmed: false` and supplies no breaking-API floor. Dynamic paths, overlapping or wildcard coverage, and incomplete inputs can also leave removals indeterminate. The report cites source evidence at the relevant pin and infers potential impact from graph reachability. Test file names supply heuristic recommendations alongside stronger static links. Runtime behavior, actual coverage and regression outcomes remain unverified by these analyses.

New snapshots use the `revision-snapshot-v2` checksum and store reachable middleware prefixes with their registration locations. Each revision uses the exact commit plus the analyzer and effective application configuration identity. Pinned project files capture repository-specific settings. Eligible snapshot hits restore a verified graph and metadata. Every miss or incompatible, invalid or unavailable entry falls back to full indexing of that revision. The worker still verifies the Git trees, computes the diff and recalculates comparison-specific findings. Source, compiler state and traversal results are outside the reusable snapshot. Same-pin comparisons can share a single revision lookup.

The compiler uses a five-second per-revision deadline, 128 MiB old-generation heap, 16 MiB young generation and 4 MiB worker stack. Source collection allows 2,000 files per revision, 512 KiB per source file and 8 MiB aggregate input. Reverse traversal is bounded by depth 32, 5,000 visited nodes, 40,000 examined edges, one second and a 16 MiB traversal accounting budget per revision. These configured limits are distinct from whole-process RSS and total job duration.

## 4. Technology stack

| Layer | Technology | Purpose |
|---|---|---|
| Frontend | Next.js 16, React 19, TypeScript 6 | Dashboard, history, and same-origin API bridge |
| Styling & Graph | Tailwind CSS, shadcn/ui, React Flow | Responsive UI and interactive dependency graph |
| Backend API | Node.js (see prerequisites), Express, Zod | Local REST API, validation, rate limiting, SHA pinning |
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

## 6. Dashboard themes

**Midnight Bento** uses charcoal surfaces and a violet accent. **Misty Violet** uses soft violet-gray surfaces with the same layout and branding. The toolbar toggle saves your choice across reloads and tabs. ImpactLens uses your system preference until you select a theme.

The comparison workspace groups repository setup and analysis scope in a Bento grid. Saved runs include an overview with base/head evidence counts, an interactive graph with a node inspector, changes, endpoints, risk and recommended tests. The dashboard adapts its navigation, forms and tables to narrower screens.

Earlier public-repository captures and verification remain available. [Day 47 evidence](docs/day47-verification.md#public-repositories-and-dashboard)

---

## 7. Local setup & verification

### Prerequisites

- **Node.js:** `^22.23.5 || ^24.22.3 || >=26.13.1` (see `package.json` `engines`)
- **Linux x86-64** is the verified environment. For WSL, run the Linux toolchain inside a WSL 2 distribution with a working Docker Compose connection and Linux-local scratch. WSL itself and native Windows/macOS have no recorded compatibility run.
- **Docker Engine** and the Compose plugin with `up --wait`. The checked-in services use PostgreSQL 16 and Redis 7. Day 39 verification used PostgreSQL 18 and Redis 8 on Linux.
- **Git 2.x**, GNU coreutils `/usr/bin/timeout`, util-linux `/usr/bin/prlimit`, and Linux `/proc` for worker scratch process checks. The restore fixture also needs `pg_dump`, `pg_restore`, `createdb`, `dropdb` and `redis-server` on `PATH`. Match the PostgreSQL client major to the disposable backup server and use UTC. For example, PostgreSQL 18's restore client can emit a setting that PostgreSQL 16 rejects.

### 1. Install dependencies & configure environment

```bash
npm ci --engine-strict --ignore-scripts
npm run db:generate
test -e .env || cp .env.example .env
test -e apps/api/.env || cp apps/api/.env.example apps/api/.env
test -e apps/web/.env.local || cp apps/web/.env.example apps/web/.env.local
```

Edit `.env` and replace both occurrences of `replace-with-local-password` with the same local password (percent-encode any URL-reserved characters in `DATABASE_URL`). Keep `DATABASE_URL` aligned with `POSTGRES_DB`, `POSTGRES_USER`, and `POSTGRES_PORT` (15432 by default). Set `REDIS_URL` to the intended Redis logical database at the published `REDIS_PORT` (16379 by default). Set `ANALYSIS_QUEUE_NAMESPACE` for the installation. Existing installations should follow the queue upgrade steps below.

Select the ImpactLens application in the Clerk Dashboard and switch to its **Development** instance. Open **SSO connections** → **Add connection** → **For all users** → **GitHub**. Turn on **Enable for sign-up and sign-in**, leave **Use custom credentials** off, and save the enabled connection. Clerk supplies shared development OAuth credentials and the callback URL. [Clerk development instances](https://clerk.com/docs/guides/development/managing-environments) · [Clerk GitHub setup](https://clerk.com/docs/guides/configure/auth-strategies/social-connections/github)

In that instance's **API keys** page, copy its development publishable key into `CLERK_PUBLISHABLE_KEY` in `apps/api/.env` and `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` in `apps/web/.env.local`. Set `CLERK_SECRET_KEY` from the same instance in both ignored files. Open `http://127.0.0.1:3000` throughout the verify flow. The application also allows `http://localhost:3000` as a Clerk authorized party. Keep one hostname and port through sign-in, callback and API use. [Clerk environment variables](https://clerk.com/docs/guides/development/clerk-environment-variables)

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
npm run start -w @impactlens/web -- -p 3000
```

> If your API runs on a custom port (e.g., `PORT=3002`), set `IMPACTLENS_API_PORT=3002` for `@impactlens/web`.

For a host with port 3001 occupied, use `PORT=3301 npm run start -w @impactlens/api` and `IMPACTLENS_API_PORT=3301 npm run start -w @impactlens/web -- -p 3000` in their respective terminals. Keep the browser origin on port 3000.

For watch mode, run `npm run dev -w @impactlens/api`, `npm run dev -w @impactlens/worker` and `npm run dev -w @impactlens/web` in separate terminals after database setup.

### Verify GitHub sign-in

Use a fresh browser profile for single-account live acceptance. The second profile and GitHub account are for live isolation verification when available. Use fresh analysis runs created for verification. Day 47 uses the automated signed-session isolation evidence while the live two-account check is deferred.

1. Open `http://127.0.0.1:3000` in a fresh browser profile. Confirm the dashboard redirects to `/sign-in` and its history endpoint returns `401`.
2. Choose **Continue with GitHub**. Verify the browser reaches GitHub's genuine OAuth authorization flow and complete consent manually. On return to ImpactLens, check the signed-in profile in the avatar menu and run the complete comparison below. Reopen the result in History and retain its run ID for the second account check.
3. For optional live isolation verification, sign in through GitHub with a different account in a separate profile. Verify the first report is absent from History and its saved dashboard link is unavailable. While signed in as the second account, check the bridge endpoints below using the first account's run ID. Expected results are `404` for all four. Submit the same comparison and verify that the second account receives a different run ID.
4. Return to the first account. Rerun its saved comparison and confirm the successor has its own ID and the original SHAs. Delete only the disposable successor through the confirmation dialog. Verify the original report is still present.
5. Sign out from the account menu in each profile. Reload `/` and confirm redirection to `/sign-in`. Each history endpoint should return `401`. If a live session expires while the workspace is open, confirm protected history and report access require sign-in again. The signed-session fixture separately rejects expired tokens. The command below checks malformed bearer rejection at the direct API without using a real token.

| Second account request | Expected |
| --- | --- |
| `GET /api/v1/analyses/<first-run-id>` | 404 |
| `GET /api/v1/analyses/<first-run-id>/status` | 404 |
| `POST /api/v1/analyses/<first-run-id>/rerun` with JSON `{}` | 404 |
| `DELETE /api/v1/analyses/<first-run-id>` with `X-Confirm-Delete: true` and an empty body | 404 |

```bash
# Use the configured API port.
curl -sS -o /dev/null -w '%{http_code}\n' \
  -H 'Authorization: Bearer invalid.invalid.invalid' \
  http://127.0.0.1:3001/api/v1/analyses
```

Record outcomes, including the consent and callback result, the two-account status codes and sign-out behavior. Keep credentials, tokens, cookies and personal account identifiers out of the verification record.

### Liveness and readiness

Both the API and worker require valid `DATABASE_URL`, `REDIS_URL`, and `ANALYSIS_QUEUE_NAMESPACE` values in normal mode. Missing or invalid configuration exits with an error identifying the variable. The checked-in Compose service URLs use the published loopback ports.

| Process | Liveness | Readiness |
|---|---|---|
| API, default port 3001 | `GET /health` | `GET /ready` checks PostgreSQL and the Redis queue |
| Worker, default port 3003 | `GET /health` | `GET /ready` also checks that the consumer is running |

With valid configuration, both processes stay live during service outages. Readiness returns HTTP 503 with the unavailable component names and recovers when checks pass. The checks are bounded and omit service addresses and credentials. Set `WORKER_HEALTH_PORT` to change the worker's loopback listener. API readiness covers durable persistence and queue access. Worker readiness is checked on the worker itself. The API can still persist requests while Redis is down for later reconciliation.

The first queue operations share an initial Redis connection attempt with a two-second readiness deadline. Redis commands have a separate two-second timeout. During an outage the API retains accepted executions in PostgreSQL so the worker can restore their Redis deliveries when service returns.

For a one-off Redis diagnostic, run `npm run start -w @impactlens/worker -- --probe-redis`. It reports the probe result and exits without starting a consumer or a readiness listener.

### Operational limits and admission

Configure matching admission settings on every API instance attached to a database.

| API setting | Default | Behavior |
|---|---:|---|
| `ANALYSIS_USER_OUTSTANDING` | 3 | Maximum queued and processing runs per signed-in owner |
| `ANALYSIS_GLOBAL_OUTSTANDING` | 30 | Maximum queued and processing runs in the PostgreSQL installation |
| `ANALYSIS_USER_WRITES_PER_MINUTE` | 12 | Shared 60-second request budget per signed-in owner for submissions and reruns |
| `ANALYSIS_GLOBAL_CREATIONS_PER_MINUTE` | 60 | Shared rolling 60-second budget for new executions |

PostgreSQL serializes new execution admission across API replicas and counts queued and processing rows before inserting. Terminal transitions free outstanding capacity, including cases where Redis acknowledgment is still pending. An existing ordinary submission or rerun successor can be returned at capacity without reserving another slot or spending the new-execution budget. Each authenticated submission or rerun request still spends request budget. The owner limit gives other accounts headroom when the per-owner limit is below the global limit. Slots are granted to eligible arrivals and the worker consumes from its existing queue order. Capacity and request limits return HTTP `429` with `Retry-After` and a dashboard message. The local HTTP rate and concurrency guards also apply.

| Worker setting | Default | Behavior |
|---|---:|---|
| `WORKER_CONCURRENCY` | 1 | Concurrent executions per worker process, from 1 to 8 |
| `WORKER_GIT_SCRATCH_DIR` | `$TMPDIR/impactlens-worker-<uid>` | Worker-owned directory with mode `0700`. Uses `/tmp` when `TMPDIR` is unset |
| `WORKER_GIT_SCRATCH_MIB` | 96 | Aggregate size per workspace (1–256 MiB), checked during Git execution and after successful commands |
| `WORKER_GIT_CPU_SECONDS` | 10 | Per Git process CPU limit, configurable from 1 to 10 seconds |
| `WORKER_GIT_ADDRESS_MIB` | 384 | Per Git process address space limit, configurable from 64 to 384 MiB |

The worker can prepare and publish up to `WORKER_CONCURRENCY` executions concurrently. Cache misses share one compiler thread per process through a FIFO with room for seven waiting revision requests. Waiting keeps the delivery active without spending another attempt. The 5-second per-revision compiler deadline starts when the thread starts. Compatible snapshot hits bypass the compiler.

Git uses one shallow fetch, a 30-second workspace deadline, a per-file write limit of 64 MiB or the configured scratch limit if lower, and an additional 4,096-entry workspace ceiling. Compiler and graph limits still apply. The worker removes scratch on completion or failure. Startup and minute sweeps remove only worker-owned directories at least two minutes old whose owner process is gone, using Linux boot ID and process start time to handle PID reuse. Assign separate private roots to workers in separate PID namespaces. After stopping legacy workers and their Git children, an operator can inspect old `impactlens-diff-*` directories and remove individually verified leftovers.

Run the worker with a dedicated, unprivileged Linux account. Give it access to its scratch directory and the required service credentials. Use a service manager or container to set total memory, CPU and process limits, and place scratch on a size-limited volume or filesystem quota. The workspace scanner checks periodically, so short bursts can exceed its configured cutoff. A filesystem quota supplies the hard aggregate ceiling across processes and crash leftovers. Allow for all worker slots and Git child processes when sizing the quota.

### GitHub lookup behavior

Each API process shares up to 128 cache entries. Successful public repository metadata and discovery pages expire after 30 seconds. Immutable commit and annotated tag objects and ancestry relations between pinned commits expire after five minutes. Equivalent concurrent upstream requests share a fetch with independent client cancellation. Submission resolves mutable branches and tags through fresh GitHub ref lookups, and a manually entered SHA still requires reachability from fresh public tips. The dashboard submits the selected revisions directly and reruns use the saved pins.

The comparison has a five-second GitHub deadline. Individual upstream fetches are bounded, with at most one retry on a transient `502`, `503`, or `504`. GitHub rate-limit responses return `503` with `Retry-After` based on the upstream retry and reset headers, or a 60-second fallback. The API process observes that cooldown. Set `GITHUB_METADATA_TOKEN` in the ignored API environment file to use a server credential with public-only access for repository metadata. Ref verification and Git fetches are anonymous, and Clerk login supplies the ImpactLens identity. [GitHub REST API rate-limit guidance](https://docs.github.com/en/rest/using-the-rest-api/troubleshooting-the-rest-api#rate-limit-errors)

### Queue namespace, deployment pairing and upgrade

Set `ANALYSIS_QUEUE_NAMESPACE` in the shared root environment for the API and every worker. Use 1–48 lowercase letters, digits, underscores or hyphens with a letter or digit first. First startup binds the namespace and Redis endpoint (including logical DB) in PostgreSQL and allocates a database-specific UUID for the internal BullMQ prefix. API enqueue, worker consumption and reconciliation use that prefix. A namespace or endpoint mismatch prevents the process from using that queue. Use the same Redis endpoint spelling across processes. URL credentials can rotate without rebinding.

Pair each installation with one PostgreSQL database and one Redis logical database. Multiple installations can share Redis while retaining separate PostgreSQL databases and queue prefixes. Use separate Redis credentials or instances if the installations require Redis-level access isolation. Use Redis persistence and `maxmemory-policy noeviction` so Redis does not evict BullMQ keys.

For an existing installation, stop old API and worker processes, including reconciliers. When installations shared the default queue, coordinate the stop with its other consumers. Take a backup, apply `20261209040000_operational_limits`, set the namespace and identical Redis endpoint, and start the new versions together. The workers recreate missing deliveries for queued or processing rows in the new namespace and preserve stored attempt counts, run IDs, generations and terminal reports. Leave the old queue keys intact. Avoid running pre-upgrade consumers alongside the upgraded installation.

### Status and report retrieval

The dashboard polls owner-scoped `GET /api/v1/analyses/:id/status`. Its PostgreSQL query selects run metadata and omits the result column. After the selected run completes, the dashboard requests `GET /api/v1/analyses/:id` once for its report. A completed report and its embedded graph share a 32 MiB content limit enforced before transfer from PostgreSQL. A saved oversized report returns `413` for detail and remains readable through status and history. The UI keeps run metadata visible while the report loads and offers a retry after a report error. Inline historical reports and JSON-text wrapped reports retain their existing detail response shape.

### Administrative retention

Retention is disabled by default and runs only when invoked. Set the policy and run the command initially without `--apply` to preview one batch.

| Setting | Default | Eligibility |
|---|---:|---|
| `ANALYSIS_REPORT_RETENTION_DAYS` | 0 | Completed or failed owned runs past their finish-date cutoff |
| `ANALYSIS_ORPHAN_RETENTION_DAYS` | 0 | Unreferenced snapshots and graphs past their creation-date cutoff |
| `ANALYSIS_RETENTION_BATCH_SIZE` | 100 | Maximum entries selected per execution, snapshot and graph batch (1–500) |

```bash
npm run start -w @impactlens/worker -- --retention
npm run start -w @impactlens/worker -- --retention --apply
```

Retention removes report payloads and preserves execution ID and generation tombstones. Unowned historical runs are retained. Queued and processing runs, retained reports and legacy pins protect evidence for their repository, commit and configuration. A surviving snapshot also protects its graph. Snapshots and graphs that become eligible after a batch appear in the next preview or apply. Repeat bounded batches until all three reported counts are zero. Previously deleted records are already tombstones and remain safe to process again. PostgreSQL coordinates cleanup with run creation, rerun and evidence publication. Schedule the command in your existing job runner if you want periodic cleanup. Permanent execution reservations continue to accumulate.

### Backup and restoration

1. Quiesce submissions and stop workers and reconciliation before taking a matched pair of backups. Record the release, PostgreSQL migration status, namespace and Redis logical database. Keep backups private because they contain accounts, results and delivery metadata.
2. With a private directory and PostgreSQL service/password configuration, run `pg_dump --format=custom --file=impactlens.dump --dbname=service=impactlens`. With the matching Redis endpoint, use `redis-cli -h 127.0.0.1 -p 16379 --rdb impactlens.rdb` or copy a consistent persistence snapshot according to your Redis backup process. An RDB contains the Redis instance's logical databases. Coordinate backups for a shared Redis service with its operator.
3. Restore into an empty PostgreSQL database using a compatible `pg_restore --exit-on-error --no-owner --dbname=service=impactlens_restore impactlens.dump`. Apply any pending migrations. For a matched Redis backup, stop the empty target Redis instance, install the RDB at its configured data path, and start it from that snapshot. If using AOF in production, bootstrap from the restored RDB before enabling AOF persistence and verify that Redis loaded the expected queue keys. Keep the old services offline when resuming the original installation.
4. If the Redis endpoint changes, clear only the stored endpoint fingerprint in **the restored database** while all processes for that installation are stopped. Run `UPDATE queue_installation SET redis_endpoint_hash = NULL WHERE id = 1;` and restart with the new shared Redis endpoint. This retains the UUID and prefix. For an independent clone, remove the singleton binding from the cloned database offline and choose its own namespace. Start that clone with an empty namespace so it cannot consume the source installation's keys.
5. When Redis backup is unavailable or newer than the recovered PostgreSQL state, use an empty target Redis deployment and let reconciliation repopulate the queue. PostgreSQL holds the authoritative execution state. Reconciliation enqueues missing unsettled runs, rotates a stale completed delivery when PostgreSQL is still pending, and fences old attempt tokens. Confirm readiness, inspect owner history and check that known pending runs settle before reopening submissions.

The restore fixture used PostgreSQL 18.6 and Redis 8.0.5. The restored DB kept one completed report unchanged. Reconciliation recovered a missing delivery on its first attempt and replaced the stale completed marker for a processing row on attempt two. The previous attempt token could no longer publish.

### 4. Run quality checks & tests

```bash
npm run lint
npm run format:check
npm run typecheck
npm run build
git diff --check

# Use disposable services for integration tests. See the environment requirements below.
npm test -- --maxWorkers=1
```

For service-backed verification and benchmarks, create dedicated disposable PostgreSQL and Redis services and follow the guarded setup and cleanup commands. Set native PostgreSQL to UTC to match the Compose setup and the admission test fixtures. Integration tests insert, modify and delete fixture rows. The backup fixture also creates and drops a database. Benchmarks remove fixture runs, graphs, associated snapshots and their own BullMQ queues. [Isolated verification setup](docs/day39-verification.md#disposable-services)

### Shutdown and restart

Press Ctrl+C in the dashboard terminal, then the API terminal, then the worker terminal. Allow the worker up to 45 seconds to drain active work, including deliveries waiting for the compiler. If the process exits before the drain completes, BullMQ stall recovery and PostgreSQL reconciliation handle unfinished deliveries under the existing attempt limits. From the repository root run:

```bash
npm run infra:down
```

The Compose volumes retain development data. Restart with `npm run infra:up`, `npm run db:migrate` and the three start commands above using the same service URLs and queue namespace. Check both readiness endpoints. The worker reconciles missing or stale queue deliveries from durable state. Volume removal is reserved for a verified disposable project.

---

## 8. Reproducible placement demo workflow

1. Start PostgreSQL, Redis, the built API (`127.0.0.1:3001`), the built worker, and the built Next.js dashboard (`http://127.0.0.1:3000`).
2. Open `http://127.0.0.1:3000` in a browser and sign in.
3. Enter `https://github.com/jshttp/etag` and select **Check repository**.
4. Choose **Commit SHA** for both revisions. Enter `5df2cfdd46d310ccf51638d5b702375cbd99da44` as base and `359c06c4eb43ce384514e12cd47fea431a284d16` as head. Select **Run analysis**. The Day 47 v10 run completed in one attempt with one changed file, seven affected head files, and 70% factor-weight coverage.
5. Inspect the **Changes**, **Graph** and **Risk** views. Open **Recommended tests** to see how the report represents unavailable test evidence. Reload and reopen the run from **History** to verify persistence.
6. For a partial result, compare `https://github.com/jonschlinkert/is-number` from `7ed43573445149edf10f56967e8d943520ebb1db` to `8f544bf4c9f310c32c733706002730d44c6632a8`. The v10 run retained the two-file exact diff and both graphs, with a declaration ambiguity in `test.js`. [Day 47 workflow evidence](docs/day47-verification.md#public-repositories-and-dashboard)

---

## 9. Security design

- **Loopback-only local surface:** Express binds `127.0.0.1` and enforces `Host`, `Origin`, and `Sec-Fetch-Site` checks on both the API and the Next.js same-origin bridge; CORS is omitted and foreign origins receive `403`.
- **Authentication and ownership** use Clerk sessions. The bridge obtains the session token server-side, and Express verifies the bearer token against the configured issuer and allowed browser origins. PostgreSQL scopes submissions, history, reports, graph evidence, reruns and deletion to the authenticated owner. Operational health and readiness routes use the loopback boundary.
- **Response headers and CSP:** Express and the dashboard set no-store caching, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`. Express and the Next.js API bridge use `default-src 'none'; frame-ancestors 'none'`. Dashboard pages allow scripts from the same origin, the configured Clerk Frontend API and challenge providers, plus inline scripts for Next.js bootstrap and theme restoration. `script-src-attr 'none'` blocks inline event-handler attributes. Pages also allow inline styles. Development adds `'unsafe-eval'` to the script policy. The page policy blocks objects, base URLs and embedding the dashboard in a frame. It limits outgoing frames, network connections, images and workers to the sources listed in the policy. [Dashboard CSP](apps/web/src/proxy.ts) · [Express headers](apps/api/src/app.ts)
- **Shared HTTP budgets:** Each Express process applies two shared 60-second windows under `/api/v1/analyses`, before session verification. All POST and DELETE requests share 60 requests per window and 16 active requests. Other methods share 180 requests per window and eight active requests. Routes and accounts in the same bucket compete for that process’s capacity. Express returns `429` and `Retry-After` when a bucket is full. The Next.js bridge separately limits concurrent input reads, and PostgreSQL enforces per-owner submission and rerun budgets and installation-wide creation and outstanding limits. Express also applies 4 KiB uncompressed JSON limits, 10-second header and 15-second request timeouts, and a 4.5-second PostgreSQL statement timeout. [Express buckets](apps/api/src/comparison-validation.ts) · [Bridge limits](apps/web/src/lib/analysis-proxy.ts)
- **Strict public GitHub validation:** Accepts only credential-free HTTPS `github.com` URLs, rejects redirects, bounds response reads to 256 KiB, and verifies public visibility and ref reachability.
- **No untrusted code execution:** Repository source, `package.json`, `tsconfig.json`, and tests are read strictly as text. Git runs with argument arrays in an isolated temporary bare directory with hooks, redirects, interactive prompts, checkouts, and submodules disabled, bounded by a 30s deadline, 10 CPU seconds, 384 MiB address space, and 64 MiB per-file write caps.

---

## 10. Verified benchmark & quality metrics

On the Day 47 v10 fixture with 160 source files per revision, full indexing and retained-base reuse each produced 20 complete first-attempt reports with matching report hashes. Reuse halved compiler requests from 40 to 20. Median worker execution through PostgreSQL commit fell from **1,244.24 to 735.64 ms (40.9%)**, with p95 of 1,279.08 and 751.82 ms. Median durable submit through commit fell from **1,251.87 to 742.48 ms (40.7%)**, with p95 of 1,287.56 and 760.29 ms. Observed worker peak RSS was 374.84 and 356.92 MiB, respectively. The serial fixture used a local Git bundle. Browser latency and live GitHub transport are outside these measurements. The final suite passed **611 tests across 40 files**, including **66 service-backed tests**. [Current benchmark and verification](docs/day47-verification.md#current-benchmark) · [Historical v7 series](docs/day39-verification.md#current-v7-benchmark)

The Day 41 IL-01 baseline produced 18 `PARSER_BUSY` errors, 13 retries and five terminal failures across eight jobs. With compiler coordination, all eight published complete reports on their first attempt. A single job completed on its first attempt in both runs. The local fixture used two TypeScript files per revision and cold snapshots. [Day 41 measurements](PROGRESS.md#day-41-checkpoint--completed)

The Day 42 IL-02 fixture changed only the import of `value` in `service.ts`. The baseline reported zero affected symbols, endpoints and recommendations. The corrected comparison reached `read` and `GET`, identified `GET /api/current` and recommended `client.test.ts` through a confirmed static link. A real Git comparison replayed from two compatible snapshots with zero compiler requests. The full suite passed 580 tests across 41 files, including 61 service-backed tests. [Day 42 verification](PROGRESS.md#day-42-checkpoint--completed)

Day 43 reproduced IL-03 and IL-04. Both baseline comparisons raised the High breaking-API floor. GET `/user` returned HTTP 200 with either Express registration. The corrected report marked the middleware replacement indeterminate and counted zero public changes for the deleted test application. A production deletion still raised the floor. [Day 43 verification](PROGRESS.md#day-43-checkpoint--completed)

Day 44 traced constructor and instance field dependencies to `GET /api/current` at distance two. The custom suffix fixture’s test gap fell from 66.67 to 50, matching the default convention. A changed custom test generated no self-recommendation. The Git replay used two snapshots and zero compiler requests. All 601 tests passed across 41 files, including 63 service-backed tests. [Day 44 verification](PROGRESS.md#day-44-checkpoint--completed)

Day 45 verified that the first healthy Redis submission reached BullMQ and that a run accepted during an outage completed on the first attempt after reconciliation. With generations 2 and 3 deleted, history, status and report detail all returned generation 1 as generation 4’s predecessor. The full suite passed 604 tests across 41 files, including 66 service-backed tests. [Day 45 verification](PROGRESS.md#day-45-checkpoint--completed)

Day 46 corrected IL-08 and IL-09. The Runtime graph and its inspector showed two runtime hops in the fixture with a one-hop type-only shortcut. Completed runs stayed visible in filtered history after older or equally timed Processing responses. Chromium passed both flows in light and dark at desktop and mobile widths. [Day 46 verification](PROGRESS.md#day-46-checkpoint--completed)

On the original v4 480-source workload, median submit-to-commit latency was **2,735.79 ms** before persistence optimization, **2,309.44 ms** with optimized full indexing, and **1,513.85 ms** with optimized base reuse. This is a **44.7% combined decrease**, including a **34.4% within-implementation decrease** from enabling retained-base reuse. The matching p95 values were 2,875.30, 2,544.99 and 1,627.05 ms. The archived warm series had 32 complete jobs per mode. Memory varied by fixture and mode. Day 28 recorded **707 complete and 10 partial fixture reports across 717 measured jobs**, plus two separate partial Express diagnostics. [Archived v4 evidence and attribution](docs/day39-verification.md#historical-v4-attribution)

---

## 11. Known limitations & honest boundaries

- **Express analysis remains partial.** The pinned `expressjs/express` comparison from `1faf228935aa0a13111f92c28ee795be64ce3f0f` to `cd7d4397c398a3f3ecadeaf9ef6ac1377bd414c4` retains the exact 101-path diff. Day 38 produced both revision graphs with 4,954 confirmed records in the base and 4,351 in the head. Each revision retained 4,000 uncertain observations. Omitted observations and changed-path coverage warnings keep the report partial. The Day 37 baseline stopped the base revision at 20,001 dependency records.
- **Historical compiler timeouts:** In the Day 28 warm repeat (192 jobs), 10 jobs returned partial reports due to 11 revision-level `PARSER_TIMEOUT` events under the 5-second per-revision compiler deadline while the host experienced concurrent swap activity and load > 7. The Day 29 repeat completed all 64 jobs. The 290–842 ms range spans the measured compiler stages of the two replayed modes.
- **Supported languages & patterns:** Analyzes JavaScript and TypeScript, including JSX, TSX and their supported CommonJS/ESM file extensions. Route detection covers supported Express and Next.js App Router and Pages API conventions. Dynamic or overlapping routes and incomplete routing inputs can leave a removal indeterminate. Metadata can establish a Next.js project boundary, while custom routing and handler behavior require runtime evidence.
- **Construction:** The analyzer connects directly resolved classes to their own executable members. Dynamic constructor selection, indirect factories and inherited initialization can leave paths unconfirmed. Construction evidence describes potential execution.
- **Import retargeting:** Confirmation requires resolved uses on both pins, matching declaration fingerprints and an indexed import or re-export edit in a shared diff hunk. Missing or ambiguous bindings remain observations. Configuration-only resolution changes, dynamic member selection and edits split across unrelated hunks can leave impact unconfirmed.
- **Static analysis uncertainty:** The analyzer reports uncertainty when it observes unsupported or unresolved constructs. Reflection, runtime dependency injection and dynamic dispatch can also leave relationships outside the observed graph.
- **No test execution:** ImpactLens never runs repository tests or build scripts; test recommendations are static links and filename suggestions.
- **Recovery limits** include the existing analysis budgets. Persistent source or resource limits can produce another partial report. Delivery recovery keeps the three-attempt budget. An exhausted execution can be rerun from its terminal state. History and readiness remain local to the workspace.

---

## 12. Deployment readiness

The supported deployment is a Linux loopback Next.js dashboard, Express API and worker with local services. College presentation and resume use are **GO** with the recorded scope. A live interview demo and local use are **CONDITIONAL GO** pending single-account GitHub OAuth acceptance and available GitHub capacity. Live two-account isolation remains deferred. Public multi-user deployment is **NO-GO** pending production authentication and isolation evidence, hardened ingress, worker isolation and hard quotas, GitHub capacity controls, and account and storage lifecycle operations. [Current readiness](docs/day47-verification.md#readiness-and-remaining-limitations) · [Scope decisions](PLAN.md#1-scope-decision)

---

## 13. Resume-ready project bullet points

ImpactLens is a local JS/TS static change-impact analyzer that compares pinned public GitHub commits and presents dependency paths, route findings, ranked test suggestions and evidence-weighted risk in a Next.js dashboard.

- Built a TypeScript Compiler API analyzer that reads pinned Git objects and traces bounded reverse-BFS paths over typed PostgreSQL graphs. The v10 labelled fixture recovered **12 impacted symbols, 12 files and four endpoints** with zero extra or missing findings.
- Implemented checksummed revision snapshot reuse with full-index fallback, halving compiler requests and reducing median worker execution through commit by **40.9%** across two **20-job** v10 series with **160 source files per revision**.
- Built owner-scoped analysis history and reruns with fenced PostgreSQL publication and BullMQ recovery. Verified **611 tests, including 66 service-backed integration tests**, covering ownership, recovery and persistence.

Use the measured workload, sample counts and timing boundaries when discussing these figures. [Day 47 verification](docs/day47-verification.md)
