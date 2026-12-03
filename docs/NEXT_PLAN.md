# Next plan

The last verified production deployment at `3e0c6a2c` kept Unified Catalog off. The completed mobile source recovery and Sumber notices are in `393a6818` and `b4b1f621`. The four release gates below remain open.

## 1. Unified Catalog

- Establish coverage from a second eligible reading source. The MangaDex Preview sample had 22 verified readable releases out of 24 distinct works. The 240,827-work base is the metadata catalog size. The activation sample must contain at least 48 distinct current works across two sources, spanning recent and popular listings with all failures kept in the denominator. Require at least 95% known title, rating and format, 80% confirmed bindings with a readable chapter, and 80% verified complete taxonomy.
- Record identity, field provenance, and reuse rights. Treat unverified fields and unlicensed synopses as unknown. Raw tag links do not establish complete taxonomy for exclusion filters. Preserve Q13 unknown semantics and Q5 source fallback.
- Benchmark the enriched hosted snapshot under repeated cold, warm, and concurrent workloads. Eight local full-size cases met the 2.5-second deadline in one profile. Repeat at hosted scale with sustained headroom, exact counts, same-snapshot facets, and ordered-page parity for exact, fuzzy, bilingual, include and exclude queries.
- Verify Beranda, Populer, Jelajah, and Cari against the same staged snapshot with source preferences and provider failures. Capture the reason for any 503, including the intermittent Beranda failure seen in Preview, and verify the fallback end to end.

## 2. Hosted Turso

- The pilot imported 22 verified bindings and chapters, switched 128 → 182 → 128 works, and added zero catalog rows on identical replay. It used two namespaces on one origin, and Preview was pinned to Slot B.
- Set up two distinct authorized v3 staging origins and staging-only Redis. Use read-only runtime credentials and separate write credentials for ingestion. Exercise A → B → A from the deployed application, including stale or unknown pointers, failures during switch, and page and fingerprint recovery after rollback.
- Run incremental chapter and metadata updates with per-source checkpoints. Verify resume, replay, confirmed deletion handling, and that a transient source failure preserves existing bindings. Reconcile Turso usage reports with statement counters and record representative storage, reads, writes, and recurring synchronization volume.

## 3. Model-based discovery

- The local bilingual classifier covers four genres. Of 16 held-out prompts, 12 were correct and four abstained. Evaluate relevance on verified catalog titles and taxonomy with Indonesian, English, exact-title, negated, and ambiguous queries.
- Compare retrieval quality and latency against existing lexical search. Evaluate a locally run multilingual embedding model if the classifier fails the agreed relevance benchmark. Record licensing, model footprint, memory, latency, and fallback behavior. Keep reader history and unlicensed source content out of external inference. Assess provider eligibility and quota before considering any external model.

## 4. Rp0 hosting and release

- Validate access and capacity on an isolated OCI Always Free A1 native Node host or another eligible host. Exercise SEO and deep links, Serwist and offline downloads, reader and image delivery, Firebase accounts and sync, and staging Turso and Redis faults. Record cold and warm p95, CPU, memory, storage, builds, and egress against the available budget.
- Rehearse cutover and rollback with staging ingress. Preserve the custom domain URLs and account data. Preserve path and query on a minimal Vercel redirect while `yomirra.vercel.app` continuity is required. Obtain separate approval for DNS cutover, production catalog activation, or legacy alias retirement.
- Record CI and smoke results on the exact release commit. After the temporary Vercel quota boost ends, record 7–14 days of per-route traffic and provider usage to establish normal operating headroom. Record any physical iPhone, Safari, or installed PWA check separately under the owner-managed procedure.

## Source follow-up and execution order

- WestManga returned HTTP 403. Keep its notice and source-switch path. Re-evaluate availability after authorized runtime requests succeed from listing through a chapter page.
- MangaDex worked for some Preview titles. Check cover, detail, chapter, and page delivery separately in an authorized deployment. The production probe hit a Vercel challenge and local direct access failed TLS hostname validation. Keep the notice until the affected paths can be verified.
- Komiku had a historical upstream 403 from production. Recheck through the authorized runtime when reviewing source health. Keep failures isolated to that source.
- Begin second-source verification, isolated Turso and Redis setup, and host availability checks in parallel. Use the enriched staging dataset for both catalog performance and model relevance. Keep production catalog mode off until the four gates pass, independent QA records its verdict, and activation is approved.

See the [validation runbook](ops/VALIDATION_RUNBOOK_2026-11.md) and [architecture](ARCHITECTURE.md) for the existing operational procedures and application contracts.
