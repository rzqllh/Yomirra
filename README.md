# Yomirra

Yomirra adalah agregator komik dari sumber pihak ketiga. Cari judul, simpan di **Library**, lalu lanjutkan dari halaman terakhir. Kamu bisa mulai sebagai tamu di browser. Masuk dengan Google jika ingin menyinkronkan data bacaan yang didukung.

**[Mulai membaca](https://www.yomirra.web.id/)** · [Panduan pembaca](docs/USER_GUIDE.md) · [Pusat Bantuan](https://www.yomirra.web.id/help) · [Semua dokumentasi](docs/README.md)

## Mau mulai dari mana?

| Tujuan | Buka |
| --- | --- |
| Telusuri satu katalog dari sumber aktif pilihanmu | [Jelajah](https://www.yomirra.web.id/library) → **Saring Bacaan** |
| Temukan judul tertentu di lebih banyak sumber | [Cari](https://www.yomirra.web.id/search) |
| Lihat peringkat dan pilih tampilan kartu atau daftar | [Populer](https://www.yomirra.web.id/popular) |
| Buka kembali komik yang disimpan | [Library](https://www.yomirra.web.id/bookmark) → **Tersimpan** |
| Teruskan bacaan terakhir | [Beranda](https://www.yomirra.web.id/) → **Lanjut Baca** |
| Atur tampilan, bahasa, pembaruan, atau cadangan | [Pengaturan](https://www.yomirra.web.id/settings) |

Pada kartu komik, tekan pita di tepi sampul untuk menyimpan judul. Buka judul untuk memilih sumber dan chapter. Ketersediaan terjemahan, gambar, dan chapter mengikuti masing-masing sumber. Aktifkan **Mode samaran** di menu profil untuk menjeda pencatatan riwayat, progres, dan statistik bacaan.

## Sebelum berganti perangkat

Buka **Pengaturan → Penyimpanan & Zona Berbahaya → Kelola cadangan → Ekspor cadangan**. Simpan berkas JSON di tempat pribadi. Gambar unduhan tetap di perangkat asal. Periksa [isi cadangan dan cara memulihkan](docs/READING_DATA.md) sebelum menghapus data situs.

- [Memasang aplikasi dan membaca tanpa jaringan](docs/USER_GUIDE.md#unduhan-pemasangan-pwa-dan-offline)
- [Mengatasi hasil kosong, gambar gagal, atau progres yang berbeda](docs/TROUBLESHOOTING.md)
- [Melaporkan bug](docs/TROUBLESHOOTING.md#melaporkan-bug) · [Kerentanan keamanan](SECURITY.md) · [Hak konten](docs/CONTENT_RIGHTS_REPORTING.md)

## Mengembangkan secara lokal

Gunakan Node.js 22 dan pnpm 10.20.0. Ikuti [panduan konfigurasi lokal](docs/README_DEV.md) untuk membuat rahasia penandatanganan gambar dan memilih layanan yang dibutuhkan.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Buka [localhost:3000](http://localhost:3000). Untuk mengubah aplikasi, baca [panduan kontribusi](CONTRIBUTING.md), [arsitektur](docs/ARCHITECTURE.md), dan [cara menjalankan tes](docs/TESTING.md).

## Lisensi

Yomirra adalah reader interface independen untuk web dan aplikasi web terpasang (PWA). [Apache-2.0](LICENSE) berlaku untuk kode yang dicakup lisensi proyek. Hak atas komik, sampul, terjemahan, logo, dan data pihak ketiga tetap mengikuti ketentuan pemiliknya.

[Lisensi dan atribusi](docs/REFERENCE_LICENSING_REVIEW.md) · [Perubahan](CHANGELOG.md) · [Pedoman komunitas](CODE_OF_CONDUCT.md)
