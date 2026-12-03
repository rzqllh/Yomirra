# Bantuan dan pemecahan masalah

[Dokumentasi](README.md) · [Panduan pembaca](USER_GUIDE.md) · [Data dan cadangan](READING_DATA.md)

Mulai dari langkah yang mempertahankan data: periksa koneksi, catat pesan, lalu coba setelah jeda. Ekspor cadangan sebelum menghapus data situs, memulihkan dengan mode ganti, atau mereset perangkat.

## Sumber atau pencarian tidak tersedia

Periksa **Sumber**. Toggle penjelajahan tidak membuat sumber maintenance menjadi sehat. Cari global memakai sumber yang tersedia terlepas dari toggle penjelajahan Beranda/Jelajah/Populer.

Jika satu sumber gagal tetapi yang lain bekerja, coba sumber lain atau judul alternatif. Jika hasil kosong, kurangi filter dan periksa bahasa/ejaan. Tidak semua sumber mendukung filter atau menyediakan judul yang sama. Saat akses dibatasi, tunggu; hindari request cepat berulang atau upaya melewati pembatasan sumber.

Jika judul tersimpan kehilangan sumber, gunakan [pemulihan sumber](USER_GUIDE.md#saat-sumber-berhenti-bekerja). Periksa identitas dan chapter kandidat sebelum menghubungkannya.

Jika detail judul tersimpan terbuka tetapi chapter terbaru kosong, buka daftar chapter pada sumber yang tersedia. Indikator terbaru bergantung pada data chapter dari sumber yang cocok dengan judul.

## Filter genre atau halaman kosong

| Gejala | Langkah diagnosis |
| --- | --- |
| Genre tidak muncul | Periksa sumber yang dipilih, apakah metadata filter selesai dimuat, dan pengaturan visibilitas konten. Genre berbeda antar sumber. |
| Filter aktif tetapi tidak ada hasil | Periksa tanda include/exclude, mode AND/OR, format/status, dan tag di query. Jangan anggap filter yang tidak didukung sebagai hasil lengkap. |
| Halaman 2 atau 3 kosong | Jika navigasi berikutnya tersedia, coba lanjutkan; penyaringan sebagian adapter dilakukan atas satu halaman upstream. Jika halaman sudah habis, kembali ke halaman sebelumnya. |
| Hasil parsial | Coba ulang setelah sumber pulih atau pilih sumber lain. Keterangan ini berarti cakupan belum lengkap, bukan bahwa seluruh katalog kosong. |
| Filter berubah sendiri atau drawer sulit digeser | Catat halaman Cari/Jelajah, sumber, filter/operator, nomor halaman, orientasi layar, dan apakah tab atau PWA. Reproduksi tanpa menghapus data pribadi. |

Untuk membedakan gangguan sumber dari bug aplikasi, uji judul lain pada sumber yang sama, lalu bandingkan dengan sumber lain yang tersedia. Coba ulang sekali setelah koneksi pulih; hindari permintaan berulang cepat. Lihat [cara memakai filter](USER_GUIDE.md#menyaring-katalog-dengan-genre) dan [melaporkan bug](#melaporkan-bug).

## Gambar Reader kosong atau chapter salah

Periksa chapter lain pada sumber yang sama. Jika hanya satu chapter gagal, masalah dapat berasal dari gambar atau data chapter sumber. Jika seluruh sumber gagal, periksa statusnya. Muat ulang sekali saat online; hindari reset data sebagai langkah pertama.

Setelah pindah sumber, periksa bahasa, edisi, dan penomoran chapter. Posisi dan milestone tidak selalu dapat dipetakan lintas sumber; pilih chapter secara manual bila perlu. Sertakan judul/chapter, sumber, serta pesan yang tampil dalam laporan.

## Unduhan tidak muncul atau gagal dibuka offline

- **Yang terunduh ZIP:** aplikasi dibuka pada tab browser biasa. Buka ikon PWA standalone untuk memakai antrean aplikasi.
- **Masih antre/jeda/gagal:** sambungkan jaringan dan lanjutkan atau periksa unduhan; belum semua gambar tersimpan.
- **Halaman Unduhan tidak terbuka offline:** buka halaman itu sekali saat online, lalu coba lagi.
- **Meminta verifikasi konten:** buka chapter melalui Reader saat online. Pembacaan lokal memerlukan klasifikasi aman terverifikasi dan sumber non-NSFW.
- **Dulu selesai, sekarang gambar hilang:** browser mungkin membuang cache. Hubungkan jaringan dan unduh ulang; JSON cadangan tidak berisi gambar.

Periksa ruang kosong perangkat. PWA, Service Worker, dan penyimpanan bergantung pada browser. [Panduan offline](USER_GUIDE.md#unduhan-pemasangan-pwa-dan-offline) menjelaskan uji sebelum bepergian.

## Sinkronisasi gagal atau data berbeda

1. Ekspor cadangan di perangkat yang masih memiliki data benar.
2. Periksa koneksi dan akun Google pada kedua perangkat. Muat ulang aplikasi agar keduanya memakai versi terbaru.
3. Buka **Akun & Sinkronisasi**, periksa domain/status gagal, lalu pilih **Sinkronkan sekarang** setelah koneksi pulih.
4. Periksa beberapa judul, progres, dan koleksi. Jika masih berbeda, catat domain yang terdampak dan waktu kejadian tanpa membagikan identitas akun.

Jangan menghapus data perangkat untuk memaksa sinkronisasi. Progres lokal tetap disimpan saat cloud gagal, tetapi menutup aplikasi dapat menghentikan request tertunda. Status baca dan gambar unduhan tidak ikut cloud sync. Pemulihan lokal atau penghapusan bookmark lokal tidak berarti seluruh data cloud diganti/dihapus.

## Cadangan ditolak

Gunakan JSON hasil ekspor Yomirra, bukan ZIP chapter atau cadangan aplikasi lain. Batas berkas 10 MB dan schema yang diterima 1–3. Jika pratinjau menolak berkas, pertahankan berkas asli dan jangan mengeditnya secara acak. Coba ekspor baru bila perangkat asal tersedia; laporkan pesan validasi tanpa melampirkan cadangan pribadi.

## FAQ

**Perlu akun?** Tidak untuk membaca dan menyimpan data lokal. Akun diperlukan untuk sinkronisasi cloud yang didukung.

**Kenapa endpoint AI publik mengembalikan 403 (`AI_PUBLIC_DISABLED`)?** Akses AI generatif/embedding publik dinonaktifkan secara default (fail-closed) dan hanya tersedia bagi admin atau bila `YOMIRRA_PUBLIC_GEMINI_ALLOWED="yes"` diaktifkan eksplisit. Pencarian leksikal, filter `#tag`, dan intent parser bilingual deterministik tetap berjalan tanpa AI eksternal.

**Semua chapter bisa offline?** Tidak. Unduhan harus selesai, gambar masih tersimpan, dan pembacaan lokal harus memenuhi klasifikasi konten. Membuka chapter online bukan mengunduhnya.

**Bagaimana jika development/build production gagal dengan `SECURITY_CONFIG_ERROR`?** Pastikan `IMAGE_PROXY_SECRET` diatur dengan nilai acak minimal 32 karakter saat menjalankan mode production; di production secret tidak boleh kosong.

**Mengapa `firebase-tools` gagal dengan error Java version di lokal Windows?** CI memakai Java `21` dan `firebase-tools@15.36.0`, sedangkan `firebase-tools@15.x` menolak JDK `< 21`. Jika mesin lokal memakai JDK `17`, jalankan `firebase-tools@14.19.1` atau pasang JDK `21`.

**Cadangan mencakup seluruh riwayat detail?** Riwayat menyimpan 512 detail chapter terbaru dan ringkasan posisi terakhir/milestone per judul. Ini bukan arsip lengkap setiap chapter yang pernah dibaca.

**AI wajib?** Tidak. Pencarian leksikal dan rekomendasi utama berjalan tanpa AI. Semantic ranking opsional pada deployment yang mengonfigurasinya.

**Apa batasan penggunaan Yomirra di perangkat berbeda?** Yomirra berjalan melalui web/PWA. Ketersediaan offline, kontrol baca, dan penyimpanan bergantung pada browser, perangkat, dan dukungan sumber.

## Melaporkan bug

Cari laporan yang sudah ada di [GitHub Issues](https://github.com/rzqllh/Yomirra/issues). Untuk bug baru, buka issue umum dan sertakan:

- langkah bernomor dari halaman awal hingga masalah;
- hasil yang diharapkan, hasil aktual, dan pesan yang terlihat;
- sumber, judul, chapter, dan URL halaman jika aman dibagikan;
- perangkat, versi OS/browser, dan tab browser atau PWA standalone;
- waktu beserta zona waktu, kondisi online/offline, dan versi aplikasi bila tersedia di Pengaturan;
- screenshot yang disunting atau cuplikan log minimal bila membantu.

Issue GitHub publik. Hapus email, foto profil, token, cookie, header authorization, nilai environment, signed URL/query sensitif, dan data bacaan pribadi. Jangan lampirkan `.env`, backup pribadi, seluruh console dump, HAR, atau rekaman jaringan tanpa meninjau isinya. Jika diagnosis membutuhkan data rahasia, tunggu jalur privat yang disediakan pengelola.

**Kerentanan keamanan** mengikuti [Security Policy](../SECURITY.md), bukan issue publik. **Hak konten** mengikuti [formulir dan panduan hak konten](CONTENT_RIGHTS_REPORTING.md). Kanal laporan tidak menetapkan jaminan waktu respons.
