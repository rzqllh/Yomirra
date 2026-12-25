# Filter dan cakupan katalog

[Dokumentasi](README.md) · [Petunjuk untuk pembaca](USER_GUIDE.md#menyaring-katalog-dengan-genre) · [Kontrak sumber](ADDING_A_SOURCE.md)

Tujuan filter adalah mempertahankan pilihan pembaca ketika hasil berpindah dari satu sumber, halaman, atau jalur pencarian ke jalur lain.

## Tiga cakupan pencarian

[Aturan pemilihan sumber](../src/shared/sources/discovery-source-policy.ts) membedakan kelayakan sistem, pilihan pengguna, dan kemampuan pencarian.

- Beranda, Jelajah, dan Populer memperhitungkan sumber yang dipilih untuk penjelajahan. Jelajah menampilkan satu katalog aktif, dan kueri yang dikosongkan tetap kosong setelah kembali dari detail.
- Pencarian cepat mengikuti sumber Jelajah yang sedang aktif dan kemampuan pencarian sumber tersebut, serta dapat digulir di dalam area layar saat keyboard muncul.
- Cari dapat menjangkau sumber lain yang memenuhi syarat pencarian. Preferensi konten dan izin akses tetap berlaku.

## Dari kontrol ke permintaan

[Panel bersama](../src/components/shared/unified-filter-drawer.tsx) menyimpan perubahan sementara. Setiap genre berpindah dari netral ke disertakan, dikecualikan, lalu kembali netral. Tag yang berasal dari ekspresi pencarian dapat mengunci pilihan. Pisahkan tindakan menerapkan, membatalkan, dan mereset filter.

| Konsep | Kontrol | Parameter katalog | Nilai awal |
| --- | --- | --- | --- |
| Genre yang wajib cocok | Cocokkan genre | `genres`, `genreMode` | `and` |
| Genre yang harus dihindari | Kecualikan genre | `excludedGenres`, `genreExcludeMode` | `or` |
| Pembatas lain | Format, status, bahasa, sumber | `formats`, `statuses`, `languages`, `sources` | Daftar kosong sebelum penerapan konteks |
| Urutan | Urutkan | `sort` | Salah satu dari `relevance`, `popular`, `latest`, `title` jika ditentukan |

Contoh permintaan untuk lingkungan lokal dengan katalog aktif dan ID genre yang sesuai

```http
GET /api/catalog/query?surface=jelajah&genres=action,comedy&genreMode=and&excludedGenres=horror&genreExcludeMode=or&page=1&pageSize=24
```

Judul dengan aksi dan komedi lolos kecuali juga memiliki horor. Untuk dua genre yang dikecualikan, `and` membuang judul yang memuat keduanya sekaligus. `or` membuang judul yang memuat salah satu atau keduanya.

[Penangan kueri](../src/app/api/catalog/query/route.ts) menerima daftar berulang atau dipisahkan koma. `page` mulai dari 1 hingga 1000. `pageSize` mulai dari 1 hingga 100 dengan nilai awal 24. Di [helper filter sumber](../src/shared/utils/genre-filter.ts), nama opsinya `genreIncludeMode` dan `genreExcludeMode` dengan nilai huruf besar `AND` atau `OR`. Petakan keduanya secara eksplisit.

## Cakupan katalog

[Adapter penjelajahan](../src/shared/catalog/discovery-adapter.ts) membaca `YOMIRRA_UNIFIED_CATALOG_MODE`. Periksa mode efektif dan cakupan snapshot sebelum memilih jalur.

| Mode | Perilaku |
| --- | --- |
| `off` | Memakai jalur sumber yang sudah ada. Endpoint kueri katalog dapat mengembalikan respons kosong yang aman. |
| `shadow` | Membandingkan hasil bila memungkinkan sambil mempertahankan hasil dan halaman jalur lama bagi pembaca. |
| `active` | Memakai hasil katalog sesuai cakupannya. Sumber yang belum terwakili dapat tetap memakai permintaan langsung yang diizinkan. |

Saat menggabungkan hasil, pertahankan sumber yang bisa dibaca, metadata langsung yang relevan, dan pilihan pengguna. Hubungkan identitas hanya jika buktinya memadai. Jangan memperlakukan kegagalan layanan atau penolakan akses sebagai hasil sukses tanpa judul. Lihat [tes cakupan gabungan](../src/shared/catalog/__tests__/hybrid-coverage-routing.test.tsx).

## Kasus regresi

1. Terapkan dua genre dan satu pengecualian. Pergantian halaman harus mempertahankan ketiganya. Perubahan kueri harus mencegah respons lama menimpa hasil baru.
2. Uji sumber dengan ID genre berbeda untuk label serupa. Pemetaan jangan menghilangkan pilihan yang tidak didukung. Saat metadata genre hilang, kecocokan belum dapat dibuktikan.
3. Bila suatu halaman menjadi kosong setelah penyaringan tetapi `hasNextPage` masih benar, pertahankan navigasi berikutnya. Bedakan cakupan parsial dari hasil kosong yang benar-benar diketahui.
4. Uji permintaan tidak valid, pembatasan frekuensi, serta kegagalan layanan. [Tes API](../src/app/api/catalog/query/__tests__/route.test.ts) memeriksa respons `400`, `429`, `503` serta pemisahan cache publik dan privat.
5. Ulangi dari [pencarian dan Jelajah di browser](../tests/e2e/discovery-search-contract.spec.ts), termasuk reset tag dan sumber.
