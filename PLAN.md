# ImpactLens — Development Plan

> Internal engineering blueprint for a placement-focused full-stack project. The goal is to demonstrate strong software engineering fundamentals through a working, measurable developer tool—not to build an enterprise-scale platform.

**Project:** ImpactLens — Intelligent Code Change Impact Analyzer  
**Primary objective:** Analyze GitHub pull requests, identify changed symbols, trace supported dependencies, recommend relevant tests, and produce an explainable risk report.

**Status:** Planned. Mark a task complete only after implementation, tests, and acceptance criteria pass.

---

## 1. Scope decision

ImpactLens should be ambitious enough to demonstrate SDE-level engineering, but small enough for an individual student to implement and explain.

### Core MVP

- GitHub App installation and repository connection.
- Webhook verification and duplicate-event handling.
- Base/head commit comparison.
- JavaScript/TypeScript analysis using the TypeScript Compiler API.
- Symbol extraction and supported reference resolution.
- Dependency graph and reverse-BFS impact analysis.
- Basic Express/Next.js route entry-point tagging.
- Test-file discovery and recommendations.
- Deterministic, explainable risk score.
- GitHub Check Run and one updated PR summary comment.
- Next.js dashboard with an interactive dependency graph.
- PostgreSQL, Redis, BullMQ, Docker, automated tests, and CI.

### After the MVP

- Base-branch snapshot caching and incremental updates.
- Improved TypeScript semantic resolution.
- Coverage-data ingestion.
- Historical analysis and benchmark improvements.
- Optional AI explanation assistant.

### Explicitly avoid initially

- Kafka, Kubernetes, Neo4j, and microservices.
- Supporting every programming language.
- Running repository scripts or tests in ImpactLens workers.
- Training a custom AI model.
- Building a complex enterprise permission and billing system.
- Claiming universal dependency detection or production-scale performance without evidence.

---

## 2. Product principles

1. **Deterministic core:** Parsing, graph traversal, test selection, and risk scoring do not depend on an LLM.
2. **Evidence-first:** Every impact result should show the dependency path and source locations that support it.
3. **Uncertainty is explicit:** Unresolved calls and unsupported syntax are recorded, not silently guessed.
4. **Reproducibility:** An analysis is tied to repository ID, base SHA, head SHA, analyzer version, and configuration.
5. **Safe analysis:** Do not execute untrusted repository code.
6. **Incremental scope:** Start with JavaScript/TypeScript and a defined set of frameworks.
7. **Measurable quality:** Evaluate precision, recall, latency, memory, and test-selection usefulness.

---

## 3. Users and main workflow

### Users

- Developers preparing pull requests.
- Reviewers assessing change impact.
- Small engineering teams prioritizing regression tests.
- Technical leads reviewing high-impact changes.

### Workflow

1. A user installs the ImpactLens GitHub App on a repository.
2. A pull request is opened or updated.
3. GitHub sends a webhook.
4. The API verifies the signature and deduplicates the delivery.
5. A job is queued for the exact base and head SHAs.
6. The worker loads or creates a compatible repository index.
7. The analyzer parses changed files and resolves supported dependencies.
8. The graph engine finds direct and transitive dependents.
9. Route and test analyzers identify likely affected entry points and tests.
10. The risk engine calculates a score and evidence breakdown.
11. ImpactLens publishes a GitHub Check Run and updates one PR summary comment.
12. The dashboard displays detailed impact paths and analysis history.

---

## 4. Competitor positioning

ImpactLens overlaps with code-review assistants, static-analysis tools, security scanners, and pull-request workflow products.

Its intended focus is not generic AI code review. It is **pull-request change impact analysis**:

- What symbols changed?
- Which components depend on them?
- Which application entry points may be affected?
- Which tests are relevant?
- Why did the analyzer include each component?
- What could not be resolved?

This is a positioning hypothesis, not a claim that competing products lack dependency analysis. Keep competitor research current before public launch.

---

## 5. Functional requirements

### FR-01: GitHub App

- Install the App on selected repositories.
- Store installation and repository identifiers.
- Request minimum permissions.
- Handle installation creation, repository selection changes, and uninstall.
- Keep installation credentials server-side.

### FR-02: Webhook processing

- Verify `X-Hub-Signature-256` using the raw request body.
- Support required pull-request actions.
- Store and uniquely constrain GitHub delivery IDs.
- Return promptly after durable event acceptance.
- Enqueue analysis asynchronously.
- Handle duplicate and out-of-order deliveries.
- Supersede or cancel queued work when a newer head SHA arrives.

### FR-03: Revision handling

- Record base and head SHAs.
- Retrieve the pull-request diff and required source files.
- Handle added, modified, deleted, and renamed files.
- Detect binary, oversized, generated, and unsupported files.
- Re-check the current PR head before publishing a result.
- Mark results for older head SHAs as stale.

### FR-04: Code parsing

- Use the TypeScript Compiler API as the single JS/TS parser and semantic-analysis foundation for MVP.
- Enable JavaScript parsing through `allowJs`.
- Extract functions, methods, classes, interfaces, imports, and exports.
- Resolve supported references and calls.
- Record source spans, symbol kind, scope, and resolution status.
- Parse project configuration as data; do not execute repository scripts.
- Report unsupported syntax and unresolved relationships.

### FR-05: Dependency graph

- Build a directed graph with typed edges.
- Store edge provenance and source locations.
- Support incoming and outgoing traversal.
- Identify direct and transitive dependents.
- Bound traversal by depth, node count, and time.
- Handle cycles safely.
- Keep graph data scoped to repository revision and analyzer version.

### FR-06: Route and entry-point awareness

Implement a small, explicit rule set for common patterns:

- Express `app.get`, `app.post`, `router.get`, and `router.post`.
- Express middleware registration where statically recognizable.
- Next.js `app/**/route.ts` and `pages/api/**` route files.
- Additional controller/decorator patterns only when supported by fixtures.

Tag detected route/entry-point symbols as `PUBLIC_ENTRYPOINT` or another clearly defined category. Do not claim full framework understanding. Show the route and dependency path that led to the result.

### FR-07: Impact analysis

- Map changed line ranges to changed symbols.
- Traverse reverse dependency edges.
- Return direct and transitive impact separately.
- Preserve evidence paths.
- Mark uncertain paths.
- Avoid treating all graph-reachable nodes as definitely broken.

### FR-08: Risk assessment

- Calculate normalized risk factors.
- Re-normalize weights when factors are unavailable.
- Track evidence coverage separately from risk.
- Apply explicit severity floors only to confirmed high-impact conditions.
- Store score model version and factor evidence.

### FR-09: Test intelligence

- Discover `*.test.*` and `*.spec.*` files using configurable patterns.
- Find tests importing or referencing changed and affected symbols.
- Ingest coverage data only if a supported report is supplied.
- Rank test recommendations with evidence.
- Report test gaps and uncertainty.
- Do not execute repository tests inside the ImpactLens worker.

### FR-10: GitHub delivery

- Publish a Check Run for the analyzed head SHA.
- Create or update one summary PR comment rather than posting a new comment on every retry.
- Include score, severity, impacted entry points, top affected symbols, test recommendations, and dashboard link.
- Update the Check Run and comment when analysis completes.
- Mark old reports as stale after force-pushes.

### FR-11: Dashboard

- Show connected repositories and pull requests.
- Show analysis status.
- Show changed and affected symbols.
- Visualize dependency paths using React Flow.
- Show risk factors and evidence coverage.
- Show recommended tests.
- Link to GitHub source lines.
- Preserve analysis history by commit pair.

### FR-12: Optional AI explanation

- Consume only persisted analysis evidence.
- Summarize impact paths and risk factors.
- Suggest additional tests.
- Cite symbol IDs and source locations.
- Validate structured output.
- Never allow AI to create authoritative graph edges or modify the risk score.

---

## 6. Non-functional requirements

- **Security:** least-privilege GitHub permissions, webhook verification, tenant authorization, safe source handling.
- **Reliability:** idempotent event handling, retry-safe jobs, stale-result protection.
- **Performance:** bounded analysis time, memory, file count, graph size, and concurrency.
- **Maintainability:** clear package boundaries, shared types, test fixtures, and versioned algorithms.
- **Observability:** structured logs, request/job IDs, queue metrics, and analysis timing.
- **Reproducibility:** identical inputs and analyzer/model versions produce the same deterministic core result.
- **Privacy:** documented source retention, deletion, and optional AI data sharing.

---

## 7. Architecture

### Logical components

1. **Next.js web app:** repository setup, dashboard, graph and reports.
2. **Express API:** user endpoints, GitHub webhooks, authorization.
3. **GitHub integration:** App installation tokens, PRs, commits, checks and comments.
4. **Redis/BullMQ:** asynchronous analysis jobs.
5. **Worker:** revision retrieval and analysis orchestration.
6. **Code analyzer:** TypeScript Compiler API parsing and symbol extraction.
7. **Symbol index:** symbol identity and reference resolution.
8. **Graph engine:** typed dependency edges and reverse traversal.
9. **Impact engine:** maps changed symbols to affected symbols.
10. **Test engine:** discovers and ranks relevant tests.
11. **Risk engine:** deterministic factors, weights, overrides and evidence.
12. **PostgreSQL:** durable application and analysis data.
13. **Optional AI adapter:** evidence-only explanation.

### Architecture diagram

```mermaid
flowchart TD
    A[GitHub Pull Request] --> B[Webhook API]
    B --> C[Signature Verification]
    C --> D[Delivery Deduplication]
    D --> E[Redis / BullMQ]
    E --> F[Analysis Worker]
    F --> G[Base Snapshot + Diff]
    G --> H[TypeScript Compiler API]
    H --> I[Symbol Index and References]
    I --> J[Dependency Graph]
    J --> K[Reverse BFS Impact Analysis]
    K --> L[Route and Test Mapping]
    L --> M[Risk Engine]
    M --> N[(PostgreSQL)]
    N --> O[GitHub Check + PR Comment]
    N --> P[Next.js Dashboard]
    N --> Q[Optional AI Explanation]
```

---

## 8. Parser decision: TypeScript Compiler API, not two parsers

### MVP decision

Use the TypeScript Compiler API for both TypeScript and JavaScript. JavaScript files can be included through `allowJs` in the parsed project configuration.

Do not use Tree-sitter and the TypeScript Compiler API as competing JS/TS AST sources in MVP. Two parsers would create extra symbol identity, source-offset, and fixture-maintenance work.

### Why this is appropriate

- One AST model for the initial language set.
- TypeScript symbol and type information where available.
- Better support for TypeScript project configuration and module resolution.
- Less duplicated parser implementation.

### Important limitation

Creating a TypeScript `Program` can have meaningful cold-start time and memory cost on larger repositories. Benchmark this early. Do not assume that caching extracted symbols removes the cost of creating a compiler program when semantic resolution is required.

Tree-sitter may be introduced later for languages such as Python, Go, or Java, with a shared normalized symbol/edge model.

---

## 9. Symbol and dependency model

### Symbol record

Store at least:

- Repository ID.
- Commit SHA / revision.
- Relative file path.
- Symbol kind.
- Symbol name.
- Enclosing scope.
- Start and end positions.
- Export status.
- Language.
- Analyzer version.

A symbol name alone is not a unique identifier. Use a revision-specific ID and a stable symbol key based on repository, file, scope, kind, and declaration identity where possible. Handle overloads and same-name declarations.

### Initial edge types

- `IMPORTS`
- `CALLS`
- `REFERENCES`
- `EXTENDS`
- `IMPLEMENTS`
- `TESTS`
- `ROUTE_HANDLES`

Each edge should include:

- Source symbol.
- Target symbol, if resolved.
- Edge type.
- Source location.
- Resolution status.
- Confidence/provenance.

Do not create a confirmed edge when the analyzer only has a guess.

### Reverse graph traversal

For changed symbol `S`, traverse incoming edges to find symbols that depend on `S`.

Use:

- Breadth-first search.
- A visited set.
- Maximum traversal depth.
- Maximum node/edge budget.
- Edge-type filters.
- Repository/revision boundaries.
- Evidence path reconstruction.

Cycle detection can be added with strongly connected component algorithms if it provides useful reporting. It is not required to make bounded BFS terminate.

---

## 10. Base-branch snapshot caching and incremental analysis

Full repository parsing on every PR update may become expensive. Add caching after the basic parser and graph are correct.

### Snapshot identity

`(repository_id, commit_sha, analyzer_version, config_hash)`

Include the relevant project configuration hash because changes to `tsconfig`, path aliases, module settings, or package export metadata can invalidate symbol resolution.

### Proposed workflow

1. Index the default/base branch after a commit is merged or pushed.
2. Persist extracted symbol metadata and dependency adjacency data as a versioned snapshot.
3. When a PR arrives, load the exact compatible snapshot for `base_sha`.
4. Parse changed files from the head revision.
5. Re-resolve changed modules and their importers/dependents.
6. Update the graph for the PR analysis.
7. Store the analysis result against the exact head SHA.
8. Fall back to a full index when the snapshot is missing or invalid.

### Important fallback conditions

Use a full re-index when:

- No compatible base snapshot exists.
- Analyzer version changes.
- Relevant TypeScript or JavaScript project configuration changes.
- Package export/module-resolution configuration changes.
- A large portion of the repository changes.
- The incremental resolver cannot safely determine the affected importer set.

The cached snapshot is extracted analysis data, not a serialized TypeScript `Program`. A compiler program may still need to be rebuilt for semantic resolution.

### Incremental correctness

Do not update only the changed file and its direct importers without checking transitive effects. If an exported symbol or module contract changes, re-resolve all relevant importers and dependent relationships. Prefer a conservative full re-index over silently serving an incomplete graph.

---

## 11. Graph persistence decision

### MVP

- PostgreSQL stores symbol metadata, dependency edges, snapshots metadata, and analysis outputs.
- The worker loads graph data into in-memory adjacency maps for BFS.
- Use indexes and batch inserts.
- Keep graph traversal out of repeated recursive SQL queries initially.

### Optimization after measurement

Benchmark three approaches:

1. Normalized `dependency_edges` rows in PostgreSQL.
2. Loading normalized rows into in-memory adjacency maps.
3. Compressed adjacency-list snapshots keyed by repository, commit SHA, analyzer version, and config hash.

If snapshots materially improve measured analysis time or storage cost, persist compressed graph artifacts (for example, a compressed JSON/binary payload in PostgreSQL or object storage) and load them into worker memory.

Keep enough relational metadata and provenance to inspect why an edge exists. Do not assume snapshots are faster or that normalized rows are too expensive without measuring the actual project.

Do not target an arbitrary sub-5ms traversal claim. Report measured traversal time against graph size and hardware.

---

## 12. Risk scoring

### Initial factors

| Factor | Weight | Example signals |
|---|---:|---|
| C — Change complexity | 0.30 | Changed lines/symbols, complexity delta |
| D — Dependency impact | 0.25 | Number/depth of affected symbols and entry points |
| T — Test evidence gap | 0.20 | Affected symbols without linked tests or coverage |
| A — Contract impact | 0.15 | Exported API signature or supported schema changes |
| H — Historical failure signal | 0.10 | Reliable historical failures, when available |

All factor scores are normalized to 0–100.

### Dynamic weight re-normalization

Let `A` be the set of available factors and `w_i` their configured weights.

`Risk = sum(w_i * score_i for i in A) / sum(w_i for i in A)`

This prevents missing historical data from artificially capping the maximum score.

Calculate evidence coverage separately:

`Coverage = sum(w_i for i in A) / sum(all configured weights)`

Display risk and evidence coverage separately. Example confidence labels may be:

- High evidence coverage: 80% or more.
- Partial evidence coverage: 50–79%.
- Low evidence coverage: below 50%.

These are initial UI thresholds, not statistical confidence probabilities.

If no factors are available, show “Insufficient evidence” rather than a numeric risk score.

### Severity floor overrides

A weighted average can hide an important breaking change. Apply a minimum severity only when the condition is confirmed by supported analysis.

Proposed guardrails:

- Confirmed breaking public API contract: minimum **High**.
- Confirmed destructive database/schema change: minimum **High**.
- At least a configured number of high-confidence affected public entry points: minimum **High**.
- Unresolved or uncertain evidence alone must not trigger a confirmed-severity override.

Initial labels:

| Score | Label |
|---:|---|
| 0–29 | Low |
| 30–49 | Moderate |
| 50–74 | High |
| 75–100 | Critical |

### Required edge-case tests

- Historical factor unavailable: remaining weights normalize to 100%.
- Test coverage unavailable: show partial evidence coverage.
- All factors unavailable: no numeric score.
- Small diff with confirmed breaking API change: severity floor applies.
- Large diff with no resolved dependencies: score reflects available evidence and low coverage.
- Uncertain route relationship: no confirmed entry-point override.
- Same inputs and same model version: same score.
- Changed model version: new assessment version is recorded.

The weights and thresholds must be evaluated against labelled examples before being treated as predictive.

---

## 13. Test intelligence

### MVP test discovery

- Discover common `*.test.ts`, `*.test.tsx`, `*.spec.ts`, and `*.spec.tsx` patterns.
- Find imports and references from tests to changed or affected symbols.
- Rank direct test references above indirect candidates.
- Show the evidence used for each recommendation.
- Report when no reliable relationship is found.

### Later improvement

Ingest coverage artifacts produced by the repository's own CI. Use coverage mappings to link tests to source files or symbols when the report format supports it.

### Safety rule

ImpactLens workers do not execute repository tests or package scripts. Test execution remains the responsibility of the repository owner's existing CI workflow. ImpactLens recommends tests and can publish findings through GitHub Checks.

---

## 14. GitHub PR delivery surface

A useful analysis should be visible where developers review code.

### MVP output

Publish a GitHub Check Run and maintain one summary comment per pull request.

The summary should include:

- Analyzed head SHA.
- Risk label and score.
- Evidence coverage.
- Top affected public entry points.
- Top affected symbols and dependency paths.
- Recommended tests.
- Unresolved-analysis warnings.
- Link to the ImpactLens dashboard.

### Permissions

Request only the permissions needed for the chosen features. Read access is needed for repository/PR content. Check write access is needed to publish Check Runs. Pull-request write access is needed only if ImpactLens posts or updates comments.

### Idempotency

Use a stable comment marker to find and update the existing summary comment. Repeated webhooks or retries must not create comment spam.

---

## 15. Database design

### Initial tables

| Table | Purpose |
|---|---|
| `users` | User accounts |
| `organizations` | Tenant boundary |
| `organization_members` | Membership and roles |
| `github_installations` | GitHub App installations |
| `repositories` | Connected repositories |
| `webhook_deliveries` | Unique delivery IDs and processing status |
| `pull_requests` | PR metadata |
| `commits` | Base/head SHA records |
| `analysis_jobs` | Job lifecycle |
| `analysis_runs` | Revision pair and analyzer/config version |
| `source_symbols` | Symbol metadata and source locations |
| `dependency_edges` | Typed relationships and provenance |
| `graph_snapshots` | Snapshot key, location, hash, and version |
| `changed_symbols` | Symbols changed by an analysis |
| `impact_results` | Affected symbols, path and confidence |
| `risk_assessments` | Model version, factors, score and coverage |
| `test_recommendations` | Candidate tests, rank and evidence |
| `ai_reports` | Optional generated explanations |
| `audit_logs` | Security-sensitive actions |

### Important constraints and indexes

- Unique webhook delivery ID.
- Unique repository + PR + base SHA + head SHA + analyzer version + config hash for an analysis identity.
- Foreign keys across organization, repository, and analysis records.
- Index repository/revision, PR, job status, symbol key, and edge source/target.
- Enforce organization scoping in every repository and analysis query.
- Define cleanup for obsolete snapshots and analysis artifacts.

Use Prisma migrations. Keep the schema small enough to understand and explain.

---

## 16. API design

Initial proposed endpoints:

| Method | Endpoint | Purpose |
|---|---|---|
| `POST` | `/api/v1/webhooks/github` | Receive GitHub webhooks |
| `GET` | `/api/v1/repositories` | List authorized repositories |
| `POST` | `/api/v1/repositories` | Register/select a repository |
| `GET` | `/api/v1/repositories/:id/pull-requests` | List pull requests |
| `GET` | `/api/v1/pull-requests/:id/analysis` | Get latest analysis |
| `POST` | `/api/v1/pull-requests/:id/analyze` | Request a re-analysis |
| `GET` | `/api/v1/analyses/:id` | Get analysis status and result |
| `GET` | `/api/v1/analyses/:id/graph` | Get dependency graph |
| `GET` | `/api/v1/analyses/:id/impact` | Get affected symbols |
| `GET` | `/api/v1/analyses/:id/tests` | Get test recommendations |
| `GET` | `/api/v1/analyses/:id/risk` | Get risk breakdown |

Finalize request/response schemas with Zod and document them in OpenAPI.

---

## 17. Security design

- GitHub App with minimum permissions.
- Verify webhook signatures using raw request body.
- Store installation tokens server-side.
- Enforce organization/repository authorization.
- Treat source code, comments, and configuration as untrusted data.
- Never execute repository scripts or install dependencies in analysis workers.
- Use file path normalization and traversal protection.
- Set file count, file size, CPU, memory, and time limits.
- Prevent secrets from appearing in logs.
- Do not expose source code to an AI provider without an explicit product decision and user disclosure.
- Keep analysis artifacts scoped to the repository's authorized organization.
- Handle app uninstall and repository access revocation.

---

## 18. Revised implementation roadmap

### Phase 0 — Project setup

Tasks:
- [ ] Create monorepo/workspace.
- [ ] Configure TypeScript, linting, formatting, and shared types.
- [ ] Create Next.js app, Express API, and worker app.
- [ ] Configure PostgreSQL, Prisma, Redis, and BullMQ.
- [ ] Add Docker Compose for local services.
- [ ] Add CI for lint, type-check, and tests.
- [ ] Add `.env.example` with verified variable names.

Acceptance:
- A clean checkout can install and start local dependencies.
- CI runs successfully.
- No secrets are committed.

### Phase 1 — GitHub App, webhooks, and diff retrieval

Tasks:
- [ ] Create development GitHub App.
- [ ] Implement installation callback.
- [ ] Store installation/repository metadata.
- [ ] Verify webhook signatures.
- [ ] Deduplicate delivery IDs.
- [ ] Persist PR/base/head metadata.
- [ ] Retrieve changed files and diff.
- [ ] Enqueue analysis jobs.
- [ ] Add head-SHA superseding logic.
- [ ] Cancel or mark stale jobs when a newer head arrives.

Acceptance:
- Opening/updating a test PR creates one logical job.
- Replayed webhook deliveries do not create duplicate work.
- Older head-SHA jobs cannot overwrite newer results.

### Phase 2 — TypeScript Compiler API parser and symbol index

Tasks:
- [ ] Use TypeScript Compiler API for JS/TS.
- [ ] Support JavaScript with `allowJs`.
- [ ] Parse repository tsconfig/jsconfig as data.
- [ ] Extract functions, methods, classes, interfaces, imports, and exports.
- [ ] Resolve supported imports and references.
- [ ] Define revision-specific symbol IDs and stable symbol keys.
- [ ] Record source locations and edge provenance.
- [ ] Build parser fixtures for supported constructs.
- [ ] Measure compiler cold-start time and memory on sample repositories.

Acceptance:
- Fixture repositories produce expected symbols and supported relationships.
- Unresolved/dynamic references are reported.
- Parser performance and memory are measured, not guessed.

### Phase 3 — Dependency graph, impact analysis, and GitHub PR feedback

Tasks:
- [ ] Store symbols and typed edges in PostgreSQL.
- [ ] Build in-memory adjacency maps in the worker.
- [ ] Implement bounded reverse BFS.
- [ ] Identify direct and transitive impact.
- [ ] Preserve evidence paths.
- [ ] Add cycle-safe traversal.
- [ ] Add basic Express and Next.js route entry-point tagging.
- [ ] Publish GitHub Check Runs.
- [ ] Create/update one sticky PR summary comment.
- [ ] Ensure summary results match the current head SHA.

Acceptance:
- Known fixture changes identify expected dependents.
- Every impact result includes an evidence path or uncertainty status.
- PR feedback updates rather than duplicating comments.
- Stale analysis cannot replace current results.

### Phase 4 — Risk engine and test mapping

Tasks:
- [ ] Implement complexity factor.
- [ ] Implement dependency impact factor.
- [ ] Implement test evidence gap factor.
- [ ] Implement API/schema contract factor where supported.
- [ ] Add historical factor only when reliable data exists.
- [ ] Add dynamic weight re-normalization.
- [ ] Add evidence coverage indicator.
- [ ] Add confirmed severity-floor rules.
- [ ] Discover test files and supported test references.
- [ ] Rank test recommendations.
- [ ] Add unit tests for all scoring edge cases.

Acceptance:
- Same inputs/model version produce the same score.
- Missing factors are not treated as zero.
- Confirmed breaking contracts cannot be labelled Low.
- Uncertain relationships do not trigger confirmed severity overrides.
- Test recommendations show why they were selected.

### Phase 5 — Dashboard and incremental base-branch indexing

Tasks:
- [ ] Build repository and PR overview.
- [ ] Build changed/affected symbol lists.
- [ ] Add React Flow dependency graph.
- [ ] Add risk breakdown and evidence coverage.
- [ ] Add test recommendations.
- [ ] Store base-branch snapshots keyed by repo, commit SHA, analyzer version, and config hash.
- [ ] Reuse compatible base snapshots for PR analysis.
- [ ] Re-parse changed files and re-resolve affected importers.
- [ ] Add conservative full-index fallback conditions.
- [ ] Benchmark relational graph storage against compressed adjacency snapshots.

Acceptance:
- Dashboard displays the exact analyzed head SHA.
- Snapshot reuse does not produce stale or incomplete relationships.
- Full re-index fallback works.
- Snapshot optimization is retained only if benchmarks justify it.

### Phase 6 — Optional AI explanation and final evaluation

Tasks:
- [ ] Define evidence-only AI input schema.
- [ ] Add provider abstraction.
- [ ] Generate impact explanations.
- [ ] Suggest additional tests.
- [ ] Validate structured output and evidence references.
- [ ] Track AI cost and latency.
- [ ] Ensure AI cannot alter graph or risk score.
- [ ] Complete benchmark suite.
- [ ] Test on multiple permitted repositories.
- [ ] Document limitations and supported patterns.
- [ ] Prepare a working technical demo.

Acceptance:
- Core analysis works with AI disabled.
- AI explanations refer only to supplied evidence.
- Benchmark results are reproducible.
- Resume claims are supported by saved results.

---

## 19. Incremental indexing details

The base-branch snapshot should be created after a default-branch commit is indexed. On a pull request:

1. Load the snapshot matching exact `base_sha`, analyzer version, and config hash.
2. Identify changed files from the PR diff.
3. Re-parse changed files from the head revision.
4. Identify modules whose exports or public symbols changed.
5. Find and re-resolve relevant importers and dependents.
6. Update affected graph regions.
7. If safe incremental boundaries cannot be established, perform a full index.

Invalidate or full-reindex when:

- Snapshot is missing or corrupt.
- Analyzer version changes.
- `tsconfig`, `jsconfig`, path aliases, module resolution settings, or relevant package exports change.
- A large fraction of files changes.
- A changed module's importer set cannot be established reliably.
- Incremental validation fails.

Do not claim that a cached snapshot eliminates TypeScript Program initialization. Measure compiler creation separately from graph snapshot loading and traversal.

---

## 20. Graph storage benchmark plan

Compare:

| Approach | Description |
|---|---|
| A. Relational | Store nodes and edges in PostgreSQL |
| B. In-memory | Load relational graph into worker adjacency maps |
| C. Snapshot | Store compressed adjacency list per repository revision and load it into worker memory |

Measure:

- Index creation time.
- Database write time and storage size.
- Snapshot serialization/deserialization time.
- Worker peak memory.
- Reverse-BFS traversal latency at different graph sizes.
- Full analysis latency.
- Cache hit and invalidation behavior.

Start with A + B. Add C only if measured improvements justify the added complexity. Do not hard-code a target such as “under 5 ms” without a defined graph size and benchmark environment.

---

## 21. Testing and evaluation plan

### Unit tests

- Diff-to-symbol mapping.
- Symbol identity.
- Import and call resolution.
- Reverse BFS.
- Cycle handling.
- Risk normalization.
- Severity overrides.
- Test candidate ranking.

### Integration tests

- GitHub webhook verification.
- Duplicate delivery.
- Job retry.
- Stale head SHA.
- PostgreSQL persistence.
- Redis/BullMQ failure behavior.
- GitHub Check Run and comment update.

### End-to-end tests

- Install app on a test repository.
- Open a pull request with a known change.
- Verify analysis job.
- Verify impacted symbol list.
- Verify Check Run and PR summary.
- Open dashboard and inspect dependency paths.

### Security tests

- Invalid webhook signature.
- Cross-organization access.
- Path traversal input.
- Oversized file and repository limits.
- Malicious source comments/configuration.
- Token leakage in logs.
- App uninstall/revoked repository access.

### Benchmark fixtures

Include:
- Direct calls.
- Transitive calls.
- Imports and re-exports.
- Inheritance and interfaces.
- Circular dependencies.
- Express routes.
- Next.js route files.
- Test imports.
- Dynamic imports.
- Dependency injection patterns.
- Renamed/deleted symbols.
- Unsupported or ambiguous constructs.

Track false positives and false negatives. A tool that misses a dependency is as important to evaluate as one that reports an irrelevant dependency.

---

## 22. Metrics to collect for placement evidence

Do not put target numbers on a resume as if achieved. Save benchmark scripts and results.

| Metric | Evidence to retain |
|---|---|
| Impact precision/recall/F1 | Labelled fixture dataset and evaluation output |
| Analysis p50/p95/p99 | Benchmark run and environment |
| Compiler cold-start | Time and peak memory by repository size |
| Graph traversal latency | Time by node/edge count |
| Snapshot reuse | Cache hit rate and avoided parsing work |
| Test recommendation quality | Relevant tests found and missed |
| Job reliability | Success, retry, stale-job and failure counts |
| Repository capacity | Number of files/symbols and language mix |

Strong resume claims should describe what was built and include measured values only after repeatable testing.

---

## 23. Deployment scope

For a placement project, use a simple deployment:

- One Next.js web application.
- One Express API.
- One background worker.
- PostgreSQL.
- Redis.
- Docker Compose for local development.
- GitHub Actions for CI.
- A straightforward cloud deployment if needed for the demo.

Do not introduce Kubernetes, Kafka, multiple databases, or a microservice fleet unless a real requirement and benchmark justify them.

---

## 24. Main risks and mitigations

| Risk | Mitigation |
|---|---|
| Static analysis misses dynamic dependencies | Explicit unresolved states and documented limits |
| False-positive impact paths | Edge provenance, confidence and path display |
| TypeScript Program cold-start | Benchmark early; cache extracted index; limit project scope |
| Stale PR jobs | Head-SHA validation and superseding logic |
| Duplicate webhook events | Unique delivery ID and idempotent jobs |
| Incremental graph becomes incomplete | Conservative importer invalidation and full-index fallback |
| Graph storage becomes expensive | Benchmark relational and snapshot approaches |
| Risk score hides severe changes | Dynamic normalization and confirmed severity floors |
| Test recommendation misses failures | Compare against full-suite baseline |
| Malicious repository content | Static-only analysis, no scripts, resource limits |
| AI hallucination | Evidence-only optional explanation layer |

---

## 25. Definition of done

A milestone is complete only when:

- Implementation is merged.
- Acceptance criteria pass.
- Unit and integration tests exist.
- Relevant edge and failure cases are covered.
- Analysis results are tied to exact commit SHAs and analyzer version.
- Authorization is tested.
- Logs and metrics support debugging.
- Documentation matches actual behavior.
- No unmeasured performance claim is presented as fact.

---

## 26. Interview preparation

Be ready to explain:

1. Why use a GitHub App rather than a personal access token?
2. How is webhook authenticity verified?
3. How are duplicate webhook deliveries handled?
4. How do base SHA and head SHA prevent stale reports?
5. What is an AST?
6. Why use the TypeScript Compiler API instead of two parsers?
7. What is a TypeScript `Program`, and why can it be expensive?
8. How do you extract functions and symbol references?
9. How is the dependency graph represented?
10. Why use reverse BFS for impact analysis?
11. How do you handle cycles and unresolved references?
12. How does base-branch snapshot caching work?
13. When does incremental analysis fall back to full indexing?
14. Why begin with PostgreSQL instead of Neo4j?
15. How do you calculate risk when some factors are unavailable?
16. Why are severity overrides needed?
17. How do you evaluate test recommendations?
18. Why does the worker never run repository scripts?
19. How do GitHub Check Runs and sticky comments work?
20. What are the limitations of static analysis?

---

## 27. Final project direction

The strongest version of ImpactLens is not an AI code reviewer with a risk badge. It is a small, well-engineered static-analysis platform that can demonstrate:

- GitHub integration and webhook reliability.
- Compiler/API-based source analysis.
- Symbol extraction and dependency resolution.
- Graph algorithms and incremental indexing.
- Explainable risk calculations.
- Evidence-based test recommendations.
- Practical CI feedback.
- Measured accuracy and performance.

Build the deterministic core first. Add snapshot optimization only after measuring the baseline. Add AI last, as an optional explanation feature.

**The target is a credible, demonstrable placement project—not an overbuilt enterprise platform.**

---

## 28. 30-day day-by-day development schedule

## Working assumptions

- **Time:** Around 3–4 focused hours per day.
- **Approach:** One daily objective, one fresh Codex session per day, and a working checkpoint before moving on.
- **Scope:** JavaScript/TypeScript MVP; no Kubernetes, Kafka, Neo4j, microservice fleet, or repository-code execution.
- **Tracking:** Update `PROGRESS.md` at the end of every day.
- **Rule:** A day is complete only when its acceptance check passes. If a day overruns, move the remaining work forward instead of pretending it is done.

Thirty days is an ambitious schedule. GitHub App setup, TypeScript semantic analysis, and incremental indexing can take longer than expected. Prefer a correct, demonstrable MVP over rushing to meet the calendar.

---

### Week 1 — Foundation and GitHub integration

#### Day 1 — Inspect and scaffold the repository

**Tasks**
- Inspect Node.js, npm, Git, Docker and the local development environment.
- Create the npm-workspaces monorepo.
- Create `apps/web`, `apps/api`, `apps/worker`, and `packages/shared`.
- Add a root README/PLAN/PROGRESS workflow without overwriting the project documents.

**Done when**
- Workspace structure exists.
- Root package manager commands work.
- Git repository is initialized.
- No application feature has been prematurely implemented.

#### Day 2 — TypeScript and code-quality tooling

**Tasks**
- Configure strict TypeScript.
- Add ESLint and Prettier.
- Add shared TypeScript configuration.
- Add root scripts for lint, format, typecheck, test and build.
- Add a basic shared type and import it from an app.

**Done when**
- Typecheck, lint and formatting checks pass on the starter repository.

#### Day 3 — Application skeletons

**Tasks**
- Create the Next.js web app.
- Create the Express API.
- Create the Node.js worker entry point.
- Add a basic API health endpoint.
- Add structured logging and consistent error handling at a basic level.

**Done when**
- Web, API and worker each start locally.
- API health endpoint returns a successful response.

#### Day 4 — Database and queue infrastructure

**Tasks**
- Add PostgreSQL and Redis to Docker Compose.
- Add Prisma and an initial database connection.
- Add BullMQ queue configuration.
- Add environment validation.
- Create `.env.example` with variable names and safe placeholders.

**Done when**
- PostgreSQL and Redis start.
- API can connect to PostgreSQL.
- Worker can connect to Redis.
- No secrets are committed.

#### Day 5 — Tests and continuous integration

**Tasks**
- Configure Vitest.
- Add a small unit test for shared utilities.
- Add API test setup.
- Add GitHub Actions for install, lint, format check, typecheck, test and build.
- Verify the full Milestone 0 acceptance checklist.
- Update `PROGRESS.md`.

**Checkpoint**
- A clean checkout can install and run the foundation.
- All required CI checks pass.

---

### Week 2 — GitHub App and pull-request events

#### Day 6 — GitHub App setup

**Tasks**
- Create a development GitHub App.
- Configure callback and webhook URLs.
- Select minimum required repository permissions.
- Store App ID, private key and webhook secret in local environment variables.
- Document how to run webhook testing locally.

**Done when**
- The development App is configured.
- Credentials remain outside source control.

#### Day 7 — Installation and repository connection

**Tasks**
- Implement the GitHub App installation callback.
- Exchange the installation context for server-side credentials.
- Persist installation and repository metadata.
- Add repository listing/selection API.
- Enforce the current user's access to connected repositories.

**Done when**
- A test repository can be connected and listed through the application.

#### Day 8 — Secure webhook receiver

**Tasks**
- Implement the GitHub webhook endpoint.
- Verify `X-Hub-Signature-256` using the raw request body.
- Accept only required pull-request events/actions.
- Persist delivery IDs with a uniqueness constraint.
- Return appropriate responses for invalid and duplicate deliveries.

**Done when**
- Invalid signatures are rejected.
- Replayed delivery IDs are not processed twice.

#### Day 9 — Pull-request metadata and diff retrieval

**Tasks**
- Retrieve PR number, base SHA and head SHA.
- Retrieve changed file metadata and patches.
- Handle added, modified, deleted and renamed files.
- Record unsupported, binary and oversized files.
- Store the analysis request identity.

**Done when**
- A test PR produces a correct list of changed files and exact commit SHAs.

#### Day 10 — Background analysis jobs

**Tasks**
- Enqueue one job per repository/PR/base/head identity.
- Add retry handling and job status.
- Handle duplicate jobs idempotently.
- Supersede old jobs when the PR head changes.
- Add worker logging with job and repository identifiers.

**Checkpoint**
- Opening/updating a test PR creates one logical job.
- Duplicate events do not duplicate logical analysis.
- Old-head results cannot replace current-head results.

---

### Week 3 — TypeScript parsing and symbol extraction

#### Day 11 — TypeScript Compiler API integration

**Tasks**
- Integrate the TypeScript Compiler API.
- Support TypeScript and JavaScript through project configuration and `allowJs`.
- Load repository source files without executing scripts.
- Build a compiler `Program` for a controlled fixture repository.
- Record parser errors and unsupported files.

**Done when**
- A fixture project can be parsed and its source files enumerated.

#### Day 12 — Symbol extraction

**Tasks**
- Extract functions, methods, classes and interfaces.
- Extract imports and exports.
- Record source spans, file path, symbol kind and enclosing scope.
- Design revision-specific symbol IDs.
- Handle same-name symbols in different files/scopes.

**Done when**
- Parser fixtures produce expected symbol records and stable identities within the same analyzer version.

#### Day 13 — Reference and dependency resolution

**Tasks**
- Resolve supported imports and exports.
- Resolve supported function and method references.
- Record edge type and source location.
- Mark dynamic/unresolved references explicitly.
- Avoid inventing edges for ambiguous references.

**Done when**
- Known fixture relationships resolve correctly.
- Unresolved cases are visible in the output.

#### Day 14 — Parser fixture coverage and baseline

**Tasks**
- Add fixtures for re-exports, inheritance, interfaces, aliases and circular imports.
- Add fixtures for dynamic imports and unsupported patterns.
- Add unit tests for source-location mapping.
- Measure compiler cold-start time and peak memory on at least two fixture sizes.

**Done when**
- Parser tests pass.
- Initial parser performance results are recorded in the repository.

#### Day 15 — Parser milestone review

**Tasks**
- Review parser package boundaries and symbol identity.
- Fix correctness issues.
- Run typecheck, lint, tests and build.
- Document supported constructs and limitations.
- Update `PROGRESS.md`.

**Checkpoint**
- The parser produces useful, test-backed symbol and relationship data for the supported JS/TS subset.

---

### Week 4 — Dependency graph and GitHub feedback

#### Day 16 — Dependency graph storage

**Tasks**
- Add symbol and dependency-edge database models.
- Store typed edges and provenance.
- Add indexes for repository/revision and edge lookups.
- Load graph records into in-memory adjacency maps in the worker.
- Keep data scoped to the exact revision and analyzer version.

**Done when**
- A fixture repository can be represented as a directed graph.

#### Day 17 — Reverse BFS impact analysis

**Tasks**
- Implement reverse breadth-first traversal from changed symbols.
- Identify direct and transitive dependents.
- Add visited-set cycle handling.
- Add maximum depth and node/edge budgets.
- Reconstruct evidence paths for each impacted symbol.

**Done when**
- Graph fixtures return expected direct/transitive impacts.
- Cycles terminate safely.
- Each result includes an evidence path or an uncertainty reason.

#### Day 18 — Route and entry-point tagging

**Tasks**
- Add a small explicit rule set for Express routes and routers.
- Add basic Next.js `app/**/route.ts` and `pages/api/**` detection.
- Tag recognized route handlers as public entry points.
- Trace changed symbols to supported entry points.
- Add positive and negative fixtures.

**Done when**
- Supported route patterns are detected.
- Unsupported patterns are not reported as confirmed routes.

#### Day 19 — GitHub Check Run and PR summary

**Tasks**
- Add minimum GitHub permissions for Check Runs.
- Publish a Check Run for the analyzed head SHA.
- Create a PR summary comment with a stable marker.
- Update the existing comment on retries/re-analysis.
- Include a link to detailed analysis.
- Show unresolved-analysis warnings.

**Done when**
- A test PR displays a Check Run and one maintained summary comment.
- Repeated events do not create comment spam.

#### Day 20 — Impact milestone review

**Tasks**
- Test stale head SHA behavior.
- Test duplicate webhooks and retries.
- Review impact path accuracy.
- Fix graph traversal issues.
- Run all checks and update `PROGRESS.md`.

**Checkpoint**
- A code change in a test PR produces a traceable impact report in GitHub.

---

### Week 5 — Risk scoring, test recommendations and dashboard

#### Day 21 — Deterministic risk factors

**Tasks**
- Implement change complexity.
- Implement dependency impact.
- Implement test evidence gap.
- Implement supported API/schema contract signals.
- Keep historical failure signal unavailable until reliable data exists.
- Store raw factor values and normalized scores.

**Done when**
- Risk factors are deterministic and independently testable.

#### Day 22 — Missing-data normalization and severity rules

**Tasks**
- Implement dynamic weight re-normalization.
- Calculate evidence coverage separately.
- Show “Insufficient evidence” when no factors are available.
- Add confirmed severity floors for supported breaking changes.
- Test every missing-factor and override case.

**Done when**
- Missing data cannot silently reduce risk.
- Uncertain evidence cannot trigger confirmed severity overrides.
- Same inputs/model version produce the same result.

#### Day 23 — Test discovery and ranking

**Tasks**
- Discover common `*.test.*` and `*.spec.*` files.
- Identify tests importing or referencing changed/affected symbols.
- Rank direct references above indirect candidates.
- Store recommendation evidence.
- Report when no reliable test relationship is found.

**Done when**
- Fixture PRs produce explainable test recommendations.
- Recommendations are not described as tests that were executed.

#### Day 24 — Dashboard foundation

**Tasks**
- Build repository list and repository overview.
- Build pull-request list and analysis status.
- Add analysis details page.
- Show changed and affected symbols.
- Show risk score and factor breakdown.
- Add loading, empty, error and stale-result states.

**Done when**
- A developer can navigate from a connected repository to a PR analysis report.

#### Day 25 — Interactive graph and dashboard checkpoint

**Tasks**
- Integrate React Flow.
- Display changed symbols and impacted symbols.
- Display direct/transitive paths.
- Add node details and source links.
- Add test recommendations and evidence coverage.
- Verify dashboard data matches the analyzed head SHA.
- Update `PROGRESS.md`.

**Checkpoint**
- The end-to-end MVP can connect a repository, analyze a PR, publish GitHub feedback and display results in the dashboard.

---

## Final 5 days — Incremental indexing, validation and demo

#### Day 26 — Base-branch snapshot design

**Tasks**
- Define snapshot identity using repository ID, commit SHA, analyzer version and config hash.
- Persist extracted symbol metadata and graph snapshot metadata.
- Load a compatible snapshot for a PR base SHA.
- Measure snapshot creation and loading cost.
- Do not attempt to serialize a live TypeScript `Program`.

**Done when**
- A compatible base snapshot can be created, stored and loaded.

#### Day 27 — Incremental update and safe fallback

**Tasks**
- Re-parse changed files from the PR head.
- Identify affected importers/dependents for re-resolution.
- Invalidate snapshots when analyzer/configuration changes.
- Add full-index fallback for missing, corrupt or unsafe snapshots.
- Test changes to exports and module configuration.

**Done when**
- Incremental results match a full-index result on the controlled fixture suite.
- Unsafe incremental cases fall back to full indexing.

#### Day 28 — Benchmark graph storage and analysis

**Tasks**
- Compare PostgreSQL relational graph loading with in-memory adjacency maps.
- Prototype compressed adjacency snapshots only if useful.
- Measure index build, load time, traversal latency and peak memory.
- Record fixture sizes and hardware.
- Keep the simplest approach unless an alternative provides measured benefit.

**Done when**
- A benchmark report exists.
- No unverified performance target is claimed.

#### Day 29 — Security and end-to-end validation

**Tasks**
- Test invalid webhook signatures.
- Test duplicate deliveries and stale jobs.
- Test repository/organization authorization.
- Test path traversal and oversized-file handling.
- Verify analysis workers never execute repository scripts.
- Run integration and end-to-end tests.
- Fix high-priority defects.

**Done when**
- Security and core workflow checks pass.
- Known limitations are documented.

#### Day 30 — Final review, demo and resume evidence

**Tasks**
- Run a clean setup from the README.
- Run lint, format check, typecheck, tests and production build.
- Demonstrate connecting a GitHub repository.
- Demonstrate a PR change and its dependency impact path.
- Demonstrate risk explanation and test recommendations.
- Capture genuine screenshots.
- Record benchmark methodology and actual results.
- Update README, PLAN and `PROGRESS.md`.
- Prepare a short architecture/interview explanation.

**Done when**
- The project can be demonstrated from a clean environment.
- Resume metrics are backed by reproducible results.
- Incomplete features are clearly labelled.

---

## Daily Codex session routine

At the beginning of each day:

1. Start a fresh Codex session.
2. Ask Codex to read `README.md`, `PLAN.md`, `30_DAY_PLAN.md`, and `PROGRESS.md`.
3. Tell it the current day and the exact day's objective.
4. Ask it to inspect the repository before editing.
5. Ask it to implement only that day's scope.
6. Require tests and acceptance checks.
7. Review the diff before accepting changes.
8. Update `PROGRESS.md` with actual results.
9. Commit the working checkpoint.

### Reusable daily prompt

```text
We are building ImpactLens.

Read README.md, PLAN.md, 30_DAY_PLAN.md, and PROGRESS.md first.

Today is Day [N] of the 30-day plan.

Follow only the tasks and acceptance criteria for Day [N].
Inspect the current repository and existing implementation before editing.
Do not redo completed work.
Do not start future-day features.
Do not invent test results or mark incomplete tasks as done.

Implement the day's scope, run relevant checks, fix issues caused by your changes,
and report:
1. Files created/modified
2. Design decisions
3. Commands executed
4. Actual test/check results
5. Known limitations or blockers
6. Exact PROGRESS.md updates needed

Stop after today's scope.
```

## Schedule adjustment rule

If a day takes longer than expected:

- Keep the day marked `IN PROGRESS`.
- Record the blocker in `PROGRESS.md`.
- Finish and test the current work before starting the next day's feature.
- Move later tasks forward as needed.
- Do not remove tests or security checks just to preserve the 30-day deadline.

**Success means a working, explainable and measured project—not merely finishing 30 checkboxes.**
