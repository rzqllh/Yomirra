import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const cardDir = path.resolve(process.cwd(), "src/components/komik/card");
const source =
  fs.readFileSync(path.resolve(cardDir, "manga-card.tsx"), "utf-8") +
  fs.readFileSync(path.resolve(cardDir, "manga-card-parts.tsx"), "utf-8");

describe("manga card partial-data contract", () => {
  it("does not invent status or opaque rating placeholders", () => {
    expect(source).not.toContain('manga.status || "Ongoing"');
    expect(source).not.toContain('"-.-"');
  });

  it("keeps explicit reader-facing fallbacks for optional metadata", () => {
    expect(source).toContain("Sinopsis belum tersedia");
    expect(source).toContain("Chapter terbaru belum tersedia");
    expect(source).toContain('data-card-slot="synopsis"');
    expect(source).toContain('data-card-slot="badges"');
  });

  it("keeps combined Popular navigation source-correct and reserves source selection for detail", () => {
    const detail = fs.readFileSync(path.resolve(cardDir, "../manga-detail-view.tsx"), "utf-8");
    expect(source).not.toContain("opensSourcePicker");
    expect(source).not.toContain("setIsSourceDialogOpen");
    expect(source).not.toContain("<MangaSourceSelector");
    expect(source).not.toContain("alternatives={availableBindings}");
    expect(source).toContain("resolveMangaCardWork({");
    expect(source).toContain("href: navigationHref");
    expect(source).toContain("sourceId={cardSourceId}");
    expect(detail).toContain("detail.verifiedCatalogIdentity?.refs.some(ref => ref.sourceId === sourceId && ref.mangaId === mangaId)");
    expect(detail).toContain("<MangaSourceSelector sourceId={sourceId} mangaId={mangaId}");
    expect(detail).toContain("verifiedSources={verifiedSources}");
  });
});
