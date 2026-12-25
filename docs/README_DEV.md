# Menjalankan Yomirra secara lokal

[Dokumentasi](README.md) · [Arsitektur](ARCHITECTURE.md) · [Pengujian](TESTING.md)

Tujuan pertama adalah membuka halaman lokal dan memahami layanan mana yang diperlukan untuk perubahanmu. Gunakan checkout pengembangan dan data uji terpisah dari produksi.

## Persiapan

Gunakan Node.js 22 seperti [CI](../.github/workflows/ci.yml) dan pnpm 10.20.0 seperti [package.json](../package.json). Dari akar repositori, jalankan

```sh
node --version
pnpm --version
pnpm install --frozen-lockfile
```

Jika pemasangan gagal karena versi, cocokkan kedua versi di atas sebelum mengubah berkas kunci. Gunakan [pnpm-lock.yaml](../pnpm-lock.yaml) yang sudah ada.

## Konfigurasi minimum

Lihat [.env.example](../.env.example) untuk nama variabel. Jika belum punya `.env.local`, buat berkas tersebut di akar proyek. Pertahankan konfigurasi lokal yang sudah ada dan hindari menyalin nilai contoh sebagai kredensial.

1. Tetapkan `NEXT_PUBLIC_APP_URL=http://localhost:3000`. Sesuaikan dengan alamat yang benar-benar dipakai browser.
2. Buat nilai acak lokal untuk `IMAGE_PROXY_SECRET` dengan perintah berikut. Salin hasilnya **hanya** ke variabel server itu di `.env.local`. Validasi mengharuskan setidaknya 32 karakter jika diisi.
3. Biarkan layanan opsional yang belum dipakai tanpa kredensial. Jalankan ulang server setelah mengubah konfigurasi.

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Nilai `NEXT_PUBLIC_*` dapat terlihat di browser. Simpan seluruh kunci privat di sisi server. Periksa [validasi lingkungan](../src/server/config/env.ts) dan [penandatanganan gambar](../src/server/lib/sign-proxy-url.ts) bila halaman chapter gagal. Pada produksi, permintaan yang membutuhkan tanda tangan harus memiliki rahasia yang valid.

## Mulai dan periksa

```sh
pnpm dev
```

Buka [Pengaturan lokal](http://localhost:3000/settings). Pilih tema, muat ulang, dan periksa apakah pilihan bertahan. Buka [Jelajah lokal](http://localhost:3000/library) untuk memeriksa katalog. Permintaan ke sumber pihak ketiga bergantung pada jaringan dan izin akses.

| Pemeriksaan | Arti hasil |
| --- | --- |
| [GET /api/health/live](http://localhost:3000/api/health/live) | Respons `200` dan `status: ok` berarti proses melayani permintaan. |
| [GET /api/health](http://localhost:3000/api/health) | Respons `503` dengan `redis: unconfigured` dapat terjadi saat Redis belum diatur. Periksa [kesiapan layanan](ARCHITECTURE.md#cache-dan-redis). |
| Gambar berhasil di pengembangan saja | Cek asal aplikasi, konfigurasi penandatanganan, dan dukungan sumber di lingkungan yang diuji. |

## Kapan perlu layanan lain?

| Fitur | Konfigurasi pengembangan |
| --- | --- |
| Cache server dan pengujian kesiapan | Isi `REDIS_URL` dengan alamat Redis lokal khusus pengembangan. Untuk tes browser gunakan instans kosong terpisah. |
| Masuk dan sinkronisasi | Gunakan konfigurasi `NEXT_PUBLIC_FIREBASE_*` milik proyek uji dengan autentikasi dan [aturan Firestore](../firestore.rules) yang sesuai. |
| Katalog gabungan | Mulai dengan `YOMIRRA_UNIFIED_CATALOG_MODE=off`. Mode lain memerlukan data dan akses baca yang sesuai. Lihat [cakupan katalog](CATALOG_FILTERS.md#cakupan-katalog). |
| Peringkat eksternal, pencarian semantik, pelaporan, dan administrasi | Konfigurasikan hanya integrasi yang sedang diuji. Utamakan respons simulasi. Jangan memakai kunci layanan produksi. |

## Pratinjau build produksi

Hentikan server pengembangan yang memakai direktori build yang sama. Pastikan port yang dipilih kosong. Untuk menguji port 3010, sesuaikan `NEXT_PUBLIC_APP_URL` sebelum build.

```sh
pnpm build
pnpm exec next start -p 3010
```

Buka [localhost:3010](http://localhost:3010). Untuk pengujian instalasi dan offline, gunakan build produksi. Integrasi service worker dinonaktifkan selama `pnpm dev`. Saat selesai, hentikan proses lokal dengan `Ctrl+C`. Untuk Playwright, gunakan port 3000 sesuai [konfigurasi tes](../playwright.config.ts).
