# Stabilization validation runbook — 2026-11

Use the exact deployed commit and record timestamps, build ID, browser/version, device model, network, account mode, expected result, observed result, and sanitized evidence. Never place tokens, cookies, email addresses, or personal reading data in the report.

## Production access and health

From an owner browser session, open `https://www.yomirra.web.id`, confirm the deployed build is current, and verify `/api/health/live` plus `/api/health` return JSON with `status: ok` and `redis: ok`. Confirm `/manifest.webmanifest`, `/sw.js`, `/api/sources`, `/library`, `/search`, `/popular`, `/sources`, `/settings`, `/bookmark`, `/downloads`, and `/help` load without the Vercel Security Checkpoint. Record UTC time, HTTP status, and the relevant response fields. Repeat on the production host alias and primary custom domain.

## Firebase authentication and cross-device synchronization

Use two authorized test accounts and two independent browser profiles or physical devices with synthetic records only. Sign into account A on both clients, create and edit one bookmarked comic and one reading-history entry, and confirm both clients converge. Take client B offline, delete one test item on client A, create another item, reconnect B, and confirm the tombstone remains deleted while the new item arrives. Force-close and reopen the installed app. Sign client B out, sign in to account B, and verify no A data appears. Record sanitized timestamps and record counts only. Do not change Firebase rules or production data.

## Physical Safari and installed PWA

On a physical iPhone/iPad, record model, iOS version, Safari version, viewport, and standalone/browser mode. Verify first-visit onboarding and returning-user entry, notch and safe-area layout, keyboard opening, orientation, browser Back/Forward, chapter resume, image failure and retry, reader gestures and zoom, theme and reduced motion, VoiceOver order and focus, offline cache reload, force-close/relaunch, and Firebase sign-in/out. Repeat core navigation in Safari browser mode and installed PWA mode.

## Live source, reader, and CDN acceptance

Choose a small owner-approved, publicly accessible, permitted source sample. Record source ID and observation time, then verify listing, search, detail, chapter pagination, chapter navigation, and the first few reader pages. For each reader image, record the source and proxy HTTP status, content type, response bytes, `naturalWidth`/`naturalHeight`, decode completion, and fallback behavior on a failed image. Do not bypass provider access controls or increase probe volume. Repeat across supported language/format groups only where the owner has permission.

## Repeatable performance sample

Run five cold and five warm samples each on representative desktop Chromium and physical mobile Safari. Capture browser version, device, viewport, connection, deployed SHA, route, cache condition, navigation timing, JavaScript/CSS transferred bytes, LCP, INP after a real interaction, and image proxy count/bytes. For catalog, sample a fixed permitted query and record result count plus request timing. For reader, sample one fixed public chapter and record time to first decoded image and first five image proxy durations. For sources, record list/search/detail/chapter durations and failures by source. Report medians, p75, and p95 where sample volume supports them. Do not treat browser emulation or fixture data as production evidence.

## Results ledger

| UTC time | deployed SHA | device/browser | test area | result | evidence link or sanitized note |
|---|---|---|---|---|---|
| | | | | | |
