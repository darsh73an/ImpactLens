# ImpactLens — Progress Tracker

> Living implementation tracker. Update this file whenever a feature, sub-feature, milestone, or development session is completed.

## Current project status

- **Overall status:** IN PROGRESS
- **Current day:** Day 5 of 30
- **Current milestone:** M0 — Project foundation
- **Current feature:** Foundation tests and CI. Local verification passed. The GitHub-hosted workflow run is pending.
- **Next action:** Verify the GitHub-hosted CI result once the Day 5 workflow is published to GitHub.
- **Last updated:** 2026-11-30

Do not mark a feature complete just because Codex generated code. Mark it `DONE` only after the acceptance criteria and relevant checks pass.

## Status definitions

- `NOT STARTED` — no implementation work has begun.
- `IN PROGRESS` — implementation is underway.
- `BLOCKED` — work cannot continue until a blocker is resolved.
- `DONE` — implementation, tests, and acceptance criteria are complete.
- `DEFERRED` — intentionally moved out of the current project scope.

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
| F07 | Redis and BullMQ setup | DONE | Redis returned `PONG`. The worker logged `redis_connected` and `started` in development and compiled runs. The compiled probe closed its connections and exited 0. Job processing is scheduled for Day 10. |
| F08 | ESLint, Prettier, Vitest and root scripts | DONE | Day 5 passed lint, format check, typecheck for all four workspaces and production builds for web, API and worker. Vitest 5.1.2 passed all 32 tests across six files. |
| F09 | Docker Compose and `.env.example` | DONE | Docker Server 29.1.3 was reachable. Compose validation, startup and shutdown passed. Both containers reached `healthy`, and data survived a down/up cycle. Git excludes actual environment files and includes both templates. |
| F10 | GitHub Actions CI | BLOCKED | `actionlint` 1.7.12 passed, both pinned action manifests resolved, and every workflow shell step passed locally in a clean copy. The first GitHub-hosted run requires publication of the working-tree workflow. |
| F11 | GitHub App installation and repository connection | NOT STARTED | |
| F12 | GitHub webhook signature verification | NOT STARTED | |
| F13 | Webhook delivery deduplication | NOT STARTED | |
| F14 | Pull-request metadata and base/head SHA retrieval | NOT STARTED | |
| F15 | Changed-file and diff retrieval | NOT STARTED | |
| F16 | Idempotent analysis job creation and retries | NOT STARTED | |
| F17 | TypeScript Compiler API integration | NOT STARTED | |
| F18 | JavaScript parsing through `allowJs` | NOT STARTED | |
| F19 | Function, method, class and interface extraction | NOT STARTED | |
| F20 | Import/export extraction and supported reference resolution | NOT STARTED | |
| F21 | Revision-aware symbol identity and source locations | NOT STARTED | |
| F22 | Typed dependency-edge model and provenance | NOT STARTED | |
| F23 | In-memory adjacency graph | NOT STARTED | |
| F24 | Bounded reverse-BFS impact analysis | NOT STARTED | |
| F25 | Direct/transitive impact paths and uncertainty reporting | NOT STARTED | |
| F26 | Express route and entry-point detection | NOT STARTED | |
| F27 | Next.js route and entry-point detection | NOT STARTED | |
| F28 | GitHub Check Run publishing | NOT STARTED | |
| F29 | Idempotent pull-request summary comment | NOT STARTED | |
| F30 | Change complexity risk factor | NOT STARTED | |
| F31 | Dependency impact risk factor | NOT STARTED | |
| F32 | Test evidence gap and contract impact factors | NOT STARTED | |
| F33 | Missing-factor weight normalization and evidence coverage | NOT STARTED | |
| F34 | Confirmed severity-floor rules | NOT STARTED | |
| F35 | Test-file discovery and test recommendations | NOT STARTED | |
| F36 | Repository and pull-request dashboard | NOT STARTED | |
| F37 | Interactive dependency graph with React Flow | NOT STARTED | |
| F38 | Risk breakdown and test recommendation UI | NOT STARTED | |
| F39 | Base-branch snapshot creation and lookup | NOT STARTED | |
| F40 | Incremental graph update and invalidation | NOT STARTED | |
| F41 | Safe full-index fallback | NOT STARTED | |
| F42 | Graph storage and analysis benchmarks | NOT STARTED | |
| F43 | Security, integration and end-to-end test coverage | NOT STARTED | |
| F44 | Optional evidence-grounded AI explanations | NOT STARTED | |
| F45 | Final demo, documentation and measured resume evidence | NOT STARTED | |

---

## 2. Milestone tracker

| Milestone | Scope | Status | Acceptance evidence |
|---|---|---|---|
| M0 | Project foundation and CI | BLOCKED | The clean install and all local quality, build and runtime checks passed. PostgreSQL and Redis were healthy, Prisma migrated a fresh database without drift, the built web and API returned HTTP 200, and the built worker connected to Redis. The GitHub-hosted CI result is pending. |
| M1 | GitHub App and PR event pipeline | NOT STARTED | Test PR creates one valid, deduplicated analysis job |
| M2 | JS/TS parser and symbol index | NOT STARTED | Parser fixtures pass for supported constructs |
| M3 | Dependency graph, impact analysis and GitHub feedback | NOT STARTED | Known changes produce correct evidence paths and PR feedback |
| M4 | Risk engine and test recommendations | NOT STARTED | Scoring edge cases pass and recommendations show evidence |
| M5 | Dashboard and incremental indexing | NOT STARTED | Dashboard shows correct head SHA; snapshot reuse and fallback are tested |
| M6 | Optional AI, final validation and demo | NOT STARTED | AI is optional; benchmarks and demo are reproducible |

---

## 3. Daily log

Update the relevant row at the end of each development day. The detailed objectives and acceptance criteria for each day are in `PLAN.md`.

| Day | Focus | Status | What was actually completed / evidence |
|---:|---|---|---|
| 1 | Inspect environment and create monorepo skeleton | DONE | Verified the toolchain and Git root, `main`, and `origin`. Created four private npm workspaces with zero external dependencies. Root install and clean install passed. |
| 2 | TypeScript, linting, formatting and shared package | DONE | `npm install` and fresh-copy `npm ci` passed with engine checks enabled. Typecheck, lint, format check, shared type resolution, and `git diff --check` passed. Test and build placeholders exited 1 with their pending messages. |
| 3 | Web, API and worker application scaffolds | DONE | Fresh-copy `npm ci` preserved the lockfile. Lint, typecheck, format check, build, and `git diff --check` passed. Web and API returned HTTP 200, worker logged startup, and temporary processes were stopped. |
| 4 | PostgreSQL, Redis, Prisma and Docker Compose | DONE | Both services were healthy, data survived container recreation, Prisma migrated an empty database without drift, the API reached PostgreSQL, and the worker reached Redis. Dependency, quality, build and Git checks passed. |
| 5 | Tests, CI and foundation checkpoint | BLOCKED | Clean `npm ci` preserved the lockfile. All workflow commands passed locally, including 32 tests. Compose and all three built-app smoke checks passed. The GitHub-hosted CI result is the remaining acceptance check. |
| 6 | GitHub App setup | NOT STARTED | |
| 7 | Installation callback and repository connection | NOT STARTED | |
| 8 | Webhook verification and deduplication | NOT STARTED | |
| 9 | PR metadata and diff retrieval | NOT STARTED | |
| 10 | Queue, retries and GitHub integration checkpoint | NOT STARTED | |
| 11 | TypeScript Compiler API integration | NOT STARTED | |
| 12 | Symbol extraction | NOT STARTED | |
| 13 | Import and reference resolution | NOT STARTED | |
| 14 | Parser fixtures and performance baseline | NOT STARTED | |
| 15 | Parser milestone review | NOT STARTED | |
| 16 | Dependency graph persistence | NOT STARTED | |
| 17 | Reverse-BFS impact analysis | NOT STARTED | |
| 18 | Route and entry-point tagging | NOT STARTED | |
| 19 | GitHub Check Run and PR summary | NOT STARTED | |
| 20 | Impact milestone review | NOT STARTED | |
| 21 | Deterministic risk factors | NOT STARTED | |
| 22 | Missing-data normalization and severity rules | NOT STARTED | |
| 23 | Test discovery and ranking | NOT STARTED | |
| 24 | Dashboard foundation | NOT STARTED | |
| 25 | Interactive graph and dashboard checkpoint | NOT STARTED | |
| 26 | Base-branch snapshot design | NOT STARTED | |
| 27 | Incremental update and fallback | NOT STARTED | |
| 28 | Graph storage and analysis benchmarks | NOT STARTED | |
| 29 | Security and end-to-end validation | NOT STARTED | |
| 30 | Final review, demo and resume evidence | NOT STARTED | |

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
- [ ] The GitHub-hosted CI workflow passes.

### GitHub integration

- [ ] Invalid webhook signatures are rejected.
- [ ] Duplicate delivery IDs do not create duplicate logical jobs.
- [ ] Base and head SHAs are persisted.
- [ ] Changed files are retrieved correctly.
- [ ] Old-head analysis cannot overwrite current results.
- [ ] PR summary comment is updated rather than duplicated.

### Code analysis

- [ ] Parser fixtures cover supported JS/TS syntax.
- [ ] Symbol identities distinguish same-name declarations.
- [ ] Source locations are correct.
- [ ] Unresolved and dynamic references are reported.
- [ ] Graph traversal handles cycles and respects limits.
- [ ] Impact results include evidence paths.

### Risk and test intelligence

- [ ] Same inputs and model version produce the same risk score.
- [ ] Missing factors are not silently treated as zero.
- [ ] Evidence coverage is displayed separately.
- [ ] Uncertain evidence does not trigger confirmed severity overrides.
- [ ] Test recommendations explain why each test was selected.
- [ ] Recommendations are not misrepresented as executed tests.

### Dashboard and incremental analysis

- [ ] Dashboard shows the exact analyzed head SHA.
- [ ] Graph displays changed and affected symbols.
- [ ] Snapshot identity includes repository, commit, analyzer version and config hash.
- [ ] Incremental results match full-index results on controlled fixtures.
- [ ] Unsafe incremental cases fall back to full indexing.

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
- **Remaining blocker.** The workflow exists in the uncommitted working tree. A GitHub-hosted run requires publishing the workflow, so the Day 5 and M0 checkpoints remain blocked on hosted CI.

## 7. Update rules

1. Update `PROGRESS.md` whenever a feature or sub-feature is completed—not only at the end of a milestone.
2. Update the daily log after each development day.
3. Mark `DONE` only when implementation and relevant acceptance checks pass.
4. Include real command output or test evidence for important completion claims.
5. If work is incomplete, leave it `IN PROGRESS` or `BLOCKED`.
6. Never invent benchmark results, test results, or completed features.
7. Keep the next action specific and small enough for the next Codex session.
8. Do not change the agreed project scope without recording the reason in the decisions table.
