# Menambahkan sumber komik

[Dokumentasi](README.md) · [Arsitektur](ARCHITECTURE.md) · [Aturan kontribusi](../CONTRIBUTING.md)

Yomirra adalah agregator komik dari sumber pihak ketiga. Gunakan data sintetis dalam contoh publik. Jangan publikasikan daftar sumber, nama, ID, domain, atau alamat layanan.

Mulai dengan memeriksa hak akses, izin integrasi, batas permintaan, kebutuhan atribusi, dan izin unduh. Jika izin atau cara akses belum jelas, hentikan integrasi pada tahap peninjauan. Jangan melewati autentikasi, pembatasan wilayah, pembayaran, atau keputusan penarikan konten.

## Pilih bentuk integrasi

| Kebutuhan | Jalur yang sesuai |
| --- | --- |
| Respons memerlukan normalisasi khusus dan kode yang ditinjau | Adapter TypeScript di server |
| Sumber pihak ketiga menyediakan JSON dalam bentuk yang didukung | Manifes tervalidasi dan adapter dinamis |

Manifes mendeskripsikan data. Jangan menambahkan evaluasi skrip, kode transformasi jarak jauh, atau jalur keluar yang melewati [kebijakan jaringan](../src/server/lib/security/outbound-policy.ts). Validasi skema URL saja belum membuktikan tujuan aman.

## Adapter bawaan

1. Tentukan ID unik yang stabil. Periksa benturan pada registri dan daftar adapter. Hindari ID cadangan atau ID yang pernah mewakili sumber lain.
2. Implementasikan [`MangaSource`](../src/shared/sources/source-types.ts). Gunakan utilitas HTTP dan normalisasi yang sudah tersedia. Buat contoh respons sintetis untuk pengujian lokal.
3. Cocokkan metadata, kemampuan, bahasa, klasifikasi, dan status pemasangan dengan implementasi. Pastikan server memilih adapter yang sesuai untuk ID tersebut.
4. Teruskan `SourceReadOptions` per permintaan. Ambil izin terbatas dari keputusan server. Jangan menaruh preferensi pengguna pada adapter bersama atau mengambil izin dari parameter klien.
5. Uji kegagalan secara terisolasi sebelum membuka akses. Satu sumber yang belum dikonfigurasi tidak boleh menggagalkan pembuatan registri lain.

| Metode | Kontrak penting |
| --- | --- |
| `getPopular`, `getLatest`, `search` | Kembalikan `mangas`, `hasNextPage`, dan `partial` jika cakupan tidak penuh. Pertahankan ID asli dan tautan yang stabil. |
| `getFilters` | Petakan pilihan katalog ke ID sumber. Pertahankan kombinasi yang berbeda dan uji [aturan genre](CATALOG_FILTERS.md). |
| `getDetail` | Isi deskripsi, genre, dan status yang dinormalisasi. Jangan mengarang rating, tanggal, atau bahasa. |
| `getChapters` | Urutkan terbaru dahulu. Pertahankan ID, hubungan judul, dan `isLocked`. Gunakan `number: null` bila nomor tidak diketahui. |
| `getPages` | Kembalikan `chapterId`, halaman berurutan dan atribusi yang berlaku. Jaga batas akses dan kebijakan offline. |
| `getHealthSample`, `getRelated` | Opsional. Laporkan hanya tingkat pemeriksaan yang benar-benar berhasil. |

## Manifes dinamis

Skema mewajibkan `id`, `name`, `baseUrl`, dan `version`. Periksa juga `lang`, `nsfw`, `capabilities`, dan pemetaan `endpoints`. Gunakan hanya tujuan tepercaya yang diizinkan. Jangan menyertakan cookie, token, atau parameter privat dalam manifes. Uji manifes invalid, benturan ID, pengalihan, waktu tunggu, dan respons berukuran berlebihan.

## Bukti untuk peninjauan

- Tunjukkan halaman pertama, halaman berikutnya, hasil kosong, data hilang, dua bahasa, dan pilihan genre bertentangan.
- Uji ID judul yang sama di dua sumber, chapter tanpa nomor, chapter terkunci, serta perubahan urutan. Pastikan [progres](IDENTITY.md) tetap terkait dengan sumber yang benar.
- Simulasikan kegagalan jaringan, batas permintaan, pencabutan akses, dan pemeriksaan konten yang tidak tersedia. Gagal memeriksa izin harus menghentikan jalur yang membutuhkan izin itu.
- Bedakan hasil katalog, daftar chapter, referensi halaman, dan gambar yang benar-benar dapat dimuat. Hapus informasi pribadi dari contoh respons.

Jalankan `pnpm exec vitest run source-registry-public-contract dynamic-source-registry` beserta tes adapter yang diubah. Catat pengujian langsung secara terpisah dan lakukan hanya dengan otorisasi. [Panduan pengujian](TESTING.md) · [Lisensi dan atribusi](REFERENCE_LICENSING_REVIEW.md)

## Sumber API-first baru (tanpa hardcode di core)

1. Deklarasikan perilaku khusus di [manifest](../src/shared/sources/source-manifest.ts) melalui `quirks` (`ephemeral-page-urls`, `no-egress-relay`, `removal-registry`) dan `endpointRateLimitRpm` bila endpoint halaman lebih ketat daripada katalog.
2. Untuk respons JSON standar, gunakan ulang scaffold adapter API JSON yang sudah tersedia sebelum membuat adapter baru.
3. Cocokkan flag capability (`disableEgressRelay`, `removalRegistry`, `ephemeralPageUrls`, `directParentVerification`) antara adapter dan registri sumber bersama. Jangan menambah pengecekan ID sumber tertentu di lapisan akses konten atau probe gambar.
4. Lempar `SourceError.classify(...)` untuk respons HTTP non-ok agar kegagalan tercatat dengan kode dan stage yang akurat.
