# ImpactLens — Progress Tracker

> Living implementation tracker. Update this file whenever a feature, sub-feature, milestone, or development session is completed.

## Current project status

- **Overall status:** IN PROGRESS
- **Current day:** Day 19 of 30
- **Current milestone:** M3 — dependency graph and local impact report in progress
- **Current feature:** Day 19 impact report generation, persistence and delivery are complete.
- **Next action:** Day 20 impact checkpoint is NOT STARTED.
- **Last updated:** 2026-12-01

Do not mark a feature complete just because Codex generated code. Mark it `DONE` only after the acceptance criteria and relevant checks pass.

## Status definitions

- `NOT STARTED` — no implementation work has begun.
- `IN PROGRESS` — implementation is underway.
- `BLOCKED` — work cannot continue until a blocker is resolved.
- `DONE` — implementation, tests, and acceptance criteria are complete.
- `DEFERRED` — optional work held for a later decision.
- `DESCOPED` — intentionally removed from the project requirements. Historical verification still applies to the earlier implementation.

---

## 1. Feature-by-feature tracker

Update the status and evidence column immediately after completing each feature. Add rows if the implementation introduces a necessary feature.

| ID | Feature | Status | Completion evidence / notes |
|---|---|---|---|
| F01 | npm workspaces and monorepo structure | DONE | Root `npm install` and `npm ci` each added four packages. `npm ls --all` showed four local workspace links, and `npm pkg get name --workspaces` returned all four names. |
| F02 | Strict TypeScript configuration and shared types | DONE | `npm run typecheck` exited 0. `--traceResolution` matched the `types` export and resolved the API import to `packages/shared/src/index.ts`. `npm ls --depth=0` showed the API dependency linked to the local shared workspace. Day 3 typechecked all four workspaces and verified the API health response uses the same shared export. |
| F03 | Next.js web application scaffold | DONE | Next.js production build prerendered `/`. In separate workspace `dev` and `start` runs, `GET /` returned HTTP 200 with the ImpactLens page and the Tailwind stylesheet served the shadcn/ui card utility. Both temporary listeners were stopped. |
| F04 | Express API scaffold and health endpoint | DONE | Workspace `dev` and `start` each returned HTTP 200 with `{"status":"ok"}` at `GET /health` and a JSON 404 for an unknown route. An injected handler failure returned a generic JSON 500 and logged `request_failed`. Attempting to bind the same port twice logged `listen_failed` and exited 1. |
| F05 | Background worker scaffold | DONE | Workspace `dev` and `start` each logged a JSON `started` event. The compiled entry point exited 0. The temporary development watcher was stopped. |
| F06 | PostgreSQL, Prisma and migrations | DONE | Prisma validated the schema and generated the client without `DATABASE_URL`. The migration applied on an empty volume, a repeat run found no pending migrations, and schema diff reported no difference. API development and compiled startup each logged `database_connected` after `SELECT 1`. |
| F07 | Redis and BullMQ setup | DONE | Redis returned `PONG`. The worker logged `redis_connected` and `started` in development and compiled runs. The compiled probe closed its connections and exited 0. Day 10 verified the long-running worker and queue recovery against real Redis. |
| F08 | ESLint, Prettier, Vitest and root scripts | DONE | Day 5 passed lint, format check, typecheck for all four workspaces and production builds for web, API and worker. Vitest 5.1.2 passed all 32 tests across six files. |
| F09 | Docker Compose and `.env.example` | DONE | Docker Server 29.1.3 was reachable. Compose validation, startup and shutdown passed. Both containers reached `healthy`, and data survived a down/up cycle. Git excludes actual environment files and includes both templates. |
| F10 | GitHub Actions CI | DESCOPED | The workflow was removed in the scope revision. Previously, `actionlint` 1.7.12 passed, both pinned action manifests resolved, and every workflow shell step passed locally in a clean copy. The user confirmed GitHub-hosted CI passed for commit `03c0095`. |
| F11 | GitHub App installation and repository connection | DESCOPED | Removed from the product scope before implementation. |
| F12 | GitHub webhook signature verification | DESCOPED | Removed from the product scope before implementation. |
| F13 | Webhook delivery deduplication | DESCOPED | Retry-safe handling remains planned for manual analysis submissions under F16. |
| F14 | Pull-request metadata and base/head SHA retrieval | DESCOPED | Revision resolution for manual comparisons is tracked under F49. |
| F15 | Changed-file and diff retrieval | DONE | The worker returned expected changes and old and new ranges for divergent fixtures. The compiled resolver and worker passed live checks on two public repositories. All 52 Day 9 tests passed. |
| F16 | Idempotent analysis job creation and retries | DONE | PostgreSQL and BullMQ reused one run across 24 concurrent requests. The 12 real-service integration tests verified lifecycle, retries, stalls, outages, shutdown, durable results, and recovery from partial writes. The compiled public comparison completed after Redis restarted. |
| F17 | TypeScript Compiler API integration | DONE | The analyzer builds a read-only Program from fixture trees, enumerates repository sources, and returns bounded configuration and syntax diagnostics. |
| F18 | JavaScript parsing through `allowJs` | DONE | Mixed fixtures passed with JavaScript, JSX, TypeScript, and TSX in one Program, including a config that sets `allowJs: false`. |
| F19 | Function, method, class and interface extraction | DONE | Day 12 fixtures verified declaration kinds, destructuring, JSX/TSX declarations, and local named and default export metadata. |
| F20 | Import/export extraction and supported reference resolution | DONE | Day 13 verified checker-backed imports, re-exports, calls and references, including path aliases, cycles and explicit uncertainty. |
| F21 | Revision-aware symbol identity and source locations | DONE | Tests verified stable declaration keys, revision-specific IDs, distinct nested and overloaded declarations, and exact UTF-16 spans and line ranges. |
| F22 | Typed dependency-edge model and provenance | DONE | Dependency records include revision-scoped endpoints, exact source spans, evidence kind and runtime or type-only usage. |
| F23 | In-memory adjacency graph | DONE | The worker loads deterministic incoming and outgoing maps for confirmed relationships. Fixtures covered cycles, self-edges, isolated nodes, type-only usage and empty graphs. |
| F24 | Bounded reverse-BFS impact analysis | DONE | Multi-source traversal supports edge-kind filters and reports depth, node, edge, runtime and memory truncation. Tests cover cycles, self-references, duplicate paths, disconnected nodes and deterministic replay. |
| F25 | Direct/transitive impact paths and uncertainty reporting | DONE | Exact diff ranges select revision-scoped roots. Labelled fixtures verify shortest symbol and file paths, separate runtime evidence, preserved uncertainty and base evidence for deleted code. Production graph reload reproduced the results. |
| F26 | Express route and entry-point detection | DONE | Static application and router bindings resolve ordered middleware, nested mount prefixes and route handlers. Positive and negative fixtures verify route and source evidence. |
| F27 | Next.js route and entry-point detection | DONE | App Router method exports and Pages API default handlers are linked to the graph under supported file conventions. Fixtures verify route templates, duplicates and unresolved exports. |
| F28 | GitHub Check Run publishing | DESCOPED | The planned report is displayed locally. |
| F29 | Idempotent pull-request summary comment | DESCOPED | The planned report is displayed locally. |
| F30 | Change complexity risk factor | NOT STARTED | |
| F31 | Dependency impact risk factor | NOT STARTED | |
| F32 | Test evidence gap and contract impact factors | NOT STARTED | |
| F33 | Missing-factor weight normalization and evidence coverage | NOT STARTED | |
| F34 | Confirmed severity-floor rules | NOT STARTED | |
| F35 | Test-file discovery and test recommendations | NOT STARTED | |
| F36 | Public repository submission and comparison dashboard | NOT STARTED | |
| F37 | Interactive dependency graph with React Flow | NOT STARTED | |
| F38 | Risk breakdown and test recommendation UI | NOT STARTED | |
| F39 | Base-revision snapshot creation and lookup | DEFERRED | Optional after full-index benchmarks. |
| F40 | Incremental graph update and invalidation | DEFERRED | Optional after full-index benchmarks. |
| F41 | Safe full-index fallback for snapshot reuse | DEFERRED | Required if snapshot reuse is enabled. |
| F42 | Graph storage and analysis benchmarks | NOT STARTED | |
| F43 | Security, integration and end-to-end test coverage | NOT STARTED | |
| F44 | Optional evidence-grounded AI explanations | DEFERRED | Outside the 30-day critical path. |
| F45 | Final demo, documentation and measured resume evidence | NOT STARTED | |
| F46 | Server-side GitHub App configuration | DESCOPED | Removed in the scope revision. Earlier API environment tests passed for standalone startup, PEM normalization, invalid and incomplete values, and field-only errors. The old templates used safe placeholders, and Git ignored local credentials. |
| F47 | GitHub App JWT and installation-token utilities | DESCOPED | Removed in the scope revision. Previously, mocked tests passed for RS256 signing, read-only token exchange, invalid installation IDs, upstream error redaction, and invalid or expired responses. |
| F48 | Manual public repository URL and revision selection | DONE | Passed 58 input fixtures and 27 HTTP fixtures. The compiled loopback API returned 200 for public `octocat/Hello-World`, 404 for a missing repository, and 400 for an encoded dot segment. |
| F49 | Public Git retrieval and immutable revision resolution | DONE | The resolver pinned live branches, both tag types, and historical commits. It rejected a fork-only SHA and missing selections. Added 44 mocked HTTP tests. |
| F50 | Local scope revision | DONE | Removed GitHub automation and App code. Clean install, local quality checks, 32 tests, production builds, and infrastructure smoke checks passed. |
| F51 | Labelled JS/TS parser fixtures and cold-start baseline | DONE | The mixed fixture matched 22 labelled symbols and 30 cross-file relationships. Parser startup and peak RSS were measured at 13, 100 and 500 source files. |
| F52 | Revision-scoped PostgreSQL graph persistence | DONE | Six PostgreSQL tests verified exact round trips, concurrent saves, isolation, unique and foreign-key constraints, rollback and integrity checks. |
| F53 | Versioned impact reports by pinned run ID | DONE | Labelled reports matched exact Git changes, runtime and type-only paths, removed endpoints and uncertainty. PostgreSQL and BullMQ tests verified atomic publication, retries, stale-attempt rejection and version isolation. |

---

## 2. Milestone tracker

| Milestone | Scope | Status | Acceptance evidence |
|---|---|---|---|
| M0 | Local project foundation | DONE | The clean install and all local quality, build and runtime checks passed. PostgreSQL and Redis were healthy, Prisma migrated a fresh database without drift, the built web and API returned HTTP 200, and the built worker connected to Redis. The user confirmed GitHub-hosted CI passed for commit `03c0095`. |
| Original M1 | GitHub App and PR event pipeline | DESCOPED | The local App foundation was verified with mocks before it was removed. |
| M1 | Manual public repository comparison | DONE | The compiled API accepted two concurrent submissions for the same public repository and pinned pair during a Redis outage. Both returned one run ID. After Redis restarted, the worker persisted the expected one-file diff in one attempt. |
| M2 | JS/TS parser and symbol index | DONE | Days 11–15 verified Program creation, diagnostics, symbol identities, supported static relationships and explicit uncertainty. The checkpoint repeated the compiled labelled fixture and cold-start baseline, fixed resolution defects, and passed all local checks. |
| M3 | Dependency graph and local impact report | IN PROGRESS | Days 16–18 verify persisted graphs, bounded impact paths, and endpoint tagging. Day 19 serves versioned reports by pinned run ID. Day 20 is the milestone checkpoint. |
| M4 | Risk engine and test recommendations | NOT STARTED | Scoring edge cases pass and recommendations show evidence |
| M5 | Local dashboard and optional indexing optimization | NOT STARTED | Dashboard displays both exact SHAs and the evidence. Snapshot reuse requires benchmark and parity evidence. |
| M6 | Benchmarks, final validation and demo | NOT STARTED | Benchmarks and the local demo are reproducible. |

---

## 3. Daily log

Update the relevant row at the end of each development day. The detailed objectives and acceptance criteria for each day are in `PLAN.md`.

| Day | Focus | Status | What was actually completed / evidence |
|---:|---|---|---|
| 1 | Inspect environment and create monorepo skeleton | DONE | Verified the toolchain and Git root, `main`, and `origin`. Created four private npm workspaces with zero external dependencies. Root install and clean install passed. |
| 2 | TypeScript, linting, formatting and shared package | DONE | `npm install` and fresh-copy `npm ci` passed with engine checks enabled. Typecheck, lint, format check, shared type resolution, and `git diff --check` passed. Test and build placeholders exited 1 with their pending messages. |
| 3 | Web, API and worker application scaffolds | DONE | Fresh-copy `npm ci` preserved the lockfile. Lint, typecheck, format check, build, and `git diff --check` passed. Web and API returned HTTP 200, worker logged startup, and temporary processes were stopped. |
| 4 | PostgreSQL, Redis, Prisma and Docker Compose | DONE | Both services were healthy, data survived container recreation, Prisma migrated an empty database without drift, the API reached PostgreSQL, and the worker reached Redis. Dependency, quality, build and Git checks passed. |
| 5 | Automated tests and foundation checkpoint | DONE | Clean `npm ci` preserved the lockfile. All workflow commands passed locally, including 32 tests. Compose and all three built-app smoke checks passed. The user confirmed GitHub-hosted CI passed for commit `03c0095`. |
| 6 | Scope revision | DONE | Removed GitHub App code and hosted automation, revised the architecture and schedule, and passed the local verification checks below. The original Day 6 work is descoped. |
| 7 | Public repository and revision input | DONE | Validated the comparison contract and verified public GitHub metadata access through the compiled local API. Vitest passed all 117 tests. |
| 8 | Public Git retrieval and revision pinning | DONE | Pinned both revisions through the compiled loopback API. All 161 tests and the root quality and production build commands passed after isolating a stale Turbopack cache. |
| 9 | Exact revision diff | DONE | Compared exact shallow commit trees, verified expected changes and ranges, recorded omissions, and rejected incomplete results. Passed 213 tests, all local quality and build checks, and two live comparisons. |
| 10 | Local analysis jobs | DONE | Added submission and status APIs, durable lifecycle and results, deterministic queue IDs, bounded retries and crash recovery. Passed 254 tests, quality and build checks, and one live queued public comparison after a Redis restart. |
| 11 | TypeScript Compiler API | DONE | Built Programs for mixed JS/TS fixture trees and verified supported inputs, safe config and module resolution, and sanitized diagnostics. Passed 278 tests across 14 files and all required checks. |
| 12 | Symbol extraction | DONE | Captured declaration kinds, stable keys, revision identity, and source ranges. Passed 13 new symbol tests, 291 total tests, all local quality and build checks, and a compiled analyzer smoke check. |
| 13 | Dependency resolution | DONE | Verified supported imports, exports, calls and references with explicit uncertainty. Passed 12 new tests, 303 total tests, all local checks and a compiled analyzer smoke check. |
| 14 | Parser fixtures and baseline | DONE | Verified manually labelled symbols and relationships, uncertainty and determinism. Recorded cold-start time and memory. Both full test modes passed all 305 tests. |
| 15 | Parser checkpoint | DONE | Reviewed the Days 11–15 static analysis milestone, corrected unsupported binding and call classification, and documented verified constructs and limitations. Passed 308 tests, all local checks, and the compiled analyzer smoke and baseline. |
| 16 | Dependency graph persistence | DONE | Built deterministic revision-scoped nodes and relationships, stored evidence atomically in PostgreSQL, and restored worker adjacency maps. Passed 324 tests across 20 files and the production graph round trip. |
| 17 | Change mapping and reverse BFS | DONE | Mapped changed lines and deleted declarations to pinned graphs, traced direct and transitive impact with evidence, and verified truncation. Passed 344 tests across 22 files, all local checks, and a compiled analyzer-to-PostgreSQL impact replay. |
| 18 | Route and entry-point tagging | DONE | Matched 15 labelled route registrations, three base removals and nine head impacts. Passed 354 tests across 24 files, all local checks and compiled graph replay. |
| 19 | Persist and serve impact reports | DONE | The pinned worker publishes structured reports atomically. Passed 366 tests across 26 files, all local checks and compiled report replay. |
| 20 | Impact checkpoint | NOT STARTED | |
| 21 | Risk factors | NOT STARTED | |
| 22 | Explainable scoring | NOT STARTED | |
| 23 | Regression test recommendations | NOT STARTED | |
| 24 | Dashboard submission and history | NOT STARTED | |
| 25 | Interactive graph and report | NOT STARTED | |
| 26 | Benchmark the baseline | NOT STARTED | |
| 27 | Optional snapshot reuse | NOT STARTED | |
| 28 | Benchmark review | NOT STARTED | |
| 29 | Local security and end-to-end validation | NOT STARTED | |
| 30 | Demo, documentation, and resume evidence | NOT STARTED | |

---

## 4. Verification checklist

### Foundation

- [x] Clean checkout can install dependencies.
- [x] Docker Compose starts PostgreSQL and Redis.
- [x] Database migrations run successfully.
- [x] Web application starts.
- [x] API starts and health endpoint responds.
- [x] Worker entry point starts independently.
- [x] Worker starts and connects to Redis.
- [x] Typecheck, lint, format check, tests and build pass.

### Manual comparison

- [x] Public repository URLs and revision selections are validated.
- [x] Base and head SHAs resolve through the API with mocked fixtures and live public repositories.
- [x] Base and head SHAs are persisted.
- [x] Exact tree comparison retrieves changed files and line ranges.
- [x] Repeated submissions and retries reuse one logical run.
- [x] Reports for different revision pairs remain separate.

### Code analysis

- [x] Compiler Programs enumerate mixed JS/TS fixture inputs and report configuration and syntax diagnostics.
- [x] Parser fixtures cover supported JS/TS syntax.
- [x] Cold-start time and peak process RSS are measured on fixture sizes.
- [x] Symbol identities distinguish same-name declarations.
- [x] Source locations are correct.
- [x] Unresolved and dynamic references are reported.
- [x] PostgreSQL stores revision-scoped graph nodes, typed relationships and source evidence.
- [x] The worker loads confirmed incoming and outgoing adjacency from persisted rows.
- [x] Graph traversal handles cycles and respects limits.
- [x] Impact results include evidence paths.
- [x] Labelled Express and Next.js fixtures verify route and handler identification, endpoint impact evidence and uncertainty.
- [x] The analysis status API returns the persisted impact report with pinned, revision-local evidence and explicit completeness.

### Risk and test intelligence

- [ ] Same inputs and model version produce the same risk score.
- [ ] Missing factors are not silently treated as zero.
- [ ] Evidence coverage is displayed separately.
- [ ] Uncertain evidence does not trigger confirmed severity overrides.
- [ ] Test recommendations explain why each test was selected.
- [ ] Recommendations are not misrepresented as executed tests.

### Dashboard and incremental analysis

- [ ] Dashboard shows both exact analyzed SHAs.
- [ ] Graph displays changed and affected symbols.
- [ ] If snapshot reuse is added, identity includes repository, commit, analyzer version, and config hash.
- [ ] If snapshot reuse is added, results match full indexing and unsafe cases fall back to it.

### Final quality

- [ ] Security checks pass.
- [ ] Integration and end-to-end tests pass.
- [ ] Benchmark scripts and results are saved.
- [ ] README and PLAN match actual behavior.
- [ ] Demo can be reproduced from documented steps.
- [ ] Resume metrics are backed by actual measurements.

---

## 5. Session update template

After each Codex session, update the relevant feature rows, milestone row, and daily log. Use this template in the session notes:

```text
Date:
Day:
Milestone:
Features worked on:

Implemented:
- 

Files changed:
- 

Commands executed:
- 

Checks and actual results:
- Typecheck:
- Lint:
- Format check:
- Tests:
- Build:

Acceptance criteria passed:
- 

Known issues / blockers:
- 

Feature statuses changed:
- F__ : IN PROGRESS / DONE / BLOCKED

Next action:
```

## 6. Blockers and engineering decisions

Record important blockers and decisions. Include the date, impact, decision, and follow-up.

| Date | Blocker / decision | Impact | Resolution / follow-up |
|---|---|---|---|
| 2026-11-30 | The starting tracker recorded a scaffold from an earlier session, and the clean checkout contained only `README.md`, `PLAN.md`, and `PROGRESS.md`. | The scaffold needed to be created and verified in this checkout. | Root npm checks passed. Git verification also resolved the earlier session's missing `.git` metadata blocker. |
| 2026-11-30 | The Docker CLI and Compose report versions. `docker version` returned “permission denied” for `/var/run/docker.sock`. | Docker Engine server version is unverified. Day 1 acceptance passed. | Verify Docker daemon access before Day 4 Compose work. |
| 2026-11-30 | Day 2 uses one root TypeScript project that extends a reusable strict base and covers `apps/` and `packages/`. | All starter TypeScript is checked without build output. The API's type-only dependency resolves through the shared workspace's package export. | Add workspace-specific compiler settings when application scaffolds introduce different requirements. |
| 2026-11-30 | Day 3 uses strict workspace TypeScript configs with the Day 2 base. | Next.js uses bundler resolution. The API and worker compile to Node ESM. | The root scripts run checks and builds across the relevant workspaces. The shared package exports types only. |
| 2026-11-30 | The installed Node.js v22.22.1 binary reports `ERR_NO_TYPESCRIPT` when native TypeScript stripping is enabled. | Native TypeScript entry points failed in development. | The API and worker use `tsx watch` in development and Node.js for compiled JavaScript in production. Both paths passed startup checks. |
| 2026-11-30 | The host already had listeners on PostgreSQL and Redis standard ports. | The first Compose startup failed with “address already in use.” | Compose now publishes on loopback ports 15432 and 16379. Both services reached `healthy` after the change. |
| 2026-11-30 | Prisma CLI brought in `effect@3.20.0` through `@prisma/config`. | The npm audit flagged a high-severity advisory. | A scoped npm override selects patched `effect@3.22.1`. The final dependency graph passed `npm ls` for those packages and `npm audit` reported zero vulnerabilities. [GitHub advisory](https://github.com/advisories/GHSA-7589-6fvf-x4pw) |
| 2026-11-30 | The owner revised ImpactLens to a locally developed application for placement. | GitHub App, webhooks, Check Runs, PR comments, and GitHub Actions CI/CD are descoped. | Preserve core analysis and local automation. Plan public repository URLs and explicit revision selection. The owner publishes source manually. |
| 2026-12-01 | PostgreSQL owns the comparison lifecycle and exact diff for each pinned identity. BullMQ delivers work by the same deterministic ID. | Submission stays durable during queue outages. Conditional writes prevent obsolete attempts from changing a result. | The worker reconciles unsettled deliveries and caps processing at three durable attempts. |
| 2026-12-01 | Compiler programs read one in-memory repository tree and run in a bounded worker thread. | Repository source, configuration, and package metadata are treated as text. The language-analyzer interface keeps compiler objects inside the compiler thread. | TypeScript 6.0.3 is pinned. The fixture suite checks the compiler's internal glob matcher before any compiler upgrade. |
| 2026-12-01 | Symbol indexing omits files with compiler syntax errors and records their relative paths. | AST recovery can produce misleading declarations. The parsed file inventory and bounded diagnostics remain available. | The syntax check still runs for each indexed source after the diagnostic output cap is reached. |

### Day 1 session notes

- Inspected Ubuntu 26.04.1 LTS (x86_64, kernel 7.0.0-44-generic). Verified Node.js v22.22.1, npm 9.2.0, Git 2.53.0, Docker CLI 29.1.3, and Docker Compose 2.40.3+ds1-0ubuntu1.
- `git rev-parse --show-toplevel` returned `/home/darshan/Projects/ImpactLens`. The initial `git status --short --branch` showed a clean `main` tracking `origin/main` at `c44114b`. `git remote get-url origin` returned `https://github.com/darsh73an/ImpactLens.git`.
- Created a private, dependency-free root package and four private workspace manifests in `apps/web`, `apps/api`, `apps/worker`, and `packages/shared`. Generated `package-lock.json` and ignored `node_modules/`.
- Ran root `npm install` and `npm ci` with `npm_config_cache=/tmp/impactlens-day1-npm-cache`. Both succeeded. `npm ls --all` showed four local links, and `npm pkg get name --workspaces` reported all four workspace names.
- Repeated `npm ci` from a temporary copy of the manifests and lockfile without an existing `node_modules/`. `npm ls --all` again showed four local links, and `cmp` confirmed the lockfile stayed identical.
- The documentation workflow uses `README.md` for context and architecture, `PLAN.md` for the day's scope and acceptance checks, and `PROGRESS.md` for verified results and blockers. [README.md](README.md) · [PLAN.md](PLAN.md)

### Day 2 session notes

- On Node.js v22.22.1 and npm 9.2.0, root `npm install --save-dev` added 98 packages and a fresh-copy `npm ci` added 102, including the four workspace links. Both ran with `npm_config_engine_strict=true` and reported zero vulnerabilities. `cmp` confirmed `npm ci` preserved the lockfile, and `npm ls` showed valid peer and workspace dependencies.
- The root TypeScript project inherits `strict` and uses NodeNext package resolution. `npm run typecheck` passed in the workspace and the fresh copy. The API's `import type` for `CommitSha` resolved to `packages/shared/src/index.ts` through the `types` export, as shown by `npm run typecheck -- --traceResolution`. A temporary implicit-`any` probe in the fresh copy failed with `TS7006` and was removed.
- ESLint's flat config uses the recommended JavaScript rules and strict type-checked TypeScript rules. `npm run lint` passed in the workspace and the fresh copy. `npm run format` reported all 11 matched files unchanged, and `npm run format:check` passed in both locations. Prettier respects `.gitignore` for generated output and excludes the lockfile and the three project documents.
- `git diff --check` exited 0. `npm test` and `npm run build` each exited 1 with an explicit pending message. No test suite or application build ran. Day 3 remains `NOT STARTED`, and Docker daemon access remains unverified.

### Day 3 session notes

- Engine-strict `npm install` succeeded on Node.js v22.22.1 and npm 9.2.0. Fresh-copy `npm ci` added 231 packages and reported zero vulnerabilities. The lockfile was byte-identical after install, and `npm ls --all` exited 0.
- `npm run lint`, `npm run typecheck`, `npm run format:check`, `npm run build`, and `git diff --check` exited 0. The production build prerendered the web home page and emitted JavaScript for the API and worker. The API type-resolution trace linked both its Day 2 type probe and its health response type to `packages/shared/src/index.ts`.
- Started each application on its own with `npm run dev -w @impactlens/<app>` and `npm run start -w @impactlens/<app>`. Web returned HTTP 200 at `/` with generated Tailwind CSS. API returned HTTP 200 and `{"status":"ok"}` at `/health`, and a JSON 404 for an unknown route. The API also started from a copied `.env` template on an isolated port. The worker logged a JSON startup event and its compiled entry point exited 0. Temporary process groups were stopped and their ports stopped accepting connections.
- Day 3 acceptance checks passed. The test suite is scheduled for Day 5. Docker daemon access remains pending and Day 4 is `NOT STARTED`.

### Day 4 local infrastructure setup

From the repository root, install the packages and generate the Prisma client. For first-time setup, copy the root template to `.env` and replace both occurrences of `replace-with-local-password` with the same local password. You can generate a password with `openssl rand -hex 18`. If you change either published port, update the matching service URL. Percent-encode reserved URL characters in the password portion of `DATABASE_URL` if you use them in `POSTGRES_PASSWORD`.

```bash
npm ci
npm run db:generate
cp .env.example .env
```

After editing `.env`, validate the Compose file, start the services, and apply the migration.

```bash
docker compose config --quiet
npm run infra:up
docker compose ps
npm run db:migrate
npm exec -- prisma migrate status
docker compose exec -T redis redis-cli PING
npm run build
```

Start the API in one terminal. The example uses port 3002 so it can run alongside the service already using port 3001 on this host.

```bash
PORT=3002 npm run start -w @impactlens/api
```

From a second terminal, check the API and run the worker once. Look for `database_connected` in the API log and `redis_connected` followed by `started` in the worker log. The worker closes its Redis connection and exits.

```bash
curl --fail http://127.0.0.1:3002/health
npm run start -w @impactlens/worker
```

Stop the API with Ctrl+C and stop the containers with `npm run infra:down`. The named volumes keep PostgreSQL data and the Redis append-only log. PostgreSQL reads its initialization credentials when creating the database volume. The API reads the workspace `.env` before the root file, with the shell environment taking precedence. The Prisma CLI and worker read the root file. With service URLs absent, the API and worker retain their independent scaffold startup.

### Day 4 session notes

- **Passed.** `docker version` returned Client and Server 29.1.3. Compose 2.40.3 validated the file with `docker compose config --quiet`. `npm run infra:up` and `docker compose ps` reported PostgreSQL 16.16 and Redis 7.4.12 healthy. Container probes returned `1` via PostgreSQL and `PONG` via Redis.
- **Passed.** `prisma validate` and `prisma format --check` passed, and `npm run db:generate` generated Prisma Client 7.10.1 with the root `.env` absent. `npm run db:migrate` applied `20261130000000_init` to a fresh volume, a repeat run found no pending migrations, and `prisma migrate status` and `prisma migrate diff --exit-code` confirmed the live schema matched. The API client created and read a user, organization and membership with the default `MEMBER` role.
- **Passed.** API and worker development and production commands connected through the root service URLs. The API returned HTTP 200 with `{"status":"ok"}` and JSON 404 for an unknown route. The compiled API exited 0 on SIGTERM. The worker exited 0 after the Redis probe, and the built web home page returned HTTP 200.
- **Passed.** The API honored the workspace port over the root port, and the shell port over both. Invalid ports or URL protocols and unreachable service URLs exited 1 with sanitized messages. The API and worker also started with their service URLs absent. `git check-ignore` confirmed Git excludes root and workspace environment files and the generated Prisma client. Both templates are visible to Git.
- **Passed.** `npm run infra:down` removed the test containers while retaining both volumes. After container recreation, the PostgreSQL membership and Redis probe key were present. The temporary test containers, volumes and environment files were cleaned up.
- **Passed.** Engine-strict `npm ci` completed with a byte-identical lockfile. `npm ls --all`, `npm audit`, `npm run lint`, `npm run typecheck`, `npm run format:check`, `npm run build`, and `git diff --check` passed. The final npm audit reported zero vulnerabilities.
- **Failed during verification, resolved.** The first Compose run encountered occupied standard ports. The sandbox's read-only home caches required writable temporary npm and Prisma caches. Early lint and format runs identified errors corrected before the final checks.
- **Blocked.** None.
- **Pending.** Vitest and CI are scheduled for Day 5, which remains `NOT STARTED`.

### Day 5 verification notes

- **Clean install passed.** An isolated copy of the tracked and unignored working-tree files used the SSD-backed `$TMPDIR` for dependencies, caches and verification files. With Node.js v22.22.1 and npm 9.2.0, engine-strict `npm ci` added 429 packages and reported zero vulnerabilities. `npm ls --all` exited 0. The workflow's `git diff --exit-code -- package-lock.json` and a byte comparison confirmed the lockfile was unchanged through install and build.
- **Local CI checks passed.** `actionlint` 1.7.12 exited 0 on `.github/workflows/ci.yml`. Both pinned action manifests returned HTTP 200. Each workflow shell step exited 0 without a local environment file or service URLs. Prisma generated Client 7.10.1, ESLint passed with zero warnings, Prettier accepted all matched files, and all four workspaces typechecked. Vitest 5.1.2 passed 32 tests across six files. The web build prerendered `/` and the API and worker builds emitted their JavaScript entry points.
- **Compose and migrations passed.** Docker Engine 29.1.3 and Compose 2.40.3 validated the config and started an isolated Compose project. PostgreSQL and Redis reached `healthy`, `SELECT 1` returned `1`, and Redis returned `PONG`. Prisma schema validation and format checks passed. The first deploy applied `20261130000000_init` on a fresh volume, the second found no pending migrations, and migration status and schema diff confirmed the database was current and matched the schema.
- **Built-app smoke checks passed.** The API logged `database_connected`, returned HTTP 200 with `{"status":"ok"}` at `/health`, and exited 0 on SIGTERM. The worker logged `redis_connected` and `started`, then exited 0. The web home page returned HTTP 200 with ImpactLens content. The isolated processes, Compose containers, network, volumes and temporary verification directory were removed.
- **Repository checks passed.** `git diff --check` exited 0. Git ignored local environment files and included both environment templates. A targeted scan of tracked and unignored files found no matches for AWS access key IDs, GitHub tokens or private-key headers. The existing Day 5 implementation was preserved.
- **Hosted CI passed by user confirmation.** The user confirmed that the GitHub-hosted workflow passed for commit `03c0095`, closing the Day 5 and Milestone 0 acceptance checks.

### Original Day 6 verification notes (historical)

The following checks describe the removed GitHub App foundation. Its manual registration and webhook setup are superseded by the scope revision.

- **Authentication and configuration passed.** The API accepts all three GitHub variables together and continues to start when they are all absent. It normalizes RSA PEMs and reports only field names for invalid values. The auth utility uses `@octokit/auth-app` 8.3.1 for JWT signing and `@octokit/request` 10.0.19 for the installation-token exchange. Tests verified the JWT signature and claims with an ephemeral key, the read-only permissions in the mocked request, and rejection of invalid IDs, malformed or expired responses, and upstream errors with credential-like data.
- **Clean-copy checks passed.** Engine-strict `npm ci` installed 445 packages into an isolated copy on the SSD-backed `$TMPDIR`. Earlier attempts hit npm registry socket timeouts. The successful retry reused matching integrity-cached tarballs and allowed longer fetches. The lockfile was byte-identical before install and after build. `npm ls --all`, `npm audit` (zero vulnerabilities), Prisma generation, lint, format check, typecheck for all four workspaces, and production builds passed. Vitest 5.1.2 passed 52 tests across seven files. Prisma schema validation and format checks also passed, and Compose configuration validated with `.env.example`.
- **Built API and repository checks passed.** The compiled API returned HTTP 200 at `/health` with no credentials and with offline test credentials, then shut down cleanly on SIGTERM. An invalid private key caused exit 1 and a startup log containing only the offending field name. `git diff --check` passed, Git ignored local environment files and PEMs while keeping both templates visible, and a targeted scan found no private-key headers or recognized token patterns in tracked or unignored files. The Smee CLI accepted the documented option names.
- **Original manual acceptance was pending when the feature was descoped.** Verification used offline keys and mocked GitHub responses. Live GitHub authentication and webhook delivery were unverified. Implementation of the original Day 7 installation callback had not started.

### Day 6 scope-revision verification

- **Removal verified.** Removed the Day 6 API authentication module, App-specific environment validation and template entries, and 20 App-specific tests. Uninstalled `@octokit/auth-app` and `@octokit/request`, which removed 16 packages. The API manifest and root lockfile match the Day 5 baseline. The dependency tree and lockfile contain neither Octokit package. Deleted `.github/workflows/ci.yml`. The application scaffolds, Prisma schema and migrations, Compose file, and local test and quality tooling match the baseline.
- **Local quality checks passed.** Engine-strict `npm ci` installed 429 packages in an isolated copy on the SSD-backed `$TMPDIR`. `npm ls --all` passed, `npm audit` reported zero vulnerabilities, and the lockfile stayed byte-identical. Prisma client generation, lint, format check, all four workspace typechecks, and production builds passed. Vitest 5.1.2 passed all 32 tests across six files. `git diff --check` passed.
- **Infrastructure and smoke checks passed.** Compose configuration and Prisma schema validation and format checks passed. PostgreSQL and Redis reached healthy in a separate Compose project. Prisma applied `20261130000000_init` on an empty test database and reported the schema up to date. The built API connected to PostgreSQL, returned HTTP 200 with `{"status":"ok"}`, and exited cleanly. The built worker connected to Redis and exited 0. The built web home page returned HTTP 200 with ImpactLens content. The isolated containers, network, and test volumes were removed.
- **Documentation updated.** The owner will publish source manually. The revised plan starts with a public repository URL and chosen revisions. The symbols, dependency graph, impact analysis, risk scoring, regression test recommendations, dashboard, and benchmarks remain planned. Day 7 is `NOT STARTED`.

### Day 7 verification notes

- **Comparison contract passed.** `POST /api/v1/analyses/validate` accepts a JSON object with `repositoryUrl`, `base`, and `head`. The response returns a lowercase canonical GitHub URL and two `{ kind, value }` revision selections. Full 40-character SHAs are lowercased. Explicit branch and tag selectors use `refs/heads/` and `refs/tags/`. Bare names keep their case and use the `name` kind. Ref names use a bounded ASCII allowlist. Hexadecimal names resembling abbreviated SHAs require an explicit prefix. GitHub revision existence and branch/tag ambiguity will be checked during Day 8 retrieval.
- **Security and live access passed.** The compiled server listened on `127.0.0.1`, returned 200 at `/health`, and exited 0 on SIGTERM. The validation endpoint returned 200 with a normalized URL for `octocat/Hello-World`, 404 for a missing repository, and 400 for an encoded dot segment. The lookup uses an unauthenticated HTTPS GET to the fixed GitHub metadata host, blocks redirects, caps the response at 256 KiB and times out after five seconds. It checks public visibility and repository identity. The JSON request limit is 4 KiB. Invalid input and upstream failures return sanitized errors. Repository code stays outside the request path because validation uses metadata only.
- **Tests and static checks passed.** `npm test` passed 117 tests across eight files, including 58 input and 27 HTTP fixtures. `npm run lint`, `npm run typecheck`, `npm run format:check`, and `git diff --check` exited 0. Test and build commands used an NVMe-backed `$TMPDIR` in the workspace. Supertest and the live smoke check used approved loopback access.
- **Production build verification.** The API and worker production builds passed. The root `npm run build` exited 1 because Turbopack's internal port bind returned `Operation not permitted` on the web workspace, including on the escalated retry. With approval, `npm run build -w @impactlens/web -- --webpack` exited 0 and prerendered `/`. The web source and build scripts were unchanged.
- **Files changed.** Added `comparison-input.ts`, `comparison-validation.ts`, and `public-repository.ts` under `apps/api/src` and two corresponding test files under `apps/api/test`. Updated `app.ts`, `server.ts`, and this tracker. Dependency manifests and the lockfile are unchanged.
- **Next action.** Day 8 and F49 remain `NOT STARTED`.

### Day 8 verification notes

- **Revision resolution passed mocked HTTP verification.** `POST /api/v1/analyses/resolve` accepts the Day 7 input and returns the canonical repository URL and lowercase `baseSha` and `headSha`. `/validate` retains its Day 7 response. Qualified selectors query their exact namespace, and bare names require both exact lookups to succeed or conclusively report absence. A tag can resolve directly to a commit or through up to eight annotated tag objects. Full SHAs use the repository Git commit endpoint and require the returned SHA to match.
- **Failure handling and request limits passed mocked HTTP verification.** The Day 7 and Day 8 HTTP suites passed 65 tests across two files. Tests covered missing refs and commits, ambiguity, malformed GitHub responses, unavailable repositories, rate limits, network errors, redirects, body timeouts, oversized responses, cyclic tag chains and non-commit targets. The resolver uses a shared five-second deadline, a 256 KiB streaming limit per response, and fixed credential-free HTTPS GETs to `api.github.com`.

- **Explicit SHA reachability passed live verification.** GitHub returned the Git commit object for a fork-only SHA through the upstream repository's Git endpoint. The resolver now also verifies reachability from a public branch or tag. It examines up to 100 branches and 100 tags and makes up to 12 ancestry checks per distinct supplied SHA, preferring the default branch. Requests for ancestry use page 2 so GitHub omits changed-file data. If the lookup budget cannot establish reachability, the API asks for a qualified branch or tag. [GitHub REST commit endpoints](https://docs.github.com/en/rest/commits/commits#compare-two-commits)
- **Live compiled API passed.** On loopback, `/health` returned 200. `octocat/hello-world` returned 200 with `master` at `7fd1a60b01f91b314f59955a4e4d4e80d8edf11d` and the historical SHA `553c2077f0edc3d5dc5d17262f6aa498e69d6f8e`. In `expressjs/express`, lightweight tag `4.21.2` pinned to `1faf228935aa0a13111f92c28ee795be64ce3f0f` and annotated tag `v5.1.0` pinned to `cd7d4397c398a3f3ecadeaf9ef6ac1377bd414c4`. The fork-only SHA `7220f8cc5e2640e83cb1e92b2b8966de03d7a8b0`, a missing branch, and a missing full SHA each returned 404 with `REVISION_NOT_FOUND`. The loopback server was closed after verification.
- **Turbopack diagnosis.** The existing workspace build repeatedly reported a PostCSS bind error. An independent Next.js/PostCSS fixture and a fresh copy of the web source both built successfully. Moving aside only the workspace's generated Turbopack production cache made the unchanged root `npm run build` pass and prerender `/`. The repeated failure was tied to the stale build cache. The original cause of the cached error was unverified. Sandbox protections were kept in place. A second root build passed with the regenerated cache. The stale cache was preserved under the SSD-backed `$TMPDIR` at `impactlens-day8-stale-turbopack-9ae027c3`.
- **Final local checks passed.** `npm test` passed 161 tests across nine files, including 44 new resolver HTTP tests. `npm run lint`, `npm run typecheck`, `npm run format:check`, `npm run build`, and `git diff --check` exited 0.
- **Files changed.** Added `github-api.ts`, `revision-resolution.ts`, and `revision-resolution.test.ts`. Updated `comparison-validation.ts`, `public-repository.ts`, and this tracker. Day 9 remains `NOT STARTED`.

### Day 9 verification notes

- **Pinned retrieval and typed output.** The worker consumes the canonical URL and full SHAs from the Day 8 resolver. It fetches the distinct SHAs at depth one into a new bare Git repository, validates the commits and trees, and compares the two trees directly. The file records carry old and new paths, object IDs, modes and sizes, similarity for renames, and zero-context line ranges and totals where available. A complete result accounts for every changed path and includes explicit omissions. The worker reconciles raw diff records against both tree inventories and verifies patch payloads and unchanged gaps against both blobs. Invalid, incomplete, or over-budget comparisons fail with sanitized errors.
- **Fixture and security checks passed.** The divergent fixture produced 23 expected file records, including a base-only deletion, edited and exact renames, and additions and deletions. Tests checked hunk coordinates in both directions, equal trees, unusual filenames, CRLF and missing final newlines, binary and oversized content, unsupported encodings and extensions, generated files, symlinks, gitlinks, corrupt or truncated output, path escapes, failed retrieval, retries, timeout termination and cleanup. Git uses explicit argument arrays and a fresh environment, with HTTPS-only transport, redirects and credential prompts disabled, no checkout, and hooks, external diff drivers, text conversion and submodules disabled.
- **Worker limits.** PLAN.md specifies the required resource bounds. Day 9 sets them to one active comparison per worker, a 30-second wall deadline, 10 CPU seconds and 384 MiB of address space per Git process, a 64 MiB Git file-write cap for the shallow pack, 128 MiB of blob data and 10,000 entries per tree, 1,000 changed paths, 8 MiB per tree or raw manifest, 2 MiB per patch, and 20,000 hunks. A file side above 512 KiB is explicitly omitted from line extraction. Verification used Git 2.53.0 and Linux `prlimit` with the NVMe-backed `$TMPDIR`. Rename matching uses Git's 50% similarity threshold. Text ranges require regular UTF-8 files without NUL bytes. Generated-source detection uses filename and header conventions.
- **Live resolver and worker checks passed.** The compiled loopback resolver pinned `octocat/hello-world` at `553c2077f0edc3d5dc5d17262f6aa498e69d6f8e` and `7fd1a60b01f91b314f59955a4e4d4e80d8edf11d`. The worker found one `README` modification at old and new line 1 as expected from the published commit. It also compared `expressjs/express` tags `4.21.2` and `v5.1.0` at `1faf228935aa0a13111f92c28ee795be64ce3f0f` and `cd7d4397c398a3f3ecadeaf9ef6ac1377bd414c4`. An independent Git diff matched all 101 paths and statuses (3 added, 86 modified, 12 deleted), 2,003 additions, 4,137 deletions, and all 21 hunks in `lib/request.js`. The loopback server and temporary Git workspaces were cleaned up. [Hello-World commit](https://github.com/octocat/Hello-World/commit/7fd1a60b01f91b314f59955a4e4d4e80d8edf11d)
- **Final checks passed.** `npm test` passed 213 tests across 10 files, including 52 new tests. `npm run lint`, `npm run typecheck`, `npm run format:check`, `npm run build`, and `git diff --check` exited 0. The unchanged web production build prerendered `/`. A separate whitespace check covered the new untracked files.
- **Files changed.** Added `exact-diff.ts`, `diff-git.ts`, `diff-tree.ts`, `diff-lines.ts`, and `diff-types.ts` under `apps/worker/src` and `exact-diff.test.ts` under `apps/worker/test`. Updated this tracker. Day 10 remains `NOT STARTED`.

### Day 10 verification notes

- **Submission and status passed.** `POST /api/v1/analyses` uses the Day 7 validation and Day 8 resolver and returns the pinned SHAs, run ID, and `Location`. Pending runs return HTTP 202 and existing terminal runs return 200. `GET /api/v1/analyses/:id` returns PostgreSQL-backed state, attempt count, timestamps, a sanitized terminal error if relevant, and the stored exact diff after completion. Malformed IDs return 400, unknown IDs return 404, and unavailable persistence returns 503. The existing validation, resolution, and health routes passed regression tests.
- **Identity and lifecycle passed.** The migration creates one `analysis_jobs` row per ordered canonical repository URL, SHA pair, analyzer version, and configuration hash. The current version is `exact-diff-v1` and uses the hash of the empty configuration object because Day 10 exposes fixed settings. The API uses an atomic PostgreSQL insert with conflict handling. BullMQ receives the corresponding deterministic job ID and an empty payload. The worker loads the pins from PostgreSQL, checks its delivery lock, and claims the row with a per-attempt token. The database validates the fields required for each of the four lifecycle states. State and result writes use conditional updates.
- **Retry and recovery passed.** The production worker runs one comparison at a time. Transient Git transport or infrastructure failures can retry up to three starts with exponential delays of one and two seconds. Permanent validation, resource-limit, and unsupported diff failures stop immediately. A stalled delivery can be recovered once. The worker scans unsettled rows, recreates missing deliveries, and reconciles terminal outcomes. A saved result survives a lost acknowledgment and a stale Redis failure marker. The tested graceful drain finishes active work and leaves later jobs available. Git retains the Day 9 invocation restrictions and runs under an independent wall deadline.
- **Automated verification passed.** With the integration service URLs set, `npm test` passed **254 tests across 13 files**, including 29 new unit tests and 12 new integration tests against PostgreSQL 16.16 and Redis 7.4.12. The integration suite exercised 24 concurrent requests through two independent API instances, SHA-pair isolation, queued/processing/completed/failed persistence, exponential delay and retry exhaustion, a permanent limit error, one and two worker process kills, Redis connectivity recovery, a missing delivery, stale attempt rejection, a lost commit response, contradictory Redis terminal state, graceful draining, and the durable retry cap.
- **Local checks passed.** `npm run lint`, `npm run typecheck`, `npm run format:check`, `npm run build`, and `git diff --check` exited 0. A separate whitespace check covered all 12 new paths. The root build emitted shared, API, and worker JavaScript and prerendered `/` for the web app. Engine-strict `npm ci` installed 429 packages into a separate NVMe-backed temporary directory and preserved the lockfile. Prisma client generation passed after placing its cache in the writable temporary directory, and the clean copy also passed the root production build. Both migrations applied on an empty database, a second deploy found no pending migrations, and Prisma format and schema drift checks passed.
- **Live public queue check passed.** With Redis stopped, two concurrent requests for `octocat/hello-world` returned 202, the same run ID, and zero attempts. The pinned base was `553c2077f0edc3d5dc5d17262f6aa498e69d6f8e` and head was `7fd1a60b01f91b314f59955a4e4d4e80d8edf11d`. After Redis restarted, PostgreSQL and BullMQ reported completion after one attempt. The result contained one `README` modification with one deletion and one addition at old and new line 1. Another submission returned 200 for the same run. The compiled API and worker exited 0 on SIGTERM. [Hello-World commit](https://github.com/octocat/Hello-World/commit/7fd1a60b01f91b314f59955a4e4d4e80d8edf11d)
- **Day 7–10 milestone review.** Day 7 covers validated public GitHub URLs and revision selectors. Day 8 resolves and verifies immutable commits. Day 9 accounts for expected changed paths, exact old and new line ranges, renames, and explicit omissions. Day 10 ties these stages together and satisfies the Phase 1 requirement for one logical local job that produces the expected diff for a known public comparison.
- **Files changed.** Updated the API routes, startup, environment and HTTP tests. Added the worker processor, failure classifiers and integration fixtures, and updated the Git launcher and worker startup. Moved Prisma client generation and the database adapter into `packages/shared`, added the shared queue and store, and added the analysis migration. Updated workspace build, lint, and test configuration and this tracker. `README.md` and `PLAN.md` are preserved.
- **Local operation.** Use the root `.env` for `DATABASE_URL` and `REDIS_URL`, run `npm run db:generate` and `npm run db:migrate`, and start both application workspaces. For the real-service test suite, set `IMPACTLENS_TEST_DATABASE_URL` and `IMPACTLENS_TEST_REDIS_URL` to dedicated test services after applying the migrations and then run `npm test`. The integration suite is opt-in so the existing service-free checks still run locally.
- **Limitations and blockers.** PostgreSQL retains local run history. Identical terminal submissions reuse that history, including a failed run. BullMQ prunes old delivery records as later jobs finish. A hard process kill can leave a scratch directory under `$TMPDIR`, although Git has an independent deadline and the replacement attempt uses a fresh directory. GitHub availability and rate limits still apply when pinning new submissions. Verification covered one live repository and made no performance or capacity claims. No Day 10 blockers remain. Day 11 is `NOT STARTED`.

### Day 11 verification notes

- **Compiler acceptance passed.** The new `@impactlens/code-analyzer` workspace exposes a language-neutral `LanguageAnalyzer` interface and a TypeScript implementation. The parser builds a Program for one supplied tree of regular UTF-8 files. The mixed fixture enumerated six files across JS, JSX, TS, and TSX. The six include one declaration file and two sources reached through relative and aliased imports. The result distinguishes root files from files reached through resolution. The malformed fixture retained all three files and returned compiler codes with repository-relative paths and one-based positions where available. Results omit compiler message text, source excerpts, and local paths.
- **Configuration and resolution passed.** The parser prefers a root `tsconfig.json` and falls back to `jsconfig.json` when the TypeScript config is absent. It uses TypeScript's JSON-with-comments parser and honors `files`, `include`, `exclude`, in-tree `extends`, and supported module settings and package metadata. It enables `allowJs` for both configurations. A malformed root config produces a diagnostic and uses supported sources as roots. Missing or cyclic inheritance produces configuration diagnostics. The no-config path supports JS, JSX, TS, TSX, declarations, and the `.mjs`, `.cjs`, `.mts`, and `.cts` variants.
- **Safety and limits passed.** The read-only compiler host serves only the supplied tree. It does not call Git, the local filesystem, or the network for repository lookup. The Program never emits files or loads repository code, scripts, plugins, or installed dependencies. The parser accepts one active request per process and caps input at 2,000 paths, 1,024 UTF-8 bytes and 64 segments per path, 512 KiB per source file, 64 KiB per JSON file, and 8 MiB of selected text. The compiler thread has a five-second wall deadline, 128 MiB of V8 old-generation heap, 16 MiB of young-generation heap, and a 4 MiB stack. It returns up to 200 diagnostics and indicates truncation. Tests exercised path escapes, outside-tree resolution, inert code, input and diagnostic limits, concurrency, timeout termination, and slot reuse.
- **Tests and checks passed.** `npm test` passed **278 tests across 14 files**, including **24 new parser tests** and all **12 existing integration tests** with PostgreSQL 16.16 and Redis 7.4.12. Both migrations applied to the isolated test database. `npm run lint`, `npm run typecheck`, `npm run format:check`, `npm run build`, and `git diff --check` exited 0. A separate whitespace check covered the untracked package files. The production analyzer returned two sources and one expected syntax diagnostic. The production web build prerendered `/`. In an isolated copy, engine-strict `npm ci --ignore-scripts --offline` installed 430 packages and preserved the lockfile. The analyzer built and parsed a fixture through its production export in that copy.
- **Files changed.** Added `packages/code-analyzer` with the analyzer contract, virtual repository host, compiler project and thread entry points, unit tests, and fixture trees. Updated the root workspace manifest, lockfile, and this tracker. The package is an independent entry point, so the Day 10 ingestion, BullMQ processing, and PostgreSQL persistence continue on the established path. `README.md` and `PLAN.md` match their starting versions.
- **Limitations.** The parser uses a single root configuration. Nested project references are reported and skipped. Standard libraries, automatic type acquisition, and `node_modules` are excluded. Diagnostics cover configuration and syntax. Day 12 symbol extraction remains `NOT STARTED`.

### Day 12 verification notes

- **Symbol extraction passed.** The language-neutral `SymbolAnalyzer` interface adds `indexSymbols(files, revision)` to the existing parser contract. The TypeScript implementation indexes functions, variable-bound arrows and function or class expressions, classes, methods, constructors, accessors, properties, variables and destructured bindings, interfaces, type aliases, enums and members, and namespaces. JSX/TSX declarations use the same rules. The checker binds local named, default, renamed, and type-only ESM exports to their declarations. Anonymous default functions, classes, arrows, and other explicit default expressions also produce records.
- **Identity and source locations passed.** Each record includes its repository ID, normalized full commit SHA, language, analyzer version, repository-relative path, and enclosing source scope. A SHA-256 declaration key uses the repository, file, scope, kind, name, and declaration discriminator. Callable signatures use their compiler-printed signature, and repeated equivalent declarations use a source-order ordinal. The version `typescript-symbols-v1`, commit SHA, and declaration key determine the revision-specific ID. Records carry half-open UTF-16 spans with zero-based offsets and one-based lines and columns. Destructured bindings share the declarator span and carry separate name spans. Fixtures verified CRLF and non-BMP characters, file-order determinism, repository isolation, nested shadowing, merged declarations, and stability when adding or reordering distinct overloads.
- **Safety and resource checks passed.** Indexing runs inside the same isolated compiler thread with the Day 11 input, diagnostics, heap, concurrency, and five-second deadline limits. The index fails with `PARSER_LIMIT` above 20,000 records or 16 MiB of serialized symbol records. Fixtures covered both caps, reuse after failure, outside-tree references, unsupported files and names, and repository source with an inert filesystem side effect. Syntax-invalid files are skipped even when diagnostic output is full. Their paths appear in `symbolFilesSkipped`.
- **All checks passed.** `npm test` passed **291 tests across 15 files**, including **13 new Day 12 tests** and the **12 real-service integration tests**. Both migrations applied to a dedicated PostgreSQL 16.16 database, and the integration suite used Redis 7.4.12. The temporary test containers, network, and volumes were removed. `npm run lint`, `npm run typecheck`, `npm run format:check`, `npm run build`, and `git diff --check` exited 0. Whitespace checks on the two untracked files reported no findings. The production web build prerendered `/`. The compiled analyzer parsed two sources, indexed one TSX arrow declaration with a default export alias, skipped the malformed file, and preserved the declaration key across two revision pins while returning distinct IDs.
- **Files changed.** Added `compiler-symbols.ts` and `symbols.test.ts`. Updated `compiler-project.ts`, `compiler-worker.ts`, `index.ts`, `repository-files.ts`, `types.ts`, and this tracker. Git confirmed `README.md` and `PLAN.md` match their starting versions.
- **Limitations.** The index omits dynamic computed names, CommonJS export assignments, cross-module re-exports, and unresolved export targets. Framework wrapper bindings such as `React.memo(...)` are captured as declarations without inferring framework semantics. Syntax errors cause whole-file omission. Diagnosing semantic errors is outside this index. Moves, renames, signature changes, and changes to the order of indistinguishable declarations or anonymous scopes can change stable keys. The symbol index is available through the analyzer package. Day 13 remains `NOT STARTED`.

### Day 13 verification notes

- **Analyzer contract.** `typeScriptAnalyzer.resolveDependencies(files, revision)` implements the language-neutral `DependencyAnalyzer` interface and returns the existing parse result and symbol index with `typescript-dependencies-v1` relationships. Evidence includes the dependency kind, the syntax that produced the relationship, and a half-open UTF-16 span. A source points to the nearest indexed declaration or to its module. A confirmed target uses an existing revision-specific symbol ID or a repository-relative module path. The result is ordered by path and syntax traversal.
- **Supported resolution.** The compiler checker binds named, default and namespace imports, local export aliases, and named, namespace and wildcard re-exports. The compiler resolves relative paths, in-tree TypeScript aliases and supported package metadata through the virtual host. The resolver records concrete calls, construction, statically bound members and JSX components, references, and inheritance and implementation. Type annotations, explicit type-only imports and exports, and type-only declarations carry type-only usage. Alias traversal tracks visited symbols and module exports. Conflicting wildcard exports and multiple member declarations carry the `ambiguous` status.
- **Isolation and limits.** The resolver shares the existing worker slot, five-second deadline, heap and input limits. It uses only the supplied tree. Dependency output is capped at 20,000 records and 8 MiB of serialized records. Binding work is capped at 200,000 steps. Exceeding a cap returns `PARSER_LIMIT`. Syntax-invalid and unindexed targets remain unresolved, and unavailable package imports, dynamic patterns and ambiguous bindings carry explicit statuses and reasons without target endpoints.
- **Test verification passed.** `npm test -- --maxWorkers=1` passed **303 tests across 16 files**, including **12 new dependency tests** and **12 real-service integration tests**. Fixtures cover cross-file calls and references, import and export aliases, circular imports and export chains, unresolved and external targets, dynamic cases, ambiguity, type-only usage, source positions, deterministic output, isolation, and dependency output caps. Both migrations applied to the dedicated PostgreSQL 16.16 database. Integration tests used that database and Redis 7.4.12. The temporary containers, network and volumes were removed. The one-worker run avoided the compiler timeouts and queue timing failure observed during parallel verification.
- **Local checks passed.** `npm run lint`, `npm run typecheck`, `npm run format:check`, `npm run build`, and `git diff --check` exited 0. Whitespace checks on all three untracked files reported no findings. The production web build prerendered `/`. A smoke check through the compiled analyzer export returned three files, two symbols and eight relationships. It verified revision-scoped IDs for two calls through a barrel, an explicit dynamic import, and identical results after reversing the input file order.
- **Limitations.** Method targets represent the declaration bound by the checker. Runtime dispatch, reassignment, callbacks, reflection, injection, CommonJS interop, named exports of unavailable packages and dynamically loaded modules remain outside supported resolution. Type-only usage describes the binding or use site. Compiler import-elision behavior is outside scope. The analyzer entry point returns relationships for a single pinned revision.
- **Files changed.** Added `compiler-bindings.ts`, `compiler-dependencies.ts` and `dependencies.test.ts`. Updated the analyzer contract and entry point, compiler project and worker, symbol index, limit definitions, and this tracker. Git confirmed `README.md` and `PLAN.md` match their starting versions. Day 14 remains `NOT STARTED`.

### Day 14 verification notes

- **Fixture correctness.** The 13-source mixed tree covers JavaScript and TypeScript declarations, a React JSX component consumed by a Next.js TSX page, a Next.js route module, and an Express handler wired through a JavaScript entry module. Manually labelled sites cover default and named imports, local export aliases, same-tree path aliases, named and wildcard re-exports, nested scope, overloads, circular calls, JSX, inheritance and type-only references. The test checks the full symbol list and every confirmed cross-file site, including evidence kind, usage, source line and source text, and target declaration or module. It checks 12 expected uncertainty sites with no target endpoints. A malformed source appears in the file inventory and syntax diagnostics and is skipped for indexing.
- **Accuracy and determinism.** The compiled analyzer found 22 true-positive symbols and 30 true-positive cross-file relationships, each with 0 false positives and 0 false negatives. Precision, recall and F1 were each 1.000 for both sets. These measurements apply to the labelled fixture. Same-file dependencies and uncertain relationships are outside the relationship metric. The test compared raw JSON from three fresh workers with the same synthetic revision, including a reversed file order. The compiled smoke check matched the same labels and produced 13 sources and 56 total relationships. Its result SHA-256 was `78f0d7d8e14a2523cd0431b931913575fd3cfa0e29ebbf8b1fd656c00e4e6e1a`.
- **CommonJS correction.** TypeScript can synthesize a declaration-free `require` binding in a CommonJS file. The resolver now reports the literal call as `unresolved/unsupported-syntax` while calls with a locally declared `require` keep their ordinary resolution. This changes the relationship version to `typescript-dependencies-v2`. Symbol identities still use `typescript-symbols-v1`. The compiler host, language-neutral interface and production limits are preserved.
- **Parallel test investigation.** The original `npm test` passed 303 tests across 16 files on this host. With `taskset -c 0,1 npm test -- packages/code-analyzer --maxWorkers=3`, the original analyzer tests reproduced five `PARSER_TIMEOUT` failures across 49 tests. CPUs 0 and 1 are sibling threads on one physical core. The original source worker loaded and transpiled TypeScript through tsx with caching disabled for each request. Compiling the trusted analyzer once for the test run reduced the constrained failures to one near-limit case before scheduling isolation was applied. Vitest now compiles to a unique scratch directory and runs the analyzer project serially with the production worker. The rest of the workspace suite retains file parallelism in a separate group.
- **Queue test investigation.** A controlled run of the original retry test delayed its first queue-state observation by 1.4 seconds after the first compare call. Redis had already reached `failed` when the test looked for `delayed`. The original Day 13 queue failure lacks a saved trace to identify its exact assertion. The updated test drains the worker after each of the first two attempts, observes the real 250 ms and 500 ms Redis delay records and the corresponding durable queued states, and then starts the next worker. It still checks the three attempts, fixed pins and terminal error. Lifecycle and shutdown fixtures now use a promise gate that retains the release signal if it arrives before the comparator waits.
- **Baseline method.** From the repository root, run `npm run build` and `npm exec -- tsx packages/code-analyzer/test/baseline.ts`. The runner starts five fresh Node processes per fixture size and calls the compiled public parse entry point in each. Elapsed time covers entry-point import, input validation, compiler worker startup, Program creation and parser diagnostics, with fixture I/O and JSON decoding before the timer. Peak RSS is the child process high-water mark, including the compiler thread. The OS page cache used normal operating conditions. The generated TypeScript fixtures form rings of relative imports. Verification used Ubuntu 26.04.1 LTS x86-64, Linux 7.0.0-44-generic, Intel Core i5-12450H with 12 available logical CPUs, 6,860 MiB system RAM, Node.js 22.22.1 and TypeScript 6.0.3. The working tree was based on `e961962792ea8f5c9c88112c45e864dd8a2363d8` with the Day 14 changes. The labelled fixture uses the synthetic `day14-fixture` repository and a 40-character `e` revision pin.

| Fixture | Sources | Input text bytes | Elapsed samples (ms) | Median (ms) | Peak RSS samples (KiB) |
|---|---:|---:|---|---:|---|
| Mixed JS/TS/JSX/TSX/CommonJS | 13 | 2,247 | 1056.1, 1033.3, 1005.2, 988.7, 960.6 | 1005.2 | 142312, 138936, 140796, 142400, 141664 |
| TypeScript module ring | 100 | 18,980 | 1065.9, 1025.5, 1075.8, 1020.7, 1029.6 | 1029.6 | 143016, 143380, 143760, 141560, 142588 |
| TypeScript module ring | 500 | 95,780 | 1229.5, 1226.5, 1231.8, 1214.0, 1183.0 | 1226.5 | 153524, 151960, 153812, 151440, 156404 |

- **Full verification.** Vitest 5.1.2 passed 305 tests across 17 files with both `npm test` (76.77 s) and `npm test -- --maxWorkers=1` (81.47 s). Both runs included all 12 integration tests with dedicated PostgreSQL 16.16 and Redis 7.4.12 services after `npm run db:migrate` applied both migrations. The constrained analyzer replay passed all 51 tests across four files on the same CPU affinity. `npm run lint`, `npm run typecheck`, `npm run format:check`, `npm run build`, the compiled analyzer smoke check in the baseline runner and `git diff --check` exited 0. A separate whitespace check covered the new paths. The production web build prerendered `/`. The test containers, volumes, network and temporary compiler builds were removed. The analyzer read fixtures as data. `README.md` and `PLAN.md` were preserved.
- **Remaining limitations.** The baseline covers parse startup for small fixture modules and does not establish dependency-index latency, public repository capacity, or impact accuracy. Dynamic dispatch and imports, external packages, CommonJS interop and framework-specific route tagging remain outside the measured supported relationships.
- **Files changed.** Added `packages/code-analyzer/test/fixtures/day14/`, the manual labels, fixture tests, compiled test setup and baseline runner under `packages/code-analyzer/test/`. Updated CommonJS uncertainty classification, the existing analyzer test entry points, the queue integration test harness, Vitest configuration and this tracker.

### Day 15 milestone review

- **Compiler initialization.** The Day 11 parser fixtures exercise mixed JS, JSX, TS and TSX, declaration files and Node module extensions. The compiler uses one in-memory tree per request. It prefers root `tsconfig.json`, falls back to `jsconfig.json` when absent, honors in-tree config inheritance and root selection, and inventories sources reached by module resolution. Config and syntax diagnostics carry codes and repository-relative positions. Project references are reported and skipped.
- **Symbol extraction.** Day 12 fixtures cover functions, constructors, methods, accessors, classes, properties, variables and destructured bindings, interfaces, type aliases, enums and namespaces. They verify local ESM exports, overload and scope identity, revision-specific IDs, and UTF-16 ranges with CRLF and non-BMP characters. Syntax-invalid files are accounted for in `symbolFilesSkipped`, including after diagnostic truncation.
- **Cross-file resolution.** Day 13 and Day 14 fixtures cover named, default and namespace ESM imports, local export aliases, named and wildcard re-exports, in-tree aliases and package exports, circular bindings, supported calls and member references, JSX, and type-only use and heritage. Tests verify repository/revision isolation, exact evidence spans and byte-identical output when file order changes. Unavailable modules and symbols, unindexed targets, external packages, ambiguous bindings and runtime expressions carry explicit status and reason without a target.
- **Correctness fixes.** Cross-file constructor sites for async and generator functions had resolved despite their declarations lacking constructor behavior. The resolver now records an unresolved `incompatible-call-target` for those sites and other statically incompatible call forms covered by the regression fixture. Named and default bindings that rely on compiler-synthesized CommonJS exports now report `unsupported-syntax`, including namespace member uses, while the namespace import can still resolve to the in-tree module. The relationship version is `typescript-dependencies-v3`. The language-neutral method signatures and record shape are preserved, with one new generic uncertainty reason. Symbol identity still uses `typescript-symbols-v1`.
- **Isolation and limits.** The virtual host has no repository lookup on disk or the network. Source and configuration are read as data. The worker receives a bounded request with its environment and Node arguments controlled by the analyzer. The fixture suite covers path and tree limits, ignored `.git` and `node_modules` paths, inert repository scripts and plugins, diagnostic truncation, output caps, busy and timeout handling, and slot reuse. The limits remain one concurrent compiler request, a five-second wall deadline, 128 MiB old-generation and 16 MiB young-generation V8 heap, 2,000 paths and 8 MiB selected text, 200 diagnostics, 20,000 symbols or 16 MiB, and 20,000 dependencies or 8 MiB with a 200,000-step binding budget.
- **Measurement validation.** The unmodified Day 14 production export reproduced the saved fixture hash `78f0d7d8e14a2523cd0431b931913575fd3cfa0e29ebbf8b1fd656c00e4e6e1a` and all three saved benchmark input hashes. The accuracy helper now counts repeated labels independently, so an omitted occurrence is counted as a false negative and an extra occurrence as a false positive. The mixed fixture measures declarations and confirmed cross-file sites, with a separate assertion for 12 selected uncertainty sites. The baseline runner uses five fresh Node processes per dataset, with input reading and JSON decoding before the timer. Timing includes public entry-point import, validation, worker startup and compiler parsing with diagnostics. Peak RSS is the whole child process high-water mark. The OS page cache is uncontrolled.
- **Compiled smoke and cold-start replay.** After `npm run build`, `npm exec -- tsx packages/code-analyzer/test/baseline.ts` exited 0. The compiled analyzer returned 13 sources and 56 relationships. It matched 22 symbol labels and 30 confirmed cross-file relationship labels, each with zero false positives and zero false negatives. Fixture precision, recall and F1 were 1.000 for both sets. Reversing input order produced the same result. The output hash for the synthetic Day 14 revision under the updated resolver was `01edca7479bfcfc526d098e1ea683d0c7c83d26ed37ea488e80d2a4317e6e774`. The replay used Node.js 22.22.1 and TypeScript 6.0.3 on Linux 7.0.0-44-generic x86-64, an Intel Core i5-12450H with 12 available logical CPUs, and 6,860 MiB RAM. Timings varied between runs with the same inputs. No performance change was inferred.

| Fixture | Sources | Input text bytes | Elapsed samples (ms) | Median (ms) | Peak RSS samples (KiB) |
|---|---:|---:|---|---:|---|
| Mixed JS/TS/JSX/TSX/CommonJS | 13 | 2,247 | 420.0, 449.6, 383.1, 394.2, 417.5 | 417.5 | 139824, 142108, 142000, 142016, 142992 |
| TypeScript module ring | 100 | 18,980 | 433.3, 405.3, 400.3, 454.1, 455.4 | 433.3 | 144632, 142336, 144572, 143084, 144568 |
| TypeScript module ring | 500 | 95,780 | 521.5, 506.1, 534.5, 504.7, 512.7 | 512.7 | 151972, 152664, 152064, 156292, 152652 |

- **Test reliability.** The analyzer tests continue to use fresh compiled workers and a serial Vitest project. `taskset -c 0,1 npm test -- packages/code-analyzer --maxWorkers=3` passed 54 tests across four files in 28.95 s on two sibling threads of one physical core. The queue retry fixture drains the active worker before observing delay and durable state, then starts a new worker for the next attempt. Removed a setup poll on a job that no test had submitted yet. Its callback fulfilled with `undefined`, so the poll provided no readiness guarantee. The tests check queue states after submission.
- **Local verification.** `npm test` passed 308 tests across 17 files in 45.45 s, including all 12 integration tests with dedicated PostgreSQL 16.16 and Redis 7.4.12 instances. `npm run db:migrate` applied both migrations. The test containers and volumes were removed. `npm run lint`, `npm run typecheck`, `npm run format:check`, `npm run build`, and `git diff --check` exited 0. The web build prerendered `/`. An isolated, engine-strict `npm ci --ignore-scripts --offline` installed 430 packages using a combined local cache and preserved the lockfile. The compiled export in that copy resolved two relationships to a single fixture symbol. Git confirmed `README.md` and `PLAN.md` match their starting versions.
- **Remaining limitations.** The results describe one pinned tree per call. Runtime dispatch and reassignment, dynamic loading, callbacks, reflection, injection, external package internals and CommonJS interop remain outside supported binding. Syntax-invalid files are omitted from symbol and dependency extraction. The compiler excludes standard library loading and installed dependencies and does not report semantic diagnostics. Stable keys may change when declarations move, are renamed, change signature, or exchange positions with indistinguishable declarations. The labelled fixture does not measure whole-repository or impact accuracy. The small fixture benchmarks do not measure dependency-index latency or establish repository capacity.
- **Files changed.** Updated the dependency resolver, binding resolution, uncertainty types, dependency fixtures, label evaluator and tests, worker integration test setup and this tracker.

### Day 16 verification notes

- **Graph construction.** `@impactlens/graph-engine` consumes the normalized file inventory, symbol index and dependency index. The graph identity includes the repository ID, exact commit SHA, both analyzer versions and the configuration hash. Declaration nodes reuse analyzer IDs and stable keys. Module nodes derive a stable key from the repository and path and an ID from that key and the commit. Confirmed relationships point from the dependent to its dependency. An observation ID includes the graph scope, endpoints, relationship type, usage, resolution, evidence kind and UTF-16 offsets. Exact repeats collapse and distinct source sites remain distinct. The graph preserves declaration and evidence spans, type-only usage, and skipped-file metadata. Incoming and outgoing maps include isolated nodes and carry confirmed relationships. Unresolved, external, dynamic and ambiguous observations retain their reasons and source evidence with no target endpoint.
- **Transactional persistence.** Migration `20261201010000_dependency_graph` adds `dependency_graph_revisions`, `source_symbols` for declaration and module nodes, and `dependency_edges` for observations. Composite foreign keys constrain edges to their own graph. Unique indexes cover graph scope, node keys, module paths and observations, including nullable target and reason values. Endpoint and path indexes support scoped lookup. Checks enforce identity, node roles, relationship type and usage, resolution and source coordinates. Declaration metadata uses validated JSON text so escaped JavaScript names round-trip through PostgreSQL. The worker uses batches of 250 rows in a single transaction. Concurrent matching saves reuse one immutable graph, and changed content at the same scope returns `GRAPH_CONFLICT`. A repeatable-read load validates the stored checksum and rebuilds the adjacency maps. Deleting a graph revision cascades to its rows.
- **Limits and isolation.** The graph accepts at most 2,000 module records, 20,000 symbols, 20,000 dependency observations and 32 MiB of serialized records per revision. The store bounds reads and uses a 4.5-second statement timeout and a 15-second transaction timeout. The builder verifies repository and revision identities, paths and endpoint membership against the scoped analysis. It uses analyzer records as data and has no compiler, file or network access at runtime. Tests exercised synthetic Python and Java records through the same contract.
- **Full test suite passed.** With `IMPACTLENS_TEST_DATABASE_URL` and `IMPACTLENS_TEST_REDIS_URL` set to the isolated PostgreSQL 16.16 and Redis 7.4.12 services, `npm test` passed **324 tests across 20 files** in 34.42 seconds. The 16 new tests comprise nine graph unit tests, one compiled analyzer fixture test and six real PostgreSQL integration tests. All 12 existing job integration tests also passed. Graph integration covered batches spanning 511 observations, separate connections, 12 concurrent saves, conflicting writes, revision and repository isolation, empty graphs, invalid references, database rollback and retry, cascade deletion, and detection of partial data.
- **Production and schema checks passed.** `npm run db:generate`, `npm run lint`, `npm run typecheck`, `npm run format:check`, `npm run build` and `git diff --check` exited 0. The web build prerendered `/`. Prisma validation and format checks passed. `npm run db:migrate` applied all three migrations to an empty test database, a repeat deploy reported no pending migrations, and `prisma migrate diff --exit-code` found no schema drift.
- **Compiled smoke check passed.** Node loaded the production analyzer and graph exports and the compiled worker store. The mixed fixture returned 13 sources and 22 symbols. It persisted and reloaded 35 nodes, 36 confirmed edges including five type-only edges, and 20 uncertain observations. Reversing the input order produced identical results. A lookup under a different commit SHA returned no graph.
- **Clean-copy and cleanup checks passed.** An engine-strict `npm ci --ignore-scripts --offline` installed 431 packages from combined local npm caches. With Prisma pointed at the installed schema engine, client generation and the root production build passed in the clean copy. The lockfile stayed byte-identical. Whitespace checks covered all 11 new files. The isolated PostgreSQL and Redis containers, volumes, network and clean-copy directory were removed.
- **Scope and limitations.** Graph persistence is available through the internal worker store for an already analyzed revision. The queue still runs the exact-diff stage. The store requires a caller-supplied configuration hash and preserves the source and resolution evidence emitted by the analyzer. The earlier parser limitations still apply. The limits are per graph and the fixture runs do not measure repository capacity or traversal performance. Day 17 remains `NOT STARTED`.
- **Files changed.** Added the graph-engine workspace and fixtures, the worker graph store and PostgreSQL integration suite, and the graph migration. Updated the Prisma schema, workspace manifests and lockfile, Vitest configuration and this tracker. The Day 16 scope and acceptance documents are preserved. [README.md](README.md) · [PLAN.md](PLAN.md)

### Day 17 verification notes

- **Change mapping.** The worker's `analyzeComparisonImpact` consumes the exact diff and two prebuilt or loaded graphs indexed under the canonical repository URL. It checks both pins and requires matching symbol and dependency analyzer versions. Each revision retains its configuration hash. Positive line ranges intersect half-open declaration spans. When an old hunk touches a declaration with the same stable key on head, the surviving declaration is seeded in head with the old range as evidence, including pure deletions inside the declaration. A touched declaration absent from an indexed head file is traced in base. Added, deleted and renamed files seed their respective module and path-scoped declarations. A text edit also seeds the head module to capture confirmed import impact. Mode-only edits are skipped. Unavailable diff or graph inputs for a changed path produce revision-scoped omissions.
- **Traversal.** The graph engine exports `traceImpact` as `reverse-impact-v1`. It sorts and deduplicates starts by node ID and scans confirmed incoming relationships in canonical edge-ID order. A FIFO processes each distance layer over all eligible edges and all-runtime edges, with a visited set for each. Changed nodes are distance-zero roots. Each affected declaration and file carries a shortest direct or transitive witness. Each step preserves the original edge, its source path and its source span. If the selected shortest path uses a type-only edge, the result also retains the shortest all-runtime witness when one exists. Unresolved, external, dynamic and ambiguous observations remain available with their original evidence. The traversal uses the same normalized graph for TypeScript and the synthetic Python and Java fixture records.
- **Limits and complexity.** PLAN.md specifies the categories of limits. Day 17 sets per-graph maxima of 32 hops, 5,000 distinct visited nodes including roots, 40,000 adjacency inspections across both searches, a 1,000 ms cooperative deadline and a 16 MiB traversal allocation budget. Start input is capped at the graph's 22,000-node capacity. The allocation budget charges retained states and path references while sharing the graph's node and edge data. Callers can lower the traversal budgets. The engine reports each limit it encounters, returns evidence already found and marks unknown roots as incomplete. For `S` supplied start IDs, `V` visited nodes, `E` examined adjacency entries and `L` path-step references copied, traversal takes `O(S log S + V + E + L)` time and `O(S + V + L)` additional space. Mapping indexes both graphs once, sorts changed files and seed IDs, and binary-searches sorted hunk ranges for each relevant declaration.
- **Labelled fixtures and persistence.** The branching, cyclic graph matched all six expected affected declarations and five expected affected files. The comparison fixture matched one affected declaration and three affected files in base, and three affected declarations and four affected files in head. Tests checked path direction, hop counts, source evidence, runtime paths behind type-only shortcuts, multiple roots, edge filters, every budget and byte-identical replay after reordering. PostgreSQL replay restored both graphs through a second connection and matched the in-memory results byte for byte. The existing migrations applied to a fresh database and Prisma reported no schema drift.
- **Full verification.** `npm test` passed **344 tests across 22 files** in 31.74 seconds on Node.js 22.22.1 and Vitest 5.1.2 with PostgreSQL 16.16 and Redis 7.4.12. The 20 new tests include 15 graph tests, four change-mapping tests and one PostgreSQL integration test. All 19 real-service integration tests ran. `npm run lint`, `npm run typecheck`, `npm run format:check`, `npm run build` and `git diff --check` passed. The production web build prerendered `/`.
- **Compiled smoke checks.** The built diff parser, analyzer, graph store and impact engine matched a four-source, two-revision TypeScript fixture. Base retained the removed declaration's runtime caller at distance one. Head reported the surviving declaration's caller and type reference at distance one and its transitive caller at distance two. Source lines matched, an unresolved head observation was retained, and persisted replay matched in-memory output with SHA-256 `3a0fbdfd93611c1416d4e9d302d5ea1a337a0dd68ed2f2414908cd338fcf2da7`. The built web and API returned HTTP 200 locally, the API connected to PostgreSQL, and the built worker connected to Redis and exited 0.
- **Scope and limitations.** Results represent potential impact through confirmed static relationships. Each target gets one representative shortest witness and, when needed, one runtime witness. Direct file impact can come from module import evidence, and line-level changes can overlap several declarations. Stable-key changes can leave a separate base witness. Mapping assumes that Git and the analyzer agree on line numbering. Runtime cutoff positions can vary with scheduling. The memory budget accounts for traversal allocations, and graph loading follows the Day 16 limits. The internal comparison function accepts prepared graphs. Queue orchestration and report delivery remain scheduled for later days. The graph schema, `README.md` and `PLAN.md` were preserved. Day 18 remains `NOT STARTED`.
- **Files changed.** Added the graph traversal and its unit tests, the worker comparison mapper and labelled fixture tests, and the PostgreSQL replay case. Updated the graph package exports and this tracker.

### Day 18 verification notes

- **Express detection.** The route analyzer recognizes top-level registrations on statically bound `express()` and `Router()` instances. It supports Express factory imports and direct CommonJS package bindings, cross-file ESM router and handler bindings, inline callbacks, and flat callback lists. It extracts explicit GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS and `all` registrations. Literal `use` prefixes compose through nested and repeated mounts. Earlier middleware is linked where its prefix and source order establish the relationship. Every registration, mount and callback binding carries a repository-relative half-open UTF-16 source range. [Express Router API](https://expressjs.com/en/5x/api/router/)
- **Next.js detection.** The analyzer reads root or `src/` App Router `route.ts` and `route.js` conventions, including named method exports and explicit re-exports. Pages API routing reads default exports in supported JS and TS files under `pages/api`. Nested `index` files map to their directory URL. App groups are omitted from the URL, private App folders are excluded, and parameter and catch-all templates retain their bracket notation. Pages API method dispatch is represented as unspecified. [App Router handlers](https://nextjs.org/docs/app/api-reference/file-conventions/route) · [Pages API routes](https://nextjs.org/docs/pages/building-your-application/routing/api-routes) · [Dynamic segments](https://nextjs.org/docs/app/api-reference/file-conventions/dynamic-routes)
- **Graph and impact evidence.** The language-neutral `RouteAnalyzer.identifyRoutes` returns a revision-scoped `PUBLIC_ENTRYPOINT` catalogue with handler and middleware symbol IDs and separate observations. The route-aware symbol version `typescript-route-symbols-v1` indexes inline Express callbacks so graph traversal can reach their bodies. The existing parse, symbol and dependency entry points retain their prior output. The worker's `analyzeComparisonRouteImpact` validates both inventories against their pinned graphs and projects Day 17's runtime witnesses onto the bound handlers. It keeps one deterministic handler witness per endpoint plus registration edits and their revision sides. It retains base evidence for removals and carries old-only registration edits to surviving head endpoints. Git rename pairs preserve a same-path Express endpoint across registration file moves and retain both URLs when a Next.js move changes its file-derived path. The graph store can reload the dependency evidence used by this stage.
- **Uncertainty and limits.** Dynamic path and method expressions, unresolved callbacks or mount targets, ambiguous registrations, mount cycles and unmounted routers have explicit source observations. Known paths can carry resolved callbacks alongside unresolved ones. Duplicate registrations with indistinguishable paths are recorded as ambiguous. A replacement with dynamic evidence can leave a former endpoint indeterminate. Extraction stays inside the existing read-only compiler worker and its input, heap, deadline and concurrency limits. Route work uses the 200,000-step binding budget, caps output at 4,000 records or 4 MiB and bounds mount chains to 32 links. An over-limit request returns `PARSER_LIMIT`. Day 17's reverse BFS limits and truncation evidence still apply.
- **Labelled verification.** On the 14-file Express and Next.js fixture, the analyzer matched all 15 manually labelled route rows, including registration lines and ordered callback identities, and all nine uncertainty observations. The two-revision fixture matched all three expected base removals and nine expected head impacts, with no extra findings. The checks covered shared handlers, direct and transitive runtime paths, middleware-only impact, file and inline registration deletion, renames, and source evidence pinned to both revisions. Reversed input and diff order reproduced the results. Additional cases exercised dynamic paths and bindings, ambiguous Next.js files, type-only dependencies, traversal limits, route expansion limits, compiler slot reuse and foreign revision rejection.
- **Full verification.** `npm test` passed **354 tests across 24 files** in 43.58 seconds with Node.js 22.22.1 and Vitest 5.1.2. This includes ten new route tests and all 19 real-service integration tests using isolated PostgreSQL 16.16 and Redis 7.4.12. `npm run db:migrate` applied all three migrations to the test database. `npm run lint`, `npm run typecheck`, `npm run format:check`, `npm run build` and `git diff --check` exited 0. A separate Git whitespace check covered the 22 new paths. The production web build prerendered `/`.
- **Compiled smoke checks.** The production analyzer identified 15 base and 13 head registrations. The compiled worker reproduced all three removals and nine head impacts after reloading both pinned dependency graphs through a second PostgreSQL connection. A lookup at an unrelated SHA returned no graph. The compiled route impact replay produced SHA-256 `531ccc3f109f565fe8fbb0c1eaa36eda72183633717ba0750664435e9dd3f50a`. The built API reached PostgreSQL and returned HTTP 200 at `/health`. The built web returned HTTP 200 at `/`. The worker connected to Redis and exited 0.
- **Scope and limitations.** The catalogue reflects supported static conventions. Express path expressions, regex and array patterns, callback wrappers and registrars, runtime method overrides and cross-file CommonJS router wiring remain outside the resolved patterns. Middleware registration order across modules and coverage of only part of a parameterized path remain uncertain. Next.js routing uses default file conventions and explicit exports. Custom config, rewrites, implicit methods and request-method logic inside Pages handlers are outside this milestone. Removed endpoints are inferred from the supported catalogue and relevant diff evidence. Report persistence and serving remain Day 19 work and are **NOT STARTED**.
- **Files changed.** Added route collection and normalized contracts in `packages/code-analyzer`, the endpoint mapper in `apps/worker/src/comparison-route-impact.ts`, and the Day 18 fixtures and tests. Updated the compiler entry points, Vitest project configuration and this tracker.

### Day 19 verification notes

- **Pipeline.** New submissions use `impact-analysis-v1`. The worker fetches the pinned commits once into the existing bare Git workspace, computes the exact diff, and reads regular blobs from both bounded tree manifests in validated object-ID batches. The workspace is cleaned before compiler analysis. The worker runs the existing language-neutral route analyzer contract, builds a dependency graph for each pin, maps changes, traverses confirmed dependencies and projects endpoint impact. Equal pins reuse one source and compiler result. Only static Git, compiler and graph operations inspect repository data.
- **Report contract.** `GET /api/v1/analyses/:id` returns `impact-report-v1` under `result` for a completed current run. The payload records the run ID, repository URL, exact SHAs, analyzer and configuration identities, changed files with Git ranges, changed modules and symbols, affected files and symbols, and affected endpoints. File and symbol findings describe distance, direct or transitive impact, the shortest path and a separate shortest runtime path when a type-only shortcut exists. Paths reference revision-local node and edge evidence. Each revision provides a GitHub blob URL prefix so a segment-encoded path and line fragment link to the exact evidence. Deleted declarations, removed endpoint registrations and their witnesses use the base pin. Per-revision summaries count actual findings and avoid merging base and head evidence.
- **Coverage and limits.** The report separates unresolved, external, dynamic and ambiguous observations. It records unsupported changes, relevant source omissions, syntax and configuration diagnostics, unavailable analyzer stages and traversal budgets hit. `complete` describes completion of the supported static steps. `exactDiffComplete` describes changed-path accounting. Type-only witnesses from incomplete graph coverage or traversal carry `runtime-unconfirmed` when there is no confirmed runtime path. Candidate removals are downgraded to indeterminate when supported head source coverage is incomplete. Compiler and graph resource limits can produce a partial report with available evidence. Exact Git failures use the existing sanitized job errors. Reports over 32 MiB produce a terminal `REPORT_LIMIT` error. The existing JS/TS and framework coverage limits still apply.
- **Atomic publication.** The worker writes canonical report JSON as text inside the existing PostgreSQL result object to round-trip source-derived NULs and unpaired UTF-16 values. The API decodes it for clients. The existing attempt-token update publishes the report and terminal status in one write before acknowledging BullMQ. A stale token cannot publish a report. A lost completion response can replay the saved result. Legacy `exact-diff-v1` jobs remain readable and can finish through the exact-diff processor under their original IDs.
- **Labelled verification.** The fixture matched two changed files, two base changed symbols and three head changed symbols. It matched one base dependent and four head dependents, including a type-only alias. The removed Next.js endpoint retained its base registration, and the surviving endpoint traced three runtime calls with exact source lines. The report matched the four uncertainty classes and counts. Tests covered byte-identical replay after input reordering, a longer runtime path behind a type-only shortcut, traversal truncation, compiler limits, invalid and unsupported files, and malformed Git blob batches.
- **Full verification.** `npm test` passed **366 tests across 26 files** in 54.90 seconds on Node.js 22.22.1 and Vitest 5.1.2. The 12 new tests comprise seven report tests, three source-boundary tests and two real-service integration tests. All 21 real-service integration tests ran on isolated PostgreSQL 16.16 and Redis 7.4.12. The production build, lint, typecheck, format and Git whitespace checks passed. The web build prerendered `/`. The three existing migrations applied to the isolated database.
- **Compiled smoke checks.** The compiled Git pipeline reported the one-line `README` modification between the documented `octocat/hello-world` pins and marked its unsupported-source omission. A compiled TS fixture produced a complete report with a two-hop endpoint witness and identical bytes after input reordering. The built API returned that saved report at its pinned run ID with SHA-256 `e69e2945f8941a303278b7baf6cabfd8f63595f363f49f0295c242edde74831a`. The built website and API health route returned HTTP 200. The built worker connected to Redis and exited 0 in probe mode.
- **Clean setup and cleanup.** Engine-strict `npm ci --ignore-scripts --offline` installed 431 packages from local caches in an isolated copy. Prisma client generation and the production build passed and the lockfile stayed byte-identical. Prisma validated the schema, a second migration deploy found no pending migrations, and the schema diff found no drift. A separate Git check covered whitespace in all six new files. The isolated services and temporary verification files were removed.
- **Files and scope.** Added the pinned source reader, worker analysis pipeline, report projection and labelled fixtures. Updated worker dispatch, shared analysis identity and response handling, integration tests, workspace dependencies and Vitest configuration. `README.md` and `PLAN.md` were preserved. Day 20 is **NOT STARTED**.

## 7. Update rules

1. Update `PROGRESS.md` whenever a feature or sub-feature is completed—not only at the end of a milestone.
2. Update the daily log after each development day.
3. Mark `DONE` only when implementation and relevant acceptance checks pass.
4. Include real command output or test evidence for important completion claims.
5. If work is incomplete, leave it `IN PROGRESS` or `BLOCKED`.
6. Never invent benchmark results, test results, or completed features.
7. Keep the next action specific and small enough for the next Codex session.
8. Do not change the agreed project scope without recording the reason in the decisions table.
