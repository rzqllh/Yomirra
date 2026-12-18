# Berkontribusi ke Yomirra

Terima kasih sudah membantu pembaca menemukan, menyimpan, atau melanjutkan komik dengan lebih mudah. Satu perubahan yang bisa direproduksi dan diuji akan memudahkan peninjauan.

Yomirra adalah agregator komik dari sumber pihak ketiga. Dalam dokumentasi, issue, dan deskripsi PR publik, gunakan istilah **sumber pihak ketiga**. Pakai data sintetis dan hapus nama, ID, domain, serta tautan sumber dari contoh, tangkapan layar, dan cuplikan log. Periksa juga bilah alamat browser.

| Tujuan | Mulai di sini |
| --- | --- |
| Melaporkan masalah tampilan atau perilaku | [Format laporan bug](docs/TROUBLESHOOTING.md#melaporkan-bug) |
| Melaporkan risiko keamanan atau kebocoran data | [Kanal privat](SECURITY.md) |
| Melaporkan dugaan pelanggaran hak | [Laporan hak konten](docs/CONTENT_RIGHTS_REPORTING.md) |
| Memperbaiki panduan | [Indeks dokumentasi](docs/README.md) dan [glosarium](GLOSSARY.md) |

## Sebelum menulis kode

1. Cari issue atau usulan perubahan yang sudah membahas masalah itu. Untuk perubahan besar pada arsitektur, kontrak publik, atau penyimpanan, jelaskan dampak dan rencana kompatibilitas lebih dahulu.
2. Buat branch dari `main` terbaru. Gunakan nama yang menggambarkan tugas, misalnya `fix/posisi-baca` atau `docs/panduan-cadangan`.
3. Ikuti [persiapan lokal](docs/README_DEV.md). Reproduksi masalah dengan data sintetis. Simpan contoh terkecil yang membedakan perilaku benar dan keliru.
4. Batasi perubahan pada satu masalah. Gunakan utilitas dan komponen yang ada. Hindari dependensi, pemformatan ulang, atau pemindahan berkas yang tidak diperlukan.

## Pilih kontrak yang perlu dijaga

- **Antarmuka.** Gunakan [komponen bersama](docs/COMPONENTS.md) dan [token desain](docs/DESIGN.md). Periksa layar sempit, label panjang, fokus keyboard, pengurangan gerak, serta keadaan kosong dan gagal. Pertahankan rute publik `/manga/…` meski direktori komponen bernama `komik`.
- **Sumber.** Letakkan perilaku khusus penyedia di adapter server. Jaga ID stabil, penyaringan, urutan chapter, batas akses, dan isolasi kegagalan. Sertakan contoh respons yang diizinkan dan sudah disamarkan. Baca [panduan adapter](docs/ADDING_A_SOURCE.md).
- **Data pembaca.** Uji data lama, perubahan akun di tengah operasi, pemulihan, dan penghapusan. Perubahan pada [skema](docs/SCHEMA.md) harus menjelaskan dampaknya terhadap [identitas judul](docs/IDENTITY.md) dan [cadangan](docs/READING_DATA.md).
- **Server.** Pertahankan [batas klien dan server](docs/ARCHITECTURE.md). Jangan mengimpor implementasi privat ke komponen klien. Ikuti [kebijakan keamanan](SECURITY.md) untuk log, cache, kredensial, dan permintaan keluar.
- **Kode dan aset pihak ketiga.** Jelaskan asal, versi, izin, perubahan, dan atribusi. Sertakan pemberitahuan lisensi yang diperlukan. Ikuti [panduan lisensi](docs/REFERENCE_LICENSING_REVIEW.md) dan [pedoman komunitas](CODE_OF_CONDUCT.md).

## Menguji dan mengajukan perubahan

Jalankan tes terfokus lebih dahulu. Ikuti [daftar pemeriksaan](docs/TESTING.md) sesuai dampak, termasuk tes browser bila perilaku bergantung pada tata letak atau penyimpanan. Laporkan bila layanan atau perangkat tertentu belum diuji.

Perbarui panduan terkait dalam perubahan yang sama ketika label, konfigurasi, kontrak, atau langkah pemulihan berubah. Catat perubahan yang berdampak bagi pengguna di [riwayat perubahan](CHANGELOG.md). Untuk perubahan dokumentasi, periksa semua tautan relatif, judul bagian, contoh perintah, dan kedua tes dokumentasi publik.

Gunakan pesan commit yang menyebut hasilnya, misalnya `fix(reader): pertahankan posisi saat pindah chapter`. Isi [templat pull request](.github/PULL_REQUEST_TEMPLATE.md) dengan langkah reproduksi, ruang lingkup, bukti pengujian, risiko yang tersisa, serta tangkapan layar yang sudah disamarkan jika relevan. Pisahkan hasil lokal, CI, perangkat fisik, dan layanan eksternal.
