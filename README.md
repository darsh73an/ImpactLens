# ImpactLens

### Intelligent Code Change Impact Analyzer

> See the potential blast radius of a pull request before it is merged.

**ImpactLens** is a placement-focused developer tool that analyzes GitHub pull requests, maps supported code dependencies, identifies potentially affected components, recommends relevant tests, and produces an explainable change-risk report.

The project focuses on a practical engineering problem: a small code change can affect functions, routes, modules, and tests that are not obvious from the changed lines alone.

> **Project status:** Development plan / implementation in progress. Features in this document are planned until they are implemented and verified. Do not present planned capabilities or target metrics as completed achievements.

---

## 1. Problem statement

A developer changes a shared function, class, or module. Other parts of the application may depend on it, but those relationships are not always visible during pull-request review.

For example, changing an authentication function may affect middleware, API routes, controllers, and integration tests. Reviewing only the changed file may not reveal the full set of potential downstream effects.

ImpactLens aims to make those relationships visible and help reviewers decide what deserves additional attention.

## 2. Proposed solution

When a pull request is opened or updated, ImpactLens will:

1. Receive the GitHub pull-request event.
2. Compare the base and head commits.
3. Parse supported JavaScript and TypeScript source files.
4. Extract functions, classes, imports, and supported references.
5. Build a directed dependency graph.
6. Trace dependencies from changed symbols to potentially affected symbols.
7. Identify relevant tests and supported application entry points.
8. Calculate an explainable risk score.
9. Publish a concise summary to the pull request and show detailed results in a dashboard.
10. Optionally use AI to explain existing analysis evidence in plain language.

ImpactLens is an aid for developers. Static analysis cannot discover every runtime relationship, and a risk score is not a guarantee that a change will or will not cause a failure.

## 3. Project goals

- Show which code symbols may be affected by a pull-request change.
- Explain each impact through a traceable dependency path.
- Identify relevant tests and potential test-coverage gaps.
- Highlight affected application entry points where supported.
- Provide deterministic, explainable risk factors.
- Integrate findings into the GitHub pull-request workflow.
- Measure analysis accuracy and performance using reproducible fixtures.

## 4. Scope and non-goals

### In scope

- GitHub App integration.
- Pull-request webhook handling and commit comparison.
- JavaScript and TypeScript analysis for the initial version.
- Symbol extraction and supported dependency resolution.
- Dependency graph construction and reverse traversal.
- Basic Express and Next.js route/entry-point tagging.
- Test-file discovery and test recommendations.
- Explainable risk scoring.
- GitHub Check Run and pull-request summary.
- Dashboard with an interactive dependency graph.
- Optional evidence-grounded AI explanations.

### Not in scope for the initial version

- Supporting every programming language.
- Guaranteeing complete runtime dependency discovery.
- Executing repository scripts, installing repository dependencies, or running untrusted code in ImpactLens workers.
- Replacing code review, compilers, test runners, or security scanners.
- Automatically changing or merging source code.
- Building a large enterprise microservices platform.

---

## 5. Main features

### A. GitHub repository integration

- Connect repositories through a GitHub App.
- Receive pull-request opened, synchronized, reopened, and closed events.
- Verify webhook signatures.
- Compare base and head commit SHAs.
- Identify added, modified, deleted, and renamed files.
- Deduplicate repeated webhook deliveries.
- Supersede queued work when a newer head commit arrives.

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
- Identify symbols changed by a pull request.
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

### F. GitHub pull-request feedback

- Publish an analysis summary as a GitHub Check Run.
- Add or update a single summary comment on the pull request.
- Include risk level, affected entry points, key impacted symbols, recommended tests, and a link to detailed results.
- Mark results as stale when the pull-request head SHA changes.

### G. Dashboard

- Repository and pull-request overview.
- Analysis status and history.
- Changed-symbol and affected-symbol lists.
- Interactive dependency graph using React Flow.
- Direct and transitive impact paths.
- Risk factor breakdown.
- Test recommendations.
- Links to source files and pull requests.

### H. Optional AI explanation assistant

- Summarize the deterministic analysis.
- Explain why a component is considered affected.
- Suggest additional tests based on supplied evidence.
- Explain risk factors and known limitations.
- Cite symbol IDs, dependency paths, and source locations from the analysis result.

AI is an optional read-only explanation layer. It cannot create authoritative dependency edges, change the deterministic risk score, or claim that tests were executed when they were not.

---

## 6. How ImpactLens works

```mermaid
flowchart TD
    A[Developer opens or updates a PR] --> B[GitHub App webhook]
    B --> C[Verify signature and deduplicate delivery]
    C --> D[Queue analysis for base SHA and head SHA]
    D --> E[Analysis worker]
    E --> F[Load base-branch index snapshot]
    F --> G[Parse changed files and affected importers]
    G --> H[Update symbol and dependency graph]
    H --> I[Reverse dependency traversal]
    I --> J[Route and test impact analysis]
    J --> K[Risk scoring]
    K --> L[(PostgreSQL)]
    L --> M[GitHub Check Run and PR summary]
    L --> N[Dashboard and dependency graph]
    L --> O[Optional AI explanation]
```

### Example

Suppose a pull request changes:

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
| Backend | Node.js, Express, TypeScript | REST API and webhooks |
| JS/TS analysis | TypeScript Compiler API | Parsing and semantic analysis |
| Database | PostgreSQL | Users, repositories, symbols, edges, and reports |
| ORM | Prisma | Typed database access and migrations |
| Queue | Redis, BullMQ | Asynchronous analysis jobs |
| Validation | Zod | Runtime input validation |
| Testing | Vitest, Supertest, Playwright | Unit, API, and browser tests |
| Benchmarking | k6 and custom fixtures | Performance and load measurement |
| Infrastructure | Docker, GitHub Actions | Local setup and CI |

### Technology decisions

- **No dual parser for JS/TS:** use the TypeScript Compiler API for JavaScript and TypeScript. Consider Tree-sitter only when adding other languages.
- **No graph database initially:** use PostgreSQL and in-memory adjacency maps. Benchmark before adding a separate graph database.
- **No microservices or Kubernetes initially:** keep the web app, API, and worker as clearly separated applications in one repository.
- **No repository code execution:** analysis is static and read-only.

---

## 8. Architecture and graph storage

The initial implementation uses PostgreSQL for repository metadata, symbols, dependency edges, and analysis results. The worker loads the relevant graph into memory and performs bounded reverse-BFS traversal.

To reduce repeated full-repository analysis, ImpactLens will build a base-branch snapshot keyed by:

`(repository_id, commit_sha, analyzer_version)`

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

Weights, thresholds, and guardrails are initial design choices. Validate them against labelled examples before using them to block merges.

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
| Index reuse rate | PR analyses that successfully reuse a compatible base snapshot |
| Test reduction | Tests avoided compared with a baseline, alongside missed-failure rate |
| Repository capacity | Files and symbols processed in a documented environment |
| Worker memory | Peak memory used by an analysis job |
| Job reliability | Successful, retried, and failed analysis jobs |

Benchmark against labelled sample repositories and record hardware, commit SHAs, analyzer version, cache state, and dataset methodology.

---

## 11. Security

- Use a GitHub App and request minimum required permissions.
- Verify webhook signatures against the raw request body.
- Keep installation tokens on the server.
- Enforce organization and repository authorization.
- Deduplicate webhook delivery IDs.
- Treat repository source, comments, and configuration as untrusted input.
- Do not run `npm install`, repository scripts, build commands, or tests in analysis workers.
- Apply file-count, size, memory, CPU, and time limits.
- Prevent path traversal when reading repository files.
- Do not expose source code or tokens in logs.
- Define repository data retention and deletion behavior.
- Treat AI providers as external data processors and send only necessary evidence.

---

## 12. Project structure

The following is the planned structure. Keep it aligned with the actual repository as implementation progresses.

```text
impactlens/
├── apps/
│   ├── web/                  # Next.js dashboard
│   ├── api/                  # Express API and GitHub webhooks
│   └── worker/               # Background analysis worker
├── packages/
│   ├── code-analyzer/        # TypeScript Compiler API integration
│   ├── symbol-index/         # Symbol extraction and resolution
│   ├── graph-engine/         # Dependency graph and traversal
│   ├── impact-engine/        # Changed-symbol impact analysis
│   ├── risk-engine/          # Deterministic risk scoring
│   ├── test-engine/          # Test discovery and recommendations
│   ├── github/               # GitHub App and API integration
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

### Prerequisites

- Node.js version specified by the repository.
- npm (or the package manager selected for the monorepo).
- Docker and Docker Compose.
- PostgreSQL and Redis (or the provided local containers).
- A GitHub App for webhook integration testing.

### Setup

Exact commands should match the implemented package scripts and migration setup. Once the initial repository scaffold is committed, document the verified commands here:

1. Clone the repository.
2. Install dependencies.
3. Copy `.env.example` to `.env`.
4. Configure PostgreSQL and Redis.
5. Configure GitHub App credentials and webhook URL.
6. Run database migrations.
7. Start the API, worker, and dashboard.

Do not publish unverified commands or placeholder environment variables as working setup instructions.

---

## 14. Testing strategy

- **Unit:** diff parsing, symbol extraction, graph traversal, risk calculations.
- **Parser fixtures:** imports, exports, calls, inheritance, re-exports, dynamic imports, and unsupported syntax.
- **Integration:** GitHub webhooks, PostgreSQL, Redis, and BullMQ.
- **Concurrency:** duplicate webhook delivery, repeated jobs, and stale head SHA.
- **End-to-end:** connect repository, analyze a PR, publish Check Run, and view dashboard.
- **Security:** webhook verification, tenant isolation, path traversal, and hostile source inputs.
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
