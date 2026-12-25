# Architecture normalization — stage 1

Candidate based on `f8e9926a4330490336011c84087fc968022bb225` (25 December 2026). Keep Next.js App Router and existing single deployment: URL routes, route groups, public assets, auth, data, Firestore rules, Redis keys, PWA, deployment commands and pnpm lock are unchanged. Do not create a separate backend process or artificial monorepo just to match a folder template.

## Actual ownership

| Layer | Stage 1 implementation | Remaining migration |
|---|---|---|
| FE | `src/features/auth`, `src/features/library`, `src/features/collections`: existing components and library-owned hooks; named public indexes; tests beside code | Move remaining feature-like legacy components (account, admin, app, download, home, komik, lab, popular, reader, search, settings, source, updates) and dedicated hooks after validating their graph; preserve generic UI/chrome/providers. |
| BE | `src/server/config/{env,logger}.ts`; `modules/metadata/rating-batch/{rating-batch.controller,rating-batch.service,rating-batch.repository,rating-batch.schema}.ts`; Next route owns HTTP entry; repository holds external/cache access | Existing `server/lib` domains, data stores, integrations, job runners, compatibility shims remain intact. Migrate by domain, not mass renaming. |
| Tests | Existing 47 files now in `tests/e2e` with fixture and all Playwright configs updated; rating API integration test in `tests/integration`; migrated unit tests colocated | Existing legacy `__tests__` are retained, migrate when owning domain is moved. |
| CI | `pnpm check:architecture` checks literal imports/re-exports/import types/dynamic imports; negative fixture tests run before the checker; existing CI design-token job also runs it | Guard covers public feature access, generic shared/UI inversion, feature→app/server, module route/controller/service/repository direction and kebab names in migrated trees. Computed imports and legacy server/lib layering are not proven; tighten by moving each slice. |

The exercise is deliberately staged: passing the guard is not proof of full legacy normalization. Existing legacy component domains may call public feature indexes until their migration; feature internals must not leak. Keep cross-domain shared state/types in `src/shared` until ownership is unambiguous.

## API boundary inventory (all 60 route files)

Review labels: **schema** = visible Zod parsing for declared business input; **mixed** = schema on some entry points or shared seam with additional independent parsing; **manual** = manual validation/coercion/casts, not schema-normalized; **no payload** = no explicit business payload observed in route (not a claim that auth/headers/common read options are validated exhaustively). Auth/rate limit, byte caps and security policies are additional constraints, not substitutes for schemas. No route other than rating-batch is asserted newly normalized.

| Route under src/app/api | Methods | Current evidence / next action | Class |
|---|---|---|---|
| `/admin/audit` | GET | limit coercion via parseInt; add matching schema | manual |
| `/admin/ops/digest-trigger` | POST | admin authorization + rate limit; no business payload | no payload |
| `/admin/ops/telegram-test` | POST | admin authorization; no business payload | no payload |
| `/admin/ops/telemetry` | GET | admin authorization; no business payload | no payload |
| `/admin/redis/key-detail` | GET | required key and application-namespace guard; schema must preserve namespace checks | manual |
| `/admin/redis/keys` | GET, DELETE | GET pattern/limit manual; DELETE key bounded object and namespace guard | manual |
| `/admin/reports/action` | POST | actionSchema.safeParse after bounded JSON | schema |
| `/admin/reports` | GET, PATCH | PATCH statusSchema; GET status/type forwarded without boundary schema | mixed |
| `/admin/search/simulate` | POST | bounded object + string query checks; schema migration | manual |
| `/admin/search/stats` | GET | admin authorization; no business payload | no payload |
| `/admin/search/warm` | POST | admin authorization / policy; no business payload | no payload |
| `/admin/session` | GET, POST, DELETE | bounded passkey parsing/trim and auth; preserve session behavior | manual |
| `/admin/site/config` | GET, PATCH | PATCH checks object then casts Record and passes nested fields to updateSiteConfig; priority nested schema | manual |
| `/admin/sources/custom` | GET, POST, DELETE | POST CustomSourceSchema; DELETE id manual check | mixed |
| `/admin/sources/custom/test` | POST | CustomSourceSchema.safeParse | schema |
| `/admin/sources/flush` | POST | bounded body + optional sourceId type check; preserve current empty-body semantics | manual |
| `/admin/sources/probe` | POST | bounded body + optional sourceId type check; preserve current empty-body semantics | manual |
| `/admin/sources` | GET, PATCH | PATCH requires sourceId, casts optional isEnabled/domain/mirrors/rateLimit; priority typed schema | manual |
| `/ai/folder-suggest` | POST | input.safeParse after bounded JSON | schema |
| `/ai/ocr` | POST | withAiRequest byte limit/auth; casts image inputs then checks presence; priority schema | manual |
| `/ai/summary` | POST | withAiRequest byte limit/auth; validates title only, casts optional inputs; priority schema | manual |
| `/ai/translate` | POST | withAiRequest byte limit/auth; casts language/image/text fields; priority schema | manual |
| `/ai/vision` | POST | visionSchema.safeParse, required image alternative checked | schema |
| `/catalog/query` | GET | catalogQuerySchema.safeParse of assembled query | schema |
| `/cron/enrich-batch` | POST | cron authorization; no business payload | no payload |
| `/cron/micro-shelves` | POST | cron authorization; no business payload | no payload |
| `/explore/radar` | GET | filters.safeParse of query | schema |
| `/explore/shelves` | GET | source trim/default, legacy allowlist/fallback; schema migration | manual |
| `/health/live` | GET | health probe no business payload | no payload |
| `/health` | GET | health probe no business payload | no payload |
| `/library/mappings` | POST | input.safeParse after bounded JSON | schema |
| `/metadata/mal/popular` | GET | ranking type cast/default; preserve existing supported type fallback | manual |
| `/metadata/rating-batch` | POST | Migrated ratingBatchSchema.safeParse now in controller; bounded read + status retained | schema |
| `/observability/alert` | POST | alertPayloadSchema.safeParse after secret and bounded JSON | schema |
| `/ops/cron/daily-digest` | POST | authorization secret; no business payload | no payload |
| `/ops/cron/health-digest` | GET, POST | authorization secret; no business payload | no payload |
| `/ops/notify/deploy` | POST | secret gate + bounded object checks, optional commit; schema migration | manual |
| `/ops/report` | POST | schema.safeParse after bounded JSON | schema |
| `/ops/telegram/webhook` | POST | secret and bounded bytes before body as any; priority discriminated update schema | manual |
| `/private-beta/reader` | POST | manual byte ceiling/JSON, operation/ticket/source/id guards; preserve owner/auth and errors | manual |
| `/private-beta/sources` | GET | manual query length/page/mode/source guards; preserve owner-only policy | manual |
| `/proxy/image` | GET | strict keys/signature/URL/security checks; schema must retain duplicate-key, signature, SSRF and response limits | manual |
| `/search/intelligence` | POST | bodySchema.safeParse after bounded JSON | schema |
| `/search/plot-detective` | POST | input.safeParse after bounded JSON | schema |
| `/search/related` | POST | bodySchema.safeParse after bounded JSON | schema |
| `/search/resolve-alias` | POST | input.safeParse after bounded JSON | schema |
| `/search/vibe` | POST | input.safeParse after bounded JSON | schema |
| `/site/config` | GET | public read-only config no business payload | no payload |
| `/sources/[sourceId]/filters` | GET | sourceParamsSchema via executeSourceRoute; shared read options handled separately | mixed |
| `/sources/[sourceId]/latest` | GET | source/pagination schema via execution seam; shared read options separately | mixed |
| `/sources/[sourceId]/manga/[mangaId]/chapters/[chapterId]/pages` | GET | chapterParamsSchema via execution seam; cache/private rules after seam | mixed |
| `/sources/[sourceId]/manga/[mangaId]/chapters` | GET | mangaParamsSchema via execution seam; cache/private rules after seam | mixed |
| `/sources/[sourceId]/manga/[mangaId]` | GET | mangaParamsSchema via execution seam; coverFallback manual boolean comparison | mixed |
| `/sources/[sourceId]/popular` | GET | source/pagination schemas via execution seam | mixed |
| `/sources/[sourceId]/search` | GET | sourceParamsSchema and searchSchema q/page; provider facets collected separately | mixed |
| `/sources/health` | GET | status query no explicit payload | no payload |
| `/sources/nsfw-ids` | GET | policy result no explicit payload | no payload |
| `/sources/quality` | POST | schema.safeParse after bounded JSON | schema |
| `/sources` | GET | source listing no explicit business payload; shared content preference parsing needs separate review | no payload |
| `/sources/search` | GET | manual page and JSON/provider facet checks; preserve repeated URL query semantics | manual |

Counts: schema 16, mixed 9, manual 20, no payload 15. Prioritize public AI input typing and privileged nested configuration/webhook schemas before broad structural renames; test that invalid inputs cannot reach data/external services and that status/serialization contracts remain compatible.

## Environment validation inventory

Canonical existing Zod validator moved from `src/env.ts` to `src/server/config/env.ts` without changing defaults, optionality or build fallback. Shared logger moved to server/config since its callers and env dependency are server-only. Client `NEXT_PUBLIC_*` values require separate build-time schema/static references; deployment, emulator, optional-provider and runtime values may not be blindly made required.

Inventory: 63 named direct production-source `process.env` keys, 14 fields in the existing canonical schema. “Schema field” means it is declared, not that all consumers currently use parsed env. Remaining keys and all direct-read callsites need domain-by-domain consolidation. The list excludes test-only and deployment/script values; this does not certify dynamic/computed reads.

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
| `RESTRICTED_SOURCE_APP_SECRET` | no | `src/server/lib/sources/adapters/doujindesu/index.ts` (1) |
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
| `YOMIRRA_MANGABAKA_INDEX_PATH` | no | `src/server/lib/metadata/local-catalog-index.ts` (1) |
| `YOMIRRA_MANGABAKA_METADATA` | no | `src/server/lib/cache/optional-service-budget.ts` (3) |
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
