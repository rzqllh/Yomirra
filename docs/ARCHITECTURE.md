# Arsitektur aplikasi

[Dokumentasi](README.md) · [Teknologi](STACK.md) · [Skema](SCHEMA.md)

Yomirra adalah agregator komik dari sumber pihak ketiga. Aplikasi memisahkan **penemuan komik**, **akses ke chapter**, dan **data pribadi pembaca**. Pengelompokan hasil katalog tidak memberi akses ke halaman dan tidak boleh mengubah pilihan pribadi pengguna.

## Ikuti satu perjalanan baca

| Langkah | Jalur kode | Tanggung jawab |
| --- | --- | --- |
| Buka Beranda atau Populer | [Halaman web](../src/app/%28web%29/) → [pemuat katalog server](../src/server/lib/catalog/unified-discovery.ts) | Memilih sumber yang sesuai dan menyusun umpan awal. |
| Ganti sumber, kata kunci, atau filter | [Jelajah](../src/features/explore/hooks/use-library-catalog.ts) dan [Cari](../src/features/search/hooks/use-search-catalog.ts) | Menentukan cakupan, parameter, halaman, dan kapan memakai hasil katalog atau sumber langsung. |
| Buka kartu | [MangaCard](../src/components/komik/card/manga-card.tsx) → [rute katalog](../src/app/%28web%29/catalog/) atau [detail sumber](../src/app/%28web%29/manga/) | Meneruskan identitas yang tepat dan konteks untuk navigasi kembali. |
| Muat detail dan chapter | API → pengelola sumber pihak ketiga → adapter server | Memeriksa ketersediaan, menerapkan kebijakan akses, dan mengubah respons menjadi tipe bersama. |
| Baca halaman | [Komponen pembaca](../src/features/reader/components/) dan [kebijakan gambar](../src/server/lib/sign-proxy-url.ts) | Menampilkan halaman, menjaga atribusi dan batas akses, serta mencatat posisi. |
| Kembali atau pindah perangkat | [Store lokal](../src/shared/store/) dan [sinkronisasi](../src/shared/lib/sync-utils.ts) | Memulihkan progres berdasarkan pemilik, sumber, dan chapter. |

## Batas modul

- **[App Router](../src/app/)** memuat halaman, metadata, dan penangan permintaan HTTP. `(web)` mengelompokkan berkas tanpa menambah segmen URL.
- **[Komponen](../src/components/)** menampilkan keadaan dan menangani interaksi. Beri batas klien pada bagian yang membutuhkan kejadian browser, penyimpanan, atau efek. Hindari mengirim objek server dan rahasia sebagai properti komponen.
- **[Kode bersama](../src/shared/)** berisi tipe, pemetaan data, aturan domain, dan modul klien. Periksa impor sebelum menggunakannya di server. [Klien API](../src/shared/api-client.ts) menyediakan batas pemanggilan dari browser.
- **[Layanan server](../src/server/lib/)** mengelola koneksi keluar, akses sumber, cache, penandatanganan, dan konfigurasi privat. [Kebijakan koneksi keluar](../src/server/lib/security/outbound-policy.ts) berlaku juga untuk URL yang diterima dari sumber.
- **[Aturan Firestore](../firestore.rules)** membatasi akses pengguna. Pemeriksaan pemilik di klien tetap diperlukan agar operasi tertunda tidak mencapai akun baru.

## Pencarian, rekomendasi, dan koleksi otomatis

[Pengurai pencarian](../src/shared/lib/search-intelligence.ts) memisahkan kata kunci dari tag genre, format, dan status. Tanda minus di depan tag menyatakan pengecualian. Kata yang tidak dikenali sebagai tag tetap dapat dicari sebagai teks. Pertahankan pembatas eksplisit ketika menerapkan pemeringkatan tambahan.

Pada detail komik, [Komik Serupa](../src/features/catalog-detail/components/manga-recommendations.tsx) mengumpulkan kandidat dari katalog dan dapat melengkapinya melalui pencarian genre atau daftar sumber. [Pemeringkatan lokal](../src/shared/lib/recommendations.ts) memperhitungkan antara lain genre, format, rating, serta profil bacaan. Jaga pemisahan antara metadata karya yang dicari dan riwayat pribadi yang dipakai untuk mengurutkan hasil.

[Koleksi otomatis](../src/shared/lib/smart-collections.ts) dihitung dari data Library dan riwayat, termasuk riwayat dari sumber yang terhubung. Jangan menyimpan salinan daftar turunan sebagai koleksi buatan pengguna. [Tes koleksi](../src/shared/lib/__tests__/smart-collections.test.ts) mencakup pembacaan ulang, kelompok waktu, dan status terbit.

## Cache dan Redis

TanStack Query menyimpan hasil permintaan selama sesi. Zustand menyimpan keadaan yang dipilih per fitur. Cache Storage dipakai untuk respons yang diizinkan oleh [kebijakan PWA](../src/shared/lib/pwa-cache-policy.ts). [Service worker](../src/app/sw.ts) membedakan aset aplikasi, permintaan sensitif, dan halaman offline. Jangan menyamakan keberhasilan permintaan gambar dengan izin menyimpannya.

[Halaman Unduhan](../src/shared/lib/downloads-shell.ts) disiapkan tanpa kredensial agar aplikasi bisa dibuka saat kehilangan jaringan. Jika navigasi ke `/` gagal dan salinan aman tersedia, aplikasi mengarahkan pembaca ke `/downloads`. Respons HTML ini hanya untuk navigasi halaman. Permintaan API dan data komponen server tidak boleh menerimanya.

Di server, [klien Redis](../src/server/lib/cache/redis.ts) melacak koneksi dan menghentikan sementara perintah ketika terjadi kegagalan berulang. Periksa pemanggil untuk mengetahui apakah operasi dapat dilanjutkan dalam kondisi terbatas. Jangan menyimpan informasi akun dalam cache katalog publik. Bedakan bahasa, kebijakan konten, dan opsi yang memengaruhi respons saat menentukan kunci cache.

| Endpoint | Respons | Kesimpulan yang sah |
| --- | --- | --- |
| [`/api/health/live`](../src/app/api/health/live/route.ts) | `200`, `status: ok` | Proses HTTP merespons tanpa memeriksa Redis. |
| [`/api/health`](../src/app/api/health/route.ts) | `200`, `redis: ok` atau `slow` | Pemeriksaan Redis berhasil. |
| `/api/health` | `503`, `redis: down` atau `unconfigured` | Layanan melaporkan kondisi terbatas. Periksa koneksi atau konfigurasi. |

Pemeriksaan kesiapan hanya menyertakan pengamatan sumber yang masih baru. Daftar kosong dapat berarti belum ada pengamatan. Endpoint ini tidak menghubungi semua sumber untuk setiap permintaan.

[Pemantauan berkala](../scripts/check-release-health.mjs) memeriksa isi respons, waktu tanggap, konfigurasi PWA, dan anggaran perintah Redis. Ringkasan pembaca membedakan pemeriksaan yang terlambat lebih dari 6 jam, pemeriksaan yang hilang atau berusia lebih dari 12 jam, dan gambar yang belum berhasil dibaca dalam 12 jam terakhir. Hasil pemantauan berupa jumlah agregat.

## Saat suatu jalur gagal

Pertahankan perbedaan antara hasil kosong, cakupan parsial, akses ditolak, dan layanan tidak tersedia. Contohnya, katalog yang mencakup sebagian sumber dapat dilengkapi dengan hasil langsung yang diizinkan. Sebaliknya, penolakan akses chapter tidak boleh memicu jalur alternatif yang melewati pemeriksaan.

[Filter dan cakupan](CATALOG_FILTERS.md) · [Sumber baru](ADDING_A_SOURCE.md) · [Identitas judul](IDENTITY.md) · [Keamanan](../SECURITY.md)
