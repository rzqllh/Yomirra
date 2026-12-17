# Identitas judul dan posisi baca

[Dokumentasi](README.md) · [Skema penyimpanan](SCHEMA.md) · [Panduan pembaca](USER_GUIDE.md#saat-sumber-berhenti-bekerja)

Dua sumber bisa menerbitkan karya yang sama dengan urutan chapter berbeda. Pisahkan pertanyaan “karya apa ini?”, “judul mana yang disimpan pembaca?”, dan “dari sumber mana halaman ini dibaca?”.

## Memilih kunci

| Objek | Identitas | Pemakaian |
| --- | --- | --- |
| Entri sumber | Pasangan `sourceId` dan `mangaId` | Mengambil detail dari sumber tertentu. |
| Karya katalog | ID karya dan referensi yang dapat dibuktikan | Menghubungkan entri untuk penemuan. Skor kemiripan hanya membantu menemukan kandidat. |
| Judul tersimpan | `SavedTitleId`, disimpan sebagai `LibraryItem.id` | Menjaga referensi pribadi saat sumber utama berubah. Alias membantu menemukan entri lama. |
| Posisi chapter | `sourceId`, `mangaId`, `chapterId` | Menghubungkan posisi halaman ke chapter yang tepat. Nomor chapter bisa kosong atau berulang. |

Gunakan [fungsi pembentuk identitas](../src/shared/lib/canonical-identity.ts) dan [rekonsiliasi Library](../src/shared/lib/library-identity.ts) sesuai konteks. Hindari membangun ulang kunci dengan pemisah buatan. Sebagian kunci lama tetap dibaca untuk kompatibilitas.

## Contoh pergantian sumber

Pembaca menyimpan judul dari sumber A dan berhenti pada chapter 12 halaman 8. Sumber B menyebut sebuah prolog sebagai chapter 1. Walau A dan B terverifikasi memuat karya yang sama, chapter bernomor 12 bisa berisi materi berbeda.

1. Gunakan bukti hubungan karya untuk menawarkan sumber B. Pertahankan ID judul tersimpan dan akses melalui tautan lama.
2. Bila posisi tidak dapat dipetakan, biarkan pembaca memilih chapter di B. Jangan menyalin halaman 8 secara otomatis.
3. Simpan posisi B terpisah. Saat kembali ke A, gunakan progres A. Perubahan sumber sementara tidak boleh diam-diam mengganti sumber utama.
4. Jika pembaca menyatakan kedua entri berbeda, hormati keputusan itu pada pengelompokan berikutnya.

## Keputusan pribadi dan bukti katalog

[Keputusan identitas pribadi](../src/shared/lib/library-identity-overlay.ts) mencatat kelompok, sumber utama, pasangan yang ditolak atau dipisahkan, serta saran yang disembunyikan. Operasi tersebut dapat mengubah pengelompokan yang terlihat tanpa menulis ulang riwayat asli. Keputusan seorang pengguna tidak boleh masuk ke katalog bersama.

Untuk akun, baca dokumen tunggal `users/{uid}/preferences/libraryIdentity` dari server. Penulisan transaksional membandingkan revisi yang diharapkan dan memeriksa pemilik. Bila revisi sudah berubah, muat keputusan terbaru sebelum mencoba lagi. Pisahkan keadaan tamu, akun lama, dan akun baru. [Tes isolasi dan konflik](../src/shared/lib/__tests__/library-identity-overlay.test.ts).

## Posisi terbaru dan pencapaian tertinggi

Riwayat membaca ulang boleh memperbarui posisi terakhir tanpa menurunkan pencapaian tertinggi. [Aturan penyimpanan riwayat](../src/shared/lib/history-retention.ts) mempertahankan hingga 512 catatan terperinci dan dapat menyimpan ringkasan posisi terbaru serta pencapaian tertinggi per judul di luar batas tersebut. Gunakan `progressPercent` untuk chapter dan `seriesProgressPercent` untuk kemajuan judul bila tersedia.

[Penentu chapter lanjutan](../src/shared/lib/chapter-continuity.ts) mencari ID stabil dalam daftar terbaru dahulu. Di bawah 95% tetap pada chapter itu. Mulai 95%, hanya maju ke tetangga yang lebih baru bila tersedia dan tidak terkunci. Jika daftar berubah dan ID tidak ditemukan, pertahankan ID lama. Ambang ini berlaku untuk pemilihan lanjutan, terpisah dari tanda selesai.

## Uji sebelum mengubah rekonsiliasi

- Dua karya dengan judul sama tetapi bukti identitas bertentangan.
- Dua sumber karya yang sama dengan urutan chapter berbeda dan progres masing-masing.
- Baca ulang pada perangkat kedua, lalu gabungkan posisi baru dengan pencapaian yang lebih tinggi.
- Pemisahan, pembatalan, perubahan sumber utama, dan pemulihan cadangan lama.
- Pergantian akun ketika permintaan atau aksi **Batalkan** masih tertunda.

Lihat [tes progres lintas sumber](../src/shared/lib/__tests__/library-identity-progress.test.ts), [tes deduplikasi](../src/shared/lib/__tests__/library-deduplication.test.ts), dan [tombol simpan](../src/components/komik/bookmark-button.tsx).
