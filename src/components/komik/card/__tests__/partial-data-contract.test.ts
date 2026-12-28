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

  it("keeps combined Popular source selection source-correct", () => {
    expect(source).not.toContain("opensSourcePicker");
    expect(source).toContain("onSelect={() => setIsSourceDialogOpen(true)}");
    expect(source).not.toContain("alternatives={availableBindings}");
    expect(source).toContain("verifiedSources={manga.verifiedCatalogIdentity?.refs.some");
    expect(source).toContain("ref.sourceId === cardSourceId && ref.mangaId === cardMangaId");
    expect(source).toContain("triggerRef={menuTrigger}");
  });
});
