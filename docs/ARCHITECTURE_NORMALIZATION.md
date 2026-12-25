# Architecture normalization — stages 1–5

Initial candidate based on `f8e9926a4330490336011c84087fc968022bb225` (25 December 2026). Keep Next.js App Router and existing single deployment: URL routes, route groups, public assets, auth, data, Firestore rules, Redis keys, PWA, deployment commands and pnpm lock are unchanged. Do not create a separate backend process or artificial monorepo just to match a folder template.

## Actual ownership (stages 1–5)

| Layer | Implemented | Remaining migration |
|---|---|---|
| FE | `src/features/auth`, `src/features/library`, `src/features/collections`: existing components and library-owned hooks; named public indexes; tests beside code | Stage 3 also moved account, admin, download, lab, popular, settings, source and updates into named feature indexes and colocated their unit tests. Stage 4 moved exploration (existing /library URL) and search pages and their dedicated catalog hooks into `src/features/explore` and `src/features/search`. Stage 5 moved the home and reader UI into named features, reader-only hooks adjacent to their domain, home server composition into the existing App Router route group, and a shared home-feed type outside frontend/server dependencies. The remaining legacy implementation domain is the reusable komik component graph; separate shared card primitives from feature-specific detail/reader actions rather than creating backwards dependencies. Preserve generic UI/chrome/providers. |
| BE | `src/server/config/{env,logger}.ts`; `modules/metadata/rating-batch/{rating-batch.controller,rating-batch.service,rating-batch.repository,rating-batch.schema}.ts`; Next route owns HTTP entry; repository holds external/cache access | Existing `server/lib` domains, data stores, integrations, job runners, compatibility shims remain intact. Migrate by domain, not mass renaming. |
| Tests | Existing 47 files now in `tests/e2e` with fixture and all Playwright configs updated; rating API integration test in `tests/integration`; migrated unit tests colocated | Stages 3–5 colocated migrated feature tests as well. Existing legacy `__tests__` in unmigrated domains are retained until their owning domains move. |
| CI | `pnpm check:architecture` checks literal imports/re-exports/import types/dynamic imports; negative fixture tests run before the checker; existing CI design-token job also runs it | Guard covers public feature access, generic shared/UI inversion, feature→app/server, module route/controller/service/repository direction and kebab names in migrated trees. Computed imports and legacy server/lib layering are not proven; tighten by moving each slice. |

The exercise is deliberately staged: passing the guard is not proof of full legacy normalization. Existing legacy component domains may call public feature indexes until their migration; feature internals must not leak. Keep cross-domain shared state/types in `src/shared` until ownership is unambiguous.

## API boundary inventory (all 60 route files, after stage 2)

Review labels: **schema** = declared business input is parsed by route or shared execution-seam schemas before relevant data or external work; explicit authorization, byte caps, namespace/signature and outbound-security policies remain additional controls. **No payload** = no explicit business payload observed in route. Existing defaults, auth, URL contracts and response shapes are preserved for valid requests. Invalid input is rejected (in particular malformed source scope no longer means "all"). This is not a claim that all legacy modules already satisfy their final route/controller/service/repository folder boundaries.

| Route under src/app/api | Methods | Current evidence / next action | Class |
|---|---|---|---|
| `/admin/audit` | GET | auditQuerySchema integer query; preserve default and service bound | schema |
| `/admin/ops/digest-trigger` | POST | admin authorization + rate limit; no business payload | no payload |
| `/admin/ops/telegram-test` | POST | admin authorization; no business payload | no payload |
| `/admin/ops/telemetry` | GET | admin authorization; no business payload | no payload |
| `/admin/redis/key-detail` | GET | redisKeySchema plus existing application namespace check | schema |
| `/admin/redis/keys` | GET, DELETE | redisScanSchema and redisDeleteSchema before service; namespace checks retained | schema |
| `/admin/reports/action` | POST | actionSchema.safeParse after bounded JSON | schema |
| `/admin/reports` | GET, PATCH | GET reportFilterSchema; PATCH existing statusSchema | schema |
| `/admin/search/simulate` | POST | simulationSchema after bounded JSON | schema |
| `/admin/search/stats` | GET | admin authorization; no business payload | no payload |
| `/admin/search/warm` | POST | admin authorization / policy; no business payload | no payload |
| `/admin/session` | GET, POST, DELETE | adminSessionSchema validates trimmed passkey; existing auth/session semantics | schema |
| `/admin/site/config` | GET, PATCH | siteConfigPatchSchema deep partial validation; durable contract unchanged | schema |
| `/admin/sources/custom` | GET, POST, DELETE | POST existing CustomSourceSchema; DELETE customSourceIdSchema | schema |
| `/admin/sources/custom/test` | POST | CustomSourceSchema.safeParse | schema |
| `/admin/sources/flush` | POST | sourceFlushSchema; omitted scope/confirmed all accepted; malformed body rejected before side effect | schema |
| `/admin/sources/probe` | POST | sourceProbeSchema; malformed scope cannot trigger all-source probe | schema |
| `/admin/sources` | GET, PATCH | coreSourceOverrideSchema validates typed override fields | schema |
| `/ai/folder-suggest` | POST | input.safeParse after bounded JSON | schema |
| `/ai/ocr` | POST | ocrRequestSchema after auth, bounded request; BYOK gate retained | schema |
| `/ai/summary` | POST | summaryRequestSchema after auth, bounded request | schema |
| `/ai/translate` | POST | translationRequestSchema after auth, bounded request; language default preserved | schema |
| `/ai/vision` | POST | visionSchema.safeParse, required image alternative checked | schema |
| `/catalog/query` | GET | catalogQuerySchema.safeParse of assembled query | schema |
| `/cron/enrich-batch` | POST | cron authorization; no business payload | no payload |
| `/cron/micro-shelves` | POST | cron authorization; no business payload | no payload |
| `/explore/radar` | GET | filters.safeParse of query | schema |
| `/explore/shelves` | GET | shelfSourceSchema trim/default/bounds | schema |
| `/health/live` | GET | health probe no business payload | no payload |
| `/health` | GET | health probe no business payload | no payload |
| `/library/mappings` | POST | input.safeParse after bounded JSON | schema |
| `/metadata/mal/popular` | GET | malRankingSchema; invalid type defaults to existing popularity sort | schema |
| `/metadata/rating-batch` | POST | Migrated ratingBatchSchema.safeParse now in controller; bounded read + status retained | schema |
| `/observability/alert` | POST | alertPayloadSchema.safeParse after secret and bounded JSON | schema |
| `/ops/cron/daily-digest` | POST | authorization secret; no business payload | no payload |
| `/ops/cron/health-digest` | GET, POST | authorization secret; no business payload | no payload |
| `/ops/notify/deploy` | POST | deploymentNotifySchema after secret and bounded body | schema |
| `/ops/report` | POST | schema.safeParse after bounded JSON | schema |
| `/ops/telegram/webhook` | POST | telegramUpdateSchema after secret and bounded body; non-text updates ignored | schema |
| `/private-beta/reader` | POST | privateReaderEnvelopeSchema and operation/identity/ticket/source schemas; owner check and errors retained | schema |
| `/private-beta/sources` | GET | privateCatalogSchema for query/page/mode plus owner-only source admission | schema |
| `/proxy/image` | GET | imageProxyFlagsSchema and signedImageFieldsSchema; key, signature, SSRF/origin policy unchanged | schema |
| `/search/intelligence` | POST | bodySchema.safeParse after bounded JSON | schema |
| `/search/plot-detective` | POST | input.safeParse after bounded JSON | schema |
| `/search/related` | POST | bodySchema.safeParse after bounded JSON | schema |
| `/search/resolve-alias` | POST | input.safeParse after bounded JSON | schema |
| `/search/vibe` | POST | input.safeParse after bounded JSON | schema |
| `/site/config` | GET | public read-only config no business payload | no payload |
| `/sources/[sourceId]/filters` | GET | sourceParamsSchema through execution seam; source-preference schema shared | schema |
| `/sources/[sourceId]/latest` | GET | source/pagination schemas through execution seam; source-preference schema shared | schema |
| `/sources/[sourceId]/manga/[mangaId]/chapters/[chapterId]/pages` | GET | chapterParamsSchema through seam; source-preference schema shared | schema |
| `/sources/[sourceId]/manga/[mangaId]/chapters` | GET | mangaParamsSchema through seam; source-preference schema shared | schema |
| `/sources/[sourceId]/manga/[mangaId]` | GET | mangaParamsSchema plus coverFallbackSchema; source-preference schema shared | schema |
| `/sources/[sourceId]/popular` | GET | source/pagination schemas through seam; source-preference schema shared | schema |
| `/sources/[sourceId]/search` | GET | singleSourceSearchSchema includes provider facets before source/cache work; source-preference schema shared | schema |
| `/sources/health` | GET | status query no explicit payload | no payload |
| `/sources/nsfw-ids` | GET | policy result no explicit payload | no payload |
| `/sources/quality` | POST | schema.safeParse after bounded JSON | schema |
| `/sources` | GET | source listing no explicit business payload; shared content preference parsing needs separate review | no payload |
| `/sources/search` | GET | page, source ID, query and provider facet schemas before source resolution; repeats retained | schema |

Counts: **45 schema-backed business-input routes / 15 no explicit business payload**. Stage 2 added schemas in `src/server/common/validation` and migrated all 20 manual plus 9 mixed rows identified in stage 1. API-specific security and policy checks remain; legacy module-layer normalization is a separate staged concern. Regression tests cover malformed source scope, nested admin config, AI input and reserved facet keys, alongside prior API tests. Exact stage-2 CI is required before merging.

## Environment validation inventory

Canonical existing Zod validator moved from `src/env.ts` to `src/server/config/env.ts` without changing defaults, optionality or build fallback. Shared logger moved to server/config since its callers and env dependency are server-only. Client `NEXT_PUBLIC_*` values require separate build-time schema/static references; deployment, emulator, optional-provider and runtime values may not be blindly made required.

Inventory: 63 named direct production-source `process.env` keys, 14 fields in the existing canonical schema. “Schema field” means it is declared, not that all consumers currently use parsed env. Remaining keys and all direct-read callsites need domain-by-domain consolidation. The list excludes test-only and deployment/script values; this does not certify dynamic/computed reads. Provider-specific names and paths are omitted from public documentation; run `node scripts/audit-architecture-inventory.mjs` locally for exact references without values.

| Name (not value) | Central schema field | Example direct reader (number of files) |
|---|---|---|
| `ADMIN_EMAILS` | yes | `src/server/config/env.ts` (2) |
| `ADMIN_KEY` | no | `src/server/lib/auth/admin-auth.ts` (1) |
| `ADMIN_SECRET` | no | `src/server/lib/auth/admin-auth.ts` (1) |
| `ADMIN_SESSION_SECRET` | no | `src/server/lib/auth/admin-auth.ts` (1) |
| `CRON_SECRET` | yes | `src/server/config/env.ts` (1) |
| `FIREBASE_SERVICE_ACCOUNT_KEY` | yes | `src/server/config/env.ts` (2) |
| `GEMINI_API_KEY` | yes | `src/server/config/env.ts` (2) |
| `HF_HOME` | no | `src/server/lib/search/semantic-model.ts` (1) |
| `IMAGE_PROXY_SECRET` | yes | `src/server/config/env.ts` (1) |
| `MAL_CLIENT_ID` | no | `src/server/lib/metadata/mal-popular.ts` (1) |
| `NEXT_PHASE` | no | `src/server/config/env.ts` (1) |
| `NEXT_PUBLIC_APP_URL` | yes | `src/app/(web)/layout.tsx` (3) |
| `NEXT_PUBLIC_FIREBASE_API_KEY` | no | `src/server/lib/auth/private-beta-rest.ts` (2) |
| `NEXT_PUBLIC_FIREBASE_APP_ID` | no | `src/shared/lib/firebase.ts` (1) |
| `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN` | no | `src/shared/lib/firebase.ts` (1) |
| `NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID` | no | `src/shared/lib/firebase.ts` (1) |
| `NEXT_PUBLIC_FIREBASE_PROJECT_ID` | no | `src/server/lib/auth/private-beta-rest.ts` (2) |
| `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET` | no | `src/shared/lib/firebase.ts` (1) |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | no | `src/components/shared/report-sheet.tsx` (2) |
| `NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA` | no | `src/app/api/ops/telegram/webhook/route.ts` (1) |
| `NEXT_PUBLIC_VERCEL_PROJECT_PRODUCTION_URL` | no | `src/server/config/env.ts` (1) |
| `NODE_ENV` | yes | `src/app/(web)/lab/dock/page.tsx` (23) |
| `OPS_CRON_SECRET` | yes | `src/server/config/env.ts` (1) |
| `REDIS_URL` | yes | `src/server/config/env.ts` (2) |
| `RESTRICTED_SOURCE_APP_SECRET` | no | `provider-specific adapter module` (1) |
| `TELEGRAM_ALLOWED_CHAT_IDS` | yes | `src/server/config/env.ts` (1) |
| `TELEGRAM_BOT_TOKEN` | yes | `src/server/config/env.ts` (1) |
| `TELEGRAM_CHAT_ID` | yes | `src/server/config/env.ts` (1) |
| `TELEGRAM_WEBHOOK_SECRET` | yes | `src/server/config/env.ts` (1) |
| `TRUSTED_PROXY_PROVIDER` | no | `src/server/lib/security/rate-limit.ts` (1) |
| `TRUSTED_PROXY_SECRET` | no | `src/server/lib/security/rate-limit.ts` (1) |
| `TURNSTILE_SECRET_KEY` | no | `src/server/lib/security/turnstile.ts` (1) |
| `UPSTASH_REDIS_REST_TOKEN` | no | `src/lib/redis.ts` (1) |
| `UPSTASH_REDIS_REST_URL` | no | `src/lib/redis.ts` (1) |
| `VERCEL` | no | `src/app/(web)/layout.tsx` (2) |
| `VERCEL_DEPLOY_SECRET` | yes | `src/server/config/env.ts` (1) |
| `VERCEL_ENV` | no | `src/app/(web)/lab/dock/page.tsx` (3) |
| `VERCEL_GIT_COMMIT_REF` | no | `src/server/lib/cache/redis-key-scope.ts` (1) |
| `VERCEL_GIT_COMMIT_SHA` | no | `src/app/api/ops/notify/deploy/route.ts` (2) |
| `YOMIRRA_CATALOG_V3_PATH` | no | `src/server/lib/catalog/catalog-index.ts` (1) |
| `YOMIRRA_CF_WORKERS` | no | `src/server/lib/runtime/cloudflare.ts` (1) |
| `YOMIRRA_E2E_MOCK_GEMINI` | no | `src/server/lib/ai/gemini-gateway.ts` (1) |
| `YOMIRRA_ENRICHMENT_RPM` | no | `src/server/lib/workers/enrichment-batch.ts` (1) |
| `YOMIRRA_GEMINI_DAILY_BUDGET` | no | `src/server/lib/ai/rate-limiter.ts` (1) |
| `YOMIRRA_GEMINI_ENDPOINT_MODE` | no | `src/server/lib/ai/gemini-gateway.ts` (1) |
| `YOMIRRA_GEMINI_FLASH_LITE_MODEL` | no | `src/server/lib/ai/gemini-gateway.ts` (1) |
| `YOMIRRA_GEMINI_FLASH_MODEL` | no | `src/server/lib/ai/gemini-gateway.ts` (1) |
| `YOMIRRA_GEMINI_FREE_CONFIRMED` | no | `src/server/lib/cache/optional-service-budget.ts` (3) |
| `[metadata provider] INDEX_PATH` | no | `src/server/lib/metadata/local-catalog-index.ts` (1) |
| `[metadata provider] METADATA` | no | `src/server/lib/cache/optional-service-budget.ts` (3) |
| `YOMIRRA_MANGAUPDATES_METADATA` | no | `src/server/lib/cache/optional-service-budget.ts` (3) |
| `YOMIRRA_PRIVATE_BETA_EMAIL` | no | `src/server/lib/auth/admin-auth.ts` (1) |
| `YOMIRRA_PRIVATE_BETA_SOURCE_IDS` | no | `src/server/lib/sources/private-beta.ts` (1) |
| `YOMIRRA_PUBLIC_GEMINI_ALLOWED` | no | `src/server/lib/ai/public-ai-gate.ts` (2) |
| `YOMIRRA_REPORT_TURNSTILE_REQUIRED` | no | `src/server/lib/security/turnstile.ts` (1) |
| `YOMIRRA_REVIEWED_CHAPTER_EVIDENCE` | no | `src/server/lib/catalog/reviewed-chapter-evidence.ts` (1) |
| `YOMIRRA_REVIEWED_CHAPTER_EVIDENCE_SHA256` | no | `src/server/lib/catalog/reviewed-chapter-evidence.ts` (1) |
| `YOMIRRA_SEARCH_CATALOG_WRITE` | no | `src/app/api/sources/search/route.ts` (1) |
| `YOMIRRA_SEMANTIC_BIN_PATH` | no | `src/server/lib/search/semantic-retrieval.ts` (1) |
| `YOMIRRA_SEMANTIC_CACHE_DIR` | no | `src/server/lib/search/semantic-model.ts` (1) |
| `YOMIRRA_SEMANTIC_META_PATH` | no | `src/server/lib/search/semantic-retrieval.ts` (1) |
| `YOMIRRA_TURSO_FREE_CONFIRMED` | no | `src/server/lib/metadata/catalog-budget.ts` (1) |
| `YOMIRRA_UNIFIED_CATALOG_MODE` | no | `src/server/lib/catalog/shadow-comparator.ts` (2) |

Computed env access locations: `src/server/lib/search/semantic-model.ts`, `src/server/lib/sources/domain-resolver.ts`.

Verification gates before any main merge: frozen pnpm install, unchanged route list and test discovery, architecture checker and negative tests, TypeScript, affected feature/API tests, design-token ratchet, full CI and production browser smoke. No direct production deploy in this stage.
