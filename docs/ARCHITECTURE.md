# Architecture

## Cabang rilis catalog-first

Cabang ini mempertahankan Next.js, Turso dengan kredensial baca, Redis, dan Firebase. Proses operator membangun snapshot v3 dari bukti pada pasangan sumber, komik, dan chapter yang tepat. Aktivasi memeriksa manifest readable-only dan mencocokkan isi slot. MangaBaka berperan sebagai resolver identitas offline. Mode shadow masih menyediakan pembanding sebelum cutover.

Hasil publik di mode aktif memakai snapshot yang sama untuk facet, pencarian, dan detail kanonik. Detail menawarkan chapter dari binding yang terverifikasi. Reader membuka referensi fisik sumber, komik, dan chapter yang sama dengan kunci progres. Fallback chapter memerlukan opt-in, bukti ekuivalensi, dan bahasa yang sama. Posisi halaman tetap pada binding asal.

Status implementasi, hasil pengujian dan syarat aktivasi tercatat di [runbook rilis](ops/VALIDATION_RUNBOOK_2026-11.md#current-authorization-for-featcatalog-first-public-release).

Yomirra adalah Next.js App Router application dengan source adapters di server, state membaca yang local-first di browser, Redis untuk cache/catalog, dan optional Firebase sync.

## 1. Runtime layers

```text
Browser
  ↓
App Router + feature views
  ↓
shared hooks / Zustand / TanStack Query
  ↓
API client
  ↓
Next.js API routes
  ↓
source manager / search services / cache
  ↓
external manga sources
```

Source-specific response tidak boleh bocor langsung ke generic UI.

## 2. App Router dan feature boundary

Route kompleks dibuat tipis. Composition dan orchestration berada di feature view/hook.

```text
route
→ page view
→ feature components
→ controller hook
→ stores / queries / API client
```

Cari, Jelajah, dan Library sudah memakai pola ini.

Navigasi dari katalog ke detail membawa tujuan kembali yang divalidasi. Cache TanStack Query di browser memungkinkan pemakaian kembali data katalog yang masih sesuai dengan konteks penjelajahan. Snapshot Beranda dan Populer menyertakan cakupan pengaturan katalog. Redis menyimpan cache respons di server. Mode Unified Catalog (`YOMIRRA_UNIFIED_CATALOG_MODE=off|shadow|active`, default `off`) diekspos aman lewat `GET /api/site/config` dan diintegrasikan di Beranda (`unified-feed.tsx` + `src/server/lib/catalog/unified-discovery.ts`), Populer (`popular/page.tsx`), Jelajah (`use-library-catalog.ts`), serta Cari (`use-search-catalog.ts`) dengan fallback otomatis ke jalur source reguler (`Q5`). Jika dikonfigurasi, Turso dapat menyimpan metadata dan identitas katalog v3.

Ownership komponen lintas feature saat ini:

```text
src/components/chrome/    shell, header, dan navigation
src/components/overlays/  overlay lintas halaman dan boot state
src/components/home/      composition dan feed Beranda
src/components/komik/     detail, card, chapter, dan action komik
```

Folder lama `src/components/app/` dan `src/components/manga/` bukan production boundary. Test contract lama masih dapat berada di folder test asal, tetapi import-nya harus menargetkan module canonical. Import production memakai path module langsung; barrel tanpa consumer tidak dipertahankan.

`komik` adalah nama grouping UI untuk manga, manhwa, dan manhua. Existing type/component `Manga*` serta public route `/manga/[sourceId]/[mangaId]` dan `/manga/[sourceId]/[mangaId]/read/[chapterId]` tetap menjadi contract.

## 3. Source layer

Built-in adapters ada di `src/server/lib/sources/adapters/`. Adapter bertugas:

- request ke upstream;
- parsing/normalization;
- pagination;
- canonical filter mapping;
- chapter/page normalization;
- source-specific referer/header handling.

Shared contract ada di `src/shared/sources/source-types.ts`, sedangkan kapabilitas tergranular (`filterSupport`, `ephemeralPageUrls`, `directParentVerification`) berada di `src/shared/sources/source-capabilities.ts` dan dikonsumsi oleh `evaluateSourceFilterSupport` di `src/shared/utils/filter-helpers.ts`. Seluruh handler `/api/sources/*` diarahkan melalui `SourceExecutionSeam` (`src/server/lib/sources/execution-seam.ts`) dengan `AsyncLocalStorage` scoped domain override di `sourceManager`, cache `content-v2`, serta header HTTP publik dari `src/server/lib/http/cache-headers.ts` (`s-maxage` + `CDN-Cache-Control` hanya untuk respon aman; sumber NSFW, cookie `yomirra_adult_session`, cookie non-whitelist, dan error dipaksa `private, no-store`).

Satu source gagal tidak boleh menggagalkan hasil source lain.

Health runtime dan preferensi user adalah dua domain terpisah. Health menjelaskan apakah source saat ini dapat digunakan; preference menjelaskan apakah source ikut Beranda/Jelajah/Populer. Recovery source tidak boleh menghapus preference user. `health-store.ts` memakai pipeline Redis dan cooldown probe `120s` / TTL `900s` untuk menekan jumlah round-trip.

## 4. Multi-source identity

Saved title memakai identity yang terpisah dari physical source reference (`src/shared/lib/work-resolution.ts` menjadi module resolusi tunggal bagi card, detail, dan dialog sumber).

Satu title dapat memiliki:

- primary source;
- linked sources;
- collection membership;
- update state;
- history yang tetap menyimpan provenance source/chapter.

Recovery hanya memindahkan source saat match cukup aman atau sudah dikonfirmasi user. Detail ada di [IDENTITY.md](IDENTITY.md). Unified Catalog (`CatalogQueryEngine` di `src/shared/catalog/catalog-query-engine.ts`, `CatalogIndex` dinamis di `src/server/lib/catalog/catalog-index.ts` yang mendukung file lokal `node:sqlite` tanpa static import serta provider `turso-v3` HTTP `/v2/pipeline` berbatas `redirect: "error"`, `2500ms` timeout, dan streaming abort `2 MiB`, schema v3 di `src/server/lib/catalog/schema-v3.mjs`, serta `/api/catalog/query`) dikendalikan oleh `YOMIRRA_UNIFIED_CATALOG_MODE` yang default-nya `off`, memisahkan `CONFIRMED` dari `HIGH_CONFIDENCE`, menolak ingestion/ekspose `row.description` tanpa provenansi, serta menerapkan aturan strict unknown `Q13`.

Saat katalog aktif, drawer Jelajah dan Cari memakai facet dan jumlah dari respons snapshot hasil. SQLite dan Turso menghitung facet, total, dan urutan sebelum memotong halaman. Produsen v3 menyimpan judul, alias, dan penulis yang sudah dinormalisasi. SQL menangani kecocokan langsung. Kandidat fuzzy dibatasi berdasarkan cakupan hasil, panjang teks, dan potongan kueri, lalu dinilai dengan fungsi yang sama dengan mesin referensi. Jalur sumber menyediakan filter saat mode `off`, `shadow`, atau fallback Q5 diperlukan. Snapshot kandidat diperkaya di luar aplikasi. Aktivasi memerlukan cakupan terukur, pencarian yang memenuhi batas waktu dan kuota pada staging terisolasi, serta uji rollback. Aplikasi memakai token baca.

## 5. Search flow

Mode katalog aktif menerima permintaan `recommend:` atau `rekomendasi:` untuk rekomendasi genre. Klasifikasi berjalan lokal dengan contoh Indonesia dan Inggris dari repositori. Kueri yang ambigu atau memiliki filter eksplisit tetap memakai jalur pencarian biasa. Hasil rekomendasi bergantung pada taksonomi katalog yang diketahui. Kueri dan data bacaan tidak dikirim ke model eksternal.

Cari global bersifat multi-source dan independen dari toggle sumber di Jelajah/Populer.

```text
query
→ parse text + #tags
→ discover source capabilities
→ map canonical filters per source
→ parallel source search
→ normalize
→ canonical clustering/dedupe
→ lexical/fuzzy ranking
→ optional semantic ranking
→ UI
```

Jika explicit hard filter tidak bisa dipenuhi source, source tersebut tidak boleh di-query secara longgar seolah filter tidak ada. Facet canonical dipetakan ke ID asli, dengan operator include/exclude terpisah. Adapter native atau predicate lokal pada halaman upstream mempertahankan intent, dan `partial` menyatakan cakupan yang tidak lengkap. Pagination berbasis upstream dapat memiliki halaman kosong. Jelajah memakai source-scoped request untuk manifest lokal dan global request untuk registry server. Detail kontrak dan cakupan adapter ada di [CATALOG_FILTERS.md](CATALOG_FILTERS.md).

### Search catalog

Redis menyimpan metadata manga publik yang ditemukan dari trusted server-side source flow, hanya ketika `YOMIRRA_SEARCH_CATALOG_WRITE` diaktifkan secara eksplisit (default `false` untuk mencegah write storm).

Catalog tidak menyimpan user library, history, progress, account data, atau raw client payload.

Pencarian discovery bilingual (ID/EN) ditangani oleh parser intent deterministik (`src/shared/lib/search/discovery-intent.ts`, `intent.parser: "deterministic-bilingual"`) serta opsi semantic retrieval (`src/server/lib/search/semantic-model.ts`, `semantic-retrieval.ts`, `hybrid_rrf` `k=60` di atas metadata komik aman terverifikasi tanpa sinopsis tidak terverifikasi, pra-filter Q13/NSFW, abstention unboosted `raw`/z-score, dan fallback otomatis ke jalur deterministik saat dimatikan/timeout/low-confidence), yang mendukung profil lokal `Xenova/multilingual-e5-small` q8 (`384`-d) maupun profil Cloudflare Workers AI `@cf/baai/bge-m3` (`1024`-d, terkalibrasi pada benchmark 48 kueri). Akses publik `/api/ai/*` ditutup fail-closed (`403 AI_PUBLIC_DISABLED`) oleh `src/server/lib/ai/public-ai-gate.ts`. Normal search tetap berjalan tanpa embedding.

### Popular aggregation

Mode Populer gabungan tidak membandingkan raw view/popularity metric antar-provider. Feed per source dinormalisasi, judul hanya digabung saat identitas title/alias aman dan author tidak bertentangan, lalu setiap source memberi kontribusi reciprocal-rank `1 / (K + rank)`. Mode per-source selalu mempertahankan urutan native provider.

## 6. Recommendation

Recommendation utama deterministic:

```text
candidate source results
+ current manga
+ local Library signals
+ reading history
→ score
→ exclude seen/saved/current
→ ranked recommendations
```

Tidak ada dependency AI untuk recommendation core.

## 7. Smart Collections

Smart Collections adalah derived state dari Library + History.

Ia tidak menulis automatic membership ke persisted collection store. Koleksi buatan user dan Smart Collections adalah dua domain berbeda di UI Library.

## 8. State ownership

### Zustand

Dipakai untuk persistent/local application state, misalnya:

- Library;
- History;
- Reader preferences;
- Downloads;
- Settings;
- source preferences;
- collections;
- updates.

### TanStack Query

Dipakai untuk remote request state, caching di browser, dan request lifecycle.

Catalog query key harus memuat context yang mengubah hasil, seperti source, query, filter, sort, page, dan policy konten. Revisit memakai cache yang masih valid/previous data tanpa menyimpan response besar ke localStorage. Pagination disimpan di URL dan filter Jelajah yang perlu bertahan selama Back navigation disimpan secara session-scoped.

Jangan memindahkan query state ke Zustand hanya untuk mengurangi jumlah hook.

## 9. Cache dan Redis

Jalur pembacaan publik memakai Redis sebagai cache opsional. Jika Redis tidak dikonfigurasi, belum siap, atau quota circuit terbuka, aplikasi melewati cache dan mencoba mengambil dari source. Ini **tidak** mengubah fail-closed pada mutasi admin atau operasi yang membutuhkan durability.

Mitigasi 2026-11-05 menambah in-flight deduplication (maksimal 1.024 flight, deadline 30 detik) serta near-cache per serverless isolate dengan TTL maksimal 10 detik, batas 256 entri, 8 MiB total, dan 128 KiB per entri. Data tidak boleh bertahan melewati expiry asal. Domain resolver menggunakan positive/negative near-cache maksimal 10 detik, dengan invalidasi saat operasi lokal mengubah domain; isolate lain dapat melihat perubahan dengan jeda sampai 10 detik. Pembacaan override source digabung per server render dengan React `cache()`, bukan lintas request. Kesalahan search dan flush admin menghapus cache lokal yang relevan.

Konfigurasi Redis dapat berbeda antara local, preview, dan production. Deployment berstatus READY atau homepage HTTP 200 tidak membuktikan readiness Redis atau command-rate. Validasi pada environment yang dimaksud dengan Redis terkonfigurasi; jangan menganggap snapshot konfigurasi deployment lama sebagai status saat ini.

Cache ini menggunakan `ioredis` melalui `src/server/lib/cache/redis.ts` dan `REDIS_URL`. Helper REST `src/lib/redis.ts` terpisah dan belum menjadi jalur cache tersebut; menambahkan `@upstash/redis` saja tidak memigrasikan cache/readiness.

### Pengawasan command budget

`GET /api/health/live` hanya memeriksa respons proses. `GET /api/health` adalah readiness Redis dan mengembalikan 503 ketika Redis tidak tersedia atau belum dikonfigurasi. Readiness berbagi satu probe yang sedang berjalan dan memakai ulang hasilnya selama 10 detik per instance. Circuit yang terbuka langsung membatalkan hasil sukses yang tersimpan. Kedua endpoint memakai `Cache-Control: no-store` dan tidak memanggil upstream sumber.

Pantau `GET`, `INCR`, total commands, hits/misses, request per endpoint, dan status quota circuit pada interval yang wajar. [Catatan insiden 3 November 2026](ops/redis-read-spike-2026-11-03.md) menyimpan bukti historis serta batas diagnosis pada saat itu; laporan itu bukan status kuota atau layanan terkini.



Server dapat memakai Redis untuk:

- cached source responses;
- stale fallback pada failure tertentu;
- search catalog;
- operational state yang memang server-side.

Redis failure tidak boleh membuat normal source search gagal hanya karena semantic/catalog layer tidak tersedia.

### Readiness Redis pada rate limiting

`src/server/lib/cache/redis.ts` menyediakan `ensureRedisReady()` dan `isRedisReady()`. Client memakai lazy connection; request fail-closed menunggu readiness melalui in-flight promise bersama, bukan memanggil `INCR` sebelum Redis siap. Penantian dibatasi 2.500 ms pada jalur cold-start maupun reconnect, termasuk ketika ioredis masih melakukan retry.

`src/server/lib/security/rate-limit.ts` memakai jendela tetap per instance untuk rute publik. Counter dibatasi dan tidak memakai perintah Redis. Rute admin, keamanan, dan pembuatan embedding berbayar memakai admission Redis dan merespons 503 ketika limiter tidak tersedia. Setiap instance memiliki kuota publik sendiri.

Request cache miss ke sumber memakai single-flight per key dengan maksimum 8 operasi per sumber dan 32 per instance. Circuit breaker per sumber memberi jeda pada 403, 429, timeout, dan kegagalan upstream. Setelah jeda, satu permintaan menguji pemulihan. Respons 404 memakai cache lokal 30 detik. Health snapshot memakai satu MGET untuk discovery, cache proses 30 detik, dan keputusan pemulihan berdasarkan snapshot fungsi yang lebih baru. Rute probe mengambil lease bersama saat Redis tersedia. Image proxy membatasi 16 stream aktif per instance, membatalkan upstream saat koneksi ditutup, dan mengirim 503 dengan Retry-After ketika penuh.

Related search dapat mengembalikan daftar kosong ketika indeks tidak tersedia. Rating batch mengembalikan hasil yang sempat diperoleh dalam batas waktu. Kedua respons tetap mengikuti kontrak normal dan dapat berisi lebih sedikit hasil saat provider bermasalah.

## 10. Reader dan offline

Offline chapter menggunakan browser storage/Cache Storage dan Service Worker melalui Serwist.

Reader dapat memakai local/blob-backed URL untuk cached page. Object URL sementara harus dibersihkan dengan benar.

PWA/offline behavior harus diverifikasi di browser/device, bukan hanya unit test.

Antrian unduhan eksplisit berhenti membuat follow-up timer ketika tidak ada pekerjaan eligible; proses pause/cancel/clear juga melepas timer terkait. Untuk unduhan lama dengan URL proxy tanpa signature, engine dapat mengambil ulang daftar halaman dari API sumber dan menggunakan URL baru tanpa mengunduh ulang gambar yang sudah berstatus `cached`. Gagal mengambil halaman dari upstream tidak membenarkan bypass signing atau SSRF protection.

## 11. Image handling

Normal cover dirender melalui shared `MangaCover`.

Source/reader flow memakai signed image proxy (`v2` HMAC dengan URL + referer) beserta `safeFetch`/validasi redirect di `src/server/lib/security/outbound-policy.ts`; signature tidak valid maupun penolakan SSRF (`SECURITY_REJECTED`) mengembalikan HTTP `403` (`Cache-Control: private, no-store`), sedangkan produksi fail-closed dengan `SECURITY_CONFIG_ERROR` bila `IMAGE_PROXY_SECRET` tidak tersedia (tanpa weak default). `ReaderImage` dan preload `PagedReader` memakai `unoptimized` pada URL `/api/proxy/image` agar mode hemat kuota maupun default tidak membakar kuota Image Optimization host. Pelacakan halaman dan visibilitas chapter pada Reader memakai `useReaderSession` (`IntersectionObserver`) dan gerbang penyelesaian tunggal `canCompleteChapter`.

## 12. Firebase sync

Firebase memperluas state local-first untuk account/sync flow. Normal reading tidak seharusnya menunggu cloud round trip.

Authentication tidak menggantikan Firestore authorization rules (`firestore.rules` membatasi ukuran key dokumen user maksimal `40`). Penulisan progres baca dari `history-store.ts` di-debounce (`15s` / maks-tunggu `30s` + flush saat `pagehide`), sementara `use-sync.ts` melewati scan legacy kosong via penanda per-UID.

Full/realtime sync memakai canonical `users/{uid}/libraryV2` dan `users/{uid}/history`. Penghapusan dicatat dengan `_deleted` dan `deletedAt`; pada timestamp sama tombstone menang, tetapi re-add/progress eksplisit yang lebih baru bisa dipertahankan. Listener `removed` dan full sync harus menghormati penghapusan agar item lama tidak hidup kembali. Operasi full sync dikoordinasikan per UID; kegagalan manual sync tidak boleh ditutupi.

Custom collection dan membership didukung pada sinkronisasi akun; `readingStatusByManga` masih local-only. Jangan mengklaim semua state Library sudah cloud-synced.

## 13. Motion dan navigation boundary

Route-level continuity dimiliki AppShell dan semantic motion layer, bukan feature page individual.

- semantic timing/spring ada di `src/shared/lib/motion/`;
- `PageTransition` adalah route transition owner untuk non-reader pages;
- route `loading.tsx` adalah satu-satunya owner skeleton saat segment menunggu, sehingga AppShell tidak menumpuk pending skeleton kedua;
- `pendingHref` tetap aktif seketika untuk optimistic dock/rail state, sedangkan visible progress feedback ditunda agar navigasi cepat tidak berkedip;
- pathname completion membersihkan navigation intent; timeout hanya recovery fallback;
- normal Back/Forward memakai browser history restoration, bukan pathname-only sessionStorage scroll restore;
- reader progress tetap domain reader dan tidak digabungkan dengan page scroll restoration;
- package-specific morphing hanya boleh masuk melalui `src/components/motion/morph-icon.tsx` dan harus menghormati reduced motion.

## 14. Security boundary

Privileged behavior tetap server-side:

- admin authorization memakai common server guard; browser admin memakai short-lived signed HttpOnly session;
- reusable upstream credential di-resolve hanya saat adapter benar-benar melakukan request, sehingga missing optional configuration gagal tertutup tanpa merusak konstruksi registry source lain;
- `src/server/lib/security/rate-limit.ts` menjadi policy boundary tunggal untuk namespace, limit, fail-open/fail-closed, ekstraksi IP klien (`TRUSTED_PROXY_PROVIDER` `caddy`/`nginx` hanya memercayai forwarding header bila `x-yomirra-proxy-secret` cocok secara SHA-256 `timingSafeEqual` dengan `TRUSTED_PROXY_SECRET`, gagal tertutup ke bucket `"untrusted-proxy"` bila tidak valid), dan response headers pada route yang sensitif/mahal; deployment host native Node berada di `deploy/native-node/` (`yomirra.service`, `Caddyfile.*`, `deploy.sh`, zero-restart `--catalog-snapshot` `rollback.sh`);
- public search dan image proxy dipisahkan dari admin mutation/expensive operation agar availability policy tidak tercampur;
- browser security header memakai CSP report-only lebih dulu untuk mengobservasi kebutuhan Next.js/Firebase/PWA sebelum enforcement;
- generic public error tidak meneruskan raw exception/upstream detail; digest/correlation signal yang aman boleh dipertahankan;
- respons JSON/teks eksternal pada rute metadata/filter ber-URL tetap dibatasi ukuran streaming-nya lewat `readBoundedText`/`readBoundedResponseJson` di `src/server/lib/security/read-bounded-json.ts` (mis. `512 KiB` pada `/api/metadata/rating-batch` dan `2 MiB` pada `komikindo/filter-cache`, plus `redirect: "error"`);
- logger shared melakukan redaction credential-bearing fields sebelum data masuk ke server log.

## 15. Operational reporting

Telegram ops bersifat deterministic. Error/stage diubah menjadi report yang membantu diagnosis, tetapi tidak menjalankan AI diagnosis, auto-fix, atau auto-deploy.

## 16. Boundary yang sengaja dipertahankan

- Cari/Jelajah filter drawer: Vaul.
- Reader panel: Motion.
- Source adapter: server-only.
- User-created collections: persisted.
- Smart Collections: derived.
- Recommendation core: deterministic.
- Semantic search: optional.

## Batas penyimpanan riwayat

`history-retention.ts` menjadi kebijakan bersama untuk store, rehidrasi, sinkronisasi, guest merge, ekspor, dan restore. Kebijakan ini membatasi detail chapter ke 512, mempertahankan resume serta milestone per judul, dan tidak menjalankan penghapusan berdasarkan umur.

Penulisan history menangkap pemilik data sebelum operasi async, mengurutkan penulisan per chapter, dan menolak akun yang berubah. Kegagalan penulisan cloud mempertahankan progres lokal. Full sync menyatukan state sebelum memadatkan history; marker kompak mencegah detail lama masuk kembali. Pemadatan cloud selesai saat rekonsiliasi penuh, bukan sebagai transaksi global lintas perangkat. Lihat [kontrak data bacaan](READING_DATA.md).

Download engine memeriksa Cache Storage ketika resume dan sebelum menyatakan chapter selesai. Metadata `cached` saja tidak membuktikan gambar masih tersedia.

## Health dan cache offline

`/api/health/live` mengukur respons proses. `/api/health` mengukur kesiapan Redis dan melaporkan snapshot sumber yang sudah tersedia di instance. Readiness berbagi satu probe aktif per instance dengan TTL dan backoff, serta membuang hasil positif saat koneksi diketahui putus. Probe tidak meminta data baru dari upstream.

Worker hanya menyimpan HTML yang diberi penanda aman oleh server. Halaman Unduhan mempunyai shell bersama dengan data lokal yang dimuat setelah hidrasi. Respons RSC, API bergantung cookie, dan API dengan manifest eksternal tetap melalui jaringan. Cache gambar proxy otomatis dan buffer dapat diganti saat upgrade. Cache unduhan eksplisit memakai nama tetap, memeriksa tipe raster, dan menolak penggunaan path virtual sebagai dokumen. URL proxy versi 2 mengikat URL dan referer dalam HMAC. Antrean lama menukar URL yang kedaluwarsa lewat endpoint halaman resmi ketika online.

Untuk membaca offline, kunjungi Unduhan sekali saat online. Setelah shell tersimpan, halaman Unduhan membuka gambar chapter berklasifikasi aman dari sumber terdaftar langsung dari penyimpanan perangkat. MangaDex menyediakan rating judul yang dapat memenuhi syarat ini. Sumber tanpa rating per judul, seperti Shinigami, masih memerlukan Reader online. Reader online dapat memeriksa klasifikasi unduhan lama ketika chapter terverifikasi pada scope yang aktif. Dialog offline tidak melakukan sinkronisasi akun atau menulis riwayat baca.

Lihat [handoff stabilisasi](handoff/final-stabilization.md) untuk batas rilis, pemantauan dan recovery.
