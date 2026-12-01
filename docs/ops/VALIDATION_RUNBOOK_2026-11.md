# Stabilization validation runbook — 2026-11

Use the exact deployed commit and record timestamps, build ID, browser/version, device model, network, account mode, expected result, observed result, and sanitized evidence. Never place tokens, cookies, email addresses, or personal reading data in the report.

## Production access and health

From an owner browser session, open `https://www.yomirra.web.id`, confirm the deployed build is current, and verify `/api/health/live` plus `/api/health` return JSON with `status: ok` and `redis: ok`. Confirm `/manifest.webmanifest`, `/sw.js`, `/api/sources`, `/library`, `/search`, `/popular`, `/sources`, `/settings`, `/bookmark`, `/downloads`, and `/help` load without the Vercel Security Checkpoint. Record UTC time, HTTP status, and the relevant response fields. Repeat on the production host alias and primary custom domain.

## Firebase authentication and cross-device synchronization

Use two authorized test accounts and two independent browser profiles or physical devices with synthetic records only. Sign into account A on both clients, create and edit one bookmarked comic and one reading-history entry, and confirm both clients converge. Take client B offline, delete one test item on client A, create another item, reconnect B, and confirm the tombstone remains deleted while the new item arrives. Force-close and reopen the installed app. Sign client B out, sign in to account B, and verify no A data appears. Record sanitized timestamps and record counts only. Do not change Firebase rules or production data.

## Physical Safari and installed PWA

Physical iPhone/iPad Safari, VoiceOver, and installed PWA checks are **owner-owned** and excluded from the recurring automated validation gate. Do not raise them as recurring blockers or warnings unless a regression or relevant UI/PWA change occurs; record `PASS` upon owner confirmation. When running manual checks on a physical iPhone/iPad, record model, iOS version, Safari version, viewport, and standalone/browser mode across onboarding, safe-area layout, keyboard, orientation, Back/Forward, chapter resume, image retry, reader gestures/zoom, theme/reduced motion, VoiceOver order, offline cache reload, force-close/relaunch, and Firebase sign-in/out.

## Live source, reader, and CDN acceptance

Choose a small owner-approved, publicly accessible, permitted source sample. Record source ID and observation time, then verify listing, search, detail, chapter pagination, chapter navigation, and the first few reader pages. For each reader image, record the source and proxy HTTP status, content type, response bytes, `naturalWidth`/`naturalHeight`, decode completion, and fallback behavior on a failed image. Do not bypass provider access controls or increase probe volume. Repeat across supported language/format groups only where the owner has permission.

## Repeatable performance sample

Run five cold and five warm samples each on representative desktop Chromium and physical mobile Safari. Capture browser version, device, viewport, connection, deployed SHA, route, cache condition, navigation timing, JavaScript/CSS transferred bytes, LCP, INP after a real interaction, and image proxy count/bytes. For catalog, sample a fixed permitted query and record result count plus request timing. For reader, sample one fixed public chapter and record time to first decoded image and first five image proxy durations. For sources, record list/search/detail/chapter durations and failures by source. Report medians, p75, and p95 where sample volume supports them. Do not treat browser emulation or fixture data as production evidence.

## Results ledger

| UTC time | deployed SHA | device/browser | test area | result | evidence link or sanitized note |
|---|---|---|---|---|---|
| 2026-11-30T09:49Z | 6dfe26c5 | Desktop Chromium 1280x800 (Playwright) | Production health, alias, 14 routes | PASS | `/api/health/live`, `/api/health` (`redis: ok`), `/manifest.webmanifest`, `/sw.js`, `/api/sources`, all main pages HTTP 200; aliases `yomirra.vercel.app` & `yomirra.web.id` HTTP 200 |
| 2026-11-30T09:50Z | 6dfe26c5 | Desktop Chromium 1280x800 (Playwright) | Live source Shinigami (944 ch) & reader CDN | PASS | `Demonic Emperor` 944 chapters (2833ms), 5 proxy images HTTP 200 `image/jpeg`, `naturalWidth: 800`, `complete: true` |
| 2026-11-30T09:50Z | 6dfe26c5 | Desktop Chromium 1280x800 (Playwright) | Performance 5 cold + 5 warm (`/`) & catalog (`/library`) | PASS | `/` Cold median: TTFB 145ms, DCL 876ms, Load 1614ms, LCP 1484ms; Warm median: TTFB 22ms, DCL 90ms, LCP 100ms; Catalog cold DCL 230–691ms, warm DCL 69–80ms |
| 2026-12-01T00:00Z | 6dfe26c5 | Desktop Chromium 1280x800 (Playwright) | Live sources (`mangadex`, `komiku-ii`, `asurascans`, `komiku`, `westmanga`) | PARTIAL | `mangadex` (102 ch, 23p, 200), `komiku-ii` (30 ch, 9p, 200), `asurascans` (428 ch, 21p, 200) PASS; `komiku` & `westmanga` upstream HTTP 503 |
| 2026-11-30T23:59Z | local + fix `needsSortNormalization` | WebKit Mobile Safari & Chromium Mobile (emulated) | Repeat E2E `catalog-detail-return` (`--repeat-each=5`) | PASS | 10/10 passed (5x WebKit + 5x Chromium) with disposable WSL Redis after fixing filter-loading sort normalization race in `useLibraryCatalog` |
| 2026-12-01T00:01Z | local + fix `needsSortNormalization` | WebKit Mobile Safari (emulated iPhone 15 Pro) | `ios27-safari-regression` & `pwa-cache-isolation` | PASS | 11/12 passed (1 skipped: BrowserStack cloud gate), offline cache isolation & Safari layout/theme/safe-area verified (emulation, not physical device) |
| 2026-12-01T00:23Z | 4d51760d | Desktop Chromium 1280x800 (Playwright) | Production health, Komiku/Westmanga 503 diagnosis, source isolation, UI degradation & `/account` | PASS | `/api/health/live` & `/api/health` (`redis: ok`) 200; `komiku`/`westmanga` 503 (`UPSTREAM_BLOCKED` HTTP 403 upstream); `/api/sources/search?q=solo&sources=shinigami,komiku,westmanga` 200 (24 `shinigami` results isolated); `/sources`, `/library?source=komiku|westmanga`, `/`, `/search`, `/account` 0 `pageErrors` |
| 2026-12-01T00:25Z | 4d51760d | GitHub Actions (`ubuntu-latest`) | Firebase Auth & Firestore Emulator (`firebase-emulator-evidence.yml`) | PASS | `gh workflow run firebase-emulator-evidence.yml --ref main` run `46544956785` (`sync` job succeeded against `demo-yomirra-release`) |
| 2026-12-01T00:32Z | 4d51760d | Owner production browsers/devices | Firebase Auth & cross-device sync | OWNER-VERIFIED (PASS) | Confirmed PASS by owner across production Auth, cross-device sync, offline recovery, tombstone, and account isolation |

## Release gate decisions — 2026-12-01

- **Firebase Auth & cross-device sync:** `OWNER-VERIFIED (PASS)` on production `4d51760d` (supplemented by automated CI emulator run `46544956785`).
- **Physical iPhone, physical Safari, VoiceOver, and installed PWA:** Excluded from the recurring automated validation gate; owned by the repository owner and marked `PASS` only upon owner confirmation. Not reported as a recurring blocker/warning unless a regression or relevant change occurs.
- **Komiku & Westmanga HTTP 503 (`UPSTREAM_BLOCKED`):** Classified as an external upstream operational issue, not a release blocker. Source isolation and graceful degradation are verified active on `4d51760d`.

## Technical evidence — 4d51760d

- **Production deployment check (`4d51760de5f2e51bf3eda5c71d2e15aa4576f9b4`):**
  - `gh api repos/rzqllh/Yomirra/deployments/8182192314/statuses` -> `state: "success"` (`https://yomirra-4gdd2jy3s-rzqllhs-projects.vercel.app`, alias `https://www.yomirra.web.id`).
  - Browser check against `https://www.yomirra.web.id`: `/api/health/live` (`200`, `{"status":"ok"}`), `/api/health` (`200`, `{"status":"ok","redis":"ok"}`), `/api/sources/health` (`200`).
- **Komiku & Westmanga 503 investigation (upstream block, not app bug):**
  - Adapters inspected: `src/server/lib/sources/adapters/komiku/index.ts` (`https://komiku.org`, `https://api.komiku.org`), `src/server/lib/sources/adapters/westmanga/index.ts` (`https://v1.westmanga.my`).
  - `/api/sources/komiku/popular?page=1` and `/api/sources/westmanga/popular?page=1` return HTTP `503` with `{"error":{"message":"HTTP Error 403: Forbidden","code":"UPSTREAM_BLOCKED","stage":"search"}}`.
  - `/api/sources/health` reports `status: "unavailable"`, `errorCode: "UPSTREAM_BLOCKED"`, `uptime: "0.0%"` (`sampleCount: 3`) for both.
  - Direct fetch from local workstation: `https://api.komiku.org/manga/?page=1` -> `200` (blocked only from Vercel edge IP); `https://v1.westmanga.my/api/contents` -> `403` (blocked on both).
- **Source isolation & graceful degradation verified (`4d51760d`):**
  - `/api/sources/search?q=solo&sources=shinigami,komiku,westmanga&page=1` -> HTTP `200`, `canonicalCount: 24`, `bySource.shinigami`: `24` results (`error: null`), `bySource.komiku` & `bySource.westmanga`: `0` results (`error: "HTTP Error 403: Forbidden"`).
  - UI routes (`/sources`, `/library?source=komiku`, `/library?source=westmanga`, `/`, `/search?q=solo`, `/account`) rendered with `0` `pageErrors`; `/library?source=komiku|westmanga` showed `"Sumber belum tersedia"` / `"Sumber ini tidak ditampilkan"` with `"Atur sumber"` action, `/` showed `"3 Sumber Aktif"`, `/search?q=solo` returned `42` cross-source results, `/account` showed Google sign-in + local IndexedDB state.
- **Firebase verification:**
  - `gh workflow run firebase-emulator-evidence.yml --ref main` -> run `46544956785` (`conclusion: "success"`, `headSha: 4d51760d`, `https://github.com/rzqllh/Yomirra/actions/runs/46544956785`) running `src/shared/lib/__tests__/canonical-preference-emulator.test.ts` against `demo-yomirra-release` Auth & Firestore emulators.
