# ImpactLens

### Intelligent Code Change Impact Analyzer

> See which parts of a codebase a change could affect.

**ImpactLens** is a placement-focused application designed to compare two manually selected revisions of a public GitHub repository. The planned analyzer maps supported JavaScript and TypeScript dependencies, identifies potentially affected components, recommends regression tests, and explains the factors behind a change-risk score.

The project focuses on a practical engineering problem: a small code change can affect functions, routes, modules, and tests that are not obvious from the changed lines alone.

> **Project status:** The Next.js, Express, and worker scaffolds, local PostgreSQL and Redis setup, Prisma migrations, and automated local checks are implemented. Public repository comparison and the analysis dashboard are planned. [Progress tracker](PROGRESS.md)

---

## 1. Problem statement

A developer changes a shared function, class, or module. Other parts of the application may depend on it, but those relationships are not always visible during pull-request review.

For example, changing an authentication function may affect middleware, API routes, controllers, and integration tests. Reviewing only the changed file may not reveal the full set of potential downstream effects.

ImpactLens aims to make those relationships visible and help reviewers decide what deserves additional attention.

## 2. Proposed solution

1. Enter an HTTPS URL for a public GitHub repository and select a base and head revision by branch, tag, or commit SHA.
2. Resolve both selections to exact commits and compare their file trees.
3. Parse supported JavaScript and TypeScript source files, including unchanged files needed to trace dependents.
4. Extract symbols and supported references to build a directed dependency graph.
5. Trace the impact of changed symbols on callers, routes, and tests.
6. Rank relevant regression tests and calculate an explainable risk score.
7. Inspect the report and dependency paths in the local dashboard.

Static analysis cannot discover every runtime relationship. A risk score summarizes the available evidence about a change.

## 3. Project goals

- Show which code symbols may be affected by a change between revisions.
- Explain each impact through a traceable dependency path.
- Identify relevant tests and potential test-coverage gaps.
- Highlight affected application entry points where supported.
- Provide deterministic, explainable risk factors.
- Make findings reproducible by recording the exact revisions and analyzer version.
- Measure analysis accuracy and performance using reproducible fixtures.

## 4. Scope and non-goals

### In scope

- Manual public GitHub repository URL entry, revision selection, and commit comparison.
- JavaScript and TypeScript analysis for the initial version.
- Symbol extraction and supported dependency resolution.
- Dependency graph construction and reverse traversal.
- Basic Express and Next.js route/entry-point tagging.
- Test-file discovery and test recommendations.
- Explainable risk scoring.
- Dashboard with an interactive dependency graph.
- Optional evidence-grounded AI explanations.

GitHub is the public source for read-only analysis and the place where the owner publishes ImpactLens manually. Development, testing, and demos run locally.

### Outside the current scope

- GitHub Apps, webhooks, automated Check Runs and PR comments, and hosted CI/CD.
- Private repository access and application account onboarding.

- Supporting every programming language.
- Guaranteeing complete runtime dependency discovery.
- Executing repository scripts, installing repository dependencies, or running untrusted code in ImpactLens workers.
- Replacing code review, compilers, test runners, or security scanners.
- Automatically changing or merging source code.
- Building a large enterprise microservices platform.

---

## 5. Main features

### A. Manual public repository comparison

- Enter the public repository URL and the base and head revisions from that repository.
- Resolve each revision to an immutable commit SHA and store both SHAs with the report.
- Identify added, modified, deleted, and renamed files between the selected trees.
- Submit comparisons manually and keep analysis history by revision pair.

### B. JavaScript and TypeScript code analysis

- Use the TypeScript Compiler API as the single parser/semantic-analysis foundation for JavaScript and TypeScript in the initial version.
- Parse JavaScript through TypeScript's `allowJs` support.
- Extract functions, methods, classes, interfaces, imports, and exports.
- Resolve supported symbol references.
- Record source locations and resolution status.
- Report dynamic or unresolved relationships instead of guessing.

Tree-sitter is not used alongside the TypeScript Compiler API for JavaScript/TypeScript in the initial version. It may be considered later if additional languages are added.

### C. Dependency and impact analysis

- Build a directed graph of code symbols and relationships.
- Identify symbols changed between the selected revisions.
- Use reverse breadth-first traversal to find potential callers and dependents.
- Separate direct from transitive impact.
- Display the dependency path behind each affected symbol.
- Detect cycles and prevent unbounded traversal.
- Track confidence and provenance for graph edges.
- Apply basic route/entry-point tagging for supported Express and Next.js patterns.

### D. Risk assessment

- Measure change complexity.
- Measure dependency impact and affected entry points.
- Consider test evidence and API/schema contract changes.
- Re-normalize available factor weights when a factor is unavailable.
- Apply explicit severity floors for confirmed high-impact changes.
- Show the score, contributing factors, evidence, and confidence/completeness.
- Version the scoring model.

### E. Test intelligence

- Discover common test-file patterns such as `*.test.ts` and `*.spec.ts`.
- Identify tests that import or reference changed and affected symbols.
- Use coverage data if it is available.
- Rank candidate tests by relevance and evidence.
- Report possible test gaps.
- Clearly distinguish recommended tests from tests that were actually executed.

ImpactLens recommends tests; its analysis worker does not execute untrusted repository test commands.

### F. Dashboard and comparison report

- Public repository URL and exact analyzed base and head SHAs.
- Analysis status and history, with changed and affected symbols.
- Interactive dependency graph using React Flow and direct and transitive evidence paths.
- Risk factors, evidence coverage, and ranked regression test recommendations.
- Links to source lines at the commit where each finding was observed.

### G. Optional AI explanation assistant

- Summarize the deterministic analysis.
- Explain why a component is considered affected.
- Suggest additional tests based on supplied evidence.
- Explain risk factors and known limitations.
- Cite symbol IDs, dependency paths, and source locations from the analysis result.

AI is an optional read-only explanation layer. It cannot create authoritative dependency edges, change the deterministic risk score, or claim that tests were executed when they were not.

---

## 6. How ImpactLens will work

```mermaid
flowchart TD
    A[Select public repository and two revisions] --> B[Local Express API]
    B --> C[Validate input and resolve commit SHAs]
    C --> D[Redis and BullMQ]
    D --> E[Analysis worker]
    E --> F[Read source trees and compare commits]
    F --> G[TypeScript Compiler API]
    G --> H[Build dependency graph and trace impact]
    H --> I[Rank regression tests and score risk]
    I --> J[(PostgreSQL)]
    J --> K[Next.js dashboard]
```

### Example

Suppose the selected revisions differ in this function.

```ts
// authService.ts
export function validateToken(token: string) {
  // changed implementation
}
```

The dependency graph may show:

```text
validateToken()
      |
      v
authMiddleware()
      |
      v
userController()
      |
      v
POST /api/users
      |
      v
user.integration.test.ts
```

ImpactLens should report this as a potential impact path, with links to the relevant source locations. The report must distinguish statically resolved relationships from uncertain ones.

---

## 7. Technology stack

| Area | Technology | Purpose |
|---|---|---|
| Frontend | Next.js, React, TypeScript | Dashboard |
| UI | Tailwind CSS, shadcn/ui | Interface components |
| Graph UI | React Flow | Dependency visualization |
| Backend | Node.js, Express, TypeScript | Local REST API |
| Repository input | Git | Read and compare selected public commits |
| JS/TS analysis | TypeScript Compiler API | Parsing and semantic analysis |
| Database | PostgreSQL | Repositories, revisions, symbols, edges, and reports |
| ORM | Prisma | Typed database access and migrations |
| Queue | Redis, BullMQ | Asynchronous analysis jobs |
| Validation | Zod | Runtime input validation |
| Testing | Vitest, Supertest, Playwright | Unit, API, and browser tests |
| Benchmarking | k6 and custom fixtures | Performance and load measurement |
| Infrastructure | Docker Compose | Local PostgreSQL and Redis |

### Technology decisions

- **No dual parser for JS/TS:** use the TypeScript Compiler API for JavaScript and TypeScript. Consider Tree-sitter only when adding other languages.
- **No graph database initially:** use PostgreSQL and in-memory adjacency maps. Benchmark before adding a separate graph database.
- **No microservices or Kubernetes initially:** keep the web app, API, and worker as clearly separated applications in one repository.
- **No repository code execution:** analysis is static and read-only.

---

## 8. Architecture and graph storage

The planned analyzer will persist repository metadata, symbols, dependency edges, and analysis results in PostgreSQL. The worker will load the relevant graph into memory and perform bounded reverse breadth-first traversal.

If benchmarks justify reusing previously analyzed base revisions, snapshots will use `(repository_id, commit_sha, analyzer_version, config_hash)` as their key.

The snapshot contains extracted symbol metadata and graph adjacency data. It is not a serialized TypeScript `Program`; compiler state may need to be rebuilt for semantic resolution.

A later optimization may store a compressed adjacency-list snapshot and load it into worker memory. This should be introduced only after comparing:

- PostgreSQL relational graph queries.
- In-memory traversal from relational data.
- Compressed snapshot loading and traversal.

Do not assume a particular graph size, database bottleneck, or traversal time without benchmarks.

---

## 9. Risk scoring methodology

The initial model uses measurable factors:

- `C`: change complexity.
- `D`: dependency impact.
- `T`: test evidence gap.
- `A`: API or database contract impact.
- `H`: historical failure signal, only when reliable data exists.

Initial weights:

`C = 0.30, D = 0.25, T = 0.20, A = 0.15, H = 0.10`

For available factors, calculate:

`Risk = sum(weight_i * score_i) / sum(weight_i for available factors)`

Each factor score is normalized to 0–100. Missing factors are excluded from the denominator, not silently treated as zero.

Also calculate:

`Evidence coverage = sum(weights of available factors) / sum(all configured weights)`

Display evidence coverage separately from risk. A high score with partial evidence must be visibly marked as partial.

### Severity guardrails

A weighted average must not hide a confirmed severe change. Proposed rules:

- A confirmed breaking public API contract change enforces at least **High** risk.
- A confirmed destructive schema change enforces at least **High** risk.
- A configurable number of high-confidence affected public entry points may enforce at least **High** risk.
- Uncertain or unresolved evidence must not trigger a confirmed-severity override.

Initial labels:

| Score | Label |
|---:|---|
| 0–29 | Low |
| 30–49 | Moderate |
| 50–74 | High |
| 75–100 | Critical |

Weights, thresholds, and guardrails are initial design choices. Validate them against labelled examples before drawing conclusions about scoring quality.

---

## 10. Performance and quality metrics

Publish actual measured values only. Useful metrics include:

| Metric | What it measures |
|---|---|
| Impact precision | Correct affected-symbol predictions / all predicted affected symbols |
| Impact recall | Correct affected-symbol predictions / all known affected symbols |
| F1 score | Balance between precision and recall |
| Analysis latency | Time from accepted job to completed report |
| Queue delay | Time waiting before a worker starts |
| Index reuse rate | Comparisons that reuse a compatible base snapshot, if snapshotting is added |
| Test reduction | Tests avoided compared with a baseline, alongside missed-failure rate |
| Repository capacity | Files and symbols processed in a documented environment |
| Worker memory | Peak memory used by an analysis job |
| Job reliability | Successful, retried, and failed analysis jobs |

Benchmark against labelled sample repositories and record hardware, commit SHAs, analyzer version, cache state, and dataset methodology.

---

## 11. Security

- Accept canonical HTTPS URLs for public repositories on `github.com`. Reject credentials in URLs and keep requests within the supported host.
- Treat source trees as read-only and resolve user-supplied revisions to immutable commits.
- Keep the planned analysis API local to the developer's machine.
- Treat repository source, comments, and configuration as untrusted input.
- Do not run `npm install`, repository scripts, build commands, or tests in analysis workers.
- Apply file-count, size, memory, CPU, and time limits.
- Prevent path traversal when reading repository files.
- Keep repository contents and local database credentials out of logs.
- Define repository data retention and deletion behavior.
- Treat AI providers as external data processors and send only necessary evidence.

---

## 12. Project structure

The following is the planned structure. Keep it aligned with the actual repository as implementation progresses.

```text
impactlens/
├── apps/
│   ├── web/                  # Next.js dashboard
│   ├── api/                  # Express API for local analysis submissions
│   └── worker/               # Background analysis worker
├── packages/
│   ├── code-analyzer/        # TypeScript Compiler API integration
│   ├── symbol-index/         # Symbol extraction and resolution
│   ├── graph-engine/         # Dependency graph and traversal
│   ├── impact-engine/        # Changed-symbol impact analysis
│   ├── risk-engine/          # Deterministic risk scoring
│   ├── test-engine/          # Test discovery and recommendations
│   ├── repository-source/    # Public Git repository and revision input
│   └── shared/               # Shared types and validation
├── docs/
│   ├── architecture.md
│   ├── database.md
│   └── analysis-methodology.md
├── infrastructure/
├── docker-compose.yml
├── package.json
├── .env.example
├── README.md
└── PLAN.md
```

---

## 13. Local development

Use Node.js as specified in `package.json`, npm, and Docker with the Compose plugin. From the repository root, install dependencies, generate the Prisma client, and create a local environment file if one does not exist.

```bash
npm ci
npm run db:generate
test -e .env || cp .env.example .env
```

Replace both occurrences of `replace-with-local-password` in `.env` with the same local password. If the password has URL-reserved characters, percent-encode them in `DATABASE_URL`. Start the services and apply the existing migration.

```bash
npm run infra:up
npm run db:migrate
```

Run the web app and API in separate terminals using `npm run dev -w @impactlens/web` and `npm run dev -w @impactlens/api`. Open `http://localhost:3000` for the web scaffold and `http://localhost:3001/health` for the API health response. The worker scaffold currently checks Redis and exits. To run that check against the local services, use `npm run build -w @impactlens/worker` followed by `npm run start -w @impactlens/worker`.

Run the local checks before publishing source changes.

```bash
npm run lint
npm run format:check
npm run typecheck
npm test
npm run build
```

Stop the development servers with Ctrl+C and run `npm run infra:down` to stop PostgreSQL and Redis while retaining their named volumes.

## 14. Testing strategy

The current Vitest suite covers the application scaffolds and their configuration. The following checks are planned for the analyzer.

- **Unit:** diff parsing, symbol extraction, graph traversal, risk calculations.
- **Parser fixtures:** imports, exports, calls, inheritance, re-exports, dynamic imports, and unsupported syntax.
- **Integration:** public repository validation and revision fixtures, PostgreSQL, Redis, and BullMQ.
- **Concurrency:** repeated submissions, retries, and isolation between exact revision pairs.
- **End-to-end:** submit a public repository URL and two revisions, then inspect the dashboard report.
- **Security:** URL and revision validation, path traversal, and hostile source inputs.
- **Benchmark:** precision, recall, latency, memory, and snapshot reuse.

Test both missed dependencies and false-positive dependencies. A graph that looks complete but silently misses dynamic relationships is not trustworthy.

---

## 15. Limitations

- Static analysis cannot reliably resolve every dynamic call, reflection pattern, dependency injection container, or runtime-generated relationship.
- Initial support is focused on JavaScript and TypeScript.
- Framework route detection covers only explicitly supported patterns.
- Test recommendations depend on discoverable references and available coverage data.
- Risk scores are prioritization signals, not calibrated failure probabilities.
- AI explanations may be incomplete and must be checked against source evidence.

## 16. Development plan

See **[PLAN.md](PLAN.md)** for the complete engineering blueprint, implementation approach, technical decisions, algorithms, database design, acceptance criteria, and 30-day day-by-day development schedule. See **[PROGRESS.md](PROGRESS.md)** for the live feature and milestone tracker.

## 17. License

Choose and add a license before distributing the project as open source. Until then, do not imply that the repository grants broad reuse rights.

---

**ImpactLens makes the potential impact of code changes visible, explainable, and measurable.**
