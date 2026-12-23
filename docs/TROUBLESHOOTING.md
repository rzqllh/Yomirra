# Pemecahan masalah

[Semua panduan](README.md) · [Bantuan di aplikasi](https://www.yomirra.web.id/help)

**Jangan mulai dengan menghapus data situs.** Jika Library masih bisa dibuka, [ekspor cadangan](READING_DATA.md#pindah-perangkat) terlebih dahulu.

## Judul atau sumber tidak muncul

Coba **Cari** dengan potongan judul yang khas. Hapus tag yang membatasi pencarian dan coba judul alternatif. Jika judul muncul di Cari saja, periksa pilihan di [Sumber](https://www.yomirra.web.id/sources). Pencarian cepat mengikuti sumber Jelajah yang sedang aktif.

Sumber yang kamu pilih dapat sedang dalam pemeliharaan. Jika beberapa judul dari satu sumber gagal, tunggu satu atau dua menit sebelum mencoba lagi. Hindari memuat ulang berulang kali. Untuk judul tersimpan, [periksa sumber alternatif](USER_GUIDE.md#saat-sumber-berhenti-bekerja).

## Filter genre atau halaman kosong

1. Buka **Saring Bacaan**. Periksa centang dan tanda minus. Untuk memperluas hasil, coba **Salah satunya** di **Cocokkan genre**.
2. Lihat **Kecualikan genre** secara terpisah. Dengan **Salah satunya**, satu genre yang dikecualikan sudah cukup untuk menyembunyikan judul.
3. Hapus tag pencarian yang mengunci pilihan, atau gunakan **Reset filter**. Tekan **Tampilkan Komik**.
4. Jika halaman berikutnya tersedia, coba lanjutkan. Satu halaman bisa kosong setelah disaring. Hasil parsial berarti ada bagian katalog yang belum dapat diperiksa.

## Sampul tampil, tetapi halaman chapter gagal

Coba satu chapter lain dari judul yang sama, lalu satu judul lain dari sumber itu. Cara ini membantu membedakan halaman yang hilang dari gangguan sumber. Status katalog yang baik hanya membuktikan tahap yang berhasil diperiksa.

Jika halaman ditandai terkunci, gunakan jalur resmi pemilik konten. Jika gangguan terjadi pada beberapa sumber, periksa koneksi dan coba buka kembali aplikasi. Untuk gambar sementara yang rusak, gunakan **Bersihkan cache** di Pengaturan.

## Posisi baca berbeda

Periksa akun, sumber, nomor chapter, dan arah baca. Periksa juga apakah **Mode samaran** di menu profil sedang aktif, karena mode ini menjeda pencatatan riwayat, progres, dan statistik. **% judul** dan **% chapter** memakai dasar berbeda. Saat posisi chapter mencapai 95%, **Lanjut Baca** bisa mengarah ke chapter berikutnya. Buka chapter lama secara langsung untuk membaca ulang.

Jika perangkat lain tertinggal, cadangkan perangkat dengan data terbaru, sambungkan ke internet, lalu gunakan **Akun → Sinkronkan sekarang**. Jangan menimpa data tujuan sampai kamu memeriksa salinan kedua perangkat. Jika terlihat bacaan akun lain, hentikan penggunaan dan [laporkan secara privat](../SECURITY.md).

## Unduhan tidak terbuka

| Gejala | Langkah berikutnya |
| --- | --- |
| Berkas ZIP muncul di folder unduhan | Kamu memakai tab browser. Buka ZIP dari perangkat, atau [pasang aplikasi](USER_GUIDE.md#unduhan-pemasangan-pwa-dan-offline) untuk memakai antrean offline. |
| Tombol unduh tidak tersedia | Periksa dukungan sumber dan batas akses chapter. Sebagian chapter hanya tersedia daring. |
| Unduhan perlu verifikasi | Buka chapter ketika terhubung ke internet agar kelayakannya bisa diperiksa. |
| Tertulis selesai tetapi ada halaman kosong | Periksa ruang kosong. Saat daring, coba unduh ulang chapter yang bermasalah dan cek kembali tanpa jaringan. |
| Antrean berhenti saat layar terkunci | Kembali ke aplikasi dan lanjutkan antrean. Sistem operasi dapat membatasi proses di latar belakang. |

## Cadangan ditolak

Pilih berkas JSON hasil ekspor. ZIP chapter hanya berisi gambar. Periksa ukuran berkas (maksimal 10 MB) dan pastikan unduhan selesai. Versi aplikasi yang lebih lama bisa menolak cadangan baru. Jika masih gagal, gunakan salinan lain atau ekspor ulang dari perangkat asal. Saat meminta bantuan, cukup sertakan pesan galat yang sudah disamarkan.

## Melaporkan bug

Buka [GitHub Issues](https://github.com/rzqllh/Yomirra/issues) dan cari laporan serupa. Untuk laporan baru, salin format berikut dan isi bagian yang relevan.

```text
Halaman dan tindakan terakhir
Langkah agar masalah muncul lagi
Hasil yang diharapkan
Hasil yang terlihat dan pesan singkat
Perangkat, sistem, versi browser, tab biasa atau aplikasi terpasang
Waktu kejadian dan zona waktu
Terjadi pada satu chapter, satu sumber, atau beberapa sumber
```

Untuk laporan publik, cukup sebutkan apakah gangguan terjadi pada satu atau beberapa sumber pihak ketiga. Samarkan nama, ID, domain, dan tautan sumber di teks maupun tangkapan layar, termasuk bilah alamat. Hapus alamat surel, tautan masuk, token, serta bacaan pribadi. Jangan lampirkan cookie, berkas cadangan, atau log mentah.

Gunakan [jalur keamanan](../SECURITY.md) untuk kerentanan atau [formulir hak konten](CONTENT_RIGHTS_REPORTING.md) untuk materi yang dipersoalkan.
