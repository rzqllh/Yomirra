# Stack

`package.json` adalah source of truth untuk versi package. Dokumen ini menjelaskan dependency utama dan boundary penggunaannya.

## Core

| Package | Version | Peran |
| --- | --- | --- |
| Next.js | `16.4.5` | App Router, server routes, build |
| React | `19.2.4` | UI runtime |
| React DOM | `19.2.4` | DOM renderer |
| TypeScript | `^5` | type checking |

Build script:

```bash
next build --webpack
```

## Styling

| Package | Version |
| --- | --- |
| Tailwind CSS | `^4` |
| `@tailwindcss/postcss` | `^4` |
| `clsx` | `^2.1.1` |
| `tailwind-merge` | `^3.5.0` |
| `class-variance-authority` | `^0.7.1` |

## State dan request

- Zustand `^5.0.13` — local/persisted client state.
- TanStack Query `^5.100.9` — remote request state/cache.

## Motion dan UI primitives

- `motion ^12.40.0`
- Radix UI packages
- `vaul ^1.1.2`
- `cmdk 1.0.0`
- `sonner ^2.0.7`
- `@phosphor-icons/react ^2.1.10`

Gunakan `motion/react`, bukan dependency animation paralel.

## Server dan infrastructure

- Firebase `^12.19.0` — auth + supported cloud sync (history sync debounced 15s/30s, legacy empty-migration short-circuit).
- Firebase Admin `^14.5.0` — server-side Firebase operations.
- ioredis `^5.10.1` — runtime cache/search catalog dan readiness melalui `REDIS_URL`.
- `@upstash/redis ^1.41.0` — helper REST terpisah; bukan bukti migrasi jalur cache aktif.
- Node built-in `node:sqlite` (opsional via `process.getBuiltinModule`) — pembacaan katalog v3 lokal saat runtime menyediakan modul tersebut, berdampingan dengan provider `turso-v3` HTTP `/v2/pipeline` pada `src/server/lib/catalog/catalog-index.ts`.
- Zod `^4.6.7` — runtime validation.
- Cheerio `^1.2.0` — HTML parsing pada adapter tertentu.

## Runtime, Hosting, dan Constraints (`D-STACK`)

- **Compute & CDN aktif:** Dipertahankan sementara pada **Vercel Hobby** yang sudah dioptimasi (public `s-maxage` + `CDN-Cache-Control` untuk jalur publik aman, `/api/proxy/image` `unoptimized` bypass agar tidak membakar image transformation quota, `React.cache` SSR deduplication, dan public AI fail-closed `403`). Evaluasi lanjutan wajib memakai telemetri live 7–14 hari pasca `2026-12-08`.
- **Data Rp0 pendamping:** **Turso Free** (provider `turso-v3` HTTP `/v2/pipeline` berbatas `redirect: "error"`, `2500ms`, `2 MiB` di balik `YOMIRRA_UNIFIED_CATALOG_MODE=off`; dual-slot rehearsal teruji lokal via loopback Hrana sedangkan write staging remote tetap menunggu kredensial RW), **Upstash Redis Free**, dan **Firebase Spark**.
- **Cloudflare Workers (`@opennextjs/cloudflare`):** Belum layak dipakai langsung (`FAIL_UNSAFE_AS_IS` untuk SSRF DNS pinning saat ini, ketiadaan `node:sqlite`, dan ceiling CPU `10 ms` vs parser Cheerio; packaging Linux OpenNext `NOT_TESTED_LOCALLY`).
- **Toolchain:** CI menargetkan Node.js `22` + `pnpm 10.20.0` (serta JDK `21` untuk Firebase Emulator workflow); verifikasi lokal Windows juga teruji pada Node `24.22.1`.

## PWA dan offline

- `@serwist/next ^9.5.13`
- `serwist ^9.5.13`
- `jszip ^3.10.1`
- `file-saver ^2.0.5`
- `@tanstack/react-virtual ^3.14.2`

## Theme dan telemetry

- `next-themes ^0.4.6`
- `@vercel/speed-insights ^2.0.0`

## Testing

- Vitest `^4.1.12`
- jsdom `^29.1.1`
- Testing Library React `^16.3.2`
- Vite React plugin `^6.0.1`

## Toolchain dan dependency transitif

CI memakai Node.js 22 dan pnpm 10.20.0 (`packageManager`). Versi tepat dan override mengikuti `pnpm-lock.yaml` dan `package.json`. Patch #183 memperbarui `websocket-driver` ke 0.8.1, `websocket-extensions` ke 0.3.0, dan `minimatch` ke 11.0.8; gate audit production tetap berlaku.

## Commands

```bash
pnpm install --frozen-lockfile
pnpm dev
pnpm typecheck
pnpm lint
pnpm test -- --run
pnpm build
pnpm start
```

## Guardrails

| Concern | Established choice |
| --- | --- |
| icons | Phosphor |
| animation | Motion |
| client state | Zustand |
| remote state | TanStack Query |
| styling | Tailwind + CSS tokens |
| validation | Zod |
| toasts | Sonner |
| HTTP | native fetch melalui API client/routes |

Dependency baru harus menyelesaikan masalah nyata yang tidak sudah ditangani stack existing.
