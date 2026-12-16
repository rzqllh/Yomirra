import type { SourceError } from "./error";

export function formatChapterLoadError(
  classified: Pick<SourceError, "code" | "message">,
  sourceName: string,
): string {
  switch (classified.code) {
    case "CHAPTER_UNAVAILABLE":
      return classified.message;
    case "UPSTREAM_BLOCKED":
      return `Daftar chapter dari ${sourceName} sedang dibatasi. Kamu bisa memuat ulang atau cari judul ini di sumber lain.`;
    case "UPSTREAM_TIMEOUT":
    case "SOURCE_DOWN":
      return `Daftar chapter dari ${sourceName} belum dapat dijangkau saat ini. Coba muat ulang atau cari judul ini di sumber lain.`;
    case "RATE_LIMITED":
      return `${sourceName} sedang membatasi permintaan daftar chapter. Coba lagi sebentar lagi atau cari di sumber lain.`;
    case "NOT_CONFIGURED":
      return `Daftar chapter di ${sourceName} belum siap dibuka saat ini. Coba lagi nanti atau cari judul ini di sumber lain.`;
    default:
      return `Daftar chapter belum bisa dimuat dari ${sourceName}. Coba muat ulang atau cari judul ini di sumber lain.`;
  }
}
