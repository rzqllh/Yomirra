import { describe, expect, it, vi } from "vitest";
import { KiryuuSource } from "..";
import { getStagedKeiyoushiSource } from "../../keiyoushi";

describe("Kiryuu", () => {
  it("retains the dedicated adapter in staging without activating it", () => {
    const source = getStagedKeiyoushiSource("kiryuu");
    expect(source).toBeInstanceOf(KiryuuSource);
    expect(source).toMatchObject({ isEnabled: false, status: "in-dev" });
  });

  it("submits the public search form and normalizes the work slug", async () => {
    const source = new KiryuuSource();
    vi.spyOn(source["client"], "getHtml").mockResolvedValue('<input name="search_nonce" value="fixture">');
    const search = vi.spyOn(source["client"], "getText").mockResolvedValue(
      '<a href="/manga/sample/"><img alt="Sample" src="/cover.webp"></a>' +
      '<a href="https://elsewhere.example/manga/sample/"><img alt="Unrelated"></a>',
    );
    await expect(source.search("Sample", 3)).resolves.toMatchObject({
      mangas: [{ id: "sample", title: "Sample", coverUrl: "https://v7.kiryuu.to/cover.webp" }],
    });
    expect(Object.fromEntries(new URLSearchParams(search.mock.calls[0]?.[2]?.body as string)))
      .toMatchObject({ nonce: "fixture", query: "Sample", page: "3" });
  });

  it("preserves unnumbered chapters and verifies work identity when reading", async () => {
    const source = new KiryuuSource();
    vi.spyOn(source["client"], "get").mockResolvedValue([{ id: 42, slug: "sample" }]);
    const html = vi.spyOn(source["client"], "getHtml").mockResolvedValueOnce(
      '<div data-chapter-number="0"><a href="/manga/sample/chapter-prologue.200/"><span>Prologue</span><time></time></a></div>' +
      '<div data-chapter-number="1"><a class="locked" href="/manga/sample/chapter-1.201/"><span>Chapter 1</span><time></time></a></div>',
    ).mockResolvedValueOnce(
      '<img src="/cover.webp"><section data-image-data="1"><img src="https://cdn.kiryuu.io/pages/1.jpg"></section>',
    );
    await expect(source.getChapters("sample")).resolves.toMatchObject([
      { id: "manga/sample/chapter-prologue.200", number: null, language: "id", isLocked: false },
      { id: "manga/sample/chapter-1.201", number: 1, language: "id", isLocked: true },
    ]);
    await expect(source.getPages("manga/sample/chapter-prologue.200", { mangaId: "unrelated" })).rejects.toMatchObject({ code: "CONTENT_NOT_FOUND" });
    await expect(source.getPages("manga/sample/chapter-prologue.200", { mangaId: "sample" })).resolves.toMatchObject({
      pages: [{ url: "https://cdn.kiryuu.io/pages/1.jpg" }],
    });
    expect(html).toHaveBeenCalledTimes(2);
  });
});
