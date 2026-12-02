# Dokumentasi Yomirra

Mulai dari [README proyek](../README.md) untuk gambaran produk. Pilih panduan berdasarkan pekerjaan berikutnya.

**Navigasi produk:** **Jelajah** (`/library`) adalah katalog lintas sumber; **Library** (`/bookmark`) menyimpan bacaan pribadi; **Cari** (`/search`) untuk penelusuran langsung. Ketiga istilah ini tidak saling menggantikan.

## Untuk pembaca

| Tujuan | Panduan |
| --- | --- |
| Mulai membaca, cari judul, atau simpan bacaan | [Panduan pembaca](USER_GUIDE.md) |
| Genre, AND/OR, hasil parsial, dan pagination | [Penyaringan katalog](USER_GUIDE.md#menyaring-katalog-dengan-genre) · [FAQ filter](TROUBLESHOOTING.md#filter-genre-atau-halaman-kosong) |
| Pindah sumber judul tersimpan atau pasang PWA | [Pemulihan sumber](USER_GUIDE.md#saat-sumber-berhenti-bekerja) · [PWA dan offline](USER_GUIDE.md#unduhan-pemasangan-pwa-dan-offline) |
| Sumber/gambar gagal, offline bermasalah, atau perlu melaporkan bug | [Bantuan dan FAQ](TROUBLESHOOTING.md) |
| Pindah perangkat, ekspor/pulihkan, atau memahami cloud sync | [Data bacaan dan cadangan](READING_DATA.md) |
| Laporkan kerentanan atau masalah hak konten | [Security](../SECURITY.md) · [Hak konten](CONTENT_RIGHTS_REPORTING.md) |

## Untuk contributor

Mulai dari [Developer Guide](README_DEV.md), [Contributing](../CONTRIBUTING.md), dan [Testing](TESTING.md).

- [Architecture](ARCHITECTURE.md) — runtime, client/server boundary, sumber, cache, dan state.
- [Adding a Source](ADDING_A_SOURCE.md) — adapter, manifest, normalisasi, dan pengujian sumber.
- [Catalog Filters](CATALOG_FILTERS.md) — kontrak canonical, operator, pagination, cakupan provider, dan bukti patch terbaru.
- [Identity](IDENTITY.md) — identitas judul, linked source, riwayat, dan migrasi.
- [Schema](SCHEMA.md) — types, store, persistence, dan kontrak API.
- [Stack](STACK.md) — dependency dan perannya.
- [Components](COMPONENTS.md) · [Design](DESIGN.md) — komponen, layout, motion, dan overlay.
- [Feature Parity](FEATURE_PARITY.md) — matriks kapabilitas fitur web/PWA, batasan teknis, dan status implementasi.
- [Reference & Licensing](REFERENCE_LICENSING_REVIEW.md) — kepatuhan lisensi independen dan batas penggunaan ulang karya.
- [Changelog](../CHANGELOG.md) — perubahan repository dan batas verifikasi yang dicatat saat perubahan.

## Untuk maintainer dan operasi

[Architecture: cache dan Redis](ARCHITECTURE.md#9-cache-dan-redis) menjelaskan liveness versus readiness. [Testing](TESTING.md) memuat pemeriksaan Redis, sumber, browser, dan perangkat. [Runbook validasi stabilisasi](ops/VALIDATION_RUNBOOK_2026-11.md) memuat prosedur production dan acceptance fisik/lintas perangkat. Ikuti instruksi environment terisolasi sebelum menjalankan pemeriksaan yang melakukan mutasi.

Folder `ops/`, `handoff/`, `internal/`, paket `Yomirra_UX_Remediation_Execution_Pack_v2_2026-11-09/`, tracker, dan catatan bertanggal menyimpan bukti atau konteks pekerjaan tertentu. Paket historis, usulan, dan handoff tidak menggantikan panduan aktif di atas; untuk patch katalog gunakan [CATALOG_FILTERS.md](CATALOG_FILTERS.md). Status insiden, draft PR, dan gate di dalamnya adalah catatan pada waktunya, bukan status layanan saat ini atau panduan pembaca. Bukti baru dicatat terpisah; riwayat tidak dihapus untuk membuat status terlihat hijau.

## Source of truth

Jika docs dan repository berbeda, urutan prioritasnya:

1. implementation + tests terbaru;
2. `package.json` dan runtime config;
3. `docs/DESIGN.md` untuk design contract;
4. public docs lain.

Jangan mempertahankan dokumentasi yang sudah tidak sesuai hanya karena pernah benar.

## Prinsip dokumentasi

- Dokumentasikan behavior yang benar-benar ada.
- Bedakan feature yang deterministic, optional, source-dependent, dan experimental.
- Jangan klaim browser/PWA behavior hanya dari unit test.
- Jangan tulis credential, private URL, cookie, token, atau secret header.
- Update docs dalam PR yang sama saat public contract berubah.
- Hindari pembandingan dengan merek atau produk lain dalam copy publik. Pertahankan nama teknologi, kanal login, atribusi, dan lisensi jika dibutuhkan untuk akurasi atau kepatuhan.
