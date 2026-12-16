import { describe, expect, it } from "vitest";
import { formatChapterLoadError } from "../chapter-error-copy";

describe("formatChapterLoadError", () => {
  it("formats upstream blocks and rate limits in natural Indonesian without broken grammar", () => {
    const blocked = formatChapterLoadError(
      { code: "UPSTREAM_BLOCKED", message: "HTTP 403 Forbidden" },
      "Komiku",
    );
    expect(blocked).toBe(
      "Daftar chapter dari Komiku sedang dibatasi. Kamu bisa memuat ulang atau cari judul ini di sumber lain.",
    );
    expect(blocked).not.toContain("akses ke sumber ditolak");

    const rateLimited = formatChapterLoadError(
      { code: "RATE_LIMITED", message: "HTTP 429" },
      "MangaDex",
    );
    expect(rateLimited).toBe(
      "MangaDex sedang membatasi permintaan daftar chapter. Coba lagi sebentar lagi atau cari di sumber lain.",
    );
  });

  it("never leaks internal credential wording on NOT_CONFIGURED", () => {
    const notConfigured = formatChapterLoadError(
      { code: "NOT_CONFIGURED", message: "Kebijakan akses MangaDex belum tersedia" },
      "MangaDex",
    );
    expect(notConfigured).toBe(
      "Daftar chapter di MangaDex belum siap dibuka saat ini. Coba lagi nanti atau cari judul ini di sumber lain.",
    );
    expect(notConfigured.toLowerCase()).not.toContain("kredensial");
  });

  it("handles timeout/outage, CHAPTER_UNAVAILABLE passthrough, and generic fallback cleanly", () => {
    expect(
      formatChapterLoadError({ code: "UPSTREAM_TIMEOUT", message: "timeout" }, "Kiryuu"),
    ).toBe(
      "Daftar chapter dari Kiryuu belum dapat dijangkau saat ini. Coba muat ulang atau cari judul ini di sumber lain.",
    );

    expect(
      formatChapterLoadError(
        { code: "CHAPTER_UNAVAILABLE", message: "Chapter tersedia di sumber eksternal atau belum memiliki halaman baca" },
        "MangaDex",
      ),
    ).toBe("Chapter tersedia di sumber eksternal atau belum memiliki halaman baca");

    expect(
      formatChapterLoadError({ code: "UNKNOWN", message: "boom" }, "WestManga"),
    ).toBe(
      "Daftar chapter belum bisa dimuat dari WestManga. Coba muat ulang atau cari judul ini di sumber lain.",
    );
  });
});
