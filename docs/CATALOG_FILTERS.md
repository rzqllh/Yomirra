# Kontrak filter katalog

[Dokumentasi](README.md) · [Panduan pembaca](USER_GUIDE.md#menyaring-katalog-dengan-genre) · [Adding a Source](ADDING_A_SOURCE.md)

Status: implementasi patch [#183](https://github.com/rzqllh/Yomirra/pull/183), digabung ke main pada 2026-12-02 di commit [4135a32](https://github.com/rzqllh/Yomirra/commit/4135a32691d16161fbfb7dcfd5c2e670d86a994b). Ini kontrak katalog saat ini, bukan desain Unified Catalog masa depan.

## Behavior dan ownership

- Cari (`/search`) dan Jelajah (`/library`) berbagi `UnifiedFilterDrawer` / `FilterDrawerShell`, bukan satu store. Library pribadi tetap `/bookmark`.
- Genre netral → include → exclude → netral. Include AND berarti seluruh pilihan harus ada; OR berarti minimal satu. Exclude OR menolak judul dengan salah satu pilihan; Exclude AND menolak judul dengan semua pilihan sekaligus. Default: include AND, exclude OR.
- Chip aktif menunjukkan label pilihan. Tag query yang dikenali adalah intent dari query; ubah teks untuk menghapus tag milik query. Perubahan filter/query mereset halaman; navigasi halaman tidak mereset intent. Pergantian sumber di Jelajah memiliki reset filter sumber yang eksplisit.
- `mergeFilters` menggabungkan metadata yang diketahui, menyimpan `supportedBy` dan `sourceValues`. Label yang diketahui diprioritaskan dibanding ID opaque. Catch-all tidak menjadi genre; compound tag sah dipertahankan. Opsi yang tersedia mengikuti sumber dan kebijakan visibilitas konten, bukan kamus genre universal.
- Hard filter yang tidak dapat dipenuhi tidak boleh diam-diam dihilangkan. Jika hanya sebagian alternatif OR dapat dipenuhi, hasil dapat parsial. Metadata hilang bukan bukti genre tidak ada. `matchesGenreFilter` tidak menerima taxonomy unknown sebagai match.
- Filter/pagination/cache key menyertakan intent terkait. Native filtering lebih disukai. Sebagian adapter melakukan predicate lokal per halaman upstream; `hasNextPage` mengikuti pagination upstream, bukan jumlah hasil setelah filter. Halaman kosong yang masih mempunyai next page dapat dinavigasi. Ini belum implementasi indeks katalog lengkap atau pagination global yang padat.
- Browser-only manifest pada Jelajah menggunakan endpoint source-scoped yang telah divalidasi. Global endpoint hanya menerima registry server. Tidak ada perubahan akses konten, hak akses, atau kebijakan outbound.

## Payload

| Key | Arti |
| --- | --- |
| `genre[]` | ID asli provider; awalan `-` berarti exclude |
| `genreIncludeMode` | AND (default), OR |
| `genreExcludeMode` | OR (default), AND |
| `format[]` | Pilihan format provider |
| `status` | Status rilis provider |
| `sort` | Pengurutan provider |

Mode non-default hanya perlu dikirim bila lebih dari satu pilihan terkait. `MangaPageResult.partial?` dan group global `partial?` menandai cakupan tidak lengkap. Jangan menyamakan hasil kosong dengan katalog habis ketika metadata tidak diketahui.

## Cakupan provider

Status di bawah berasal dari registry/adapters dan [diagnostic bounded](https://github.com/rzqllh/Yomirra/actions/runs/46784413044) untuk head teruji `09d9d68`. Ini sampel tanggal 2026-12-02, bukan status kesehatan real-time.

| Sumber | Filter capability | Implementasi / bukti live |
| --- | --- | --- |
| MangaDex | Ya | Operator native; satu sampel hasil terverifikasi |
| Shinigami | Ya | Predicate per halaman; satu sampel hasil terverifikasi |
| Komiku II | Ya | Predicate per halaman; satu sampel hasil terverifikasi |
| Asura Scans | Ya | Predicate per halaman; satu sampel hasil terverifikasi |
| Komikindo | Ya, terbatas | Operator yang tidak didukung ditolak; upstream blocked pada diagnostic |
| Doujindesu | Ya | Metadata taxonomy-only; genre tidak tersedia pada sampel |
| Komiku | Tidak | Transport unfiltered teramati; kontrak filter belum diimplementasikan |
| KomikNesia | Tidak | Taxonomy-only; tidak ada genre teramati |
| WestManga | Tidak | Upstream HTTP 403 |
| Dynamic manifest | Tergantung manifest | Evaluasi hanya pada metadata listing yang diketahui; belum ada sertifikasi universal |

Keempat sampel terverifikasi membuktikan satu kecocokan detail masing-masing, bukan semua row, operator, dan halaman. Tiga built-in belum memiliki filter capability. Pengaturan visibilitas konten tetap berlaku; tidak ada akses baca ke sumber terbatas pada diagnostic.

## Kontrak Taksonomi Tertutup & Q4/Q13 (Katalog Terpadu)

Pemetaan dari kosakata sumber ke taksonomi kanonik katalog terpadu dikunci di `src/server/lib/catalog/taxonomy-contract.ts` dengan prinsip Q4 dan Q13:

| Sumber | Endpoint Kosakata / Detail | Kebijakan `taxonomy_known` | Tag Tidak Terpetakan & Adult Warning |
| --- | --- | --- | --- |
| MangaDex | Detail `/manga/{id}` (`attributes.tags`) | Lengkap hanya jika berasal dari payload detail dengan minimal 1 term kanonik | Tag asing disimpan sebagai `category: "raw"` dengan provenance sumber; tidak pernah dipromosikan otomatis |
| Shinigami | Detail `/v1/manga/detail/{id}` + `/v1/taxonomy/list` | Lengkap hanya jika berasal dari detail endpoint dengan minimal 1 term kanonik | Tag dewasa/Peringatan (seperti `Adult`, `Smut`, `Hentai`) mencegah status rating tetap `safe` (diturunkan minimal ke `suggestive`) |
| Asura Scans | Detail `/series/{slug}` + `/genres` | Lengkap hanya jika berasal dari detail endpoint dengan minimal 1 term kanonik | Genre yang tidak ada di peta tertutup tetap di `category: "raw"` per sumber |
| Komiku II | Detail `/comics/{slug}` + `/comics/filters` | Lengkap hanya jika berasal dari detail endpoint dengan minimal 1 term kanonik | Tag di luar peta tertutup tetap di `category: "raw"`; kartu listing saja selalu `taxonomy_known = 0` |

Aturan semantik yang wajib dipertahankan:
1. Metadata listing tanpa detail tidak pernah menetapkan `taxonomy_known = true` atau memverifikasi kelengkapan tag.
2. Tag yang belum dipetakan atau tidak diketahui tidak memenuhi kecocokan positif maupun pengecualian (`excludeGenres` tetap menghormati Q13).
3. Tidak ada pemindahan sinopsis mentah dari sumber ke `synopsis_verified`.

## Verification

[CI #46784412683](https://github.com/rzqllh/Yomirra/actions/runs/46784412683) untuk `09d9d68`: build, typecheck, lint, design tokens, unit/integration, browser smoke dan production dependency audit lulus. Fixture browser bukan bukti fungsi setiap provider. Merge incremental dilakukan atas otorisasi owner; independent review dan acceptance live semua sumber belum lengkap. Verifikasi deployment dan perangkat fisik dicatat terpisah; tidak diklaim PASS di sini.

Implementation owners: `src/shared/utils/genre-filter.ts`, `src/shared/utils/filter-helpers.ts`, `src/shared/lib/search-intelligence.ts`, `src/shared/hooks/use-search-catalog.ts`, `src/shared/hooks/use-library-catalog.ts`, `src/components/shared/unified-filter-drawer.tsx`, `src/server/lib/sources/adapters/`.
