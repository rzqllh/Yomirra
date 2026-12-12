# Yomirra — Remaining Primary Objectives & Final Release Plan

## 0. Current State and Execution Contract

### Catalog-first release tracker

| Workstream | Evidence to record at handoff |
| --- | --- |
| Sources | Exact adapter revision and application-path results for listing, search, filters, detail, chapters, navigation and decoded images for the six mandatory and four additional sources. |
| Catalog | Readable-only candidate manifest, attestation coverage, offline resolver boundary, and timestamp-only sync receipt. |
| Metadata | Published provider and field rights, attribution and removal evidence, and Sae’s verdict. |
| Product | Discovery and shared-snapshot facets, canonical detail and chapter selection, language and binding progress, continuity and Playwright receipts. |
| Operations | Shared transition and image evidence tests, command coverage, and sanitized staging and production Telegram delivery. |
| Infrastructure | Provider evidence, Vercel write-token inventory, isolated staging A→B→A receipt and exact-SHA deployment. |


For `feat/catalog-first-public-release`, use the [current release authorization](ops/VALIDATION_RUNBOOK_2026-11.md#current-authorization-for-featcatalog-first-public-release). The owner authorized reversible cutover after the release gates and permitted retaining the existing Rp0 providers. The plan below preserves the prior replacement-host track and its evidence.


On December 12, 2026, remote `main` and the `READY` production deployment both reported baseline `55d118241eb254c1fa26daa3f64d23c998c3487e`. Local checkpoint `d7f59fe8` has no frozen candidate. Zero bundled v1 sources cleared publication review, and Sae's `HARD_VETO` remains open. Full suite and browser verification, provider billing evidence, isolated staging cutover and rollback, and exact-SHA CI remain open. [Resumed release evidence](ops/VALIDATION_RUNBOOK_2026-11.md#resumed-release-evidence-december-12-2026)

An earlier deployment at `3e0c6a2c` reported Unified Catalog disabled. Mobile source recovery and source notices were reported completed in `393a6818` and `b4b1f621`.

Verify the current repository HEAD, branch ownership, upstream main, deployment revision, and working tree before execution. Do not assume historical SHAs remain current.

The following four objectives are mandatory for the final integrated release:

1. Fully functional Unified Catalog.
2. Hosted Turso catalog ingestion, enrichment, and synchronization.
3. Useful model-based semantic discovery and recommendations.
4. Independently validated Rp0 replacement hosting.

The existing controlled rebuild, security improvements, quota optimization, architecture consolidation, and regression fixes are supporting engineering work.

Reuse completed implementations and existing evidence. Do not restart the assessment, recreate the architecture, or perform unrelated refactoring.

Preserve accepted Q1–Q20 decisions, existing user-facing functionality, design identity, data integrity, security boundaries, SEO, and backward compatibility.

---

## 1. Unified Catalog

### 1.1 Catalog data and coverage

The local canonical dataset contains 240,827 base works. This number represents the metadata catalog size, not the number of fully enriched or readable works.

The reported MangaDex Preview sample contains 24 distinct works, of which 22 returned verified readable releases.

Maintain separate coverage metrics for:

- Canonical base works.
- Enriched works.
- Works with confirmed source bindings.
- Works with verified readable chapters.
- Works with complete verified taxonomy.
- Works with known content classifications.
- Works with reusable, verified synopses.
- Unknown, unavailable, stale, and conflicting records.

Do not combine these categories into a misleading overall catalog completion percentage.

Evaluate all existing eligible reading sources. Do not restrict development to MangaDex or an arbitrarily selected second provider.

At least two eligible reading sources must participate in the initial acceptance cohort. This is a minimum validation requirement, not the final supported-source scope.

### 1.2 Representative acceptance cohort

Establish a reproducible cohort of at least 48 distinct current works, covering recent and popular listings from at least two eligible sources.

Define the sampling method before evaluating results.

Record source, listing category, observation timestamp, work identity, and verification outcomes.

Include all failed observations in the appropriate denominator. Do not replace failed works with successful ones to artificially improve coverage.

Deduplicate canonical works using verified identity relationships. Report source-level and aggregate coverage separately.

Apply the existing acceptance thresholds:

| Metric | Minimum acceptance |
|---|---:|
| Known title, content rating, and format | 95% |
| Confirmed binding with at least one verified readable chapter | 80% |
| Verified complete taxonomy | 80% |

For a cohort of exactly 48 distinct works, these thresholds require at least 46, 39, and 39 qualifying works respectively.

The first metric requires all three fields to be known for a qualifying work. Report each field's individual coverage as well.

Content rating, community rating, and popularity are separate concepts. Never substitute one for another.

A provider-specific classification may be mapped to the canonical taxonomy only through a documented and verified mapping.

These thresholds establish minimum representative acceptance. They do not establish completeness across the entire catalog.

### 1.3 Production catalog population

Complete ingestion of the eligible canonical base dataset into the actual hosted catalog, subject to verified rights, resource limits, and accepted catalog contracts.

Do not stop after importing the pilot cohort.

The ingestion pipeline must support bounded, resumable expansion across eligible sources, following the existing Q12 synchronization priorities:

- Recently updated chapters.
- Active and popular works.
- Missing metadata.
- Historical backfill.

Full enrichment of every historical work is not required before initial activation, provided the agreed representative coverage gate passes, partial coverage is communicated accurately, and ongoing ingestion is operational.

Do not expose incomplete or inaccessible works as verified readable entries.

### 1.4 Identity, provenance, and taxonomy

Preserve the existing identity model and CONFIRMED versus HIGH_CONFIDENCE distinctions.

Verify source bindings using stable identifiers, explicit mappings, or sufficiently supported identity evidence.

Do not automatically merge works solely because normalized titles are similar.

Maintain field-level provenance, observation time, verification status, and reuse rights.

Treat unverified metadata as unknown.

Raw provider tag links do not establish complete taxonomy. Determine completeness against the documented source metadata contract and canonical taxonomy mapping.

Preserve Q13 semantics:

- Unknown metadata is not a confirmed match.
- Unknown metadata is not a confirmed exclusion.
- Missing tags do not establish that a work lacks those tags.
- Explicit exclusions must respect verified taxonomy completeness.

Unlicensed or unverified synopses must not enter published catalog fields or external inference datasets.

Do not fabricate ratings, genres, tags, synopses, chapter counts, source availability, or identity mappings.

### 1.5 Query correctness and performance

The previously reported local profile of eight full-size cases completed within the 2.5-second deadline once. This is useful evidence but does not establish hosted production performance.

Benchmark the actual enriched hosted snapshot using representative catalog volume.

Cover:

- Exact and partial title queries.
- Typographical errors and fuzzy matching.
- Aliases and accented characters.
- Indonesian and English queries.
- Broad and single-character queries.
- Explicit include and exclude filters.
- Combined filters and sorting.
- Multi-page navigation.
- Empty and partially available results.

Use the same snapshot when comparing ordered work IDs, counts, facets, ranking, and pagination.

Verify that predicates and ranking occur before pagination. Reject arbitrary pre-ranking sampling that can silently omit eligible results.

Measure cold, warm, and concurrent workloads separately.

Record query plan, database latency, network latency, application processing time, end-to-end response time, timeout rate, and provider-reported usage.

Recommended performance target: hosted catalog query p95 at or below 2 seconds, providing headroom against the existing 2.5-second provider deadline.

Document workload assumptions and concurrency. Do not claim production capacity from an isolated single-query benchmark.

Do not increase timeouts, weaken assertions, silently truncate results, or misrepresent approximate counts as exact merely to satisfy the performance gate.

### 1.6 Consumer integration

Validate Beranda, Populer, Jelajah, and Cari against the same staged catalog snapshot.

Verify:

- Authoritative facets and result counts.
- Stable sorting and pagination.
- Source preferences and availability.
- Explicit include/exclude behavior.
- Cross-page consistency.
- Correct identity and source resolution.
- Navigation from discovery to detail and readable chapter.
- Partial coverage notices.
- Q5 fallback during catalog failure.

Investigate the intermittent Beranda HTTP 503 observed in Preview. Record the actual failure layer and cause where reproducible.

Do not mark the issue resolved merely because a subsequent request returns HTTP 200.

**Completion gate:** Unified Catalog operates end-to-end on representative real hosted data, meets coverage and performance requirements, preserves query correctness, and passes integrated consumer validation.

---

## 2. Hosted Turso

### 2.1 Existing evidence and credentials

The reported hosted pilot established:

- 22 verified bindings and chapter observations.
- Snapshot transition of 128 → 182 → 128 works.
- Zero catalog row additions on identical replay.
- Hosted database access.
- Namespace-based rollback.

These results establish pilot feasibility, not full-scale application readiness.

The pilot used two namespaces on one Turso origin, while Preview was pinned to Slot B. This does not establish production-equivalent active-pointer switching.

Inspect the existing local environment configuration without exposing values.

The owner has already configured Turso credentials, including `YOMIRRA_TURSO_URL` and `YOMIRRA_TURSO_READ_TOKEN`.

Verify actual database identity, token scope, and read/write permissions.

Reuse valid existing credentials. Request additional credentials only when a genuinely separate database or permission is required.

Do not print tokens, commit secrets, or place write credentials in public client code.

### 2.2 Snapshot architecture and isolation

Reuse the existing v3 schema, Turso HTTP provider, incremental ingestion implementation, and dual-slot activation contract.

Provision or reuse distinct authorized staging snapshot origins according to the actual application contract.

Use:

- Read-only runtime credentials.
- Database-scoped operator write credentials.
- An isolated staging active pointer.
- Staging Redis isolation.
- Explicit snapshot version and schema compatibility checks.

Do not assume one database-scoped token authorizes access to both snapshot origins.

Do not create additional providers or databases merely to satisfy an architectural diagram. Use the smallest topology that preserves the required isolation and rollback guarantees.

No staging operation may overwrite the production catalog or production active pointer.

### 2.3 Hosted ingestion

Populate the hosted catalog with the eligible canonical base data and verified enrichment.

Record:

- Input and output record counts.
- Accepted, rejected, unknown, and conflicting records.
- Schema version and snapshot identity.
- Field provenance and rights.
- Storage usage.
- Content fingerprints.
- Rows read and written.
- Batch progress and failure reasons.

Use bounded batches and resumable checkpoints.

Do not repeat completed imports unnecessarily.

Protect the original canonical dataset.

Verify completeness against the eligible input manifest rather than relying solely on a successful process exit code.

### 2.4 Incremental synchronization

Complete operational metadata and chapter synchronization for eligible sources.

Verify:

- Per-source checkpoints.
- New work and chapter discovery.
- Updated metadata.
- Interrupted batches.
- Resume behavior.
- Idempotent replay.
- Duplicate prevention.
- Verified deletion or withdrawal.
- Stale metadata handling.
- Partial provider failures.

A transient timeout, TLS error, rate limit, or upstream outage must not delete an existing verified binding.

Use the existing approved scheduling infrastructure, preferably GitHub Actions where appropriate. Verify that recurring execution remains within the actual free-tier allowance.

A script that only works when manually invoked is not sufficient evidence of an operational recurring synchronization pipeline.

### 2.5 Application-driven activation and rollback

From a deployed staging application, exercise the complete sequence:

1. Resolve and serve Slot A.
2. Ingest and validate Slot B.
3. Atomically activate Slot B through the staging pointer.
4. Verify all relevant consumers read the intended snapshot.
5. Restore Slot A.
6. Verify fingerprint, result ordering, counts, facets, and application behavior after rollback.

Also test stale pointers, unknown snapshots, unsupported schema versions, failed database reads, cache staleness, and requests overlapping a snapshot switch.

No request should silently mix incompatible snapshots.

Verify that application runtime credentials cannot perform catalog writes.

Distinguish database-level pointer tests from actual application-level rollback.

### 2.6 Quota and operational capacity

The previous pilot reported 19,273 statement rows read and 3,101 written during initial ingestion.

These counters must not automatically be treated as reconciled account-level billable usage.

Measure representative hosted query and synchronization workloads.

Reconcile provider statement counters with available Turso usage reports.

Record:

- Storage per snapshot and total storage.
- Actual rows read and written.
- Query frequency.
- Incremental synchronization volume.
- Network and embedded synchronization usage where applicable.
- Free-tier headroom.
- Expected behavior when quotas are exhausted.

Separate observed usage from modeled monthly consumption.

Do not activate paid billing or create resources that can exceed the Rp0 operational requirement.

**Completion gate:** The actual hosted catalog is populated, read-only runtime access is verified, incremental synchronization is operational, application-driven activation and rollback pass, and representative workload capacity fits the verified free-tier budget.

---

## 3. Model-Based Discovery

### 3.1 Current capability

The existing local bilingual classifier covers four genres and achieved 12 correct classifications and four abstentions across 16 held-out prompts.

This is valid evidence of a limited local learned classifier.

It is not sufficient evidence of general semantic search, complete taxonomy understanding, or meaningful recommendation quality.

Preserve the deterministic intent parser and exact-title behavior as reliable fallbacks.

### 3.2 Mandatory semantic model evaluation

Evaluate a genuine multilingual semantic retrieval model, such as `multilingual-e5-small`, or another demonstrably suitable lightweight model.

Do not make semantic model evaluation optional merely because the existing four-genre classifier passes its original small evaluation.

Confirm the actual model license, runtime compatibility, weight distribution requirements, model footprint, and resource consumption.

Evaluate the simplest feasible local or server-hosted inference architecture within the Rp0 requirement.

Do not introduce a separate vector database, AI microservice, or additional provider unless measured requirements justify it.

### 3.3 Evaluation dataset

Build a versioned held-out evaluation set using verified, eligible catalog metadata.

Include:

- Indonesian and English natural-language requests.
- Semantic similarity requests.
- Exact titles and aliases.
- Typographical variations.
- Genre and theme descriptions.
- Explicit negation.
- Combined preferences.
- Ambiguous requests.
- Unknown or unsupported requests.

Keep evaluation examples separate from training examples.

Define expected relevance judgments and acceptance thresholds before final evaluation.

Do not retrospectively lower thresholds to make a candidate pass.

### 3.4 Retrieval quality

Compare:

- Existing lexical retrieval.
- Existing deterministic or learned intent classification.
- Candidate semantic retrieval.
- Hybrid retrieval where useful.

Measure top-result relevance using appropriate ranking metrics such as Precision@K, Recall@K, MRR, or nDCG.

Select metrics relevant to the feature rather than reporting unnecessary measurements.

The selected model must demonstrate meaningful improvement on semantic requests without introducing material regressions in exact-title discovery, explicit filters, or exclusion correctness.

The catalog remains authoritative.

Model inference may interpret intent and improve relevance. It must never invent titles, genres, metadata, chapter availability, or source relationships.

Explicit user constraints take precedence over semantic similarity.

### 3.5 Integration and operational behavior

Implement actual model inference in the intended discovery experience.

Verify the model's contribution through observable request behavior and result differences, not merely the presence of a parser marker or model dependency.

Measure:

- Model download and storage size.
- Startup and warm-up time.
- Peak memory.
- CPU consumption.
- Inference latency.
- Concurrent request behavior.
- Embedding generation and update costs, where applicable.
- Failure and fallback behavior.

Reuse cached or precomputed embeddings where justified.

If inference is unavailable, too expensive, low-confidence, or unsupported, fall back to deterministic discovery without breaking normal search.

Keep private reading history, account data, and unlicensed source content out of external inference.

### 3.6 External API eligibility

Gemini AI Studio and other external models may be evaluated only after verifying current official pricing, actual project quotas, applicable terms, privacy handling, age restrictions, regional eligibility, and intended application use.

Advertised free model pricing is not proof that the public Yomirra application qualifies.

Do not reopen previously closed unrestricted public AI endpoints.

External inference must be bounded, credential-protected, rate-limited, cached where appropriate, and disabled safely when quota is exhausted.

A validated local model remains preferable when it satisfies quality and resource requirements without external quota dependency.

If no evaluated model satisfies the mandatory requirements, record the genuine limitation and keep this objective PARTIAL.

Do not redefine deterministic parsing as completed model-based discovery.

**Completion gate:** Actual semantic inference improves verified catalog discovery or recommendations, operates within measured Rp0 resource constraints, preserves deterministic correctness, and passes relevance, privacy, licensing, and fallback validation.

---

## 4. Rp0 Replacement Hosting

### 4.1 Provider selection

The target is a validated replacement for Vercel, not indefinite retention of the existing Vercel deployment.

OCI Always Free A1 is the currently proposed native Node candidate.

It is not a confirmed hosting decision until account eligibility, region capacity, provisioning availability, runtime behavior, and resource allowance are verified.

Evaluate another eligible host if OCI cannot satisfy the requirements.

Do not repeat the entire previous provider assessment. Reopen only decisions that have materially changed or remain unresolved.

Verify current official provider documentation and account-specific limits before provisioning.

### 4.2 Infrastructure boundaries

Preserve existing working components unless measured evidence requires replacement:

- Next.js and Serwist.
- Firebase Auth and Firestore.
- Upstash Redis.
- Turso.
- GitHub Actions.

Do not migrate authentication, user databases, or cache providers merely because application hosting changes.

Avoid unnecessary microservices, orchestration frameworks, and paid infrastructure.

Maintain Rp0 application and infrastructure operating costs. Record existing domain-renewal costs separately.

Do not assume a trial credit, promotional allowance, or billing alert guarantees permanent free operation.

### 4.3 Isolated remote deployment

Deploy the exact integrated application revision on an authorized non-production host.

Use the actual supported operating system, Node runtime, architecture, and application dependencies.

A Windows loopback production build does not establish Linux or ARM64 deployment compatibility.

Verify:

- Build and dependency compatibility.
- Application startup and restart.
- Service identity and credential boundaries.
- TLS termination.
- Trusted reverse-proxy configuration.
- Rate-limit identity.
- SSRF protection and DNS validation.
- Outbound request policies.
- Logs and error handling.
- Deployment recovery.
- Data and cache connectivity.

Keep staging excluded from public search indexing.

Do not expose administration endpoints, private service ports, or credentials.

### 4.4 Functional and operational validation

Exercise the replacement deployment with all four primary objectives integrated.

Cover:

- Beranda, Populer, Jelajah, and Cari.
- Hosted Unified Catalog active mode.
- Actual model inference.
- Dynamic SEO and deep links.
- Existing URLs and public metadata.
- Reader and image proxy.
- Downloads and offline recovery.
- Serwist and Service Worker behavior.
- Firebase authentication and synchronization.
- Source availability and isolation.
- Turso and Redis failures.
- Quota exhaustion and cache-only degradation.

Measure cold and warm response latency, p95, CPU, memory, storage, build consumption, request volume, and inbound/outbound traffic.

Use a representative workload derived from available actual observations. Clearly identify modeled assumptions.

Verify idle behavior, restart recovery, and any provider resource reclamation risks.

Do not artificially generate traffic merely to evade provider inactivity policies.

### 4.5 Rp0 capacity acceptance

Establish a resource budget based on actual provider entitlements and measured workload.

Distinguish:

- Account-specific free allowances.
- Measured consumption.
- Modeled recurring consumption.
- Unverified or inaccessible counters.

Confirm that normal operation preserves existing functionality and that exhausted quotas result in safe, understandable degradation.

No paid upgrades, automatic billing activation, or unauthorized resource provisioning.

A successful deployment alone does not satisfy the Rp0 requirement.

### 4.6 Cutover and rollback rehearsal

Before production cutover:

- Record the current production revision and rollback target.
- Record current DNS, canonical URL, and ingress configuration.
- Verify the replacement application on an authorized staging hostname.
- Rehearse deployment rollback and recovery.
- Verify data continuity without destructive migration.
- Prepare exact cutover and rollback procedures.
- Identify any Service Worker, Firebase authorized-domain, cookie, or origin-related changes.
- Verify SEO continuity and existing deep links.

Preserve `www.yomirra.web.id`, `yomirra.web.id`, existing paths, query strings, accounts, work IDs, collections, bookmarks, reading history, downloads, and preferences.

Preserve `yomirra.vercel.app` through a minimal redirect while legacy alias continuity is required.

Do not claim complete Vercel retirement while a required redirect still depends on Vercel. Distinguish application-hosting retirement from legacy-alias retirement.

DNS changes, production catalog activation, production cutover, and legacy alias retirement require separate owner authorization.

### 4.7 Vercel telemetry

The temporary Vercel quota boost was reported to end on December 8, 2026.

Capture relevant provider usage and available per-route measurements before and after the transition where practical.

The planned 7–14-day observation period is an operational measurement activity, not an unconditional dependency that prevents implementation or migration readiness.

Do not hold a validated replacement release solely to wait for the Vercel observation window.

### 4.8 Cloudflare Workers Free experimental evaluation (2026-12-05)

Branch `experiment/cloudflare-workers-free` executed a live Rp0 staging experiment at `https://yomirra-cf-staging.rzqllh-labs.workers.dev` (`@opennextjs/cloudflare@1.20.20`, `wrangler@4.171.0`, `staticAssetsIncrementalCache` + `ASSETS` + `AI`) while leaving `main`, `yomirra.vercel.app`, and `deploy/native-node/` untouched:

- **Proved feasible (`PASS` / `PASS_WITH_LIMITATIONS`):** Isolated `.env`-free OpenNext build (`9.64 MiB` / `9874.10 KiB` uncompressed vs Cloudflare's `64 MiB` uncompressed limit effective `2026-09-04`, i.e., `15.1%`; `2974.35 KiB` gz shown for reference; `18 ms` startup; `0` leaks across `2,056` files), read-only Turso `/v2/pipeline` atomic swap/rollback via Upstash REST (`yomirra:cf-staging:`), 5/5 SSRF `403` (`global_fetch_strictly_public` + DoH validation), and Cloudflare Workers AI `@cf/baai/bge-m3` (`9/9` semantic eval gates PASS, `nDCG@5 0.7303`, live edge `inferMs 125–184 ms`).
- **Measured Workers Free monolith blockers (`FAIL`):** `48/69` (`69.6%`) live invocations exceeded the `10 ms` Free Plan CPU guarantee (`p50=37 ms`, `p95=717 ms`, `max=1200 ms`, Error `1102` risk under load), `128 MB` isolate memory envelope, uncaught client `ReferenceError: e is not defined` (`next-themes` `Function.toString()` + Wrangler `keepNames`), direct CDN `net::ERR_BLOCKED_BY_RESPONSE.NotSameOrigin` (`images.unoptimized: true`), `/_vercel/speed-insights/script.js` 404, Cloudflare Terms Section 2.8 media proxy exposure on `/api/proxy/image`, `ADULT_SESSION_COOKIE` fail-closed disabled, and a narrow public-to-public DNS TOCTOU gap.
- **Decision:** **`NO_GO_WORKERS_FREE_MONOLITH`** — do **not** promote the monolithic Next.js OpenNext bundle to Cloudflare Workers Free. Retain Workers AI `@cf/baai/bge-m3` via server-side REST (`<= 10k` Free Neurons/day) and evaluate genuinely Rp0 hosting alternatives / minimal non-monolith splitting where payment-free eligibility holds (since OCI A1 pay-as-you-go/verification is payment-blocked for Rp0 accounts without an eligible card).

**Completion gate:** A real replacement deployment passes functionality, security, workload capacity, Rp0 feasibility, and rollback rehearsal. Production migration is marked complete only after authorized cutover and actual production verification.

---

## 5. Source Availability Follow-Up

### WestManga

The last reported direct observation returned HTTP 403.

Preserve the source notice, failure isolation, and source-switch action.

Re-evaluate availability using ordinary authorized application requests covering listing, search, detail, chapters, and page delivery.

Do not bypass provider access controls.

Mark the source available only after sufficient runtime verification.

### MangaDex

Some Preview titles were readable. Local direct access previously failed TLS hostname validation, while a production probe encountered a Vercel challenge.

These observations concern different environments and do not establish a single universal root cause.

Independently verify:

- Cover URL and image delivery.
- Work detail.
- Chapter listing.
- Chapter manifest.
- Page image delivery.
- Application proxy behavior.

Investigate the actual failing layer. Preserve TLS validation and security protections.

Do not claim that partial Preview success proves all affected production paths are repaired.

### Komiku and other sources

Komiku has historical production upstream HTTP 403 evidence.

Recheck its actual current status during authorized source-health validation.

Apply the same verification principles to all eligible existing sources, not only the explicitly named examples.

Keep source-specific failures isolated.

An external source outage is an operational issue unless it invalidates mandatory catalog coverage, data correctness, or application failure-isolation requirements.

---

## 6. Integrated Validation and Release

### 6.1 Staging acceptance

The final staging candidate must demonstrate all four objectives together:

| Objective | Required observable outcome |
|---|---|
| Unified Catalog | Active, accurate, performant, populated discovery |
| Hosted Turso | Real ingestion, recurring sync, read-only runtime, verified rollback |
| Model-based AI | Actual semantic inference with measurable usefulness and fallback |
| Replacement hosting | Working remote application with verified Rp0 capacity |

Do not accept four disconnected prototypes as an integrated release.

Keep the current production catalog disabled until activation is approved.

This does not authorize leaving the catalog permanently disabled as the project outcome.

### 6.2 Coordinated engineering verification

Use targeted tests during implementation.

Run one coordinated final validation on the integrated application revision:

- Typecheck.
- Lint.
- Design-token checks.
- Full unit and integration suite.
- Production build.
- Chromium and WebKit browser regression.
- Disposable Redis-dependent scenarios.
- Firebase emulator where affected.
- Catalog and AI functional acceptance.
- Hosted staging smoke and failure recovery.
- Independent security and data-integrity review.

Previously skipped tests must remain identified as skipped until executed or explicitly classified as inapplicable with evidence.

Do not silently downgrade relevant required tests into optional checks.

Physical iPhone, Safari, VoiceOver, and installed PWA validation remain owner-managed. Do not report them as recurring automated blockers.

### 6.3 Independent QA

Rinne performs independent acceptance review.

Reika performs focused critical security and data-integrity review without unnecessarily duplicating Rinne's work.

Reviewers must inspect actual code, behavior, and evidence relevant to the final revision.

Remediate valid findings and obtain independent re-review.

Do not use controller self-approval as independent sign-off.

A PASS_WITH_LIMITATIONS verdict must clearly identify its scope and limitations. It cannot override an unmet mandatory completion gate.

### 6.4 Final release

Prepare the conflict-free integrated release candidate and obtain required remote CI evidence.

Verify the exact release revision rather than relying on historical local build results.

Handle automatic deployment triggers according to existing authorization boundaries.

Do not merge changes that would automatically trigger unauthorized production activation or deployment.

Production actions require explicit approval.

Following approval, execute the cutover, validate the exact deployed revision, monitor health and failure behavior, and confirm data continuity.

Retain the rollback target until replacement stability is demonstrated.

Mark the project COMPLETE only after all four objectives, integrated validation, approved production cutover, and post-cutover acceptance pass.

---

## 7. Execution Order and Efficiency

Execute according to actual dependencies:

1. Reconcile current repository, credentials, and evidence.
2. Verify eligible reading sources and expand real catalog data.
3. Complete isolated hosted Turso ingestion and synchronization.
4. Validate replacement host access and deployment in parallel.
5. Develop and evaluate model-based semantic discovery.
6. Benchmark the enriched hosted catalog.
7. Integrate all objectives on the replacement staging deployment.
8. Close remaining functional and security defects.
9. Run coordinated validation and independent QA.
10. Prepare final release and cutover approval.

Do not reopen completed assessments or unrelated architecture work.

Maintain Codex as the single controller. Route actual specialist work according to XYN domain contracts.

Use external AGY workers only when their availability and quota are confirmed. If an external worker fails, preserve partial work and continue through Codex without blind retries.

Use separate reviewer contexts for independent QA.

Apply installed skills selectively. Avoid competing workflow governors, context bloat, duplicated investigations, and repeated full validation.

Preserve the owner's Codex quota requirement. Use 55% remaining as the operational checkpoint threshold where actual quota telemetry is available, and never intentionally consume below 50%.

If telemetry is inaccessible, explicitly disclose that automatic enforcement is unavailable.

Resolve safe technical blockers independently. Consolidate genuine owner-dependent access requirements instead of repeatedly stopping the execution.

---

## 8. Evidence and Anti-Hallucination Contract

Maintain the existing tracker, decision ledger, architecture documentation, validation runbook, and evidence directory.

Do not create competing trackers.

Every task must have:

- A stable task identifier.
- Current status.
- Acceptance criteria.
- Exact tested revision.
- Environment and dataset identity.
- Observable results.
- Evidence reference.
- Remaining limitations, if any.

Use these status definitions:

| Status | Meaning |
|---|---|
| DONE | All applicable acceptance criteria are satisfied with evidence |
| PARTIAL | Implementation or validation exists, but acceptance remains incomplete |
| NOT DONE | Required work has not been completed |
| BLOCKED | A specific external dependency prevents further relevant progress |
| FAILED | Executed verification did not meet the expected result |
| OWNER-MANAGED | Explicitly assigned to the owner outside the automated gate |
| NOT APPLICABLE | Demonstrably outside the task's valid scope |

Mandatory objectives cannot be silently moved to DEFERRED.

Classify evidence as observed, fixture-based, modeled, owner-verified, or unknown.

Never equate:

- Metadata count with readable catalog coverage.
- Successful import with complete enrichment.
- Raw tags with complete taxonomy.
- Local Hrana with hosted Turso.
- Namespace rollback with deployed application rollback.
- Statement counters with reconciled provider billing.
- One latency sample with sustained performance.
- Successful compilation with hosting feasibility.
- A model dependency with useful inference.
- A parser marker with semantic retrieval quality.
- Preview success with production acceptance.
- Skipped tests with passing tests.
- Deployment Ready with verified application health.
- Proposed architecture with implemented infrastructure.
- Controller approval with independent QA.

Historical evidence must retain its original scope and be explicitly marked superseded where appropriate.

Before declaring completion, reconcile contradictions between current and historical status sections.

## 9. Final Report Format

Keep the final chat report concise and human-readable, with detailed evidence stored in Markdown.

Maximum 250 words:

- Overall verdict.
- Unified Catalog: status and measurable coverage/performance.
- Hosted Turso: status and real operational evidence.
- Model-based AI: status and measured relevance.
- Replacement hosting: status and verified capacity.
- Integrated validation and independent QA.
- Genuine remaining blockers and their exact impact.
- Required owner actions.
- Current branch, exact revision, and release readiness.
- Evidence links.

Do not report another optimization-only release as completion of the four primary objectives.

See `ops/VALIDATION_RUNBOOK_2026-11.md` and `ARCHITECTURE.md` for existing operational procedures and application contracts. Reconcile these documents against the final implementation rather than treating historical proposals as verified current state.