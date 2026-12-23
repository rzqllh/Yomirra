# Riwayat perubahan Yomirra

[Panduan pembaca](docs/USER_GUIDE.md) · [Dokumentasi](docs/README.md) · [Kontribusi](CONTRIBUTING.md)

## Unreleased · Penjelajahan, Mode samaran, dan Library

- **Jelajah dan Pencarian cepat:** Jelajah menampilkan satu katalog aktif, dan kueri yang dikosongkan tetap kosong setelah kembali dari detail. Pencarian cepat mengikuti sumber Jelajah yang aktif dan menggulirkan hasil di dalam area layar saat keyboard muncul.
- **Menu profil dan notifikasi:** **Mode samaran** di menu profil menjeda pencatatan riwayat, progres, dan statistik bacaan. Notifikasi memakai tampilan yang sama dan dapat ditutup tanpa menutup menu akun di bawahnya.
- **Library dan pengelolaan sumber:** **Buka detail komik** pada menu riwayat membuka detail komik dari sumber yang tersedia. Jika tidak ada sumber yang dapat dibuka, pemilihan atau pemulihan sumber tetap tersedia melalui katalog judul tersimpan. Riwayat baca dan posisi lanjut baca tetap tersimpan.
- **Kelola sumber dan Gabungkan judul:** Keduanya terbuka sebagai panel bawah tanpa menghapus data. Tombol **Gabungkan judul** hanya tampil saat masih ada kandidat yang memenuhi syarat, dan progres baca tetap dipertahankan.
- **Kompatibilitas:** Pengujian otomatis mencakup browser Chromium dan WebKit dengan ukuran layar ponsel. Pengujian pada perangkat iPhone fisik belum dilakukan.

## 18 Desember 2026 · Membaca, pembaruan, dan akses offline

- Kontrol pembaca mengikuti warna kanvas. Pratinjau di Pengaturan memperlihatkan latar di bawah gambar, dan daftar chapter langsung menuju chapter yang sedang dibaca.
- Kartu di katalog, Library, dan Lanjut Baca memakai tata letak bersama. Judul panjang diringkas di kartu dan tampil lengkap di detail. Navigasi ponsel dan tinjauan penggabungan judul diperbarui.
- Jadwal dan Pengaturan dapat melanjutkan sisa pemeriksaan setelah jeda server. Aplikasi terpasang menyiapkan halaman Unduhan untuk dibuka kembali tanpa jaringan.
- Pemantauan memeriksa respons layanan, kesiapan aplikasi terpasang, dan hasil pemeriksaan gambar. Panduan dan formulir publik menjelaskan cara melaporkan masalah tanpa mengungkap identitas sumber pihak ketiga.

## 17 Desember 2026 · Dokumentasi publik

- Panduan pembaca kini menjelaskan cara memilih sumber, menyaring genre, dan melanjutkan bacaan.
- [Panduan pindah perangkat](docs/READING_DATA.md) membedakan isi cadangan, sinkronisasi akun, dan gambar offline. [Pemecahan masalah](docs/TROUBLESHOOTING.md) mengurutkan langkah dari pemeriksaan yang tidak menghapus data.
- Panduan kontributor mencakup penyiapan lokal, kartu bersama, cakupan katalog, identitas judul, skema penyimpanan, dan pengujian terisolasi.

## 16 Desember 2026 · Tampilan dan navigasi

- Pengaturan menyediakan empat pilihan permukaan, lima warna tinta, pengurangan gerak, dan posisi tombol Cari. Lima kategori memisahkan akun, tampilan, membaca, pembaruan, serta penyimpanan.
- Bilah ponsel memisahkan Cari dari empat tujuan utama. Pembaca bisa menggeser jari untuk berpindah dan menyentuh bilah yang mengecil untuk membukanya kembali.
- Kartu katalog dan peringkat memakai tata letak bersama. Komik Serupa dapat digeser mendatar. Kontrol genre menjelaskan pilihan **Harus semua** dan **Salah satunya** untuk penyertaan serta pengecualian.
- Indeks Pengaturan tetap terlihat saat menggulir di desktop. Sudut tab dan penanda aktif diselaraskan. Perbaikan juga mencakup kontras ikon, navigasi keyboard, dan gerak kartu.
- Batas versi dependensi transitif `semver` diperbarui untuk [GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6). [Perubahan kode](https://github.com/rzqllh/Yomirra/compare/42b8e9c8...990dff7a).

## Arsip perubahan sebelumnya

Entri berikut mempertahankan tanggal, istilah, dan status saat dicatat. Gunakan [indeks dokumentasi](docs/README.md) untuk petunjuk versi saat ini.

## Unreleased — Filter katalog dan interaksi drawer (2026-12-02)

- Cari dan Jelajah: genre tiga keadaan (include, exclude, netral), operator Include AND/OR dan Exclude AND/OR independen, label pilihan aktif, dan reset eksplisit.
- Pertahankan intent hard filter saat metadata sumber berubah. Normalisasi label dan ID native tanpa membuang tag gabungan yang berbeda; laporkan cakupan parsial untuk facet atau sumber yang belum dapat dipastikan.
- Pertahankan pilihan filter saat pindah halaman; halaman upstream yang kosong tetap dapat dinavigasi bila halaman berikutnya tersedia. Ini bukan jaminan setiap halaman penuh atau seluruh katalog telah diindeks.
- Prioritaskan search bar pada toolbar, rapikan jarak dan safe area filter drawer, serta gunakan drag handle pada drawer chapter/settings Reader.
- Remediasi dependency transitif `websocket-driver` 0.8.1, `websocket-extensions` 0.3.0, dan `minimatch` 11.0.8 tanpa menonaktifkan audit.
- [PR #183](https://github.com/rzqllh/Yomirra/pull/183) telah digabung ke main; [CI untuk head teruji](https://github.com/rzqllh/Yomirra/actions/runs/46784412683) lulus. Cakupan live masih terbatas; lihat [kontrak dan matriks filter](docs/CATALOG_FILTERS.md). Independent QA dan verifikasi production bukan bagian dari klaim kelulusan CI ini.

## Unreleased — Library dan navigasi katalog

- Satukan bookmark yang terverifikasi sebagai judul yang sama. Pertahankan tautan lama, koleksi, pilihan sumber utama, dan progres tiap sumber.
- Buka detail judul tersimpan saat sumber utama nonaktif. Tampilkan sumber alternatif yang sudah terverifikasi dan sediakan pencarian kandidat bila diperlukan. Tampilkan chapter terbaru saat data tersedia untuk sumber dan judul yang cocok.
- Pulihkan katalog asal saat kembali dari detail. Pertahankan tautan kembali ke judul tersimpan saat berpindah chapter di Reader. Letakkan judul dan aksi baca di atas sinopsis pada detail desktop, lalu coba URL sampul alternatif jika URL sebelumnya gagal.

## Unreleased — UX audit follow-up

- Constrain shared menus to available viewport space, expose selected options as radio items, wrap long labels, and improve visible focus and horizontal-scroll affordances.
- Search reader chapters by trimmed number or title, show result counts and sorting, clarify source/status labels, and keep notification content scrollable.
- Reserve bottom-dock scroll clearance for Help links and add browser coverage for compact settings menus, expanded Help, and installation-guide focus return.

- Keep onboarding actions reachable on short screens and expose installation on touch devices; separate nested installation-guide keyboard handling.
- Stop reader page buttons at image boundaries; preserve chapter navigation through existing chapter controls and gestures/keyboard.
- Correct Popular filter semantics, today's schedule marker, reader theme labels, account focus, source-error help copy, and offline-clear availability for pending or small cached downloads.
- Reconcile historical tracker claims with incomplete acceptance evidence; see `docs/revamp/EXECUTION_LOG.md`. No claim that all 88 audit tickets are complete.
## Unreleased — Public documentation

- Susun ulang README dan indeks dokumentasi berdasarkan kebutuhan pembaca, contributor, dan maintainer; tambahkan panduan penggunaan serta bantuan/FAQ.
- Jelaskan perbedaan unduhan ZIP dan offline PWA, batas penyimpanan/sinkronisasi/cadangan, pemulihan sumber, dan laporan bug yang menjaga data pribadi.
- Selaraskan quickstart, perintah sekali jalan Vitest, versi stack, kontrak adapter, serta dokumentasi Redis dengan implementasi. Perubahan ini hanya dokumentasi; tidak merilis fitur atau membuktikan kesiapan layanan/perangkat.

## Unreleased — Final stabilization

- Runner staging drill diperkeras: fail-closed dengan penolakan domain/alias produksi, pembatalan streaming per-chunk saat melewati batas 25 MiB, batas waktu request adaptif terhadap deadline 15 menit, serta strict nonzero exit codes.
- Continuous Reader menghitung penyelesaian chapter terakhir berdasarkan ujung konten komik terukur (`checkComicEndReached`) dengan toleransi 48px dan guard webtoon strip panjang 10.000px tanpa auto-complete prematur saat mount.
- Penambahan Edge CDN Cache-Control headers (`s-maxage=604800`) untuk aset statis berat (`apple-icon.png`, `icon.png`, `/covers/`, `favicon.ico`) untuk meredam Fast Origin Transfer ke Vercel edge network.
- Catatan stabilisasi historis merangkum 18 temuan. Label `LOCAL_VERIFIED` di laporan saat itu hanya mencakup pemeriksaan lokal. Lihat [arsip rekonsiliasi dokumentasi 8 November 2026](https://github.com/rzqllh/Yomirra/blob/990dff7a889705e103163a8aac624a3c9721b539/docs/handoff/public-documentation-refresh.md).
- Pertahankan status baca perangkat saat menggabungkan cadangan dengan alias identitas judul berbeda; prioritaskan ID tetap atas alias lama sebelum menyelesaikan konflik status.
- Batasi permintaan halaman dinamis per instance. Kuota sensitif mencatat counter dan masa berlaku dalam satu operasi Redis.
- Batasi payload sesi admin dan pekerjaan AI bersamaan. Perketat validasi alamat upstream dan kirim kunci Gemini melalui header.
- Wajibkan email Firebase terverifikasi untuk akses admin melalui allowlist.
- Batasi waktu perintah Redis, tutup koneksi tanpa respons, dan cegah replay otomatis perintah yang belum menerima balasan.
- Batasi ukuran request dan pekerjaan embedding Search Intelligence. Pertahankan hasil leksikal ketika kapasitas embedding penuh.
- Pulihkan kontras pilihan tema, navigasi desktop, dan teks saat splash. Selaraskan nama aksesibel tombol pencarian desktop dengan labelnya. Patch advisory produksi pada dependensi Next.js, Firebase, dan Serwist. Perbarui Vitest dan dependensi tooling terkait.

- Kurangi aset publik yang diunduh saat memasang PWA. Reader mode halaman memuat chapter berikutnya saat navigasi.
- Batasi ukuran payload pencarian terkait dan rating batch. Hormati jeda upstream untuk mengurangi permintaan berulang saat provider membatasi akses.
- Pisahkan liveness proses dari kesiapan Redis. Readiness membatasi probe berulang per instance dan tetap menampilkan kegagalan Redis.
- Validasi relasi chapter dan judul sebelum meminta halaman Reader. Batasi prefetch pada metadata chapter berikutnya.
- Batasi waktu kerja rating batch dan pembacaan manifest kustom. Pisahkan cache sumber terdaftar dan manifest eksternal.
- Batasi cache offline untuk dokumen aman dan gambar raster. Pertahankan unduhan raster yang sudah tersimpan dan perbarui URL lama saat antrean dilanjutkan.
- Baca chapter berklasifikasi aman langsung dari halaman Unduhan saat offline. Buka Unduhan sekali ketika online agar shell tersimpan. Untuk unduhan lama, buka chapter melalui Reader online agar klasifikasi dapat diperiksa.
- Selaraskan komponen navigasi dan menu dari YOM-01 hingga YOM-03. Q138 tetap nonaktif.
- Tampilkan label Pengaturan secara utuh pada layar sempit dan letakkan pilihan bahasa serta interval di bawah labelnya.
- Perbarui Next.js, Firebase, Serwist, Zod, dan dependency terkait untuk menutup advisory runtime. Tambahkan smoke browser dari build production dan pemantauan health yang dapat diaktifkan setelah akses provider pulih.

## Unreleased — Production stabilization

- Batasi permintaan publik per instance, bagikan pekerjaan source yang sedang berlangsung, dan beri jeda pemulihan setelah upstream gagal berulang. Otorisasi dan kuota operasi berbiaya tetap memerlukan Redis.
- Pencarian terkait dan rating batch mengembalikan hasil yang tersedia saat cache atau provider gagal. Sumber yang membutuhkan perbaikan tampil di **Under Maintenance** dan dapat kembali setelah lulus pemeriksaan.
- Reader memprioritaskan gambar yang terlihat, melanjutkan antrean saat pembaca melompat jauh, dan mengikuti zoom bawaan browser.
- Selaraskan dock dan efek kaca, tingkatkan hierarki tema terang, serta rapikan onboarding, detail komik, dan status chapter.
- Tempatkan pemberitahuan katalog di bawah hasil, sediakan fallback cover yang gagal dimuat, dan nonaktifkan code generation Zod di browser. CSP tetap Report-Only selama validasi.

## Unreleased — Redis read containment dan bottom dock (5 November 2026)

- Cache publik membatasi Redis `GET` berulang melalui near-cache maksimal 10 detik dengan batas kapasitas, timeout fencing, dan invalidasi ketika hasil pencarian error atau admin melakukan flush.
- Pembacaan override source dideduplikasi hanya selama server render; lookup domain disimpan singkat, dengan kemungkinan jeda hingga 10 detik antarinstance. Ketentuan durability untuk mutation tetap fail-closed.
- Bottom dock mobile memakai radius `full` hanya untuk kapsul, tombol Search, dan tab aktif; padding diturunkan dari tinggi 56px, target 44px, dan border 1px.
- Dokumentasi membedakan status Preview tanpa Redis dari kesehatan kuota Production. Penyebab eksternal lonjakan command 3 November masih belum terbukti.




## Unreleased

- Catalog: when one eligible provider remains, its card opens that provider's exact detail and aligns one-tap bookmark provenance; 2+ providers keep explicit selection, while no eligible provider disables invalid detail navigation (CAT-15, PR #99).

- **Draft integration (PRs #74–#77):** Reader milestone/cursor correctness, failure-aware completion, truthful end state, canonical PWA reading shortcut, and Q84 250 ms debounce. Keep legacy data intact; hardware and cross-device verification remain release gates.

- **Draft Q90:** Explicit next-chapter navigation marks completion only when all images decoded successfully, with no failed pages; retain final-page cursor, and keep navigation non-blocking.

- **Draft fix Q52/Q63/Q75:** Jangan memajukan milestone ketika chapter sekadar dibuka; prioritaskan progres halaman yang tercatat dalam Lanjut Baca, promosikan milestone Rak Buku hanya setelah ada progres nyata dengan pembanding konservatif, pertahankan milestone legacy, dan tambahkan regresi Reader. Perbaiki juga penyimpanan cursor mode paged agar jumlah halaman tidak disalahartikan sebagai offset. Completion berbasis validasi seluruh halaman dan integrasi perangkat nyata tetap pekerjaan terpisah.

- Pulihkan hanya history yang belum berhasil dihapus di cloud; lindungi progres dan intent delete baru saat operasi bertumpuk.
- Jalankan batch full sync berurutan dan tandai migrasi legacy per akun setelah seluruh commit berhasil.
- Gunakan tombol pencarian Beranda dengan label keyboard sesuai platform; ganti assertion rail buatan dan fixture e2e lama dengan kontrak komponen serta history v2.
- Tambahkan formulir laporan hak konten publik dan panduan privasi laporan. Pertahankan bukti acceptance serta keputusan docs lama tanpa menganggap intake, CI, atau studi desain sebagai persetujuan hukum/perangkat.

- Batasi detail history ke 512 entri; pertahankan ringkasan resume dan milestone tiap judul tanpa TTL otomatis.
- Ikat penulisan dan penghapusan history ke akun asal; pertahankan progres lokal saat sinkronisasi gagal.
- Pertahankan identitas judul, milestone, dan referensi koleksi dalam backup/restore; cegah duplikasi saat merge berulang.
- Hapus batas impor library 1.000 judul; pertahankan batas berkas 10 MB dan catat versi aplikasi aktual.
- Periksa ulang gambar dalam Cache Storage saat resume dan sebelum unduhan ditandai selesai.
- Selaraskan panduan publik dan tracker dengan batas verifikasi. Pengujian Firebase dua perangkat serta iOS/iPadOS nyata tetap terpisah.

Perubahan penting Yomirra dicatat di sini. Changelog hanya memuat fitur dan perubahan yang sudah masuk ke repository; eksperimen internal dan rencana masa depan tidak diperlakukan sebagai fitur rilis.

## [Unreleased] — Production hardening after 2.3.1 (2026-10-29)

- **PR #59, merged to main:** Fix Rak Buku optimistic rollback so failed asynchronous saves/deletes cannot overwrite unrelated or newer local changes. Serialize writes per saved-title identity, scope them to account ownership, and keep guest deletions local.
- **Data retention:** Remove automatic eviction of saved titles above 1,000 items and the corresponding destructive Firestore tombstones. A personal library is not a cache.
- **Cloud merge Q64/Q127:** Record domain-specific committed writes rather than infer from local counts. After a partially committed multi-batch merge, require a fresh cloud snapshot and renewed user confirmation before retrying.
- **Feedback and reliability:** Distinguish optimistic local bookmark changes from confirmed cloud success. Align splash-screen regression tests with the two-second fail-open behavior.
- **Verification:** GitHub Actions PR run #468 passed TypeScript, ESLint (0 errors, 508 warnings), 217 Vitest files / 1,436 tests, and the production build. The merged SHA `e82ab45` was deployed to Vercel production as READY on 2026-10-29.
- **Outstanding verification:** Real iPhone/iPadOS installed-PWA tests, BrowserStack hardware tests, end-to-end production Firebase recovery, individual Q1–Q175 evidence review and external legal/content-rights clearance are not independently completed. CI/deployment status is not a claim that these gates passed.

## [2.3.1] - 2026-10-28

### Hardening Sinkronisasi & Atomicity Firestore (Q64 & Q127)

- **Sequential Atomic Batch Committer:** Menggantikan konkurensi `Promise.all(commits)` tanpa koordinasi dengan `commitMergedDataSequentially()`. Setiap batch dibatasi maksimal 400 mutasi, dijalankan secara sekuensial dengan retry backoff eksponensial (3x), dan mencatat recovery journal ke `localStorage` (`yomirra_merge_recovery_<uid>`) untuk pemulihan kegagalan parsial (`PartialBatchCommitError`).
- **Milestone Comparator Terstruktur (Q52 & Q63):** Menghilangkan perbandingan cacat `Math.max(idx, parsedNum)` antar-metrik yang tidak setara. Nomor chapter diparse dan dibandingkan secara numerik (termasuk chapter desimal seperti 10.5 vs 10). Perbandingan ordinal index hanya diizinkan untuk sumber yang identik, dan chapter non-numerik lintas-sumber diselesaikan secara aman menggunakan timestamp terbaru.
- **Fail-Closed Verifiable Backup pada Cloud Replace:** Penimpaan cloud replace mewajibkan verifikasi baca-ulang langsung atas backup sesi tamu di `localStorage` sebelum eksekusi dilanjutkan; jika verifikasi gagal, mutasi cloud dibatalkan secara total.
- **Isolasi Transisi Akun Monotonik:** Menambahkan counter generasi `authTransitionSeq` pada koordinator autentikasi agar snapshot cloud yang in-flight saat pergantian akun atau logout otomatis diabaikan tanpa mencemari UID baru.

### Standardisasi Struktur Header Desktop & Mobile Parity

- **Restorasi Banner Header Desktop:** Menghapus `hideDesktop` yang sebelumnya menonaktifkan header visual di desktop pada Populer, Library, Rak Buku, Sumber, Unduhan, Pengaturan, dan Pencarian. Setiap halaman kini memiliki struktur hierarki visual yang konsisten: badge ikon beraksen, judul halaman tegas (`h1`), dan subjudul deskriptif.
- **Penataan Aksi Desktop:** Memindahkan tombol utilitas (seperti "Hapus semua" pada Unduhan dan "Kembali ke pengaturan" pada subview Cadangan) ke dalam slot `desktopActions` di banner header, menghilangkan duplikasi baris kontrol yang terpisah.
- **Sinkronisasi Skeleton Loading:** Menyelaraskan seluruh skeleton loading (`popular-skeleton`, `library-skeleton`, `bookmark-skeleton`, serta loading Sumber, Unduhan, Pengaturan, dan Pencarian) dengan struktur header aktual untuk mencegah cumulative layout shift (CLS).

### Visual & UX Revamp — Japanese-Modern Calm Chrome, Beranda State Hierarchy & Parity Closeout (Slice 20)

- **Calm Glass Chrome:** Menghilangkan `box-shadow` pada `.yomirra-chrome` sesuai arsitektur liquid glass yang disetujui (translucent canvas, subtle hairline border, medium backdrop blur, zero drop shadow).
- **Beranda State Hierarchy:**
  - **Returning Reader:** Mengeliminasi hero box promosi 215px dan kolase cover acak. Mempromosikan Lanjut Baca langsung ke bagian atas di bawah baris pencarian terpadu, menyajikan milestone pembacaan aktual (Q52 & Q63), track progres 4px, dan CTA 1-tap langsung ke reader.
  - **Zero-History Reader:** Menghilangkan tampilan Lanjut Baca kosong; langsung menyajikan Discovery (Sorotan & Peringkat per Sumber) dengan baris pencarian terpadu dan panduan Rak Buku kontekstual. Akun yang diautentikasi dengan 0 riwayat tidak lagi diklasifikasikan secara keliru sebagai returning reader.
  - **Unified Search Bar:** Menghilangkan kolase cover acak dan tombol oranye ganda pada hero; menerapkan input pencarian terpadu tunggal 46px dengan badge shortcut `⌘K` dan responsivitas penuh terhadap Fitts's Law.
- **Guest-to-Account Merge Engine & Fail-Closed Safety (Q64):**
  - Mengubah kontrak `executeGuestMerge()` sehingga commit batch ke Firestore bersifat wajib dan harus diverifikasi berhasil sebelum state lokal diterapkan atau pengakuan sukses ditampilkan.
  - Memusatkan koordinasi autentikasi ke singleton module coordinator (`use-auth.ts`) untuk mencegah alur bersaing saat transisi akun, serta mengisolasi auto-sync, manual sync, dan listener real-time `onSnapshot` selama peninjauan merge berlangsung.
  - Menegakkan prinsip fail-closed saat pengambilan snapshot cloud gagal: kepemilikan lokal tidak diambil alih, status tamu lokal tetap aman, sinkronisasi diblokir, dan dialog menyediakan opsi Coba Lagi atau Batalkan Masuk Akun.
  - Menghitung resolusi milestone Q52 menggunakan `parseChapterNumber` terverifikasi (bukan sekadar ordinal numerik), mempertahankan kursor aktif bacaan mandiri (Q63) dan status completion, serta membuat cadangan sesi tamu lokal yang dapat dipulihkan (`restoreGuestBackup()`) sebelum eksekusi Cloud Replace.
- **Honest Sync Diagnostics & Write Separation (Q127):**
  - Memisahkan secara ketat pencatatan jumlah item yang baru di-commit (`successfulWriteCount`) dari item yang sudah ada dan terverifikasi di cloud (`verifiedReadCount`), menghilangkan klaim sukses palsu atas pembacaan lokal.
  - Mengisolasi riwayat diagnostik sinkronisasi per UID pengguna aktif dan mereset total state diagnostik saat pergantian akun maupun logout untuk mencegah kebocoran data antar-pengguna.
- **Typography & Character Integrity:** Memperbaiki karakter separator bullet yang terkorupsi pada komponen Sorotan dan Lanjut Baca.

### Dokumentasi & Penyelarasan Terminologi Publik

- Menetapkan identitas publik aplikasi sebagai web reader “Komik” dengan tetap mempertahankan klasifikasi manga, manhwa, manhua, dan jenis komik lainnya.
- Memperjelas bahwa dukungan format dan gaya penyajian dibatasi pada kemampuan masing-masing sumber (source) serta fitur yang didukung oleh reader Yomirra.
- Memperbarui disclaimer publik dengan frasa “dan jenis komik lainnya”.
- Menegaskan bahwa kontrak internal `Manga*`, `mangaId`, `chapterId`, dan rute publik `/manga/*` tetap dipertahankan tanpa perubahan untuk menjaga stabilitas arsitektur, deep link, dan bookmark.

### Reliability — Cloud Sync, Unduhan, dan Redis (8–9 Oktober 2026)

- **Cloud Sync ([PR #49](https://github.com/rzqllh/Yomirra/pull/49))** — Tombstone penghapusan Library/History mencegah item lama muncul lagi akibat full/realtime sync; listener canonical `libraryV2` menangani `removed`, operasi dikoordinasikan per UID, dan kegagalan sinkronisasi manual tidak lagi ditampilkan sebagai sukses.
- **Download Engine ([PR #50](https://github.com/rzqllh/Yomirra/pull/50))** — Menghentikan pemrosesan antrian kosong yang menjadwalkan timer berulang; pause/cancel/clear melepas timer, sedangkan URL legacy tanpa signature dapat disegarkan lewat endpoint halaman sumber tanpa menghapus gambar yang telah di-cache atau melemahkan proxy.
- **Redis rate limiting ([PR #51](https://github.com/rzqllh/Yomirra/pull/51))** — Readiness cold-start dan in-flight connection dipakai bersama pada request konkurensi, menunggu maksimal 2.500 ms untuk policy fail-closed, dan memberi ruang bagi retry ioredis. Policy publik fail-open melewati penantian ketika Redis belum siap dan kembali menegakkan counter/TTL pada koneksi ready.
- PR CI telah diverifikasi untuk perubahan tersebut. Real Redis serverless cold/warm/recovery, profiling timer browser, cross-device sync, serta Safari/PWA tetap memiliki gerbang manual terpisah. Kode merged bukan bukti otomatis semua smoke test lulus.


### Post-Restructure Architecture Cleanup

- Menetapkan `components/chrome`, `components/overlays`, `components/home`, dan `components/komik` sebagai ownership canonical tanpa mengubah public route `/manga/*` atau existing `Manga*` contracts.
- Menghapus duplicate implementation pada legacy `components/app` dan `components/manga`, duplicate skeleton, compatibility proxy, serta barrel tanpa consumer; test tetap menguji behavior yang sama melalui module canonical.
- Memindahkan contract report, admin, dan source-health yang dipakai browser ke shared modules agar Client Components tidak bergantung pada server implementation.
- Memastikan import graph runtime bebas cycle dan client-to-server implementation leak, lalu menyelaraskan dokumentasi publik dengan boundary final.

## [2.3.0] - 2026-10-05

### Release Readiness

- Menyatukan `GET /api/health` dan `GET /api/sources/health` pada functional source probe yang sama agar status live dan cached tidak lagi saling bertentangan.
- Menyaring detail error internal dari public health response serta membedakan status `slow`, `degraded`, dan `unavailable` secara konsisten.
- Membatasi worker Vitest untuk menghindari import-time contention dan timeout semu pada full suite di mesin multi-core.
- Membersihkan obsolete ESLint ignore, dead imports, dan lifecycle timer tanpa mengubah dependency runtime.

### Runtime Source Merger, Admin Kill-Switch & Health Probe Isolation

- Memperketat validasi `getRuntimeSources`: mencegah custom source menimpa ID built-in, mengabaikan record custom source yang malformed, serta menormalisasi ID secara konsisten.
- Menegakkan runtime admin kill-switch pada `SourceManager` untuk custom source dan built-in source dengan structured error `SOURCE_DISABLED`.
- Mempertahankan bypass diagnosa admin via `allowDisabled: true` pada health probe langsung, serta membatasi `probeAllSourcesHealth` hanya pada sumber yang aktif runtime.
- Menyediakan endpoint dinamis `GET /api/sources` berbasis `getRuntimeSources` dengan perlindungan rate limiting tanpa membocorkan kredensial rahasia server.

### Runtime Feature Flags & Operational Guards

- Menegakkan runtime guard untuk empat flag konfigurasi operasional:
  - `semanticSearchEnabled`: menonaktifkan call embedding Gemini saat false tanpa merusak pencarian leksikal, parsing tag, dan filter kanonikal.
  - `sourceFallbackAutoSwitch`: menghentikan peralihan sumber otomatis tanpa konfirmasi pengguna saat false, menahan pembaca pada sumber awal dengan instruksi manual hold.
  - `telegramAlertsEnabled`: mengontrol pengiriman notifikasi otomatis Telegram tanpa menghalangi tindakan pengujian manual dari Admin portal.
  - `dataSaverDefault`: menerapkan default preferensi hemat kuota pada level situs tanpa menimpa setting eksplisit pengguna (`user preference > site default > hardcoded fallback`).
- Mengaktifkan kembali toggle interaktif di tab Pengaturan Situs Admin setelah runtime guards dan pengujian lulus.

### Maintenance Mode Gate

- Menegakkan server-authoritative maintenance gate pada layout publik (`src/components/layout/maintenance-gate.tsx` & `maintenance-view.tsx`).
- Menampilkan halaman pemeliharaan ramah pengguna berbasis konfigurasi situs dengan pesan khusus dan branding Yomirra.
- Melewati rute operasional penting seperti `/admin`, webhook, dan health probes secara aman.
- Menerapkan arsitektur fail-safe: kegagalan membaca konfigurasi dari Redis tidak akan mengunci situs publik ke status maintenance.

### Admin Audit Trail

- Mengimplementasikan audit trail berbasis Redis bounded list (`admin:audit_log`) untuk melacak mutasi administratif berisiko tinggi.
- Mencatat aksi perubahan konfigurasi situs, aktivasi/deaktivasi sumber, pembuatan/pembaruan custom source, flushing cache sumber, dan penyelesaian laporan ops.
- Membersihkan payload metadata secara otomatis untuk menjamin tidak ada secret, token otentikasi, atau kredensial yang tersimpan di log audit.
- Menyediakan API `GET /api/admin/audit` terproteksi untuk memantau riwayat audit operasional.

### AI Text, OCR, Translation & Vision Foundations

- Membangun provider server-only Gemini (`src/server/lib/ai/ai-provider.ts`) dengan validasi timeout, rate limiting, pembatasan ukuran gambar (max 4MB), dan sanitasi input.
- Menyediakan endpoint API server-authoritative terisolasi:
  - `POST /api/ai/summary`: metadata ringkasan manga/chapter berbasis AI tanpa mengekspos API key ke browser.
  - `POST /api/ai/ocr`: ekstraksi teks balon komik berbasis tindakan eksplisit pengguna pada halaman tertentu dengan validasi format buffer gambar.
  - `POST /api/ai/translate`: alih bahasa teks manga bertarget eksplisit dengan pemisahan kegagalan OCR vs Translation.
  - `POST /api/ai/vision`: analisis layout dan deteksi panel/speech bubble berbasis AI vision terisolasi.
- Memastikan kegagalan layanan AI bersifat graceful dan tidak mengganggu alur membaca normal komik.

### Public Reader UX Stability

- Menyatukan header dan bottom dock mobile pada surface blurred-glass tanpa inset/shadow, memakai sticky/safe-area token bersama, serta mempertahankan native browser Back/Forward.
- Menstabilkan geometry Spotlight dan card saat synopsis, rating, chapter, atau metadata opsional tidak tersedia; fallback reader-facing tidak menampilkan raw exception, source ID, atau enum internal.
- Halaman Populer memakai mode `Gabungan` sebagai default dengan deduplikasi konservatif dan reciprocal-rank aggregation; mode `Per Sumber` mempertahankan urutan native masing-masing source.
- Jadwal Mingguan mengecualikan status selesai/dibatalkan sebelum manual release-day diterapkan, menandai hiatus dengan jelas, dan menjadikan `Baca/Lanjut` aksi utama.
- Detail komik menampilkan title header berdasarkan posisi hero melalui `IntersectionObserver`, memakai action rail empat item, serta membuka daftar chapter di sekitar chapter terakhir yang relevan.
- Pagination Library/Search disimpan pada URL sementara payload tetap berada di TanStack Query cache; filter Library tetap session-scoped sehingga Back kembali ke konteks sebelumnya tanpa menjadikan localStorage cache response besar.
- Halaman Sumber memisahkan health sistem dari preferensi penjelajahan dan memindahkan capability teknis ke detail sekunder.

### Home Editorial Opening Revamp

- **Compact Home Hero**:
  - Mengubah pembuka Beranda menjadi surface ringkas dengan heading `Mau baca apa hari ini?`, shared global-search entry, dan collage cover dekoratif yang stabil selama browser session.
  - Artwork Hero tidak memiliki skeleton dan kegagalannya tidak menghalangi heading/search.
- **Sorotan terbaru**:
  - Mengganti label kurasi yang menyesatkan menjadi `SOROTAN TERBARU` karena data berasal dari latest feed.
  - Memilih maksimal lima item dengan diversity pass satu item per sumber lebih dulu serta dedupe lintas sumber yang konservatif.
  - Menjaga card container stabil; autoplay 6 detik berhenti saat hover/focus/touch/document hidden dan nonaktif pada reduced motion.
- **Source-scoped Top 5**:
  - Menjaga ranking per sumber, menggunakan display name, memberi emphasis ringan pada rank #1, dan mempertahankan source context pada `Lihat semua`.
- **Home Loading Geometry**:
  - Menyatukan route loading, nested Suspense fallback, dan client hydration pada urutan Hero → Sorotan & peringkat → Lanjut Baca → Baru diperbarui.

### Page Frame & Discovery Consistency

- Menyatukan Beranda, Library, Rak Buku, Populer, Cari, Sumber, Unduhan, dan Pengaturan pada outer page frame/gutter yang sama; management/focused width dipindahkan menjadi inner `ContentLane` agar canvas tidak berubah ukuran antar-route.
- Menghapus desktop title banner yang redundan pada Sumber, Unduhan, dan Pengaturan sambil mempertahankan shared fixed mobile header.
- Mengganti CSS multi-column Pengaturan dengan dua stack desktop yang eksplisit dan hierarchy yang tetap deterministik saat collapse ke mobile.
- Menyatukan policy partisipasi sumber untuk Beranda/Library/Populer, memilih default Library dari sumber eligible pertama, dan mempertahankan Search sebagai scope independen.
- Search tetap mengabaikan toggle penjelajahan pengguna, tetapi tidak menawarkan sumber yang runtime-disabled, belum terpasang, tidak mendukung Search, unavailable, sedang diperbaiki, atau masih dalam pengembangan.
- Populer tidak lagi menghilangkan sumber pilihan secara diam-diam ketika feed gagal/empty; status sumber tetap terlihat secara compact.
- Loading state Sumber, Unduhan, Pengaturan, dan Populer mengikuti frame/column geometry final agar pergantian skeleton ke konten tidak mengubah lebar atau jumlah kolom utama.
- Merapikan safe inset collage Hero, sparse Spotlight composition, dan bottom density Top 5 tanpa menambah dependency visual baru.

### Accessibility Hardening

- Onboarding kini memakai modal semantics, focus containment, focus return pada seluruh exit path, serta reduced-motion handling yang eksplisit.
- Close/reset controls pada shared overlays, sheet, filter drawer, dan reader error mempertahankan baseline target sentuh 44px serta focus-visible styling yang konsisten.
- Contract test kontras diperluas untuk metadata dan semantic status pada tema gelap/terang dengan ambang WCAG AA untuk small text.
- Implementasi card-detail enrichment yang lebih baru di `main` tetap dipertahankan: request dibatasi, abort-aware, dan tidak digantikan oleh queue lama dari branch accessibility.

### Motion & Navigation Foundation

- **Semantic Motion System** (`src/shared/lib/motion/`, `src/components/motion/`):
  - Mengonsolidasikan duration, easing, spring, press feedback, layout transition, page transition, dan navigation-feedback timing ke semantic tokens bersama.
  - Menambahkan `AnimatedStateIcon` dan `PageTransition` dengan fallback `prefers-reduced-motion`.
  - Menambahkan boundary tunggal `MorphIcon` untuk Morphicons dan membatasi pasangan awal ke bookmark, grid/list, disclosure, dan playback tanpa mengganti identitas icon route/navigation.
- **Seamless Navigation Feedback** (`src/components/chrome/app-shell.tsx`, `src/shared/lib/navigation-intent.ts`):
  - Mempertahankan optimistic dock/rail selection saat intent dimulai, tetapi menunda progress bar 180 ms agar route cepat tidak mem-flash loading state.
  - Menghapus full-screen pending skeleton milik AppShell sehingga skeleton hanya dimiliki route `loading.tsx`, mencegah blank frame/double skeleton.
  - Menjadikan pathname completion sebagai cleanup utama; timeout 12 detik hanya recovery fallback.
- **Native Back/Forward & Focus Continuity** (`src/components/chrome/header.tsx`, `src/components/overlays/command-menu.tsx`):
  - Menghapus pathname-only manual scroll restoration agar browser/Next dapat memulihkan scroll Back/Forward secara native.
  - PageHeader memprioritaskan native history Back, sementara fallback tanpa history memakai replace.
  - Global search overlay yang tidak memiliki Radix trigger eksplisit mengembalikan focus ke elemen pemicu saat ditutup tanpa navigasi.
- **Route-shaped Loading Boundaries**:
  - Menyelaraskan Home loading state dengan hero/spotlight/continue-reading geometry dan menambahkan loading boundary untuk Account, Sources, serta Source Detail.
- **PWA/CSP Deployment Verification**:
  - Production Home/Account terverifikasi mengirim CSP report-only; public manifest dan Service Worker terlayani dengan content type yang benar.
  - Interactive Firebase popup + installed-PWA/iOS Safari smoke tetap menjadi gate terpisah sebelum CSP dapat dipertimbangkan untuk enforcement.

### P4 Backend, Entitlement, Admin Hardening, and AI (Phase 6)

- **Admin Auth & Security Hardening** (`src/server/lib/auth/admin-auth.ts`, `src/app/api/admin/session/route.ts`, `src/shared/__tests__/logger-security.test.ts`):
  - Menghapus fallback credential privileged dan hard-coded privileged identity dari production path; missing admin configuration sekarang fail-closed.
  - Browser admin menukar passkey dengan signed HttpOnly session berumur pendek, sementara raw passkey tidak disimpan di browser storage; mutation berbasis session memvalidasi same-origin request.
  - Menstandardisasi server-side authorization di seluruh admin API dan menambahkan redaction logger untuk authorization header, cookie, token, secret, passkey/password, API key, signature, dan signed URL.
- **Server Credential Isolation & Route Rate Limiting** (`src/server/lib/security/rate-limit.ts`, `src/app/api/sources/search/route.ts`, `src/app/api/proxy/image/route.ts`):
  - Memindahkan reusable privileged upstream credential ke konfigurasi server-only tanpa fallback literal; missing optional configuration gagal tertutup ketika request upstream dijalankan tanpa menggagalkan konstruksi registry source lain.
  - Menambahkan policy rate-limit bernamespace untuk admin mutation, admin operation mahal, public search, search intelligence, signed image proxy, dan laporan pengguna.
  - Mutation admin dan optional expensive compute fail-closed saat limiter tidak tersedia; public search dan image delivery memakai policy fail-open untuk menjaga availability.
  - Menambahkan response limit/reset headers, `Retry-After` pada rejection, trusted proxy-chain identity, serta regression test untuk 429/503 dan limiter availability behavior.
- **Browser Security & Error Disclosure** (`next.config.ts`, `src/components/ui/error-boundary.tsx`, `src/shared/__tests__/security-surface.test.ts`):
  - Menambahkan baseline `Content-Security-Policy-Report-Only` untuk Next.js, Firebase auth, HTTPS assets/connect, WebSocket, manifest, dan Service Worker sebelum policy diterapkan secara enforced.
  - Menghapus raw exception/upstream message dari generic public error surfaces serta generic admin API failure; detail diagnosis tetap disimpan melalui logging server yang disanitasi.
  - Mempertahankan digest/error-name/pathname yang tidak sensitif sebagai correlation signal dan menambahkan regression contract untuk CSP serta error-disclosure boundary.
- **Entitlement Foundation (Task 02)** (`src/shared/lib/entitlement.ts`):
  - Mengimplementasikan model kapabilitas Free vs Pro dengan proteksi ketat agar fitur gratis (membaca tanpa batas, pencarian penuh, multi-source switch, perpustakaan offline, sinkronisasi riwayat) selalu aktif dan tidak dapat didegradasi atau dikunci secara tidak sengaja.
  - Menyediakan gateway fitur Pro yang aman untuk fitur tambahan berbasis AI dan prioritas bandwidth.
- **Feature Flags Framework** (`src/shared/lib/feature-flags.ts`):
  - Menyediakan flag fitur modular dengan default aman dan dukungan override lingkungan server.
- **AI Infrastructure & Resilient Guardrails** (`src/server/lib/search/gemini-embeddings.ts`):
  - Mengunci penggunaan kunci API AI secara ketat di sisi server (tidak ada exposure di client bundle browser), dengan timeout jaringan 8 detik, caching hasil di Redis selama 7 hari, dan degradasi anggun (graceful non-AI fallback) saat kuota atau jaringan terputus.

### P3 Advanced Discovery (Phase 5)

- **Related Titles Discovery — Lexical & Metadata Baseline** (`src/server/lib/search/search-intelligence-service.ts`, `src/app/api/search/related/route.ts`):
  - Mengimplementasikan `metadataRelatedScore` berbasis author matching (bobot 0.35), format similarity (0.15), Jaccard genre overlap (0.35), dan lexical title similarity (0.25) sebagai baseline deterministik tanpa dependensi wajib pada model AI eksternal.
  - Endpoint `/api/search/related` diamankan dengan rate-limiting ketat (12 req/menit) dan input schema validation via Zod.
- **Smart Collections Engine** (`src/shared/lib/smart-collections.ts`, `src/shared/lib/__tests__/smart-collections.test.ts`):
  - Menyediakan derivasi koleksi pintar yang transparan dan berbasis aturan: `continue-reading`, `unread`, `recently-added`, `highly-rated`, `stale`, dan grouping format (`Manga`, `Manhwa`, `Manhua`) tanpa dependensi semantik hitam.
  - Memperhitungkan provenance `linkedSources` sehingga riwayat baca dari sumber sekunder tetap terakumulasi ke judul tersimpan.
- **Progressive Indexing & Vector Catalog Invalidation** (`src/server/lib/search/semantic-catalog.ts`, `src/server/lib/search/__tests__/semantic-catalog.test.ts`):
  - Penyimpanan katalog kanonikal persisten di Redis (`yomirra:search:catalog:record:*` dan index set `yomirra:search:catalog:index`) dengan TTL 90 hari.
  - Invalidation otomatis berbasis `embeddingTextHash` (SHA-256): jika metadata teks komik berubah, vektor embedding secara otomatis diperbarui.
  - Bounded resource cap: indeks dibatasi maksimal 1.200 record dengan eviction otomatis record terlama untuk mencegah kebocoran memori Redis.
  - Fail-safe resilience: seluruh operasi katalog Redis dibungkus safe try-catch sehingga kegagalan koneksi atau timeout Redis tidak pernah menggagalkan fungsi pencarian ataupun SSR.
- **Hybrid Lexical + Semantic Search Ranking** (`src/shared/lib/search-intelligence.ts`, `src/server/lib/search/search-intelligence-service.ts`):
  - Memastikan pencocokan leksikal yang tepat (exact/prefix match) selalu mempertahankan keunggulan mutlak atas recall semantik fuzzy.
  - Batas batching semantik serverless: maksimal 6 missing embeddings per query untuk membatasi konsumsi resource dan latensi komputasi.
- **Recommendation System Baseline** (`src/shared/lib/recommendations.ts`, `src/shared/lib/__tests__/recommendations.test.ts`):
  - Membangun profil rekomendasi pengguna berbasis bobot preferensi sumber dan format dari riwayat baca aktif, mengecualikan judul yang sudah pernah dibaca atau di-bookmark secara deterministik.

### P2 Search Intelligence Foundation (Phase 4)

- **Search Tag Parser & Filter Chips with Include/Exclude Semantics** (`src/shared/lib/search-intelligence.ts`, `src/components/search/search-tag-input.tsx`):
  - Menambahkan dukungan operator include (`#tag` / `+#tag`) dan exclude (`-#tag` / `!#tag`) pada ekspresi pencarian.
  - Memperbarui `candidateMatchesTags` sehingga tag dengan operator exclude menolak kandidat komik yang memiliki genre, format, atau status yang dikecualikan.
  - Menampilkan chip tag yang dapat dihapus (`removable chips`) dengan styling visual berbeda untuk tag pengecualian (merah/destructive) di `SearchTagInput`.
  - Plain-text resilience: tag yang tidak dikenali tetap dipertahankan sebagai teks pencarian biasa tanpa merusak input query.
- **Alias & Title Normalization Hardening** (`src/shared/lib/title-matcher.ts`):
  - Normalisasi otomatis untuk tag kurung sumber dan bahasa seperti `[Bahasa Indonesia]`, `(ID)`, `[Warna]`, `[Raw]`.
  - Normalisasi otomatis nomor season romawi (misal `Season II` -> `Season 2`) untuk mencocokkan sekuel secara deterministik.
  - Menjaga canonical identity (`canonicalKey`) tetap stabil dan terpisah dari fuzzy ranking.
- **Typo Tolerance & Short Query Bounded Protection** (`src/shared/lib/search-intelligence.ts`):
  - Penegakan aturan bahwa exact dan prefix match selalu mendominasi skor hybrid.
  - Perlindungan query pendek (<= 3 karakter) dari ledakan fuzzy edit distance ke kata-kata acak yang tidak berhubungan.
  - Resolusi typo tag otomatis (`#fantasi`, `#fantassy` -> `fantasy`) dengan penolakan prefix pendek yang ambigu (`#act`, `#rom`).
- **Persistent Canonical Catalog & Durable Migration** (`src/shared/lib/canonical-migration.ts`, `src/shared/lib/__tests__/canonical-migration.test.ts`):
  - Menyediakan eksekusi migrasi kanonikal deterministik (`executeCanonicalMigration`) yang melakukan backfill riwayat baca dan penggabungan koleksi legacy secara aditif ke ID kanonikal.
  - Menjaga kontinuitas progress membaca dan bookmark pengguna tanpa risiko korupsi state.
- **Search & Ranking Quality Regression Suite** (`src/shared/lib/__tests__/search-ranking-quality.test.ts`):
  - Memperluas suite pengujian regresi 18 test cases mencakup ranking exact vs prefix vs substring, normalisasi alias/angka romawi, proteksi typo, include/exclude tags, isolasi kill-switch admin vs browsing toggle pengguna, penanganan sumber down/unavailable, partisipasi runtime custom sources, serta chapter fallback presisi.

### P1 Core Reading Experience (Phase 3)

- **Explicit Bookmark Semantics & Rating Isolation** (`src/shared/store/library-store.ts`, `src/components/komik/manga-rating.tsx`, `src/shared/hooks/use-bookmark-collection.ts`, `src/components/bookmark/bookmark-page-view.tsx`):
  - Penegakan aturan produk bahwa Bookmark bersifat eksplisit: memberi rating tidak lagi otomatis memasukkan manga ke Library/Rak Buku ataupun memicu toast "Disimpan ke Koleksi".
  - `LibraryItem` kini dilengkapi field `isBookmarked?: boolean`, sehingga data rating dapat tersimpan secara lokal dan aman tanpa mengotori daftar bookmark aktif.
  - Menghapus manga dari Library tetap menjaga nilai rating yang sudah diberikan pengguna (`isBookmarked: false`), mencegah hilangnya preferensi rating saat komik dikeluarkan dari bookmark.
- **Scoped Reusable UI Consolidation** (`src/components/ui/section-heading.tsx`, `src/components/ui/layout.tsx`):
  - Mengonsolidasikan primitif `SectionHeading` standar dengan dukungan aksi, subtitle, dan badge yang selaras dengan `PageContainer` dan `PageToolbar`.
- **Reader Navigation & Chapter Drawer Polish** (`src/components/reader/reader-chapter-drawer.tsx`):
  - Chapter drawer secara otomatis melakukan auto-centering ke chapter yang sedang aktif saat dibuka, menggunakan chip kompak terstruktur, dan memicu intent navigasi instan.
- **Keandalan adapter dan identitas judul lintas sumber pihak ketiga**:
  - Mengaudit dan memvalidasi dua adapter bawaan prioritas (18 dan 73 regression tests) tanpa kompromi pada outbound policy `safeFetch`.
  - Memverifikasi kontinuitas canonical identity, chapter mapping presisi, dan reading progress saat beralih sumber.
- **Regression Testing** (`src/shared/lib/__tests__/phase3-reading-experience.test.ts`):
  - Menambahkan suite pengujian terfokus untuk isolasi rating, preservasi unbookmark, dan navigasi chapter.

### P0 Core Stability (Phase 2)

- **Reader History Semantics & Back Navigation** (`src/components/komik/manga-detail-view.tsx`, `src/components/reader/reader-shell.tsx`, `src/shared/lib/routes.ts`):
  - Detail → reader sekarang mengganti slot route detail alih-alih menumpuk reader route baru, sementara chapter switch tetap memakai replace semantics.
  - Parent page dibawa melalui `returnTo` yang tervalidasi sebagai internal route, sehingga Reader → Detail → Back kembali ke halaman asal dan tidak masuk lagi ke reader.
  - Reader footer/fallback detail links mengikuti kontrak yang sama, dan direct continue-reading menyimpan parent page untuk alur kembali yang konsisten.
  - Menambahkan regression coverage untuk logical parent, safe return target, dan reader back replacement.
- **Test Contract Repair**:
  - Menambahkan QueryClient test harness untuk CompactCard dan menyelaraskan fixture/expectation adapter dengan shared synopsis normalizer yang berlaku.

- **Navigation Perceived-Performance Foundation** (`src/components/chrome/desktop-rail.tsx`, `src/components/chrome/app-shell.tsx`):
  - Menambahkan dukungan `pendingHref` ke `DesktopRail` sehingga transisi navigasi di desktop memiliki indikator aktif seketika dan progress bar top nav sama seperti `BottomDock` mobile.
  - Mencegah duplikasi event navigasi pada tujuan yang sama dan menjaga konsistensi state tanpa toast berisik saat navigasi rutin.
- **Single Scroll Owner & Page Hierarchy Cleanup** (`src/app/(web)/popular/page.tsx`):
  - Menyelaraskan hierarki header `PopularPage` dengan `hideDesktop` dan `<h1 className="sr-only">Populer</h1>`, menghilangkan duplikasi banner desktop di bawah `TopNav` dan menyelaraskan struktur shell dengan Home, Library, Bookmark, dan Search.
- **Source Registry & Search-State Reconciliation** (`src/shared/hooks/use-search-catalog.ts`, `src/app/(web)/popular/page.tsx`):
  - `useSearchCatalog` secara otomatis membersihkan ID sumber usang dari penyimpanan persisten: jika pilihan custom pengguna menghasilkan 0 sumber valid, sistem otomatis pulih ke seluruh sumber yang dapat dicari.
  - Halaman `PopularPage` kini mematuhi cookie preferensi browsing `yomirra-disabled-sources`, sementara `Search` tetap dapat mencari semua sumber yang aktif secara runtime dan diizinkan admin.
- **Reader FIFO Image Scheduling & Deadlock Prevention** (`src/components/reader/continuous-vertical-reader.tsx`, `src/shared/lib/reader-load-order.ts`):
  - Menegakkan penjadwalan pemuatan halaman reader top-to-bottom dengan controlled concurrency window sebesar 2.
  - Menambahkan re-anchoring otomatis saat pengguna melakukan scroll cepat ke bawah agar viewport langsung memuat halaman aktif tanpa tertahan antrean halaman jauh di atas.
  - Memverifikasi pencegahan deadlock antrean saat terjadi kegagalan permanen gambar sehingga sisa chapter tetap dapat dibaca.
- **Regression Testing** (`src/shared/lib/__tests__/phase2-stability.test.ts`):
  - Menambahkan suite pengujian regresi menyeluruh untuk intent navigasi, sanitasi sumber usang, isolasi toggle browsing vs search, dan FIFO lifecycle reader.

### P0 Admin Runtime Source Overrides & Public Frontend Wiring (Phase 1)

- **Runtime Source Merger Service** (`src/server/lib/sources/runtime-sources.ts`): Menyediakan resolver server-side `getRuntimeSources()` yang menggabungkan baseline hardcoded `sourceRegistry` dengan runtime overrides (`getCoreSourceOverrides`) dan custom sources (`getCustomSources`) dari Redis. Dilengkapi fallback fail-safe seketika ke baseline statis jika Redis down atau cold start.
- **Admin Kill-Switch Enforcement**: `SourceManager.getSource()` kini mematuhi kill-switch admin dengan structured error `SOURCE_DISABLED: Source '<id>' is currently disabled by administrator.` untuk seluruh pembaca publik, dengan opsi bypass eksplisit `{ allowDisabled: true }` khusus untuk diagnostic probe ops admin.
- **Public API & SSR Wiring**:
  - `GET /api/sources` beralih ke `getRuntimeSources()`, mengekspos metadata efektif secara dinamis.
  - `HomePage` (`src/app/(web)/page.tsx`) dan `PopularPage` (`src/app/(web)/popular/page.tsx`) mengonsumsi runtime sources sehingga toggle enable/disable dan perubahan domain dari admin langsung berefek ke feed publik.
- **Client Security Boundary**: Audit dan regression test statis memastikan tidak ada default passkey atau kredensial privileged yang masuk ke client bundle browser (`src/components/admin/__tests__/admin-security-bundle.test.ts`).
- **Dev Performance Optimization**: Mem-bypass `@serwist/next` di dev mode dan membatasi `onDemandEntries` memory buffer di `next.config.ts` untuk meringankan beban memori dan lag laptop lokal saat menjalankan `pnpm dev`.

### Admin Portal & Ops (v2.3.0 preview)

- **Admin portal** (`/admin`) dengan passkey gate, sidebar navigasi 6 tab, dan layout responsif.
- **Source Engine tab** — health matrix real-time, probe per-source, toggle aktif/nonaktif, override URL, dan flush cache. Probe per-source tidak lagi menguji semua source sekaligus; tombol "Probe All" di header tetap tersedia untuk uji menyeluruh.
- **Laporan Reader tab** — inbox laporan pengguna dalam format ticket: type icon (chapter error, gambar rusak, source bermasalah), status badge (pending/investigating/resolved), judul manga, ticket ID pendek, timestamp WIB, dan detail collapsible. Action tersedia per tiket: Investigasi, Selesaikan, Flush Cache, Probe Source.
- `mangaTitle` kini disimpan bersama laporan sehingga tiket menampilkan judul manga yang readable, bukan ID mentah.
- **Situs & Banner tab** — kontrol banner pengumuman publik (teks, tipe tampilan, link opsional, toggle aktif/nonaktif) dan mode pemeliharaan dengan pesan kustom.
- **Telemetri & Redis tab** — status koneksi Redis, penggunaan memori, uptime, dan uji notifikasi Telegram dengan ringkasan health matrix live.
- **Search Simulator** — fallback ke metadata source registry bila Redis search catalog kosong, sehingga simulator tetap bisa dijalankan meskipun catalog belum diisi.
- Banner pengumuman dipindah ke luar `BootGate` sehingga tampil langsung tanpa menunggu splash screen.
- `announcement.id` hanya diperbarui saat simpan (bukan setiap keystroke), sehingga dismiss tracking di `sessionStorage` tidak terus reset saat mengetik.
- Telegram test route kini mengembalikan ringkasan health matrix live (jumlah healthy/degraded/down dan rata-rata latensi).
- Probe all vs. single-source probe mengembalikan format response yang berbeda dan sesuai.

### Changed

- **Feature Flags** di admin portal dinonaktifkan sementara karena belum terhubung ke runtime. Semua 4 flag (Semantic Search, Auto Fallback, Telegram Alerts, Data Saver) tersimpan di konfigurasi tapi tidak mengubah perilaku sistem. Akan diaktifkan bertahap setelah implementasi guard di masing-masing service.

### Rekonsiliasi dan eksekusi roadmap (Phase 0)

- Local main di-fast-forward ke `origin/main` (`8a20262`) — 33 commit cloud/Codex berhasil diintegrasikan.
- Execution branch `feat/yomirra-master-roadmap` dibuat dari base yang authoritative.
- Audit previous work: navigasi perceived-perf (PR #22), FIFO reader (PR #22), source registry/search-state (PR #15,16), canonical multi-source (PR #15), hybrid search (PR #16), deterministic recommendations + smart collections (PR #19) semua VERIFIED/DONE.
- Baseline: typecheck PASS, lint PASS (0 error), tests 822/822 PASS, production build PASS.
- Deferred: P4 admin/auth/entitlement/AI (roadmap explicit).
- `docs/yomirra-master-execution-roadmap.md` ditambahkan sebagai single source of truth.

### P0 Core Stability & P1 Core Reading Experience (Phase 1 & 2)

- Audit & hardening salah satu adapter bawaan: defensive handling saat response payload `null`/`undefined` pada `getPopular`, `getLatest`, `getChapters`, dan `getPages`, pembatasan outbound host allowlist, standarisasi metadata Source Engine V1 (`upstreamDomain`, `adapterVersion`, `supportedLanguages`), serta constructor dependency injection untuk pengujian terisolasi.
- PagedReader image priority & controlled concurrency predictive preloading: halaman aktif dimuat dengan `priority={true}` dan `fetchPriority="high"`, sementara 1–3 halaman berikutnya (berdasarkan `preloadIntensity` dan `dataSaver`) di-preload secara background dalam hidden container dengan `fetchPriority="low"`, mencegah delay dan blank screen saat navigasi halaman.
- Regression test suite untuk adapter bawaan yang diaudit (18 tests PASS) dan PagedReader (`src/components/reader/__tests__/paged-reader.test.tsx`, 8 tests PASS).
- Verifikasi penuh Phase 2 Gate: 124 test file (849 tests) PASS, typecheck PASS (0 error), lint PASS (0 error), production build (`next build --webpack`) PASS.

### P2 Search Intelligence Foundation (Phase 3)

- Pembuatan regression test suite terpadu untuk kualitas search dan ranking (`src/shared/lib/__tests__/search-ranking-quality.test.ts`, 13 tests PASS).
- Verifikasi komprehensif: exact title dominance over prefix/contains, alternate/alias title normalization, toleransi typo berbatas dengan proteksi prefix pendek, pemisahan query teks dan hard-tag filter (#genre, #status), isolasi kapabilitas source terhadap hard tags, deduplikasi multi-source, serta fallback chapter aman saat nomor chapter target tidak persis ada.

### P3 Advanced Discovery (Phase 4)

- Non-AI metadata baseline untuk related titles (`metadataRelatedScore` dan `findRelatedSearchTitles` di `src/server/lib/search/search-intelligence-service.ts`): menghitung relevansi berdasarkan author, format, Jaccard genre overlap, dan title similarity saat embedding Gemini tidak dikonfigurasi atau sedang offline.
- Hybrid discovery: saat embedding tersedia, skor embedding diintegrasikan ke metadata baseline untuk memperluas semantic recall tanpa mengorbankan ketepatan metadata.
- Unit test coverage untuk related titles metadata baseline di `src/server/lib/search/__tests__/search-intelligence-service.test.ts`.

## [2.2.0] — 2026-09-29

Rilis ini berfokus pada search lintas source, rekomendasi yang lebih berguna, Rak Buku, dan perapihan runtime.

### Search dan source

- Search sekarang memahami `#tag`, alias Indonesia/English, typo ringan, dan lexical/fuzzy matching.
- Filter canonical dipetakan ke nilai yang didukung masing-masing source, lalu tetap diperlakukan sebagai hard filter.
- Hasil dari source berbeda dapat digabung ke satu identitas canonical ketika match cukup kuat.
- Search global tetap independen dari toggle source di Library/Populer; source yang unavailable tetap dikeluarkan.
- Optional semantic ranking tersedia melalui Gemini embedding. Tanpa API key, search biasa tetap berfungsi.
- Catalog search di Redis hanya diisi dari metadata source yang dipercaya dan tidak menerima data private user.
- Post-merge hardening memperbaiki negative genre token, unresolved hashtag, current-title exclusion, dan batas endpoint embedding.

### Rekomendasi dan Rak Buku

- Rekomendasi utama sekarang deterministic dan tidak membutuhkan Gemini/GPT.
- Ranking mempertimbangkan source, format, rating, status, dan reading history yang sudah ada.
- Judul yang sedang dibuka, sudah disimpan, atau sudah dibaca tidak diprioritaskan sebagai rekomendasi baru.
- Rak Buku mendapat Smart Collections berbasis derived state: Lanjut Dibaca, Belum Dibaca, Baru Ditambahkan, Rating Tinggi, Lama Tidak Dibuka, Tamat tapi Belum Selesai, Manga, Manhwa, dan Manhua.
- Smart Collections tidak membuat membership baru di storage dan tetap memahami linked source dari judul yang sama.
- Filter otomatis dipisahkan dari koleksi buatan user agar keduanya tidak saling membingungkan.

### UI, reader, dan navigasi

- Header mobile dan chrome utama dibuat lebih konsisten antar halaman.
- Search dan Library memakai filter drawer yang sama secara visual, dengan snap point compact sebelum diperluas.
- Reader header/dock diselaraskan dengan bahasa visual aplikasi.
- Chapter drawer dibuat lebih compact dan membuka posisi chapter yang sedang dibaca.
- Status-bar blur dan progress layer dirapikan agar tidak bocor ke konten.
- Notification bell membuka quick dropdown sebelum menuju halaman Pembaruan.
- Cache/query defaults dan route transition disesuaikan untuk mengurangi refetch yang tidak perlu saat berpindah halaman.

### Operasional dan runtime

- Format laporan Telegram ops dirapikan menjadi masalah, dampak, kemungkinan penyebab, tindakan, lalu detail teknis.
- Health, recovery, daily digest, user report, dan command bot memakai copy Indonesia yang lebih ringkas tanpa AI diagnosis.
- Preview deployment tidak lagi crash hanya karena `IMAGE_PROXY_SECRET` belum diset. Signed proxy tetap digunakan saat secret tersedia; tanpa secret, cover dapat fallback ke direct URL.
- CI tetap menjalankan typecheck, lint, tests, dan production build.

## [2.1.0] — 2026-09-27

Rilis ini menyatukan identitas multi-source dan merapikan struktur navigasi utama.

### Multi-source identity dan recovery

- Judul yang sama dari beberapa source dapat tampil sebagai satu hasil canonical.
- Library, bookmark, history, dan source recovery memakai identitas judul yang lebih tahan terhadap perpindahan source.
- Original title, alternate title, Unicode, dan author dipakai untuk memperkuat matching.
- Source picker hanya menawarkan source yang layak dipakai untuk membaca.
- Relink source mempertahankan progress lama dan tidak memindahkan chapter ambigu secara otomatis.
- Recovery diperluas ke error detail/reader tanpa menganggap semua 404 sebagai source mati.

### UI dan navigasi

- `PageHeader` menjadi pola header utama untuk destination page.
- Settings menjadi route mandiri, bukan modal yang menumpuk di atas halaman lain.
- Search, Library, Rak Buku, Populer, Sources, Downloads, Manga Detail, dan Reader mendapat penyelarasan loading, spacing, dan mobile navigation.
- Notification bell mendapat quick popover dan seen state.
- Route transition dan skeleton route dibuat lebih konsisten.
- Toast dan area yang disentuh mulai dibersihkan dari palette/glow lama.

### Reliability

- Teks dari source disanitasi sebelum masuk ke kartu dan detail.
- Per-source failure di search tidak membatalkan hasil dari source lain.
- Source disabled/unavailable tidak dipakai sebagai kandidat recovery.
- Tidak ada dependency baru untuk canonical multi-source flow.

## [1.1.0] — 2026-09-20

Rilis ini membentuk fondasi reader Yomirra yang sekarang.

### Ditambahkan

- multi-source search dan discovery;
- Library, collections, custom reading status, history, dan Continue Reading;
- chapter update tracking;
- Download Manager dan offline reading;
- Backup & Restore;
- source health handling;
- PWA support;
- reader preferences dan reading controls.

### Diperbaiki

- reader mobile dan progress persistence;
- image loading dan URL handling untuk beberapa source;
- handling source yang unavailable atau gagal sebagian;
- lifecycle `blob:` / `data:` image pada offline reader;
- cleanup object URL sementara;
- partial/missing downloaded chapter handling;
- loading, empty, dan error state di beberapa halaman.

### Internal

- source-specific behavior mulai dipisahkan dari UI;
- Library, History, Downloads, dan reader state dibuat local-first;
- state reader dan navigation dikurangi ketergantungannya pada response source langsung.
