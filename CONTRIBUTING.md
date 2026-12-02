# Contributing to Yomirra

Kontribusi sebaiknya kecil, jelas, dan bisa diverifikasi tanpa membawa cleanup yang tidak berhubungan.

## Sebelum mulai

1. Cek issue dan pull request yang sudah ada.
2. Branch dari `main` terbaru.
3. Baca dokumen yang sesuai:
   - [Architecture](docs/ARCHITECTURE.md)
   - [Components](docs/COMPONENTS.md)
   - [Design](docs/DESIGN.md)
   - [Testing](docs/TESTING.md)
   - [Adding a Source](docs/ADDING_A_SOURCE.md)
4. Untuk perubahan contract publik atau arsitektur besar, jelaskan scope sebelum implementasi.

Contoh nama branch:

```text
feat/source-example
fix/search-pagination
docs/release-notes
refactor/filter-controller
```

## Setup lokal

Ikuti [Developer Guide](docs/README_DEV.md) untuk Node.js 22/pnpm 10.20.0, salinan `.env`, dan konfigurasi sesuai fitur. Setelah environment lokal siap:

```bash
pnpm install --frozen-lockfile
pnpm dev
```

Untuk bug penggunaan, ikuti [panduan laporan](docs/TROUBLESHOOTING.md#melaporkan-bug). Kerentanan mengikuti [Security Policy](SECURITY.md); masalah hak konten memakai [kanal hak konten](docs/CONTENT_RIGHTS_REPORTING.md).

## Prinsip perubahan

- Satu PR menyelesaikan satu masalah yang koheren.
- Jangan format ulang file yang tidak perlu.
- Reuse primitive, helper, dan contract yang sudah ada sebelum membuat abstraksi baru.
- Source-specific behavior tetap di adapter/server boundary.
- Client tidak boleh import implementasi dari `src/server/`.
- Import UI production dari owner canonical di `components/chrome`, `components/overlays`, `components/home`, atau `components/komik`; jangan menambah compatibility proxy atau barrel tanpa consumer nyata.
- Nama grouping internal `komik` tidak mengubah public route `/manga/*` atau mewajibkan mass rename type/component `Manga*`.
- Zustand dipakai untuk state lokal/persisted yang sudah established; TanStack Query untuk remote request state.
- Jangan menambah dependency hanya untuk mengganti util kecil yang sudah bisa ditangani platform atau dependency existing.
- Perubahan schema persisted/backup harus menjaga backward compatibility secara sengaja.
- Jangan mencampur refactor struktural dengan redesign besar kecuali memang satu scope.

## UI

Gunakan primitive canonical sebelum membuat komponen baru, misalnya:

- `PageHeader`
- `SearchInput`
- `FilterChip`
- `FilterDrawerShell`
- `MangaCover`
- `ReadingProgress`
- `MangaGrid`
- `ReaderPanelShell`

Gunakan token desain Yomirra; jangan menambah raw color/glow/gradient baru tanpa alasan. Detail desain ada di [DESIGN.md](docs/DESIGN.md).

## Source adapter

Adapter harus:

- mengembalikan type Yomirra yang sudah dinormalisasi;
- punya stable manga/chapter IDs;
- memetakan filter canonical ke parameter source sesuai [kontrak filter katalog](docs/CATALOG_FILTERS.md), mempertahankan hard-filter intent dan melaporkan metadata yang belum diketahui;
- gagal secara terisolasi tanpa memutus source lain;
- tidak menyimpan credential/cookie private;
- punya focused tests untuk parsing, pagination, filter, dan failure penting.

## Verification

Untuk perubahan broad atau release-sensitive:

```bash
pnpm typecheck
pnpm lint
pnpm check:design-tokens
pnpm test -- --run
pnpm build
pnpm audit --prod
git diff --check
```

UI yang menyentuh responsive layout, overlay, navigation, PWA, atau reader tetap membutuhkan browser/device smoke test bila behavior tersebut tidak bisa dibuktikan oleh jsdom.

Jangan menyebut perubahan “aman” atau “tanpa behavior change” hanya karena typecheck/lint lulus.

## Commit dan PR

Gunakan commit message yang menjelaskan perubahan:

```text
feat(search): add canonical tag filters
fix(reader): keep active chapter visible
docs(schema): update SavedTitle identity
test(source): cover filter mapping
```

PR sebaiknya menjelaskan:

- masalah yang diselesaikan;
- scope yang sengaja disentuh dan tidak disentuh;
- verification yang benar-benar dijalankan;
- screenshot untuk perubahan visual penting;
- known limitation/follow-up bila ada.

Jangan commit `.env`, token, cookie, credential source, worktree, atau scratch artifact.

## Dokumentasi

Update public docs bila perubahan menyentuh setup, environment variable, route/behavior, architecture boundary, component contract, source contract, schema, security assumption, atau testing requirement.

Tambahkan perubahan penting ke `CHANGELOG.md`.

## Lisensi dan konten pihak ketiga

Kontribusi mengikuti Apache License 2.0. Jangan mengirim source code, credential, atau konten berhak cipta yang tidak boleh didistribusikan.

## Perubahan data pengguna

Perubahan history, library, atau backup harus menyertakan regresi untuk data lama dan pemulihan. Ikuti [kontrak data bacaan](docs/READING_DATA.md), perbarui public docs serta tracker dalam PR yang sama, dan pisahkan bukti CI dari pengujian layanan atau perangkat nyata.

## Asal kode dan materi pihak ketiga

Implementasikan ide referensi secara independen. Jika PR memakai ulang kode, patch, terjemahan, gambar, atau aset, cantumkan asal, versi/commit, lisensi, perubahan, serta notice yang perlu dipertahankan. Jangan menyalin materi hanya karena repository atau situsnya publik. Nama referensi bukan izin penggunaan ulang; baca [tinjauan referensi dan lisensi](docs/REFERENCE_LICENSING_REVIEW.md). Lisensi aplikasi tidak mencakup hak konten sumber pihak ketiga.
