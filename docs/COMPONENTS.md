# Memilih komponen antarmuka

[Dokumentasi](README.md) · [Desain](DESIGN.md) · [Pengujian](TESTING.md)

Mulai dari tugas pengguna. Jika beberapa halaman membutuhkan perubahan yang sama, periksa komponen bersama dan semua pemanggilnya sebelum menambah variasi lokal.

## Kartu komik

[**MangaCard**](../src/components/komik/card/manga-card.tsx) menghubungkan judul ke navigasi, pilihan sumber, dan aksi simpan. [MangaCardLayout](../src/components/komik/card/manga-card-layout.tsx) menyusun sampul, judul, metadata, peringkat, dan aksi untuk semua varian. Gunakan [MangaGrid](../src/components/komik/manga-grid.tsx) agar lebar kolom mengikuti jenis kartu.

| Kebutuhan | Komponen atau varian | Tata letak |
| --- | --- | --- |
| Katalog standar | `variant="grid"` atau [ShelfCard](../src/components/komik/card/shelf-card.tsx) | 2, 3, 4, lalu maksimal 5 kolom. |
| Daftar horizontal | `variant="list"` atau [CompactCard](../src/components/komik/card/compact-card.tsx) | Satu kolom, dua mulai `lg`. Nilai preferensi daftar pada grid adalah `compact`. |
| Peringkat | [Populer](../src/features/popular/components/popular-page-view.tsx) | Gunakan properti `rank` untuk nomor urut pada kedua mode. |
| Tren metadata eksternal | [Halaman Populer](../src/features/popular/components/popular-page-view.tsx) | Gunakan tata letak bersama tanpa membuat identitas sumber baca palsu. |
| Komik Serupa | [Rekomendasi](../src/features/catalog-detail/components/manga-recommendations.tsx) | Kartu grid selebar 180 piksel dalam baris yang bisa digeser. |
| Lanjut Baca | [HistoryCard](../src/components/komik/card/history-card.tsx) | Varian progres dengan posisi, konteks chapter, dan aksi melanjutkan. |
| Jadwal Mingguan | [UpdateCard](../src/features/updates/components/updates-list.tsx) | Varian `schedule` menempatkan pilihan hari dan aksi baca di bawah sampul serta informasi chapter. |
| Lima besar di Beranda | [LeaderboardRow](../src/components/komik/card/leaderboard-row.tsx) | Baris ringkas khusus daftar peringkat pendek. |

Pertahankan rasio sampul 3:4 pada kartu katalog. Batasi judul hingga dua baris di grid dan tiga baris di daftar horizontal. Tampilkan judul lengkap di halaman detail dan pertahankan nama lengkap pada tautan. Letakkan informasi sumber dan chapter langsung di bawah judul. Uji rating, tanggal, atau sinopsis yang kosong. Cocokkan juga [kerangka pemuatan](../src/components/komik/manga-card-skeleton.tsx).

Pisahkan tautan utama dan [tombol pita](../src/components/komik/bookmark-button.tsx). Menyimpan judul tidak boleh membuka halaman detail. Saat memilih banyak judul di [Koleksi](../src/features/library/components/collection-tab.tsx), pertahankan perilaku pemilihan. Uji pembatalan setelah pergantian akun dan setelah penyimpanan baru.

## Kontrol, panel, dan dialog

| Tujuan | Gunakan | Periksa |
| --- | --- | --- |
| Aksi teks atau ikon | [Button](../src/components/ui/button.tsx), [IconButton](../src/components/ui/icon-button.tsx) | Nama yang bisa dibaca pembaca layar, fokus, keadaan dinonaktifkan, dan target sentuh. |
| Memilih satu nilai | [SegmentedControl](../src/components/ui/segmented-control.tsx) | Indikator pilihan, sudut, dan label panjang. |
| Mengganti isi panel | [Tabs](../src/components/ui/tabs.tsx) | Kaitkan tab aktif ke panel dan pertahankan navigasi keyboard. |
| Filter katalog | [UnifiedFilterDrawer](../src/components/shared/unified-filter-drawer.tsx), [FilterDrawerShell](../src/components/ui/filter-drawer-shell.tsx), [FilterChip](../src/components/ui/filter-chip.tsx) | Pilihan sementara, tombol Batal dan Reset, baris genre terakhir, serta fokus setelah ditutup. |
| Menu kontekstual | [DropdownMenu](../src/components/ui/dropdown-menu.tsx) | Batasi gulir di isi menu dan beri ruang untuk ekornya. |
| Konfirmasi atau pencarian | [Dialog](../src/components/ui/dialog.tsx), [Command](../src/components/ui/command.tsx) | Fokus awal, `Tab`, `Esc`, tombol tutup, dan kembalinya fokus ke pemicu. |
| Daftar kosong | [EmptyState](../src/components/states/empty-state.tsx) | Ikon mewarisi warna stempel. Beri satu tindakan yang membantu pembaca melanjutkan. |

## Susunan halaman

[AppShell](../src/components/chrome/app-shell.tsx) mengatur ruang konten dan navigasi. [Konfigurasi navigasi](../src/shared/config/nav.ts) menjadi acuan tujuan untuk [sidebar](../src/components/chrome/desktop-rail.tsx) dan [bilah ponsel](../src/components/chrome/bottom-dock.tsx). Pastikan tautan langsung dan tombol kembali tetap membawa pembaca ke konteks yang tepat.

[Pengaturan](../src/features/settings/components/settings-view.tsx) memakai satu kolom isi dan indeks kategori. Pada desktop, periksa posisi indeks setelah menggulir. `overflow-x: hidden` pada pembungkus dapat membentuk area gulir baru dan memutus perilaku `sticky`. Pertahankan `overflow-x: clip` pada pembungkus yang hanya perlu memotong luapan mendatar.

Gunakan [halaman detail](../src/features/catalog-detail/components/manga-detail-view.tsx) untuk aksi judul dan [ChapterRow](../src/components/komik/chapter-row.tsx) untuk entri daftar. Panel luar memberi bingkai. Setiap baris cukup memakai pemisah tipis, status, serta kontrol unduh jika didukung.
