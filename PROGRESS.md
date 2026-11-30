# ImpactLens — Progress Tracker

> Living implementation tracker. Update this file whenever a feature, sub-feature, milestone, or development session is completed.

## Current project status

- **Overall status:** IN PROGRESS
- **Current day:** Day 2 of 30
- **Current milestone:** M0 — Project foundation
- **Current feature:** TypeScript and code-quality tooling (DONE)
- **Next action:** Review the Day 2 checkpoint before starting Day 3.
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
| F02 | Strict TypeScript configuration and shared types | DONE | `npm run typecheck` exited 0. `--traceResolution` matched the `types` export and resolved the API import to `packages/shared/src/index.ts`. `npm ls --depth=0` showed the API dependency linked to the local shared workspace. |
| F03 | Next.js web application scaffold | NOT STARTED | |
| F04 | Express API scaffold and health endpoint | NOT STARTED | |
| F05 | Background worker scaffold | NOT STARTED | |
| F06 | PostgreSQL, Prisma and migrations | NOT STARTED | |
| F07 | Redis and BullMQ setup | NOT STARTED | |
| F08 | ESLint, Prettier, Vitest and root scripts | IN PROGRESS | Day 2 lint, format, and format check exited 0. All six root scripts are in place. `npm test` and `npm run build` each printed their pending message and exited 1. Application builds are scheduled for Day 3 and Vitest is scheduled for Day 5. |
| F09 | Docker Compose and `.env.example` | NOT STARTED | |
| F10 | GitHub Actions CI | NOT STARTED | |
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
| M0 | Project foundation and CI | IN PROGRESS | Day 1 workspace install, clean install, and Git checks passed. Day 2 clean install, strict typecheck, workspace import, lint, and formatting checks passed. Application runtimes, services, tests, and CI are scheduled for Days 3–5. |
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
| 3 | Web, API and worker application scaffolds | NOT STARTED | |
| 4 | PostgreSQL, Redis, Prisma and Docker Compose | NOT STARTED | |
| 5 | Tests, CI and foundation checkpoint | NOT STARTED | |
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
- [ ] Docker Compose starts PostgreSQL and Redis.
- [ ] Database migrations run successfully.
- [ ] Web application starts.
- [ ] API starts and health endpoint responds.
- [ ] Worker starts and connects to Redis.
- [ ] Typecheck, lint, format check, tests and build pass.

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

## 7. Update rules

1. Update `PROGRESS.md` whenever a feature or sub-feature is completed—not only at the end of a milestone.
2. Update the daily log after each development day.
3. Mark `DONE` only when implementation and relevant acceptance checks pass.
4. Include real command output or test evidence for important completion claims.
5. If work is incomplete, leave it `IN PROGRESS` or `BLOCKED`.
6. Never invent benchmark results, test results, or completed features.
7. Keep the next action specific and small enough for the next Codex session.
8. Do not change the agreed project scope without recording the reason in the decisions table.
