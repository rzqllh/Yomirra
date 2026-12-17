# Kebijakan keamanan

Perbaikan keamanan ditujukan untuk kode terbaru di `main`. Pemelihara versi lama, fork, dan instalasi mandiri perlu menilai serta menerapkan pembaruan yang relevan.

## Melaporkan kerentanan

**Jangan membuka issue publik untuk kerentanan atau kebocoran data.** Gunakan [pelaporan kerentanan privat di GitHub](https://github.com/rzqllh/Yomirra/security/advisories/new) bila tersedia. Jika fitur tersebut tidak tersedia, gunakan saluran kontak privat yang tercantum di [profil pengelola](https://github.com/rzqllh).

Sertakan komponen atau rute terdampak, revisi bila diketahui, kondisi awal, langkah reproduksi minimal yang aman, perilaku yang diharapkan dan yang terjadi, serta dampaknya. Gunakan akun dan data uji milik sendiri. Bila data orang lain terlihat, hentikan pengujian. Jangan menyalin, mengubah, atau menyebarkan data itu.

Hilangkan token, cookie, kata sandi, URL bertanda tangan, berkas cadangan, dan identitas pengguna dari bukti. Jangan mengirim muatan destruktif atau kredensial produksi. Beri pengelola waktu untuk menyelidiki dan memperbaiki sebelum pengungkapan publik. Proyek tidak menjanjikan imbalan atau tenggat respons.

Untuk masalah lain, gunakan [laporan bug](docs/TROUBLESHOOTING.md#melaporkan-bug) atau [laporan hak konten](docs/CONTENT_RIGHTS_REPORTING.md).

## Batas keamanan untuk kontributor

### Rahasia dan sesi

- Jangan memasukkan berkas lingkungan berisi kredensial ke Git. Semua nilai `NEXT_PUBLIC_*` harus aman dilihat browser. Konfigurasi klien Firebase tidak memberi hak mengakses data akun.
- Simpan kunci layanan, kredensial Redis, rahasia admin, token bot, rahasia tugas terjadwal, dan kunci penandatanganan gambar di server. Pisahkan lingkungan uji dan produksi. Cabut serta ganti kredensial yang terekspos.
- Verifikasi otorisasi admin di server. Jangan menyimpan kunci admin mentah di penyimpanan browser. Pertahankan [cookie sesi](src/app/api/admin/session/route.ts) bertanda tangan, berumur pendek, `HttpOnly`, dan `SameSite=Strict`. Periksa asal permintaan yang mengubah data. Tolak operasi jika konfigurasi wajib belum tersedia.

### Isolasi akun dan penyimpanan

[Aturan Firestore](firestore.rules) membatasi akses berdasarkan pemilik. Ikat penulisan, penghapusan, percobaan ulang, dan pembatalan ke pemilik saat operasi dimulai. Periksa kembali identitas setelah operasi asinkron. Hormati penanda penghapusan agar perangkat lama tidak memunculkan kembali data yang sudah dihapus.

Katalog bersama hanya boleh berisi metadata publik dari jalur tepercaya. Jauhkan riwayat, progres, kredensial, dan isi Library dari indeks publik. Patuhi [kebijakan cache](src/shared/lib/pwa-cache-policy.ts) untuk permintaan privat dan respons yang melarang penyimpanan. Pada perangkat bersama, ikuti [panduan pembersihan](docs/READING_DATA.md#membersihkan-perangkat).

### Sumber dan gambar

Anggap respons sumber, URL, manifes, dan pengalihan sebagai masukan yang perlu diperiksa. Pertahankan [kebijakan koneksi keluar](src/server/lib/security/outbound-policy.ts), validasi host dan tujuan, batas waktu, ukuran, serta jumlah pengalihan. Batasi manifes dinamis pada data dari penerbit tepercaya. Jangan menjalankan kode pihak ketiga dari manifes.

[Penandatanganan gambar](src/server/lib/sign-proxy-url.ts) harus memeriksa konteks akses dan rahasia yang sesuai. Jangan membuka proksi umum atau melonggarkan pemeriksaan bila kredensial, otorisasi, atau status penarikan materi tidak dapat dipastikan. Gangguan pada satu integrasi tidak boleh membuka akses terlarang maupun mematikan registri lainnya.

### Batas permintaan, log, dan browser

Pertahankan [kebijakan pembatasan](src/server/lib/security/rate-limit.ts) per jenis operasi. Mutasi admin, komputasi mahal, dan laporan pengguna memerlukan pemeriksaan yang berhasil. Pencarian publik dan proksi gambar memiliki jalur pembatasan lokal saat penyimpanan bersama tidak tersedia. Kebijakan tersebut tidak menggantikan pemeriksaan akses atau tanda tangan. Ambil identitas jaringan hanya dari proksi tepercaya.

Kirim pesan aman kepada pembaca. Redaksi kredensial, parameter sensitif, isi respons sumber, dan data pribadi sebelum mencatat galat. Jangan menampilkan jejak tumpukan atau objek galat mentah ke publik.

[Konfigurasi header](next.config.ts) menggunakan `Content-Security-Policy-Report-Only`. Mode ini mengamati pelanggaran. Sebelum memperketat kebijakan, uji pemuatan aset, autentikasi, koneksi jaringan, font, gambar, serta service worker. Batasi izin tambahan sesuai kebutuhan yang dapat dibuktikan.
