# ImpactLens — Development Plan

> Engineering plan for a placement-focused, locally developed application with a reproducible analysis demo.

**Project:** ImpactLens — Intelligent Code Change Impact Analyzer  
**Primary objective:** Compare two manually selected revisions of a public GitHub repository, identify changed symbols, trace supported dependencies, recommend regression tests, and produce an explainable risk report.

**Status** — The original 30-day local-first plan and corrective Days 31–38 are complete. Day 39 is ready for benchmark verification and documentation. Live GitHub OAuth verification is deferred to Day 40. [Progress tracker](PROGRESS.md)

---

## 1. Scope decision

ImpactLens should be ambitious enough to demonstrate SDE-level engineering, but small enough for an individual student to implement and explain.

### Core MVP

- Manual entry of a public GitHub repository URL and base and head revisions.
- Revision resolution and comparison of two immutable commit trees.
- JavaScript/TypeScript analysis using the TypeScript Compiler API.
- Symbol extraction and supported reference resolution.
- Dependency graph and reverse-BFS impact analysis.
- Basic Express/Next.js route entry-point tagging.
- Test-file discovery and recommendations.
- Deterministic, explainable risk score.
- Next.js dashboard with an interactive dependency graph.
- PostgreSQL, Redis, BullMQ, Docker Compose, and automated local tests.
- Reproducible benchmarks and a local demo.

### After the MVP

- Base-branch snapshot caching and incremental updates.
- Improved TypeScript semantic resolution.
- Coverage-data ingestion.
- Historical analysis and benchmark improvements.
- Optional AI explanation assistant.

### Outside the original MVP scope

- GitHub Apps, webhooks, automated Check Runs and PR comments, and GitHub Actions CI/CD. The owner publishes source manually.
- Private repository access and application account onboarding.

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

1. Enter a public GitHub repository URL and select a base and head branch, tag, or full commit SHA.
2. Validate the repository and resolve both selections to exact commit SHAs.
3. Submit a local comparison job keyed by repository, SHA pair, analyzer version, and configuration.
4. The worker reads the selected source trees and computes the changed files and line ranges.
5. Parse source files, build the dependency graph, and trace direct and transitive impact.
6. Identify affected routes and relevant tests, then calculate risk and evidence coverage.
7. Store the results and display the comparison in the local dashboard with source links pinned to commits.

---

## 4. Competitor positioning

ImpactLens overlaps with code-review assistants, static-analysis tools, security scanners, and pull-request workflow products.

The comparison report answers specific code review questions.

- What symbols changed?
- Which components depend on them?
- Which application entry points may be affected?
- Which tests are relevant?
- Why did the analyzer include each component?
- What could not be resolved?

This is a positioning hypothesis, not a claim that competing products lack dependency analysis. Keep competitor research current before public launch.

---

## 5. Functional requirements

### FR-01 — Public repository and revision selection

- Accept a canonical HTTPS `github.com/owner/repository` URL for a public repository. Normalize an optional `.git` suffix and trailing slash.
- Require base and head selections from that repository. Accept branch names, tag names, and full commit SHAs. Require callers to qualify ambiguous branch or tag names.
- Resolve each selection to a commit and show the pinned SHAs. Return actionable validation and retrieval errors for inaccessible repositories or missing revisions.

### FR-02 — Local analysis submission

- Use a manually submitted request to create or reuse a comparison run.
- Deduplicate concurrent submissions of the same repository, base and head SHAs, analyzer version, and configuration hash.
- Allow a deliberate rerun of a terminal execution using its original pins. One terminal source ID authorizes one successor generation. An intentional later rerun targets that successor after it finishes. Keep each report accessible by its existing run ID.
- Queue processing in BullMQ and track status, attempts, and terminal errors. Retries must preserve the submitted SHAs and avoid duplicate results.

### FR-03 — Revision handling

- Read public Git objects in a server-managed temporary workspace. Compare the exact selected trees, including when neither revision is an ancestor of the other.
- Record changed files and old and new line ranges. Recognize additions, modifications, deletions, and renames supported by the diff; record omissions for binary, generated, oversized, or unsupported files.
- Use the head graph for present symbols and retain base-revision evidence for deleted symbols and files. Preserve the analyzed pair in history when a branch or tag later moves.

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
- Next.js `app/**/route.ts` and `pages/api/**` route files within a project supported by repository metadata.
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
- Evaluate each breaking HTTP removal independently of aggregate factor availability.
- Display insufficient evidence for a churn-only score and require complete core analysis for Critical severity.
- Store score model version and factor evidence.

### FR-09: Test intelligence

- Discover `*.test.*` and `*.spec.*` files using configurable patterns.
- Find tests importing or referencing changed and affected symbols.
- Ingest coverage data only if a supported report is supplied.
- Rank test recommendations with evidence.
- Report test gaps and uncertainty.
- Base runtime test-gap scoring on declarations with runtime evidence.
- Do not execute repository tests inside the ImpactLens worker.

### FR-10 — Local comparison report

- Publish a complete result to the local dashboard for the pinned base and head SHAs.
- Include score, severity, evidence coverage, changed and impacted symbols, affected entry points, dependency paths, recommended tests, and unresolved-analysis warnings.
- Link each supported finding to its source revision and location. Store reports by run ID so comparisons for different revision pairs cannot overwrite one another.

### FR-11: Dashboard

- Show recent public repositories and comparison history.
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

- **Security:** local API access, validated public repository and revision input, and safe source handling.
- **Reliability:** idempotent manual submissions, retry-safe jobs, and results isolated by immutable comparison identity.
- **Performance:** bounded analysis time, memory, file count, graph size, and concurrency.
- **Maintainability:** clear package boundaries, shared types, test fixtures, and versioned algorithms.
- **Observability:** structured logs, request/job IDs, queue metrics, and analysis timing.
- **Reproducibility:** identical inputs and analyzer/model versions produce the same deterministic core result.
- **Privacy:** documented source retention, deletion, and optional AI data sharing.

---

## 7. Architecture

### Logical components

1. **Next.js web app** for repository and revision entry, comparison history, reports, and graph visualization.
2. **Express API** for validating submissions, pinning revisions, and serving comparison status and results.
3. **Public repository reader** for bounded, unauthenticated Git access to the selected repository and source trees.
4. **Redis and BullMQ** for local asynchronous jobs and bounded retries.
5. **Worker and TypeScript Compiler API** for diffs, symbol extraction, and supported reference resolution.
6. **Graph and impact engine** for typed edges, reverse traversal, and evidence paths.
7. **Test and risk engines** for ranked regression recommendations, deterministic scores, and evidence coverage.
8. **PostgreSQL and Prisma** for repository metadata, revision pairs, runs, graphs, and reports.

### Architecture diagram

```mermaid
flowchart TD
    A[Public repository URL and two revisions] --> B[Next.js submission form]
    B --> C[Local Express API]
    C --> D[Resolve and pin Git commits]
    D --> E[Redis and BullMQ]
    E --> F[Worker reads source trees and compares revisions]
    F --> G[TypeScript Compiler API and symbol index]
    G --> H[Dependency graph and reverse BFS]
    H --> I[Route impact, tests, and risk]
    I --> J[(PostgreSQL via Prisma)]
    J --> K[Next.js report and graph]
```

The local API and analysis worker require PostgreSQL and Redis configuration. Each exposes loopback liveness and bounded dependency readiness checks. The worker readiness check also covers consumer state. A Redis-only probe is available through the explicit diagnostic flag.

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

Full repository parsing on every comparison may become expensive. Add caching after the basic parser and graph are correct.

### Snapshot identity

`(repository_id, commit_sha, analyzer_version, config_hash)`

Include the relevant project configuration hash because changes to `tsconfig`, path aliases, module settings, or package export metadata can invalidate symbol resolution.

### Proposed workflow

1. Index the base commit on demand during a manual comparison.
2. Persist extracted symbol metadata and dependency adjacency data as a versioned snapshot.
3. On a later manual comparison, load the exact compatible snapshot for `base_sha`.
4. Parse changed files from the head revision.
5. Re-resolve changed modules and their importers/dependents.
6. Update the graph for the manual comparison.
7. Store the analysis result against the exact base and head SHAs.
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

Accept a supported coverage artifact supplied by the developer. Use its coverage mappings to link tests to source files or symbols.

### Safety rule

ImpactLens workers do not execute repository tests or package scripts. The developer can run recommended tests in their own environment.

---

## 14. Local comparison report

For each run, show the public repository, pinned base and head SHAs, changed files and symbols, affected entry points, direct and transitive impact paths, score and evidence coverage, and regression test recommendations. Show skipped files and unresolved edges alongside the findings. Source links point to the exact commit for the evidence, including the base revision for deleted code. A new comparison creates a separate history entry when its resolved SHA pair changes.

## 15. Database design

### Initial tables

The existing Prisma migration defines `users`, `organizations`, and `organization_members`. Preserve the migration and those tables. The local comparison workflow requires no account or organization setup.

| Planned table | Purpose |
|---|---|
| `repositories` | Canonical public repository URLs |
| `commits` | Commit SHAs associated with each repository |
| `analysis_jobs` | Local job lifecycle and attempts |
| `analysis_runs` | Pinned revision pair and analyzer/config identity |
| `source_symbols` | Symbol metadata and source locations |
| `dependency_edges` | Typed relationships and provenance |
| `changed_symbols` | Symbols changed by a comparison |
| `impact_results` | Affected symbols, paths, and confidence |
| `risk_assessments` | Model version, factors, score, and evidence coverage |
| `test_recommendations` | Test candidates, rank, and evidence |
| `graph_snapshots` | Optional revision snapshot metadata |
| `ai_reports` | Optional evidence-based explanations |

Use a unique execution key over the owner, repository, base SHA, head SHA, analyzer version, configuration hash and execution generation. PostgreSQL retains existing execution IDs and per-execution results. Keep reports associated with the execution and graph evidence scoped to its revision. A terminal deletion clears the report and reserves the generation. Index the job status, revision, symbol key, and edge endpoints. Day 37 covers retention and cleanup.

## 16. API design

`GET /health` checks process liveness. `GET /ready` checks PostgreSQL and Redis connectivity and returns 503 when a check fails. The separate graph route remains planned.

| Method | Endpoint | Purpose |
|---|---|---|
| `POST` | `/api/v1/analyses` | Accept repository URL, base, and head and return the run ID and pinned SHAs |
| `GET` | `/api/v1/analyses` | List local execution history with cursor pagination |
| `GET` | `/api/v1/analyses/:id` | Get status and results for a pinned comparison |
| `POST` | `/api/v1/analyses/:id/rerun` | Create or retrieve the terminal execution's one successor with the same pinned commits |
| `GET` | `/api/v1/analyses/:id/graph` | Get dependency graph and evidence paths |

Finalize request and response schemas with Zod. Keep status and errors useful for invalid revisions, unavailable public repositories, and bounded worker failures.

## 17. Security design

- Keep the planned API on the loopback interface. Use local service credentials from ignored environment files.
- Restrict input to public GitHub repository HTTPS URLs. Reject URL credentials, unexpected hosts and ports, and redirects outside the allowed host.
- Use read-only Git object access through an isolated temporary workspace. Disable interactive credential prompts and keep repository-controlled scripts, hooks, filters, and submodules out of the execution path.
- Validate revisions and pass arguments without shell expansion. Treat repository source and configuration as data.
- Prevent path escapes and bound download size, file count, file size, CPU, memory, and time.
- Keep raw source and credentials out of logs. Clean up temporary source artifacts after success or failure.
- Supply optional external AI services with selected analysis evidence only after an explicit product decision.

## 18. Revised implementation roadmap

### Phase 0 — Local project setup

The existing foundation includes the npm workspaces, strict TypeScript, shared types, Next.js, Express, and worker scaffolds. Docker Compose runs PostgreSQL and Redis locally. Prisma migrations, BullMQ configuration, environment examples, and local lint, formatting, typecheck, test, and build commands are in place. [Verification history](PROGRESS.md)

### Phase 1 — Manual public repository comparison

- Validate public repository URLs and revision selections.
- Resolve immutable commit SHAs and retrieve source trees and diffs.
- Store comparison identities and enqueue one logical job per identity.
- Verify input errors, repeated submissions, retries, and isolation between different SHA pairs.

**Acceptance**

A manual submission for a known public comparison pins the correct SHAs, identifies the expected changed files, and creates one logical local job.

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

### Phase 3 — Dependency graph and impact analysis

Tasks:
- [ ] Store symbols and typed edges in PostgreSQL.
- [ ] Build in-memory adjacency maps in the worker.
- [ ] Implement bounded reverse BFS.
- [ ] Identify direct and transitive impact.
- [ ] Preserve evidence paths.
- [ ] Add cycle-safe traversal.
- [ ] Add basic Express and Next.js route entry-point tagging.
- [ ] Persist impact results and evidence with the exact revision pair.

Acceptance:
- Known fixture changes identify expected dependents.
- Every impact result includes an evidence path or uncertainty status.
- Reports for different revision pairs remain separate after repeated runs and retries.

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

### Phase 5 — Local dashboard and optional snapshot optimization

Tasks:
- [ ] Build the public repository submission form and comparison overview.
- [ ] Build changed/affected symbol lists.
- [ ] Add React Flow dependency graph.
- [ ] Add risk breakdown and evidence coverage.
- [ ] Add test recommendations.
- [ ] Measure the full-index baseline.
- [ ] If measurements justify snapshot reuse, key it by repository, base SHA, analyzer version, and configuration hash. Re-parse changed files and affected importers, test full-index fallback, and benchmark parity and performance.

Acceptance:
- Dashboard displays the exact analyzed base and head SHAs.
- Local submission and report inspection work end to end. If snapshotting is implemented, parity and full-index fallback pass before enabling it.

### Phase 6 — Final evaluation

**Tasks**

- [ ] Complete benchmark suite.
- [ ] Test on labelled fixtures and public repositories.
- [ ] Document limitations and supported patterns.
- [ ] Prepare a working technical demo.

**Acceptance**

- Benchmark results are reproducible.
- Resume claims are supported by saved results.

Optional AI exploration can follow the demo. Require evidence-only input, validated output and references, and measured cost and latency. Keep graph construction and scoring deterministic.

---

## 19. Incremental indexing details

If benchmarks justify snapshot reuse, create a base snapshot on demand when a manually selected base revision is indexed. A subsequent comparison follows these steps.

1. Load the snapshot matching exact `base_sha`, analyzer version, and config hash.
2. Identify changed files from the exact tree diff.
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

- Public URL validation, branch and tag resolution, and exact commit comparison.
- Idempotent submissions, job retries, and isolation between SHA pairs.
- PostgreSQL persistence and Redis/BullMQ error behavior.

### End-to-end tests

- Submit a known public repository and two revisions through the local app.
- Check the pinned SHAs, job completion, affected symbols, dependency paths, risk factors, and test recommendations.
- Verify that a second revision pair produces a separate report.

### Security tests

- Reject malformed URLs, disallowed hosts, unsafe revision input, and path escapes.
- Enforce bounded retrieval and analysis and clean up temporary files after failures.
- Check that untrusted source, configuration, and scripts cannot trigger code execution or leak local credentials.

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
| Job reliability | Success, retry, deduplication and failure counts |
| Repository capacity | Number of files/symbols and language mix |

Strong resume claims should describe what was built and include measured values only after repeatable testing.

---

## 23. Local run and publishing scope

Run Next.js, Express, and the worker locally alongside Docker Compose for PostgreSQL and Redis. Use the checked-in npm scripts for verification before the owner publishes updated source manually. Run the placement demo with a documented public repository and pinned revisions.

## 24. Main risks and mitigations

| Risk | Mitigation |
|---|---|
| Static analysis misses dynamic dependencies | Explicit unresolved states and documented limits |
| False-positive impact paths | Edge provenance, confidence and path display |
| TypeScript Program cold-start | Benchmark early; cache extracted index; limit project scope |
| Moving branches or tags | Pin SHA pairs at submission and keep reports scoped to runs |
| Duplicate local submissions | Unique comparison identity and retry-safe writes |
| Incremental graph becomes incomplete | Conservative importer invalidation and full-index fallback |
| Graph storage becomes expensive | Benchmark relational and snapshot approaches |
| Risk score hides severe changes | Dynamic normalization and confirmed severity floors |
| Test recommendation misses failures | Compare against full-suite baseline |
| Malicious repository content | Static-only analysis, no scripts, resource limits |
| AI hallucination | Evidence-only optional explanation layer |

---

## 25. Definition of done

A milestone is complete only when:

- Implementation is reviewed and runs from a clean local setup.
- Acceptance criteria pass.
- Unit and integration tests exist.
- Relevant edge and failure cases are covered.
- Analysis results are tied to exact commit SHAs and analyzer version.
- Input validation and safe source handling are tested as applicable.
- Logs and metrics support debugging.
- Documentation matches actual behavior.
- No unmeasured performance claim is presented as fact.

---

## 26. Interview preparation

Be ready to explain:

1. How are public repository inputs and revision selections validated?
2. How does the worker read source safely?
3. How do repeated submissions and retries reuse one logical run?
4. How do pinned SHAs make reports reproducible?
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
19. How does a dashboard finding link back to its exact source revision?
20. What are the limitations of static analysis?

---

## 27. Final project direction

The placement demo should show a working static analysis pipeline and the evidence behind its results.

- Manual public repository comparison with pinned revisions.
- Compiler/API-based source analysis.
- Symbol extraction and dependency resolution.
- Graph algorithms and benchmarked indexing performance.
- Explainable risk calculations.
- Evidence-based test recommendations.
- A local report with navigable source evidence.
- Measured accuracy and performance.

Build the deterministic core first. Add snapshot optimization only after measuring the baseline. Add AI last, as an optional explanation feature.

**The target is a credible, demonstrable placement project—not an overbuilt enterprise platform.**

---

## 28. 30-day development schedule

Days 1–5 retain the completed foundation. Day 6 records the scope revision. Days 7–30 are planned. Each day has a local verification checkpoint.

| Day | Focus | Deliverable and acceptance check |
|---:|---|---|
| 1 | Monorepo and toolchain | Four npm workspaces install from a clean checkout. |
| 2 | TypeScript and code quality | Strict TypeScript, shared types, ESLint, and Prettier pass locally. |
| 3 | Application scaffolds | Web, API, and worker start, and the API health endpoint responds. |
| 4 | PostgreSQL, Redis, and Prisma | Compose services reach healthy, migration applies, and the API and worker connect. |
| 5 | Automated local testing | Vitest, the quality checks, and production builds pass from a clean install. |
| 6 | Scope revision | Remove GitHub automation and App authentication, update the plans, and rerun local checks. |
| 7 | Public repository and revision input | Define the comparison contract and validate public GitHub URLs and branch, tag, or SHA inputs with fixtures. |
| 8 | Public Git retrieval and revision pinning | Resolve known branches, tags, and commits to expected SHAs. Bound retrieval and cover missing revisions and cleanup. |
| 9 | Exact revision diff | Produce expected changes and old and new line ranges for additions, edits, deletions, and renames. Record skipped files. |
| 10 | Local analysis jobs | Persist comparison identities and enqueue via BullMQ. Duplicate submissions reuse one logical run, and retries keep the pinned SHAs. |
| 11 | TypeScript Compiler API | Build a Program for fixture JS/TS trees and enumerate supported inputs with diagnostics. |
| 12 | Symbol extraction | Capture declaration kinds, stable symbol keys, revision identity, and source ranges. |
| 13 | Dependency resolution | Resolve supported imports, exports, calls, and references. Mark unsupported or dynamic cases. |
| 14 | Parser fixtures and baseline | Verify expected symbols and edges, then measure cold-start time and memory on fixture sizes. |
| 15 | Parser checkpoint | Run local checks and document supported constructs with fixture evidence. |
| 16 | Dependency graph persistence | Store revision-scoped nodes, typed edges, and provenance, then load worker adjacency maps. |
| 17 | Change mapping and reverse BFS | Map changed lines to symbols and recover bounded direct and transitive impact paths. Cover cycles and deleted code. |
| 18 | Route and entry-point tagging | Verify supported Express and Next.js patterns on positive and negative fixtures. |
| 19 | Persist and serve impact reports | Return changed symbols, impacted symbols, evidence paths, and uncertainty by pinned run ID. |
| 20 | Impact checkpoint | Run a manual fixture comparison through job, parser, graph, and result retrieval. Verify retry safety and separate results for different SHA pairs. |
| 21 | Risk factors | Compute deterministic complexity, dependency impact, and supported contract factors with raw evidence. |
| 22 | Explainable scoring | Verify missing-factor normalization, evidence coverage, score versions, and confirmed severity floors. |
| 23 | Regression test recommendations | Rank fixture tests with traceable evidence, report gaps, and connect available evidence to the risk score. |
| 24 | Dashboard submission and history | Submit a URL and revisions, show pinned SHAs, and handle pending, error, empty, and completed states. |
| 25 | Interactive graph and report | Inspect paths, risk factors, test recommendations, and source links in a complete local comparison. |
| 26 | Benchmark the baseline | Measure labelled impact accuracy, runtime, and memory across documented fixture sizes. Establish the full-index baseline. |
| 27 | Optional snapshot reuse | If the baseline supports it, implement revision-keyed reuse and verify full-index parity and fallback. Otherwise improve baseline coverage and correctness. |
| 28 | Benchmark review | Save reproducible accuracy and performance results. Compare snapshot reuse only if implemented. |
| 29 | Local security and end-to-end validation | Verify input restrictions, resource bounds, retry behavior, and a public repository comparison through the dashboard. |
| 30 | Demo, documentation, and resume evidence | Reproduce setup and demo from a clean environment. Record benchmark methodology, verified results, and supported limitations. |

Optional evidence-grounded AI remains outside the 30-day critical path.

## 29. Corrective roadmap (Days 31–40)

The Days 1–30 schedule records the original local-first scope. The loopback application remains the supported local deployment. A public multi-user deployment depends on verified authentication, authorization, user isolation, and operational safeguards. Day 40 audits release readiness for each deployment model.

| Day | Milestone | Audit findings | Acceptance |
|---:|---|---|---|
| 31 | Dependency graph correctness | H1, H2 | Eager variable initializers reach their enclosing callables and endpoints. Retargeted named re-exports reach their consumers with binding-specific evidence. Historical reports stay readable and incompatible snapshots trigger full indexing. |
| 32 | Risk scoring and endpoint correctness | H3, H4, M1–M3 | Verify HTTP removal floors and independent confirmation, churn-only severity, runtime test-gap eligibility, and project-scoped Next.js routes against labelled comparisons. Verify historical report readability, snapshot isolation and compatible replay. |
| 33 | Analysis rerun, worker readiness and recovery | H5, M9, M10 | Verify failed, partial and completed reruns, stable history and concurrent deduplication. Verify separate liveness and readiness, config errors and dependency recovery. Reconcile completed Redis deliveries with pending PostgreSQL executions using a fenced replacement. |
| 34 | Clerk authentication, GitHub OAuth and API authorization | H6 | Verify session authentication and API authorization in the local deployment. Live GitHub OAuth verification is deferred to Day 40. |
| 35 | User ownership, isolated history and account controls | H6 | Verify two-account isolation across Express and the Next.js bridge, Clerk account controls and session handling, terminal deletion, concurrency, stale-worker fencing and historical compatibility. |
| 36 | Repository selection, branch/tag selection and history filters | M12 | Verify selection and filtering with pinned revisions and isolated history. |
| 37 | Resource limits, queue isolation, retention and operational safety | H7, M8, M11, M13, M15 | Verify workload limits, queue isolation, retention and failure behavior. |
| 38 | Remaining analyzer and dashboard improvements | M4–M7, M14 | Verify each remaining finding with targeted regression coverage. |
| 39 | Benchmark verification and documentation corrections | D1–D7 | Reproduce measurements and align documentation with observed behavior. |
| 40 | Final security, integration and release audit | — | Verify live Clerk GitHub consent, callback, sign-out and two-account isolation. Review end-to-end evidence and record release readiness and unresolved findings. |

Day 37 acceptance includes PostgreSQL-serialized per-owner and global admission, a shared request budget for authenticated writes, process-level worker bounds, and cleanup of abandoned Git scratch. Equivalent GitHub requests share in-flight work while submission refreshes mutable refs. API, worker and reconciler pair each PostgreSQL installation to an isolated Redis queue prefix. Polling uses an owner-scoped status projection and requests the bounded report when the selected run completes. Administrative retention previews bounded batches, protects active and retained references, and preserves IDs and generations. Verification includes two PostgreSQL databases sharing Redis, historical migration compatibility and recovery after a matched PostgreSQL and Redis backup restore. Live GitHub OAuth stays on Day 40.

Day 38 acceptance covers M4–M7 and M14. Reproduce the baseline failures, then verify declaration correspondence, bounded test discovery and compiler project selection, and incomplete evidence reporting. Compare pinned source through Git, the worker and PostgreSQL. Verify dashboard selection when the two saved paths end at different nodes in one file. Check historical reads, compatible snapshot replay and the full suite on disposable PostgreSQL and Redis services. Live GitHub OAuth remains on Day 40.

Day 31 verification requires real Git fixture comparisons through the analyzer, graph, reverse BFS and HTTP endpoint projection. Include negative controls for deferred callables, shadowed symbols, unrelated barrel exports and type-only usage. Run the full quality suite against disposable PostgreSQL and Redis services and verify fresh-index and compatible-snapshot report parity.

## Daily Codex session routine

At the beginning of each day:

1. Start a fresh Codex session.
2. Ask Codex to read `README.md`, `PLAN.md`, and `PROGRESS.md`.
3. Tell it the current day and the exact day's objective.
4. Ask it to inspect the repository before editing.
5. Ask it to implement only that day's scope.
6. Require tests and acceptance checks.
7. Review the diff before accepting changes.
8. Update `PROGRESS.md` with actual results.
9. The owner handles commits and publishing manually.

### Reusable daily prompt

```text
We are building ImpactLens.

Read README.md, PLAN.md, and PROGRESS.md first.

Today is Day [N] of the ImpactLens roadmap.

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
