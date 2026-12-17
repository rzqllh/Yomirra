# Teknologi dan tanggung jawab

[Dokumentasi](README.md) · [Persiapan lokal](README_DEV.md) · [Arsitektur](ARCHITECTURE.md)

Gunakan [package.json](../package.json) untuk batas versi dan skrip. [pnpm-lock.yaml](../pnpm-lock.yaml) menentukan resolusi yang dipasang. [CI](../.github/workflows/ci.yml) memakai Node.js 22. Proyek menetapkan pnpm 10.20.0.

| Bagian | Teknologi | Tanggung jawab |
| --- | --- | --- |
| Halaman dan API | Next.js 16, React 19, TypeScript | App Router, komponen server dan klien, penanganan permintaan |
| Gaya dan kontrol | Tailwind CSS 4, Radix UI, Phosphor, Motion | Token semantik, interaksi keyboard, ikon, dan gerak |
| Data di browser | TanStack Query, Zustand | Hasil permintaan jaringan, keadaan antarmuka, dan data lokal yang dipilih untuk disimpan |
| Validasi | Zod | Pemeriksaan struktur masukan, konfigurasi, manifes, dan cadangan |
| Akun | Firebase Authentication, Firestore | Identitas akun dan sinkronisasi data pengguna yang didukung |
| Data server | Redis dan klien ioredis | Cache, pembatasan permintaan, dan status layanan |
| Katalog tambahan | Snapshot katalog dan akses baca Turso bila dikonfigurasi | Penyaringan dan pencocokan berdasarkan cakupan snapshot |
| Aplikasi terpasang | Serwist, Service Worker, Cache Storage | Penanganan permintaan offline dan penyimpanan yang diizinkan |
| Unduhan browser | JSZip dan utilitas unduhan | Penyusunan berkas chapter di perangkat |
| Pengujian | Vitest, jsdom, Testing Library, Playwright | Tes logika dan komponen, lalu interaksi browser |

## Saat memperbarui dependensi

Periksa pengaruh versi baru pada build, jalur server dan browser, serta integrasi yang memakai paket tersebut. Tinjau `pnpm.overrides` sebelum menghapus batas versi keamanan. Jika Playwright berubah, cocokkan versi browser dengan lingkungan CI. Jalankan [pengujian terkait](TESTING.md), termasuk audit dependensi produksi.

Keberadaan paket dalam proyek tidak menunjukkan bahwa integrasi terkait aktif di setiap lingkungan. Periksa konfigurasi fitur dan jalur pemanggilnya.
