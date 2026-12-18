# Desain antarmuka Ink & Paper

[Dokumentasi](README.md) · [Komponen](COMPONENTS.md) · [Pemeriksaan browser](TESTING.md#pemeriksaan-yang-memerlukan-browser-atau-perangkat)

Judul, posisi baca, dan tindakan utama harus mudah dikenali sebelum ornamen. Gunakan [variabel dan kelas bersama](../src/app/%28web%29/globals.css) untuk warna, garis, bayangan, tekstur, serta jarak aman.

## Permukaan dan tinta

[Konfigurasi tampilan](../src/shared/config/appearance.ts) menyiapkan atribut pada elemen HTML sebelum tampilan pertama. [Layout web](../src/app/%28web%29/layout.tsx) menghubungkan skrip awal dan penyedia tema.

| Atribut | Nilai |
| --- | --- |
| `data-surface` | `system` mengikuti sistem, `light` Washi Paper, `dark` Sumi Ink, `oled` OLED Ink |
| `data-accent` | `aka-shu`, `kitsune-gold`, `ai-indigo`, `matcha-rikyu`, `sumire-iris` |
| `data-motion` | `active` atau `calm`. Preferensi pengurangan gerak sistem tetap dihormati. |

Pasangkan `--accent-fill` dengan `--accent-on-fill` untuk isi tombol dan ikon. Gunakan warna teks aksen tersendiri pada permukaan kertas. Kitsune Gold memerlukan tulisan gelap. Pada tinta terang di permukaan gelap, periksa lagi pasangan teksnya. Hindari menambahkan warna redup ke SVG di dalam stempel.

Ukur kontras pada hasil render. Targetkan sedikitnya 4,5:1 untuk teks biasa serta ikon stempel keadaan kosong. Uji semua kombinasi, termasuk **Ikuti Sistem** saat perangkat berganti tema. Periksa juga pemuatan awal setelah menutup dan membuka aplikasi.

## Hierarki permukaan

| Elemen | Perlakuan |
| --- | --- |
| Panel utama | `.koma-panel` dengan garis tinta 1,75 piksel CSS. Bayangan cetak bergeser di permukaan terang. Tepi dan arsir diagonal menjaga bentuk pada Sumi dan OLED. |
| Kartu komik | Bingkai tipis pada sampul di grid, garis pemisah di daftar. Di Lanjut Baca dan Jadwal Mingguan, satu bingkai tipis menyatukan informasi dengan baris aksi. |
| Isi panel | `.koma-inset` untuk kelompok sekunder. Gunakan garis tipis untuk baris panjang tanpa menumpuk bayangan. |
| Header | `.halftone-header` untuk tekstur terbatas. Kosongkan area kontrol dari aksen diagonal. |
| Kelompok pilihan | `.ink-tray` dengan radius 12 piksel, bantalan 4 piksel, dan `.ink-tray-item` dengan radius 8 piksel. Untuk bentuk kapsul, samakan bentuk luar dan dalam. |
| Keadaan kosong | Balon pikiran, stempel kontras, penjelasan singkat, dan tindakan yang relevan. |
| Aksi berbahaya | `.ink-btn-hazard`, ikon, pola peringatan, serta teks yang menyebut data yang akan dihapus. Bedakan dari aksi utama meskipun aksen merah aktif. |

Biarkan pembungkus luar menampilkan bayangan. Pakai `.koma-clip` di lapisan isi bila perlu memotong gambar pada sudut. Hindari memiringkan teks dan panel. Pertahankan kanvas halaman komik terpisah dari tekstur antarmuka.

Gunakan latar netral untuk Washi Paper. Di layar baca, sesuaikan warna panel, kolom pencarian, dan kontrol dengan latar pembaca. Gunakan aksen pilihan pengguna untuk menandai chapter aktif dan pengaturan terpilih. Di halaman detail ponsel, tampilkan judul lengkap selebar halaman di atas sampul dan metadata. Saring konten tersembunyi sebelum menghitung jumlah dan urutan kartu.

## Interaksi dan aksesibilitas

- Sediakan area sentuh setidaknya 44 × 44 piksel saat kontrol dalam keadaan normal. Pertahankan indikator fokus, nama aksesibel, dan petunjuk keadaan selain warna.
- Saat tombol ditekan, pendekkan bayangan dan gunakan gerak singkat. Uji juga `prefers-reduced-motion: reduce` dan pilihan **Tenang**.
- [Bilah navigasi](../src/components/chrome/bottom-dock.tsx) menampilkan label tujuan aktif. Tombol Cari terpisah sejauh 10 piksel dan bisa berpindah sisi. Ketika Cari aktif, keempat tab utama tetap tanpa penanda aktif.
- [Gerak bilah](../src/components/chrome/use-dock-spring.ts) mengikuti seretan dan berhenti memperbarui bingkai setelah posisi stabil. Uji pembatalan sentuhan, perubahan arah, dan sentuhan pertama saat bilah mengecil.
- Sisakan ruang di bagian bawah konten untuk bilah dan area aman perangkat. Uji teks panjang, pembesaran tampilan, keyboard layar, dan rotasi perangkat.

## Saat menambah gaya

Periksa apakah token atau varian yang sama sudah tersedia. Hindari warna mentah, kelas ukuran arbitrer, dan dimensi langsung pada atribut gaya. Untuk nilai dinamis, teruskan variabel CSS ke kelas bersama. Gunakan ikon Phosphor. Jalankan `pnpm run check:design-tokens` dan periksa hasil visual pada layar terang maupun gelap.
