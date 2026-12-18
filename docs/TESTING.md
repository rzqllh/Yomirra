# Menguji perubahan

[Dokumentasi](README.md) · [Persiapan lokal](README_DEV.md) · [Kontribusi](../CONTRIBUTING.md)

Jalankan perintah dari akar proyek. Catat revisi, jenis data uji, lingkungan, hasil gagal, kasus yang dilewati, dan percobaan ulang. Gunakan data sintetis dan layanan lokal terisolasi.

## Pilih tes sesuai risiko

| Yang berubah | Perintah terfokus |
| --- | --- |
| Panduan publik dan atribusi | `pnpm exec vitest run governance-licensing-audit public-docs-provider-neutral` |
| Jeda pemeriksaan dan unduhan offline | `pnpm exec vitest run update-checker.test updates-list.test downloads-shell.test sw.test` |
| Pemantauan dan keputusan build | `node --test scripts/__tests__/release-health.test.mjs scripts/__tests__/vercel-ignore-build.test.mjs` |
| Kartu, daftar, dan peringkat | `pnpm exec vitest run manga-card.test manga-grid.test popular-page-view.test` |
| Filter dan cakupan sumber | `pnpm exec vitest run filter-modal.test library-filter-drawer hybrid-coverage-routing` |
| Tag, rekomendasi, dan koleksi otomatis | `pnpm exec vitest run search-intelligence.test recommendations.test smart-collections.test` |
| Identitas, pemulihan, dan data lama | `pnpm exec vitest run library-identity-overlay library-identity-progress backup-engine.test` |
| Tampilan dan aksesibilitas | `pnpm exec vitest run appearance.test contrast-contract segmented-control.test` |

Untuk Markdown, periksa tautan dan jangkar dari README, cocokkan setiap label dengan layar dan setiap perintah dengan paket. Periksa juga berkas baru yang belum dilacak. Gunakan data sintetis dalam contoh dan samarkan identitas sumber pihak ketiga sebelum membagikan hasil tes.

[CI](../.github/workflows/ci.yml) mengabaikan perubahan yang hanya menyentuh berkas `.md` atau pohon dokumentasi. [Pemeriksaan build Vercel](../scripts/vercel-ignore-build.mjs) hanya melewati build jika seluruh perbedaan sejak deployment terakhir yang berhasil terbatas pada `docs/` dan berkas `.md` di akar proyek. Jika revisi pembanding tidak tersedia, build tetap berjalan.

## Pemeriksaan aplikasi

```sh
pnpm typecheck
pnpm lint
pnpm run check:design-tokens
pnpm exec vitest run --maxWorkers=2
pnpm audit --prod
pnpm build
git diff --check
```

Periksa kode keluar tiap perintah. Bandingkan metrik token dengan kondisi sebelum perubahan sekaligus batas di [skrip pemeriksa](../scripts/check-design-tokens.mjs). Pisahkan peringatan dari kegagalan. Audit dependensi memerlukan akses ke registri.

## Playwright pada build produksi

[Konfigurasi Playwright](../playwright.config.ts) menjalankan WebKit dan Chromium dengan profil ponsel. Gunakan browser yang sesuai versi Playwright di berkas kunci. Jika belum tersedia, pasang biner pengujian dengan `pnpm exec playwright install chromium webkit` di lingkungan pengembangan.

**Siapkan Redis kosong khusus tes.** Beberapa skenario membuat, membaca, dan membersihkan data uji. Jangan arahkan suite ke instans bersama. Periksa bahwa port 3000 kosong karena Playwright bisa memakai ulang server yang sudah berjalan. Gunakan terminal baru tanpa kredensial produksi.

Contoh PowerShell berikut mengasumsikan Redis sementara milikmu sudah berjalan di loopback port 16387. Sesuaikan port dengan instans uji yang sudah diperiksa. Variabel proses diperlukan karena proses tes dan server membaca konfigurasi secara terpisah.

```powershell
$env:NEXT_PUBLIC_APP_URL = "http://localhost:3000"
$env:BASE_URL = "http://localhost:3000"
$env:IMAGE_PROXY_SECRET = node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
$env:REDIS_URL = "redis://127.0.0.1:16387"
$env:E2E_ISOLATED_REDIS = "1"
$env:E2E_PRODUCTION_BUILD = "1"
pnpm build
if ($LASTEXITCODE -ne 0) { throw "Build gagal" }
pnpm exec playwright test
```

Periksa ringkasan di terminal dan laporan JSON lokal di `artifacts/ios27-safari/test-results.json`. Pisahkan `expected`, `unexpected`, `skipped`, dan `flaky`. Periksa alasan setiap tes yang dilewati, misalnya kebutuhan layanan eksternal atau browser cloud. Tutup terminal dan hentikan hanya layanan uji milikmu setelah selesai.

## Pemeriksaan yang memerlukan browser atau perangkat

1. Di desktop 1280 × 800, buka **Populer**. Coba kedua mode tampilan dan dua tab. Periksa judul panjang, kartu tanpa tanggal, serta tombol simpan. Di Pengaturan, gulir lebih dari 500 piksel. Indeks kategori tetap terlihat di bawah header.
2. Di ponsel 390 × 844, geser jari di bilah bawah lalu lepaskan pada tab tujuan. Uji posisi Cari di kedua sisi, peralihan halaman, dan gerak yang dikurangi. Buka filter panjang, jangkau baris terakhir, terapkan, lalu reset.
3. Periksa ikon keadaan kosong di Library dan Unduhan pada setiap warna tinta. Ukur warna SVG yang benar-benar dirender terhadap latar stempel. Uji keyboard, fokus dialog, dan `Escape`.
4. Buka chapter, pindah halaman, kembali ke detail, lalu lanjutkan. Periksa progres judul dan chapter secara terpisah. Uji chapter terkunci serta urutan yang berbeda antarsumber.
5. Pada ponsel fisik, bandingkan tab biasa dengan ikon aplikasi terpasang. Selesaikan unduhan tanpa membuka halaman Unduhan. Tutup aplikasi, putuskan jaringan, lalu buka kembali dari ikon. Uji juga kondisi ketika satu halaman hilang.
6. Untuk sinkronisasi, gunakan akun uji terpisah pada dua perangkat. Ulangi saat jaringan terputus dan saat akun berubah. Pastikan antrean lama tidak masuk ke akun baru.
7. Simulasikan respons `429` di tengah pemeriksaan pembaruan. Pastikan Jadwal dan Pengaturan menghormati jeda server, lalu melanjutkan hanya sisa antrean milik pengguna yang sama.

Simulasi WebKit belum membuktikan perilaku perangkat iOS fisik. Hasil dengan data uji lokal juga belum membuktikan ketersediaan layanan eksternal.
