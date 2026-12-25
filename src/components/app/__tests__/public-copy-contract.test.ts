import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (relativePath: string) =>
  fs.readFileSync(path.resolve(process.cwd(), relativePath), "utf-8");

describe("public copy contracts", () => {
  it("keeps Home language aligned with the accepted editorial contract", () => {
    const hero = read("src/features/home/components/home-hero.tsx");

    expect(hero).toContain("LANJUT LAGI DI YOMIRRA");
    expect(hero).toContain("BACAANMU DIMULAI DI SINI");
    expect(hero).toContain("Mau baca apa hari ini?");
    expect(hero).toContain("Cari judul di Jelajah…");
  });

  it("does not expose cloud implementation details in the account surface", () => {
    const account = read("src/app/(web)/account/page.tsx");

    expect(account).toContain("Sinkronisasi cloud");
    expect(account).toContain("Tersinkron: bookmark, riwayat baca, koleksi");
    expect(account).not.toContain("Firebase Firestore");
    expect(account).not.toContain("UID:");
  });

  it("describes local data deletion according to the store behavior", () => {
    const settings = read("src/features/settings/components/settings-view.tsx");

    expect(settings).toContain("Riwayat baca dan bookmark lokal akan dihapus");
    expect(settings).toContain("Unduhan tetap tersimpan");
    expect(settings).not.toContain("cooldown");
    expect(settings).not.toContain("Sembunyikan NSFW");
  });

  it("keeps backup validation feedback user-facing", () => {
    const backup = read("src/features/settings/components/backup-restore-modal.tsx");

    expect(backup).toContain("Berkas tidak dapat digunakan");
    expect(backup).toContain("Periksa berkas cadangan, lalu coba lagi.");
    expect(backup).not.toContain("{err.path}");
    expect(backup).not.toContain("{err.message}");
  });

  it("localizes install metadata and accessibility labels", () => {
    const manifest = read("src/app/manifest.ts");
    const pagination = read("src/components/ui/pagination.tsx");

    expect(manifest).toContain("lang: 'id'");
    expect(manifest).toContain("name: 'Library'");
    expect(manifest).toContain("url: '/bookmark'");
    expect(pagination).toContain('aria-label="Paginasi"');
    expect(pagination).toContain('aria-label="Ke halaman berikutnya"');
  });

  it("avoids stale storage-limit claims in the offline download warning", () => {
    const warning = read("src/features/download/components/storage-warning-banner.tsx");

    expect(warning).toContain("Penyimpanan di iPhone/iPad");
    expect(warning).not.toContain("50MB");
  });

  it("keeps source selection and download failures free of internal identifiers", () => {
    const selector = read("src/components/komik/manga-source-selector.tsx");
    const download = read("src/components/komik/chapter-download-button.tsx");

    expect(selector).toContain("Digunakan untuk membaca judul ini");
    expect(selector).toContain("Terverifikasi");
    expect(selector).not.toContain("ID: {mangaId}");
    expect(selector).not.toContain("{linked.matchConfidence}");
    expect(download).toContain("Unduhan belum berhasil");
    expect(download).toContain("Coba lagi nanti.");
    expect(download).not.toContain("Gagal mengunduh: ${msg}");
  });

  it("uses reader-safe fallbacks instead of raw route identifiers", () => {
    const search = read("src/features/search/components/search-results.tsx");
    const sourcePage = read("src/app/(web)/sources/[sourceId]/page.tsx");
    const recovery = read("src/components/komik/dead-source-recovery.tsx");
    const detailError = read("src/features/catalog-detail/components/manga-detail-error-state.tsx");

    expect(search).not.toContain("source?.name || err.sourceId");
    expect(sourcePage).toContain('const sourceName = sourceInfo?.name || "Sumber"');
    expect(recovery).toContain('?? "Komik ini"');
    expect(detailError).toContain('?? "sumber ini"');
  });

  it("keeps reader-facing route metadata in Indonesian", () => {
    const root = read("src/app/(web)/layout.tsx");
    const library = read("src/app/(web)/library/layout.tsx");
    const sources = read("src/app/(web)/sources/layout.tsx");
    const settings = read("src/app/(web)/settings/layout.tsx");
    const updates = read("src/app/(web)/updates/layout.tsx");

    expect(root).not.toContain("A source-powered reader");
    expect(library).not.toContain("Browse the manga catalog");
    expect(sources).not.toContain("Manage manga sources");
    expect(settings).not.toContain("App settings and preferences");
    expect(updates).toContain('title: "Jadwal Mingguan - Yomirra"');
  });
});
