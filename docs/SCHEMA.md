# Skema data dan kompatibilitas

[Dokumentasi](README.md) · [Identitas](IDENTITY.md) · [Cadangan untuk pembaca](READING_DATA.md)

Gunakan tabel ini untuk menemukan pemilik skema sebelum mengubah data. Versi penyimpanan browser, versi entri Library, versi dokumen akun, dan versi berkas cadangan berkembang secara terpisah.

## Penyimpanan browser

| Kunci | Versi atau format | Rujukan |
| --- | --- | --- |
| `yomirra-library` | 1. Entri judul, sumber, dan progres | [Library](../src/shared/store/library-store.ts) |
| `yomirra-history` | 2. Riwayat dan posisi chapter | [Riwayat](../src/shared/store/history-store.ts) |
| `yomirra-library-identity` | 1. Keputusan pengelompokan milik pengguna | [Identitas](../src/shared/store/library-identity-store.ts) |
| `yomirra-collections` | 1. Koleksi, keanggotaan, dan status baca | [Koleksi](../src/shared/store/collection-store.ts) |
| `yomirra-source-preferences` | 2. Sumber yang dinonaktifkan atau disembunyikan | [Preferensi sumber](../src/shared/store/source-preferences-store.ts) |
| `yomirra-updates` | 2. Pembaruan chapter | [Pembaruan](../src/shared/store/update-store.ts) |
| `yomirra-settings` | 7. Pengaturan aplikasi, termasuk aksen, gerak, dan posisi Cari | [Pengaturan](../src/shared/store/settings-store.ts) |
| `theme` | String milik next-themes, dibaca sebelum tampilan pertama | [Konfigurasi tampilan](../src/shared/config/appearance.ts) |
| `manga-reader-settings` | Preferensi tampilan halaman baca | [Pembaca](../src/shared/store/reader-store.ts) |

Library dan riwayat menyaring entri dengan `isNsfw` bernilai benar melalui `partialize`. Pertahankan filter ini ketika menambah kolom atau memigrasikan data. Penyaringan pada dua daftar tersebut tidak menjamin seluruh data perangkat bebas informasi pribadi.

## Firestore

Semua jalur berikut relatif terhadap `users/{uid}/`. Periksa [aturan akses](../firestore.rules), [ikatan pemilik lokal](../src/shared/lib/local-data-owner.ts), dan [operasi sinkronisasi](../src/shared/lib/sync-utils.ts).

| Jalur | Peran |
| --- | --- |
| `libraryV2/{savedTitleId}` | Judul tersimpan dengan ID stabil. Periksa alias dan penanda penghapusan saat menggabungkan data. |
| `library/{legacyId}` | Kompatibilitas klien lama, termasuk propagasi penghapusan. |
| `history/{id}` | Posisi dan aktivitas chapter per pemilik. |
| `preferences/sources` | Sumber pilihan dan versi kebijakan. |
| `preferences/collections` | Koleksi, keanggotaan, dan status baca yang didukung. |
| `preferences/libraryIdentity` | Satu dokumen keputusan pribadi, dengan `schemaVersion: 1`, `revision`, `clusters`, dan `notSamePairs`. |

Saat mengubah [dokumen identitas](../src/shared/lib/library-identity-overlay.ts), pertahankan pemeriksaan revisi dan konfirmasi pemilik. Abaikan hasil operasi lama jika pengguna berubah. Penanda penghapusan mencegah perangkat lama memunculkan kembali entri yang sudah dihapus.

## Berkas cadangan

[Mesin cadangan](../src/shared/lib/backup-engine.ts) menulis `schemaVersion: 3`, `appVersion`, `exportedAt`, dan `data`. [Skema validasi](../src/shared/lib/backup-schema.ts) mengenali versi 1, 2, dan 3. Versi yang lebih baru ditolak. Ukuran maksimum yang diperiksa adalah `10 × 1024 × 1024` byte.

1. `performDryRun` membaca dan memvalidasi berkas serta menghitung dampaknya tanpa mengubah store.
2. `executeCoordinatedRestore` menghitung keadaan tujuan untuk mode `merge` atau `replace`. Konflik judul menggunakan waktu pembaruan. Jika nilainya sama, versi lokal dipertahankan saat penggabungan.
3. Pemulihan menerapkan pengaturan yang tercantum dalam skema. Dialog [ekspor dan pemulihan](../src/features/settings/components/backup-restore-modal.tsx) memetakan OLED ke `dark`. Berkas tidak memuat gambar unduhan.
4. Kegagalan saat penerapan memicu pemulihan keadaan dalam memori. Impor lokal dan sinkronisasi akun adalah operasi terpisah.

Sebelum mengubah format, uji contoh lama, data rusak, versi mendatang, duplikat, kolom opsional, penghapusan, dan kegagalan di tengah pemulihan. [Tes mesin cadangan](../src/shared/lib/__tests__/backup-engine.test.ts).

## API sumber

Gunakan [tipe sumber](../src/shared/sources/source-types.ts) untuk data katalog, detail, chapter, halaman, dan atribusi. Validasi masukan di batas HTTP. Pemetaan ID eksternal, ID karya, dan ID sumber harus tetap eksplisit. [Contoh kontrak filter](CATALOG_FILTERS.md#dari-kontrol-ke-permintaan).
