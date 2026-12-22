import type { Metadata } from "next";
import { CaretDown } from "@phosphor-icons/react/dist/ssr";
import { HelpTopicLink } from "./help-topic-link";
import { DestinationHeader } from "@/components/chrome/header";
import { ContentLane, PageContainer } from "@/components/ui/layout";
import { Surface } from "@/components/ui/surface";

export const metadata: Metadata = {
  title: "Pusat Bantuan | Yomirra",
  description: "Panduan singkat untuk pencarian, sumber komik, Reader, unduhan dan penyimpanan data Yomirra.",
};

const topics = [
  {
    title: "Sumber komik gagal dimuat",
    answer: "Akses sementara dibatasi oleh penyedia komik atau koneksi terganggu. Langkah yang disarankan: (1) Tunggu 1–2 menit sebelum mencoba lagi; (2) Hindari memuat ulang berulang kali agar jeda pembatasan tidak bertambah; (3) Periksa daftar sumber atau gunakan sumber alternatif yang tersedia di Yomirra.",
    link: "/sources",
    linkLabel: "Periksa daftar sumber",
  },
  {
    title: "Judul yang sama muncul di beberapa sumber",
    answer: "Satu karya dapat tersedia melalui beberapa penyedia. Jika Yomirra sudah mengenali hubungan antarsumbernya, kartu komik dapat menampilkan pilihan sumber. Jika belum, beberapa kartu mungkin masih terlihat. Di Library, pilih Tinjau untuk membandingkan posisi baca dan menentukan sumber utama. Kelola sumber untuk mengganti pilihan atau memisahkan judul. Nomor chapter antar-sumber bisa berbeda.",
    link: "/bookmark",
    linkLabel: "Tinjau di Library",
  },
  {
    title: "Progres membaca atau bookmark belum tersinkron",
    answer: "Progres dapat disimpan di perangkat lebih dahulu, sedangkan sinkronisasi akun membutuhkan koneksi dan proses yang berhasil. Jika jaringan bermasalah, jangan menghapus data situs sebelum membuat cadangan. Periksa status akun dan gunakan opsi pencadangan yang tersedia di Pengaturan.",
    link: "/settings",
    linkLabel: "Buka Pengaturan",
  },
  {
    title: "Chapter yang diunduh tidak terbuka offline",
    answer: "Tidak semua halaman selalu berhasil diunduh. Periksa apakah seluruh halaman tersedia sebelum keluar dari jaringan. Penyimpanan browser juga dapat dibersihkan oleh perangkat ketika ruang terbatas; cadangan progres terpisah dari file gambar unduhan.",
    link: "/downloads",
    linkLabel: "Buka Unduhan",
  },
  {
    title: "Konten dewasa dan rating belum terverifikasi",
    answer: "Pengaturan konten dewasa menyembunyikan sumber atau judul yang sudah diklasifikasikan sebagai dewasa. Klasifikasi yang belum tersedia tidak membuktikan sebuah judul aman. Periksa informasi dan peringatan pada judul sebelum membukanya.",
    link: "/settings",
    linkLabel: "Atur preferensi konten",
  },
  {
    title: "Kontrol Reader, zoom dan navigasi",
    answer: "Jika posisi baca terasa berubah, pastikan mode baca dan chapter yang dibuka sesuai dengan riwayat terakhir. Pengaturan Reader dapat bergantung pada perangkat. Gunakan navigasi kembali ke Detail atau Beranda untuk berpindah tanpa kehilangan konteks.",
    link: "/",
    linkLabel: "Kembali ke Beranda",
  },
] as const;

export default function HelpPage() {
  return (
    <Surface variant="base" className="min-h-screen">
      <PageContainer variant="management" hasMobileHeader>
        <DestinationHeader destination="help" headingOwner="content" />
        <ContentLane variant="focused" className="space-y-6 pb-36 md:pb-14">
          <section className="space-y-2">
            <h1 className="text-xl font-bold tracking-tight text-text-primary md:text-2xl">Ada yang tidak berjalan semestinya?</h1>
            <p className="max-w-2xl text-sm leading-relaxed text-text-muted">
              Buka topik di bawah untuk mengetahui langkah yang dapat dilakukan. Informasi kesehatan sumber dapat berubah, sehingga status terakhir bukan jaminan semua chapter tersedia.
            </p>
          </section>
          <section aria-labelledby="help-topics" className="space-y-3">
            <h2 id="help-topics" className="text-base font-bold text-text-primary">Masalah yang sering ditemui</h2>
            {topics.map((topic) => (
              <details
                key={topic.title}
                className="group overflow-hidden rounded-lg border border-border-subtle bg-surface-raised"
              >
                <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-semibold text-text-primary focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
                  {topic.title}
                  <CaretDown size={18} weight="bold" aria-hidden="true"
                    className="shrink-0 text-text-muted transition-transform duration-200 group-open:rotate-180 motion-reduce:transition-none" />
                </summary>
                <div className="space-y-3 border-t border-border-subtle px-4 py-3">
                  <p className="text-sm leading-relaxed text-text-muted">{topic.answer}</p>
                  <HelpTopicLink href={topic.link}>{topic.linkLabel}</HelpTopicLink>
                </div>
              </details>
            ))}
          </section>
          <p className="text-xs leading-relaxed text-text-muted">
            Pencocokan metadata, jika diaktifkan, menggunakan <a className="text-accent underline" href="https://mangabaka.org/">MangaBaka</a> berdasarkan <a className="text-accent underline" href="https://mangabaka.org/about/data-license">ketentuan lisensi data</a>. Hasil pencocokan diadaptasi untuk tampilan katalog Yomirra.
          </p>
          <p className="text-xs leading-relaxed text-text-muted">
            Jika masalah berulang, catat judul, sumber, chapter, waktu kejadian dan perangkat. Jangan bagikan kata sandi, token atau tautan login pribadi.
          </p>
        </ContentLane>
      </PageContainer>
    </Surface>
  );
}
