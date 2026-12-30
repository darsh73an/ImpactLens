# ImpactLens — Development Plan

> Engineering plan for a placement-focused, locally developed application with a reproducible analysis demo.

**Project:** ImpactLens — Intelligent Code Change Impact Analyzer  
**Primary objective:** Compare two manually selected revisions of a public GitHub repository, identify changed symbols, trace supported dependencies, recommend regression tests, and produce an explainable risk report.

**Status** — Days 1–39 and 41–46 are complete. Days 40 and 47 are **IN PROGRESS** with live OAuth acceptance deferred. [Progress tracker](PROGRESS.md) · [Day 47 verification](docs/day47-verification.md)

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

### Revised implementation scope

| Classification | Features and decisions |
|---|---|
| Implemented and verified | Manual public GitHub comparisons, immutable pins, signed-in ownership with signed test sessions, repository and revision discovery, history and filtering, execution generations, deletion, durable queue recovery, admission and bounded administrative retention. |
| Implemented with limitations | JS/TS static analysis, Express and Next.js route detection, graph witnesses, evidence-based risk, test recommendations and exact revision snapshot reuse. Results depend on supported patterns and resource budgets. Local fixture benchmarks and public diagnostic replays characterize the observed inputs. |
| Pending Day 40 acceptance | Clerk GitHub consent and callback, an authenticated analysis, sign-out and isolation with two live GitHub accounts. |
| Deferred | Runtime coverage ingestion, reliable historical failure inputs, optional AI explanations and broader language support have no scheduled implementation. |
| Superseded | Per-file incremental reindexing and compressed adjacency artifacts gave way to complete immutable revision snapshots backed by normalized relational graphs. Reports embed their graph projection. |
| Deliberately excluded | GitHub App installations, webhooks, PR comments and Check Runs require repository permissions and external event processing outside the local workflow. Private analysis adds credential handling, private code retention and repository authorization. Hosted CI automation adds hosted ingress, secrets, execution isolation and operational ownership. The owner publishes source manually. Clerk GitHub sign-in is an account identity flow for the local dashboard. |
| Deliberately excluded | Target repository script or test execution, enterprise billing and organization authorization, distributed infrastructure and universal regression prediction. |

The original schedule and phase proposals below record development history. Current setup and behavior are documented in the README. [Verified architecture and operation](README.md)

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
3. Submit a local comparison job keyed by owner, repository, ordered SHA pair, analyzer version and configuration.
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
- Deduplicate concurrent submissions of the same owner, repository, ordered base and head SHAs, analyzer version and configuration hash.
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
- Controller and decorator framework detection is outside current coverage.

Use each pin’s test inventory to exclude test registrations and applications before resolving mounts. Keep production routers and static test dependencies. Consider reachable Express middleware prefixes when testing whether a missing method/path may still respond. Mark overlapping removals indeterminate unless an explicit registration establishes availability.

Route findings carry framework, method, route template, source provenance and supported handler links in the report and snapshot metadata.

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
- Runtime coverage ingestion is deferred.
- Rank test recommendations with evidence.
- Report test gaps and uncertainty.
- Base runtime test-gap scoring on declarations with runtime evidence.
- Do not execute repository tests inside the ImpactLens worker.

### FR-10 — Local comparison report

- Publish the available evidence and completion flags to the local dashboard for the pinned base and head SHAs.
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
- Use a responsive, revision-centered workspace and shared design tokens across Midnight Bento and Misty Violet. Restore the theme preference before paint and follow the system theme until a preference is set.

### FR-12: Optional AI explanation (deferred proposal)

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

The Next.js dashboard uses a same-origin server bridge for Clerk session forwarding. Express verifies the identity, pins public GitHub revisions and persists owner-scoped jobs before attempting BullMQ delivery. PostgreSQL holds execution state, reports and revision evidence. Redis handles delivery, retries and stalled work. The worker reconciles deliveries against durable state and uses attempt tokens to fence publication. It verifies exact Git inputs, restores compatible revision evidence or starts bounded compiler workers, runs reverse BFS in memory and publishes graphs and report atomically.

The API and worker each expose loopback liveness and readiness. Worker readiness also covers consumer state. The worker offers an explicit Redis probe. [Architecture diagram and process boundaries](README.md#3-architecture)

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

### Persisted dependency edge types

- `IMPORTS`
- `CALLS`
- `REFERENCES`
- `EXTENDS`
- `IMPLEMENTS`


Each relationship records:

- Source module or declaration.
- Target module or declaration, when resolved.
- Edge type.
- Source location.
- Resolution status.
- Evidence kind and runtime or type usage.

Routes and test recommendations use report/snapshot metadata and supported graph relationships.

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

## 10. Revision snapshot reuse

Each revision is looked up by repository, pinned commit, analyzer version and configuration hash. An eligible hit restores validated normalized graph data and route, test inventory and coverage metadata. Each incompatible, corrupt, missing or unavailable snapshot triggers a full index for that revision. All comparisons still verify both Git trees, compute the exact diff and generate new traversal, recommendation and risk findings. Per-file incremental indexing and cross-commit mutation were superseded.

## 11. Graph persistence decision

PostgreSQL holds normalized graph revisions, nodes and dependency observations. The worker constructs adjacency maps and performs bounded BFS in memory. Publication batches write graph rows, and reusable metadata references a checked graph. The old compressed adjacency artifact proposal is superseded. Report fixture sizes, stage timings and memory with the recorded environment. [Historical and current benchmarks](docs/day39-verification.md)

## 12. Risk scoring

### Initial factors

| Factor | Weight | Example signals |
|---|---:|---|
| C — Change complexity | 0.30 | Observed Git churn |
| D — Dependency impact | 0.25 | Number/depth of affected symbols and entry points |
| T — Test evidence gap | 0.20 | Eligible runtime declarations without direct static test links |
| A — Contract impact | 0.15 | Supported HTTP contract and route impact |
| H — Historical failure signal | 0.10 | Unavailable in the current producer |

All factor scores are normalized to 0–100.

### Dynamic weight re-normalization

Let `A` be the set of available factors and `w_i` their configured weights.

`Risk = sum(w_i * score_i for i in A) / sum(w_i for i in A)`

This prevents missing historical data from artificially capping the maximum score.

Calculate evidence coverage separately:

`Coverage = sum(w_i for i in A) / sum(all configured weights)`

Display risk and evidence coverage separately. The implementation labels evidence coverage as follows.

- High evidence coverage: 80% or more.
- Partial evidence coverage: 50–79%.
- Low evidence coverage: below 50%.

These thresholds classify the available configured weight.

No available factor yields a null score. Churn alone can yield a numeric score with Insufficient evidence severity. Incomplete core evidence also blocks Low and Critical.

### Severity floor overrides

A weighted average can hide an important breaking change. Apply a minimum severity only when the condition is confirmed by supported analysis.

A confirmed supported public HTTP removal or five confirmed affected public entry points can set a minimum High severity. A confirmed removal can apply independently of the aggregate contract factor. The schema floor exists as a scoring input with no current analyzer evidence producer.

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

The Prisma schema and migrations define these tables.

| Table | Role and relationships |
|---|---|
| `users` | Clerk issuer/subject, local revocation and owner write window. |
| `organizations`, `organization_members` | Legacy membership schema connected to users. Application authorization is per user. |
| `analysis_jobs` | Nullable owner reference, comparison pins and labels, analyzer/configuration identity, generation, queue and attempt state, timestamps, JSON report and error. |
| `queue_installation` | Singleton pairing for installation namespace, Redis endpoint fingerprint and database-specific queue UUID. |
| `dependency_graph_revisions` | Graph identity scoped to repository, commit and analyzer/config versions. |
| `source_symbols`, `dependency_edges` | Scoped module/declaration nodes and typed observations with source and optional target foreign keys. |
| `revision_snapshots` | Regression test inventory, route catalogue and coverage metadata with a graph reference and checksum. |

Changed symbols, impact paths, route findings, risk and test recommendations live in the execution report. Terminal deletion and optional retention clear payloads while reserving IDs and generations. Orphan retention protects evidence used by active or retained executions and surviving snapshots. Legacy unowned reports are kept for authorized database administration. [Schema](prisma/schema.prisma) · [Retention policy](README.md#administrative-retention)

## 16. API design

The following routes use `/api/v1/analyses` as the base. Clerk sessions establish ownership. Reports include the graph evidence projection.

| Method | Path relative to base | Behavior |
|---|---|---|
| POST | Base path | Resolve pins and submit or return the existing execution. |
| POST | `/repository`, `/revisions` | Public repository metadata and paginated branch/tag discovery. |
| POST | `/validate`, `/resolve` | Validate a public comparison or return its resolved pins. |
| GET | Base path, `/repositories` | Filtered and cursor-paginated owner history, or recently analyzed repositories. |
| GET | `/:id/status`, `/:id` | Metadata projection or detail with bounded persisted report. |
| POST | `/:id/rerun` | Return or create the terminal source's successor using its pins and configuration. |
| DELETE | `/:id` | Confirmed terminal deletion for the verified owner. |

API and worker health endpoints are `GET /health` and `GET /ready`. Readiness returns 503 when dependencies are unavailable.

## 17. Security design

- Keep the planned API on the loopback interface. Use local service credentials from ignored environment files.
- Restrict input to public GitHub repository HTTPS URLs. Reject URL credentials, unexpected hosts and ports, and redirects outside the allowed host.
- Use read-only Git object access through an isolated temporary workspace. Disable interactive credential prompts and keep repository-controlled scripts, hooks, filters, and submodules out of the execution path.
- Validate revisions and pass arguments without shell expansion. Treat repository source and configuration as data.
- Prevent path escapes and bound download size, file count, file size, CPU, memory, and time.
- Keep raw source and credentials out of logs. Clean up temporary source artifacts after success or failure.
- Supply optional external AI services with selected analysis evidence only after an explicit product decision.

## 18. Revised implementation roadmap

The phase checklists reflect implementation in the supported local scope. The corrective roadmap records later acceptance work. [Scope classifications](#revised-implementation-scope) · [Verification history](PROGRESS.md)

### Phase 0 — Local project setup (verified on Linux)

The existing foundation includes the npm workspaces, strict TypeScript, shared types, Next.js, Express, and worker scaffolds. Docker Compose runs PostgreSQL and Redis locally. Prisma migrations, BullMQ configuration, environment examples, and local lint, formatting, typecheck, test, and build commands are in place. [Verification history](PROGRESS.md)

### Phase 1 — Manual public repository comparison (verified)

- Validate public repository URLs and revision selections.
- Resolve immutable commit SHAs and retrieve source trees and diffs.
- Store comparison identities and enqueue one logical job per identity.
- Verify input errors, repeated submissions, retries, and isolation between different SHA pairs.

**Acceptance**

A manual submission for a known public comparison pins the correct SHAs, identifies the expected changed files, and creates one logical local job.

### Phase 2 — TypeScript Compiler API parser and symbol index (verified within static coverage)

Tasks:
- [x] Use TypeScript Compiler API for JS/TS.
- [x] Support JavaScript with `allowJs`.
- [x] Parse repository tsconfig/jsconfig as data.
- [x] Extract functions, methods, classes, interfaces, imports, and exports.
- [x] Resolve supported imports and references.
- [x] Define revision-specific symbol IDs and stable symbol keys.
- [x] Record source locations and edge provenance.
- [x] Build parser fixtures for supported constructs.
- [x] Measure compiler cold-start time and memory on sample repositories.

Acceptance:
- Fixture repositories produce expected symbols and supported relationships.
- Unresolved/dynamic references are reported.
- Parser performance and memory are measured, not guessed.

### Phase 3 — Dependency graph and impact analysis (verified within graph limits)

Tasks:
- [x] Store symbols and typed edges in PostgreSQL.
- [x] Build in-memory adjacency maps in the worker.
- [x] Implement bounded reverse BFS.
- [x] Identify direct and transitive impact.
- [x] Preserve evidence paths.
- [x] Add cycle-safe traversal.
- [x] Add basic Express and Next.js route entry-point tagging.
- [x] Persist impact results and evidence with the exact revision pair.

Acceptance:
- Known fixture changes identify expected dependents.
- Every impact result includes an evidence path or uncertainty status.
- Reports for different revision pairs remain separate after repeated runs and retries.

### Phase 4 — Risk engine and test mapping (verified for supported evidence)

Tasks:
- [x] Implement complexity factor.
- [x] Implement dependency impact factor.
- [x] Implement test evidence gap factor.
- [x] Implement API/schema contract factor where supported.
- [ ] Integrate historical failure evidence when a reliable source is available. Deferred.
- [x] Add dynamic weight re-normalization.
- [x] Add evidence coverage indicator.
- [x] Add confirmed severity-floor rules.
- [x] Discover test files and supported test references.
- [x] Rank test recommendations.
- [x] Add unit tests for all scoring edge cases.

Acceptance:
- Same inputs/model version produce the same score.
- Missing factors are not treated as zero.
- Confirmed breaking contracts cannot be labelled Low.
- Uncertain relationships do not trigger confirmed severity overrides.
- Test recommendations show why they were selected.

### Phase 5 — Local dashboard and optional snapshot optimization (verified with whole-revision reuse)

Tasks:
- [x] Build the public repository submission form and comparison overview.
- [x] Build changed/affected symbol lists.
- [x] Add React Flow dependency graph.
- [x] Add risk breakdown and evidence coverage.
- [x] Add test recommendations.
- [x] Measure the full-index baseline.
- [x] Reuse complete, immutable snapshots by repository, commit SHA, analyzer version, and configuration hash. Verify parity, full-index fallback, and performance.

Acceptance:
- Dashboard displays the exact analyzed base and head SHAs.
- Local submission and report inspection work end to end. If snapshotting is implemented, parity and full-index fallback pass before enabling it.

### Phase 6 — Final evaluation (local checks complete, live OAuth pending)

**Tasks**

- [x] Complete benchmark suite.
- [x] Test on labelled fixtures and public repositories.
- [x] Document limitations and supported patterns.
- [x] Document a reproducible local technical demo.
- [ ] Complete live GitHub OAuth and two-account acceptance. Deferred.

**Acceptance**

- Benchmark results are reproducible.
- Resume claims are supported by saved results.

Optional AI exploration can follow the demo. Require evidence-only input, validated output and references, and measured cost and latency. Keep graph construction and scoring deterministic.

---

## 19. Original incremental indexing and graph storage proposals

The original plan considered changed-file and importer invalidation, indexed relational storage, adjacency maps and compressed graph artifacts. The measured implementation adopted normalized PostgreSQL graph storage with in-memory traversal and checksummed full-revision reuse. The Day 27 optimization also reduced PostgreSQL publication overhead with batched graph writes. Preserve the old and optimized runs as separate historical implementations. [Day 27 verification notes](PROGRESS.md#day-27-verification-notes) · [Benchmark attribution](docs/day39-verification.md#historical-v4-attribution)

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
| Analysis p50/p95 | Named timing boundaries, per-mode samples, quantile method and environment |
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
| A reusable revision index becomes incompatible or invalid | Validate its key and checksum and fully index that revision on a miss |
| Graph storage becomes expensive | Benchmark relational and snapshot approaches |
| Risk score hides severe changes | Dynamic normalization and confirmed severity floors |
| Test recommendation misses failures | Display static evidence coverage and unresolved relationships |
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
12. How does exact-revision snapshot reuse work?
13. When does revision reuse fall back to full indexing?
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

The implementation uses the deterministic core and exact revision reuse. Optional AI remains deferred.

The placement demo uses the verified loopback workflow and the documented analysis limits.

---

## 28. 30-day development schedule

This is the historical schedule. Day 6 records the scope revision. The progress tracker records the completed Days 1–30 and their verification checkpoints.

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

<a id="29-corrective-roadmap-days-3140"></a>

## 29. Corrective roadmap (Days 31–47)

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
| 39 | Benchmark verification and documentation corrections | D1–D7 | Verify archived calculations, measure a bounded v7 workload, guard disposable services and align the documentation with evidence. |
| 40 | Final security, integration and release audit | — | Verify live Clerk GitHub consent, callback, sign-out and two-account isolation. Review end-to-end evidence and record release readiness and unresolved findings. |
| 41 | Worker compiler coordination | IL-01 | Reproduce contention, verify one and eight concurrent jobs through the real compiler and disposable PostgreSQL and Redis, and confirm the retry and recovery behavior. |
| 42 | Import retargeting | IL-02 | Verify pinned binding changes through unchanged callers, routes and tests. Check aliases, namespace members, barrels, type-only uses, unchanged siblings and uncertain resolution. Verify historical reads and snapshot replay. |
| 43 | Express middleware and test-only contracts | IL-03, IL-04 | Reproduce both false removals. Verify overlapping and disjoint middleware, genuine deletions, custom test conventions, production mounts, endpoint counts, risk evidence, historical reads and snapshot replay. |
| 44 | Construction impact and pinned test inventory | IL-05, IL-06 | Reproduce both findings. Verify constructor and field paths to HTTP handlers, deferred and type-only controls, unresolved targets, equivalent test-gap scoring, historical reads and snapshot replay. |
| 45 | Redis startup and execution lineage | IL-07, IL-10 | Reproduce deferred enqueue on a healthy cold Redis connection and disagreeing predecessor IDs after deletion. Verify shared bounded startup, outage recovery, and consistent predecessor lookup across history pages, status and detail. |
| 46 | Runtime graph evidence and history freshness | IL-08, IL-09 | COMPLETED. Reproduced the focused graph leak and stale selected-job overlay. Verified shortest and all-runtime paths, older and equally timed responses, filtered history, and retries in Chromium at desktop and mobile widths. |
| 47 | Final development verification and handoff | IL-11, IL-01–IL-10 regression review | IN PROGRESS. Audit regressions, the current benchmark, public repository and dashboard flows, and quality gates passed. Live Clerk GitHub consent, callback, profile, sign-out and two-account checks were deferred at the owner's request. Signed-session isolation passed. [Verification report](docs/day47-verification.md) |

Day 40 verified the compiled loopback pipeline and public GitHub comparisons with signed test sessions. Completion requires the owner to configure the development Clerk instance and pass live OAuth and two-account checks. Portfolio and presentation decisions use the recorded evidence. Public multi-user deployment remains NO-GO. [Day 40 checkpoint](PROGRESS.md#day-40-checkpoint--in-progress) · [Live acceptance steps](README.md#verify-github-sign-in)

Day 41 reproduced Astra finding IL-01 on the baseline. With the process-local compiler queue, all 36 cold comparisons across worker settings 1–8 completed on their first attempt. The one- and eight-job regression tests check report correctness, snapshot publication and worker drain. The compiled analyzer tests cover queue capacity and timeout handoff. Existing tests cover fencing, recovery and snapshot reuse. [Day 41 measurements and verification](PROGRESS.md#day-41-checkpoint--completed)

Day 42 reproduced Astra finding IL-02 and verified the corrected import-only comparison through the compiled analyzer and reverse BFS. The endpoint points to the edited import hunk. The test recommendation and risk evidence follow the runtime path. Type-only and unchanged sibling controls, missing and ambiguous targets, named and star barrels, and compatible snapshot replay passed. The comparison requires resolved uses on both pins and a shared edit hunk. All 580 tests and the quality checks passed. [Day 42 evidence](PROGRESS.md#day-42-checkpoint--completed)

Day 43 reproduced both Astra findings through the compiled analyzer and report pipeline. The middleware replacement preserved a possible GET response and the test-only deletion produced no public endpoint delta. The mixed fixture confirmed a separate production deletion and linked the severity floor to that deletion alone. The worker replayed the corrected report with two snapshot hits and zero compiler requests. Static analysis cannot establish which requests middleware answers. [Day 43 evidence](PROGRESS.md#day-43-checkpoint--completed)

Day 44 reproduced IL-05 and IL-06. The constructor and field fixtures reached `GET /api/current` in two steps. Default and custom test suffixes both yielded a gap of 50 with one link among two production declarations. A changed test produced no self-recommendation. The Git replay matched the saved report with two hits and zero compiler requests. Historical v4–v9 reads and all 601 tests passed. Dynamic construction and inherited initialization can still leave gaps. [Day 44 evidence](PROGRESS.md#day-44-checkpoint--completed)

Day 45 reproduced IL-07 and IL-10. The Redis fixtures verified shared startup, bounded failure, connection cleanup, reconnect and reconciliation. The PostgreSQL fixtures verified that history and detail resolve the same surviving predecessor across deleted generations, with one lookup query for a full history batch. All 604 tests passed, including 66 service-backed tests. [Day 45 evidence](PROGRESS.md#day-45-checkpoint--completed)

Day 46 reproduced both findings before implementation. Runtime projection and the inspector use the same eligible witness. The history page, selected row and status poll use the same `updatedAt` comparison, with terminal status taking precedence on ties. Chromium exercised both themes at 1440 and 390 px with controlled response ordering, including status and report retries. [Day 46 evidence](PROGRESS.md#day-46-checkpoint--completed)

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
