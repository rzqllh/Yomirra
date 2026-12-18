# Glosarium Yomirra

Gunakan istilah ini di panduan, antarmuka, dan diskusi teknis agar pembaca dapat menghubungkan nama layar dengan tindakan yang dimaksud.

## Katalog dan Library

| Istilah | Arti |
| --- | --- |
| **Beranda** | Halaman awal dengan sorotan, peringkat ringkas, dan jalan kembali ke bacaan. |
| **Jelajah** | Katalog penjelajahan dari sumber pilihan pengguna di `/library`. |
| **Cari** | Penelusuran di `/search` yang juga dapat mencakup sumber di luar pilihan Jelajah. |
| **Pencarian cepat** | Pencarian singkat yang mengikuti konteks sumber Jelajah. |
| **Library** | Ruang bacaan pribadi di `/bookmark`, termasuk Sedang dibaca dan Tersimpan. |
| **Koleksi** | Pengelompokan judul yang dibuat pengguna di Library. |
| **Faset katalog** | Atribut yang bisa dipakai untuk menyaring, seperti genre, format, dan status rilis. |
| **Hasil parsial** | Hanya sebagian cakupan atau atribut yang dapat diperiksa. Judul lain mungkin tetap tersedia. |
| **Status rilis** | Keadaan penerbitan komik, misalnya Berlanjut atau Tamat. |
| **Status baca** | Pilihan pribadi pembaca tentang kemajuan atau rencana membaca. |

## Karya dan sumber

- **Karya** adalah komik yang dapat memiliki beberapa edisi atau entri di berbagai sumber. Pengelompokan sementara dalam pencarian belum memastikan dua entri adalah karya yang sama.
- **Sumber** adalah pihak ketiga yang menyediakan katalog atau chapter. **Sumber terpilih** mengikuti pilihan pengguna. **Kondisi sumber** mengikuti hasil pemeriksaan layanan.
- **Referensi sumber** (`SourceRef`) menghubungkan karya dengan entri pada satu sumber. Judul dengan nama serupa dapat mempunyai referensi berbeda.
- **Judul tersimpan** adalah entri pribadi dengan identitas stabil (`SavedTitleId`). Sumber utama dapat berganti tanpa mengubah identitas tersebut.
- **Sumber alternatif sementara** dipakai untuk membaca tanpa mengubah pilihan utama. **Migrasi sumber** menetapkan hubungan utama yang baru setelah kecocokan diperiksa.

## Membaca dan menyimpan

- **Chapter** adalah satu bagian komik pada sebuah sumber. Nomor chapter yang sama di dua sumber belum tentu berisi halaman yang sama.
- **Posisi baca** mencatat halaman dan letak terakhir dalam chapter. **Progres chapter** menyatakan kemajuan di dalam bagian itu. **Progres judul** memperkirakan kemajuan seluruh komik.
- **Chapter selesai dibaca** adalah status penyelesaian melalui tindakan membaca melewati akhir atau penandaan selesai. Posisi terakhir dan saran chapter berikutnya punya fungsi terpisah.
- **Pencapaian tertinggi** mempertahankan kemajuan terjauh, termasuk saat membaca ulang. **Riwayat aktivitas** mengikuti urutan waktu kunjungan.
- **Preferensi judul** berlaku untuk komik tertentu, misalnya arah baca. **Preferensi perangkat** bergantung pada perangkat atau jaringan, misalnya penghematan data.
- **Ruang data pribadi** mencakup judul, riwayat, koleksi, dan preferensi milik tamu atau satu akun.
- **Cadangan** adalah salinan data terpilih pada waktu ekspor. **Sinkronisasi** bertukar perubahan antarperangkat yang terhubung ke akun yang sama.
- **PWA** adalah aplikasi web yang dapat dipasang. **Unduhan lengkap** berarti seluruh halaman yang diperlukan masih tersedia dan bisa dibaca tanpa jaringan.

[Panduan pembaca](docs/USER_GUIDE.md) · [Identitas judul](docs/IDENTITY.md) · [Skema](docs/SCHEMA.md)
