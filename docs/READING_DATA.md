# Data bacaan dan cadangan

[Semua panduan](README.md) · [Pengaturan](https://www.yomirra.web.id/settings) · [Akun](https://www.yomirra.web.id/account)

**Masih punya perangkat lama? Ekspor cadangan dulu.** Jangan hapus data situs, ganti akun, atau mencopot aplikasi sebelum memeriksa hasil pemindahan.

## Pindah perangkat

1. Di perangkat lama, buka **Library → Tersimpan**. Catat satu judul, sumber, dan chapter terakhir agar mudah memeriksa hasilnya.
2. Buka **Pengaturan → Penyimpanan & Zona Berbahaya → Kelola cadangan → Ekspor cadangan**. Tunggu sampai berkas JSON selesai diunduh. Simpan salinan di tempat pribadi di luar browser.
3. Jika memakai akun, periksa bahwa akun yang tampil sudah benar. Saat terhubung ke internet, pilih **Sinkronkan sekarang** di **Akun**. Tunggu sampai proses selesai.
4. Di perangkat baru, masuk dengan akun yang sama bila kamu memakai sinkronisasi. Periksa judul contoh tadi. Jika memakai mode tamu atau ada data yang belum terbawa, pulihkan dari berkas.
5. Buka judul dari **Library**, cocokkan sumber serta posisi baca, lalu cek koleksi. Unduh kembali chapter yang ingin dibaca tanpa jaringan.

## Memulihkan berkas

**Cadangkan juga perangkat tujuan** bila sudah berisi bacaan. Pilih **Kelola cadangan → Pulihkan dari cadangan**, lalu pilih berkas JSON asli. Periksa jumlah data yang akan ditambah atau diperbarui dan baca peringatannya sebelum memilih **Pulihkan data**.

| Pilihan | Gunakan ketika | Dampak |
| --- | --- | --- |
| **Gabungkan** | Kedua perangkat punya bacaan yang ingin dipertahankan | Menyatukan data yang cocok. Untuk judul tersimpan yang sama, data lebih baru diutamakan. Sebagian preferensi ikut diterapkan dari berkas. |
| **Ganti data saat ini** | Salinan sudah diperiksa dan kamu memang ingin mengganti data lokal | Isi lokal yang tercakup diganti. Judul atau koleksi yang hanya ada di perangkat tujuan bisa hilang. |

Pemulihan memeriksa format dan ukuran berkas. Batasnya 10 MB. Jika muncul galat, simpan berkas asli, periksa apakah unduhan selesai dan pastikan aplikasi sudah diperbarui. Hindari mengubah nomor versi di dalam berkas. [Bantuan pemulihan](TROUBLESHOOTING.md#cadangan-ditolak).

## Apa yang ikut berpindah?

| Data | Yang perlu diketahui |
| --- | --- |
| Judul dan riwayat | Ekspor mencakup judul tersimpan, referensi sumber, dan riwayat yang masih disimpan aplikasi. Riwayat lama dapat diringkas untuk menjaga posisi baca. |
| Koleksi dan pembaruan | Cadangan terbaru mencakup koleksi, keanggotaan, status baca, serta entri pembaruan. Isi berkas lama dapat berbeda. |
| Preferensi | Sejumlah pengaturan baca, sumber, dan tampilan ikut diekspor. OLED Ink tersimpan sebagai tema gelap. Pilih kembali OLED, warna tinta, posisi Cari, dan gerak antarmuka di perangkat baru bila perlu. |
| Kategori 18+ | Entri Library dan riwayat yang ditandai dewasa disaring dari penyimpanan lokal kedua daftar itu dan dari ekspor keduanya. Berkas tetap bisa memuat informasi pribadi seperti nama koleksi. |
| Gambar, ZIP, dan sesi masuk | Cadangan JSON tidak berisi halaman unduhan atau sesi masuk. Pindahkan ZIP secara terpisah jika diizinkan. |

Siapa pun yang memperoleh berkas JSON dapat membaca isinya. Jangan mengunggah berkas ke laporan publik, layanan pemeriksa JSON, atau percakapan dukungan.

## Tamu, akun, dan sinkronisasi

Data tamu terikat pada penyimpanan browser. Profil browser lain, mode privat, atau aplikasi terpasang dapat memiliki ruang penyimpanan berbeda. Saat berganti akun, periksa identitas yang tampil sebelum memulihkan berkas. Hindari membawa cadangan pribadi ke akun orang lain.

Sinkronisasi memerlukan jaringan dan akun yang cocok. Jika koneksi terputus, simpan salinan dari perangkat dengan progres terlengkap. Periksa kembali **Akun** saat jaringan pulih. Sinkronisasi juga dapat membawa perubahan dan penghapusan ke perangkat lain. Pertahankan cadangan bertanggal jika ingin bisa kembali ke keadaan sebelumnya.

## Membersihkan perangkat

Di **Pengaturan → Penyimpanan & Zona Berbahaya**, pilih tindakan terkecil yang sesuai.

| Tindakan | Dampak pada perangkat |
| --- | --- |
| **Bersihkan cache** | Menghapus gambar sementara. Riwayat dan unduhan offline tetap disimpan. |
| **Hapus unduhan** | Menghapus salinan chapter offline di aplikasi. Untuk membacanya lagi tanpa jaringan, unduh ulang. |
| **Hapus data lokal** | Menghapus riwayat dan bookmark lokal. Unduhan tetap ada. Data akun dapat muncul kembali setelah sinkronisasi. |
| **Bersihkan perangkat** | Mengeluarkan akun dan menghapus data baca lokal, koleksi, unduhan, serta cache aplikasi. Data di akun tetap ada. |

Pada perangkat bersama, periksa juga folder unduhan browser. Hapus atau pindahkan sendiri berkas JSON dan ZIP yang tersimpan di luar aplikasi. Keluar dari akun saja dapat meninggalkan data lokal.

[Memahami progres dan sumber](USER_GUIDE.md#menyesuaikan-layar-baca) · [Melaporkan akses data yang keliru](../SECURITY.md)
