import { describe, it, expect, vi, beforeEach } from "vitest";
import { KomikuIISource, MAX_SCAN_PAGES } from "../index";
import {
  buildKomikuIIChapterId,
  buildKomikuIIMangaId,
  normalizeKomikuIIChapter,
  normalizeKomikuIIMangaItem,
  normalizeKomikuIIStatus,
  parseKomikuIIChapterId,
  parseKomikuIIMangaId,
} from "../normalizer";
import type {
  KomikuIIChapterPagesResponse,
  KomikuIIComicsListResponse,
  KomikuIIDetail,
  KomikuIIFiltersResponse,
  KomikuIIItem,
} from "../types";

describe("KomikuIISource", () => {
  let source: KomikuIISource;

  beforeEach(() => {
    source = new KomikuIISource();
  });

  describe("Metadata and Capabilities", () => {
    it("has correct metadata and capabilities", () => {
      expect(source.id).toBe("komiku-ii");
      expect(source.name).toBe("Komiku II");
      expect(source.language).toBe("id");
      expect(source.baseUrl).toBe("https://01.komiku.asia");
      expect(source.upstreamDomain).toBe("01.komiku.asia");
      expect(source.isEnabled).toBe(true);
      expect(source.isInstalled).toBe(true);
      expect(source.status).toBe("online");
      expect(source.isNsfw).toBe(false);

      expect(source.capabilities).toEqual({
        popular: true,
        latest: true,
        search: true,
        detail: true,
        chapters: true,
        pages: true,
        filters: true,
      });
    });

    it("configures HttpClient with source-scoped allowedHosts", () => {
      const config = (source as any).client.getConfig();
      expect(config.baseUrl).toBe("https://01.komiku.asia/api/v2");
      expect(config.allowedHosts).toEqual(["01.komiku.asia"]);
      expect(config.timeoutMs).toBe(10000);
    });
  });

  describe("Compound Identity Helpers", () => {
    it("builds and parses compound mangaId", () => {
      const compoundId = buildKomikuIIMangaId(45959, "legend-of-star-general");
      expect(compoundId).toBe("45959::legend-of-star-general");

      const parsed = parseKomikuIIMangaId(compoundId);
      expect(parsed).toEqual({ comicId: 45959, slug: "legend-of-star-general" });

      // URL-encoded format from Next.js dynamic route params
      const encodedParsed = parseKomikuIIMangaId("45959%3A%3Alegend-of-star-general");
      expect(encodedParsed).toEqual({ comicId: 45959, slug: "legend-of-star-general" });
    });

    it("parses slug-only mangaId gracefully", () => {
      const parsed = parseKomikuIIMangaId("solo-leveling");
      expect(parsed).toEqual({ slug: "solo-leveling" });
    });

    it("parses numeric-only mangaId gracefully", () => {
      const parsed = parseKomikuIIMangaId("45959");
      expect(parsed).toEqual({ comicId: 45959, slug: "" });
    });

    it("throws on empty or invalid mangaId", () => {
      expect(() => parseKomikuIIMangaId("")).toThrow("INVALID_MANGA_ID");
      expect(() => parseKomikuIIMangaId(null as any)).toThrow("INVALID_MANGA_ID");
    });

    it("builds and parses compound chapterId", () => {
      const compoundId = buildKomikuIIChapterId(45959, 488541);
      expect(compoundId).toBe("45959::488541");

      const parsed = parseKomikuIIChapterId(compoundId);
      expect(parsed).toEqual({ comicId: 45959, chapterId: 488541 });

      // URL-encoded format from Next.js dynamic route params
      const encodedParsed = parseKomikuIIChapterId("45959%3A%3A488541");
      expect(encodedParsed).toEqual({ comicId: 45959, chapterId: 488541 });
    });

    it("throws on invalid chapterId format", () => {
      expect(() => parseKomikuIIChapterId("488541")).toThrow("INVALID_CHAPTER_ID");
      expect(() => parseKomikuIIChapterId("invalid::format::extra")).toThrow("INVALID_CHAPTER_ID");
      expect(() => parseKomikuIIChapterId("")).toThrow("INVALID_CHAPTER_ID");
    });

    it("normalizes status correctly", () => {
      expect(normalizeKomikuIIStatus("Ongoing")).toBe("ONGOING");
      expect(normalizeKomikuIIStatus("Berjalan")).toBe("ONGOING");
      expect(normalizeKomikuIIStatus("Completed")).toBe("COMPLETED");
      expect(normalizeKomikuIIStatus("Tamat")).toBe("COMPLETED");
      expect(normalizeKomikuIIStatus("Hiatus")).toBe("UNKNOWN");
      expect(normalizeKomikuIIStatus(undefined)).toBe("UNKNOWN");
    });
  });

  describe("Browse: getPopular & getLatest", () => {
    const mockList: KomikuIIComicsListResponse = {
      page: 1,
      perPage: 12,
      total: 100,
      totalPages: 9,
      items: [
        {
          id: 45959,
          slug: "legend-of-star-general",
          title: "Legend of Star General",
          alt: "Star Armor Soul",
          type: "Manhua",
          genres: ["Action", "Sci-Fi"],
          status: "Ongoing",
          author: "Author A",
          rating: 8,
          latestChapter: 392,
          updatedHoursAgo: 2,
          coverUrl: "https://content.komiku.me/cover1.jpg",
        },
      ],
    };

    it("normalizes popular comics with pagination", async () => {
      vi.spyOn((source as any).client, "get").mockResolvedValue(mockList);

      const result = await source.getPopular(1);
      expect(result.mangas).toHaveLength(1);
      expect(result.hasNextPage).toBe(true);
      expect(result.mangas[0]).toEqual({
        id: "45959::legend-of-star-general",
        title: "Legend of Star General",
        coverUrl: "https://content.komiku.me/cover1.jpg",
        status: "ONGOING",
        format: "Manhua",
        genres: ["Action", "Sci-Fi"],
        latestChapter: "Chapter 392",
        latestChapterTime: "2 jam lalu",
        score: 8,
        originalTitle: "Star Armor Soul",
      });
    });

    it("prefers an explicit chapter timestamp to a cached relative update phrase", () => {
      const base = mockList.items[0];
      const timestamp = Date.parse("2026-09-26T10:00:00Z");
      expect(normalizeKomikuIIMangaItem({ ...base, latestChapterAt: timestamp }).latestChapterTime).toBe("2026-09-26T10:00:00.000Z");
      expect(normalizeKomikuIIMangaItem({ ...base, latestChapterAt: timestamp / 1000 }).latestChapterTime).toBe("2026-09-26T10:00:00.000Z");
      expect(normalizeKomikuIIMangaItem({ ...base, latestChapterAt: NaN }).latestChapterTime).toBe("2 jam lalu");
    });

    it("omits genres on normalized item when upstream omits genres", () => {
      const normalized = normalizeKomikuIIMangaItem({
        id: 123,
        slug: "no-genres",
        title: "No Genres",
        coverUrl: "https://content.komiku.me/no-genres.jpg",
      });
      expect(normalized.genres).toBeUndefined();
      expect("genres" in normalized).toBe(false);
    });

    it("normalizes latest comics correctly", async () => {
      vi.spyOn((source as any).client, "get").mockResolvedValue({
        ...mockList,
        page: 9,
        totalPages: 9,
      });

      const result = await source.getLatest(9);
      expect(result.mangas).toHaveLength(1);
      expect(result.hasNextPage).toBe(false);
    });

    it("handles empty items list safely", async () => {
      vi.spyOn((source as any).client, "get").mockResolvedValue({
        page: 1,
        perPage: 12,
        total: 0,
        totalPages: 0,
        items: [],
      });

      const result = await source.getPopular(1);
      expect(result.mangas).toEqual([]);
      expect(result.hasNextPage).toBe(false);
    });
  });

  describe("Search", () => {
    const mockSearchResults: KomikuIIItem[] = [
      {
        id: 100828,
        slug: "solo-leveling",
        title: "Solo Leveling",
        type: "Manhwa",
        status: "Completed",
        genres: ["Action", "Fantasy"],
        coverUrl: "https://content.komiku.me/solo.jpg",
        rating: 10,
        latestChapter: "179",
      },
    ];

    it("performs text search using /comics/search endpoint", async () => {
      const getSpy = vi.spyOn((source as any).client, "get").mockResolvedValue(mockSearchResults);

      const result = await source.search("solo", 1);
      expect(getSpy).toHaveBeenCalledWith("/comics/search", { q: "solo" });
      expect(result.mangas).toHaveLength(1);
      expect(result.mangas[0].id).toBe("100828::solo-leveling");
      expect(result.mangas[0].title).toBe("Solo Leveling");
      expect(result.hasNextPage).toBe(false);
    });

    it("enforces generic hard filters during text search", async () => {
      vi.spyOn((source as any).client, "get").mockResolvedValue(mockSearchResults);

      const matched = await source.search("solo", 1, {
        "genre[]": ["Action"],
        "format[]": ["Manhwa"],
        status: "Completed",
      });
      expect(matched.mangas).toHaveLength(1);

      const rejected = await source.search("solo", 1, {
        "format[]": ["Manga"],
      });
      expect(rejected.mangas).toHaveLength(0);
    });

    it.each([
      ["manga", { type: "manga" }, ["Example Manga"]],
      ["manga,manhwa", { page: 1 }, ["Solo Leveling", "Example Manga"]],
    ])("filters the catalog by scalar format %s", async (format, upstream, titles) => {
      const [manhwa] = mockSearchResults;
      const getSpy = vi.spyOn((source as any).client, "get").mockResolvedValue({
        totalPages: 1,
        items: [
          manhwa,
          { ...manhwa, id: 100829, slug: "example-manga", title: "Example Manga", type: "Manga" },
        ],
      });

      const result = await source.search("", 1, { format });
      expect(getSpy).toHaveBeenCalledWith("/comics", { page: 1, ...upstream });
      expect(result.mangas.map((item) => item.title)).toEqual(titles);
    });

    it("keeps safe titles when negative genre filters are present", async () => {
      vi.spyOn((source as any).client, "get").mockResolvedValue(mockSearchResults);

      const safe = await source.search("solo", 1, {
        "genre[]": ["-adult", "-mature"],
      });
      expect(safe.mangas).toHaveLength(1);

      const excluded = await source.search("solo", 1, {
        "genre[]": ["-fantasy"],
      });
      expect(excluded.mangas).toHaveLength(0);
    });

    it("returns empty results for page > 1 on text search without network call", async () => {
      const getSpy = vi.spyOn((source as any).client, "get");

      const result = await source.search("solo", 2);
      expect(getSpy).not.toHaveBeenCalled();
      expect(result.mangas).toEqual([]);
      expect(result.hasNextPage).toBe(false);
    });

    it("handles empty search results gracefully", async () => {
      vi.spyOn((source as any).client, "get").mockResolvedValue([]);

      const result = await source.search("nonexistentquery", 1);
      expect(result.mangas).toEqual([]);
      expect(result.hasNextPage).toBe(false);
    });

    it("delegates to filtered comics browse when query is empty", async () => {
      const getSpy = vi.spyOn((source as any).client, "get").mockResolvedValue({
        page: 1,
        perPage: 12,
        total: 12,
        totalPages: 1,
        items: mockSearchResults,
      });

      const result = await source.search("", 1, { type: "Manhwa", status: "Completed" });
      expect(getSpy).toHaveBeenCalledWith("/comics", {
        page: 1,
        type: "Manhwa",
        status: "Completed",
      });
      expect(result.mangas).toHaveLength(1);
    });

    it("performs a single-page fetch when empty-query browse has no local filters", async () => {
      const getSpy = vi.spyOn((source as any).client, "get").mockResolvedValue({
        page: 1,
        perPage: 12,
        total: 120,
        totalPages: 10,
        items: [],
      });

      const result = await source.search("", 1);
      expect(getSpy).toHaveBeenCalledTimes(1);
      expect(getSpy).toHaveBeenCalledWith("/comics", { page: 1 });
      expect(result).toEqual({ mangas: [], hasNextPage: false });
    });

    it("bounds sparse genre scanning to MAX_SCAN_PAGES and computes hasNextPage accurately", async () => {
      const nonHaremPage = (page: number): KomikuIIComicsListResponse => ({
        page,
        perPage: 12,
        total: 6660,
        totalPages: 555,
        items: Array.from({ length: 12 }, (_, idx) => ({
          id: page * 100 + idx,
          slug: `non-harem-${page}-${idx}`,
          title: `Non Harem ${page}-${idx}`,
          type: "Manhwa",
          status: "Ongoing",
          genres: ["Action", "Fantasy"],
          coverUrl: `https://content.komiku.me/${page}-${idx}.jpg`,
        })),
      });

      const haremMatchPage = (page: number): KomikuIIComicsListResponse => ({
        ...nonHaremPage(page),
        items: [
          ...nonHaremPage(page).items.slice(0, 11),
          {
            id: 9999,
            slug: "matched-harem-title",
            title: "Matched Harem Title",
            type: "Manhwa",
            status: "Ongoing",
            genres: ["Fantasy", "Harem"],
            coverUrl: "https://content.komiku.me/harem.jpg",
          },
        ],
      });

      const getSpy = vi.spyOn((source as any).client, "get")
        .mockResolvedValueOnce(nonHaremPage(1))
        .mockResolvedValueOnce(nonHaremPage(2))
        .mockResolvedValueOnce(haremMatchPage(3));

      const matched = await source.search("", 1, { "genre[]": ["Harem"] });
      expect(getSpy).toHaveBeenCalledTimes(3);
      expect(matched.mangas.map((m) => m.title)).toEqual(["Matched Harem Title"]);
      expect(matched.mangas[0].genres).toEqual(["Fantasy", "Harem"]);
      expect(matched.hasNextPage).toBe(true);

      // Stops after MAX_SCAN_PAGES = 5 when none match across 5 pages while totalPages = 555
      getSpy.mockReset();
      getSpy.mockImplementation(async (_path, params?: unknown) =>
        nonHaremPage(Number((params as { page?: number } | undefined)?.page ?? 1))
      );

      const exhaustedWindow = await source.search("", 1, { "genre[]": ["Harem"] });
      expect(MAX_SCAN_PAGES).toBe(5);
      expect(getSpy).toHaveBeenCalledTimes(5);
      expect(exhaustedWindow.mangas).toEqual([]);
      expect(exhaustedWindow.hasNextPage).toBe(true);

      // Sets hasNextPage=false when upstream runs out within the scan window
      getSpy.mockReset();
      getSpy.mockImplementation(async (_path, params?: unknown) => ({
        ...nonHaremPage(Number((params as { page?: number } | undefined)?.page ?? 1)),
        totalPages: 3,
      }));

      const endOfCatalog = await source.search("", 1, { "genre[]": ["Harem"] });
      expect(getSpy).toHaveBeenCalledTimes(3);
      expect(endOfCatalog.mangas).toEqual([]);
      expect(endOfCatalog.hasNextPage).toBe(false);
    });

    it("enforces strict Q13 unknown metadata rules for include/exclude genres, format, and status", async () => {
      const unknownGenresItem: KomikuIIItem = {
        id: 7001,
        slug: "unknown-genres",
        title: "Unknown Genres Title",
        type: "Manhwa",
        status: "Ongoing",
        coverUrl: "https://content.komiku.me/unknown.jpg",
      };
      const unknownFormatStatusItem: KomikuIIItem = {
        id: 7002,
        slug: "unknown-format-status",
        title: "Unknown Format Status",
        genres: ["Action"],
        coverUrl: "https://content.komiku.me/unknown2.jpg",
      };
      const knownActionItem: KomikuIIItem = {
        id: 7003,
        slug: "known-action",
        title: "Known Action",
        type: "Manhwa",
        status: "Ongoing",
        genres: ["Action"],
        coverUrl: "https://content.komiku.me/action.jpg",
      };

      vi.spyOn((source as any).client, "get").mockResolvedValue({
        page: 1,
        perPage: 12,
        total: 3,
        totalPages: 1,
        items: [unknownGenresItem, unknownFormatStatusItem, knownActionItem],
      });

      const included = await source.search("", 1, { "genre[]": ["Harem"] });
      expect(included.mangas).toEqual([]);

      const excluded = await source.search("", 1, { "genre[]": ["-Harem"] });
      expect(excluded.mangas.map((item) => item.title)).toEqual([
        "Unknown Format Status",
        "Known Action",
      ]);

      const byFormat = await source.search("", 1, { "format[]": ["Manhwa"] });
      expect(byFormat.mangas.map((item) => item.title)).toEqual([
        "Unknown Genres Title",
        "Known Action",
      ]);

      const byStatus = await source.search("", 1, { status: "Ongoing" });
      expect(byStatus.mangas.map((item) => item.title)).toEqual([
        "Unknown Genres Title",
        "Known Action",
      ]);
    });
  });

  describe("Detail", () => {
    const mockDetail: KomikuIIDetail = {
      id: 45959,
      slug: "legend-of-star-general",
      title: "Legend of Star General",
      alt: "Star Armor Soul",
      type: "Manhua",
      genres: ["Action", "Sci-Fi"],
      status: "Ongoing",
      author: "Author A",
      artist: "Artist B",
      synopsis: "<p>Song Yunxiang returns with 60 years of combat experience.</p>",
      rating: 8.5,
      coverUrl: "https://content.komiku.me/cover1.jpg",
    };

    it("parses detail using compound mangaId", async () => {
      const getSpy = vi.spyOn((source as any).client, "get").mockResolvedValue(mockDetail);

      const detail = await source.getDetail("45959::legend-of-star-general");
      expect(getSpy).toHaveBeenCalledWith("/comics/legend-of-star-general");
      expect(detail).toEqual({
        id: "45959::legend-of-star-general",
        title: "Legend of Star General",
        originalTitle: "Star Armor Soul",
        coverUrl: "https://content.komiku.me/cover1.jpg",
        description: "Song Yunxiang returns with 60 years of combat experience.",
        author: "Author A",
        artist: "Artist B",
        genres: ["Action", "Sci-Fi"],
        status: "ONGOING",
        format: "Manhua",
        score: 8.5,
        latestChapter: undefined,
        latestChapterTime: undefined,
      });
    });

    it("parses detail using slug-only mangaId", async () => {
      vi.spyOn((source as any).client, "get").mockResolvedValue(mockDetail);

      const detail = await source.getDetail("legend-of-star-general");
      expect(detail.id).toBe("45959::legend-of-star-general");
    });

    it("throws when manga is not found", async () => {
      vi.spyOn((source as any).client, "get").mockResolvedValue(null);

      await expect(source.getDetail("missing::not-found")).rejects.toThrow("Komiku II: Manga");
    });
  });

  describe("Chapters", () => {
    const mockChapters = [
      {
        id: 488541,
        n: 392,
        title: "Chapter 392",
        releasedLabel: "6 jam lalu",
      },
      {
        id: 488539,
        n: 391,
        title: "Chapter 391",
        releasedLabel: "1 hari lalu",
      },
    ];

    it("fetches chapters directly when comicId is present in compound mangaId", async () => {
      const getSpy = vi.spyOn((source as any).client, "get").mockResolvedValue(mockChapters);

      const chapters = await source.getChapters("45959::legend-of-star-general");
      expect(getSpy).toHaveBeenCalledWith("/comics/45959/chapters");
      expect(chapters).toHaveLength(2);
      expect(chapters[0]).toEqual({
        id: "45959::488541",
        mangaId: "45959::legend-of-star-general",
        number: 392,
        title: "Chapter 392",
        date: "6 jam lalu",
        isLocked: false,
      });
      expect(chapters[1].id).toBe("45959::488539");
      expect(chapters[1].number).toBe(391);
    });

    it("resolves detail first if only slug is provided in mangaId", async () => {
      const getSpy = vi.spyOn((source as any).client, "get");
      // First call is getDetail
      getSpy.mockResolvedValueOnce({
        id: 45959,
        slug: "legend-of-star-general",
        title: "Legend of Star General",
        coverUrl: "",
      });
      // Second call is getChapters
      getSpy.mockResolvedValueOnce(mockChapters);

      const chapters = await source.getChapters("legend-of-star-general");
      expect(getSpy).toHaveBeenNthCalledWith(1, "/comics/legend-of-star-general");
      expect(getSpy).toHaveBeenNthCalledWith(2, "/comics/45959/chapters");
      expect(chapters).toHaveLength(2);
      expect(chapters[0].id).toBe("45959::488541");
    });
  });

  describe("Pages", () => {
    const mockPages: KomikuIIChapterPagesResponse = {
      id: 488541,
      comicId: 45959,
      n: 392,
      title: "Chapter 392",
      pages: [
        { index: 0, url: "https://cdnkomiku.xyz/page0.webp" },
        { index: 1, url: "https://cdnkomiku.xyz/page1.webp" },
      ],
    };

    it("fetches and normalizes chapter pages", async () => {
      const getSpy = vi.spyOn((source as any).client, "get").mockResolvedValue(mockPages);

      const pages = await source.getPages("45959::488541");
      expect(getSpy).toHaveBeenCalledWith("/comics/45959/chapters/id/488541");
      expect(pages.chapterId).toBe("45959::488541");
      expect(pages.pages).toEqual([
        { index: 0, url: "https://cdnkomiku.xyz/page0.webp", referer: "https://01.komiku.asia/" },
        { index: 1, url: "https://cdnkomiku.xyz/page1.webp", referer: "https://01.komiku.asia/" },
      ]);
    });

    it("throws when chapterId format is invalid", async () => {
      await expect(source.getPages("raw_id")).rejects.toThrow("INVALID_CHAPTER_ID");
    });

    it("throws when pages array is missing or empty", async () => {
      vi.spyOn((source as any).client, "get").mockResolvedValue({
        id: 488541,
        comicId: 45959,
        pages: null as any,
      });

      await expect(source.getPages("45959::488541")).rejects.toThrow("Komiku II: No pages found");
    });
  });

  describe("Filters", () => {
    const mockFilters: KomikuIIFiltersResponse = {
      genres: ["Action", "Comedy", "Fantasy"],
      statuses: ["Semua", "Ongoing", "Completed"],
      types: ["Semua", "Manhwa", "Manhua", "Manga"],
    };

    it("maps filter categories and strips 'Semua' option", async () => {
      vi.spyOn((source as any).client, "get").mockResolvedValue(mockFilters);

      const filters = await source.getFilters();
      expect(filters.genres).toEqual([
        { id: "Action", name: "Action" },
        { id: "Comedy", name: "Comedy" },
        { id: "Fantasy", name: "Fantasy" },
      ]);
      expect(filters.statuses).toEqual([
        { id: "Ongoing", name: "Ongoing" },
        { id: "Completed", name: "Completed" },
      ]);
      expect(filters.formats).toEqual([
        { id: "Manhwa", name: "Manhwa" },
        { id: "Manhua", name: "Manhua" },
        { id: "Manga", name: "Manga" },
      ]);
      expect(filters.sorts).toEqual([]);
    });

    it("returns resilient fallback filters if upstream endpoint fails", async () => {
      vi.spyOn((source as any).client, "get").mockRejectedValue(new Error("Network failure"));

      const filters = await source.getFilters();
      expect(filters.genres.length).toBeGreaterThan(0);
      expect(filters.statuses).toEqual([
        { id: "Ongoing", name: "Ongoing" },
        { id: "Completed", name: "Completed" },
      ]);
      expect(filters.formats).toEqual([
        { id: "Manhwa", name: "Manhwa" },
        { id: "Manhua", name: "Manhua" },
        { id: "Manga", name: "Manga" },
      ]);
    });

    it("distinguishes genuine Chapter 0 from unknown metadata in normalizeKomikuIIChapter", () => {
      const chZero = normalizeKomikuIIChapter({ id: 100, n: 0, title: "" }, 45959, "45959::slug");
      expect(chZero.number).toBe(0);
      expect(chZero.title).toBe("Chapter 0");

      const chZeroStr = normalizeKomikuIIChapter({ id: 101, n: "0", title: "" }, 45959, "45959::slug");
      expect(chZeroStr.number).toBe(0);
      expect(chZeroStr.title).toBe("Chapter 0");

      const chPrologue = normalizeKomikuIIChapter({ id: 102, n: "Prologue", title: "" }, 45959, "45959::slug");
      expect(chPrologue.number).toBeNull();
      expect(chPrologue.title).toBe("Prologue");

      const chUnknown = normalizeKomikuIIChapter(
        { id: 103, n: undefined as unknown as string, title: "" },
        45959,
        "45959::slug"
      );
      expect(chUnknown.number).toBeNull();
      expect(chUnknown.title).toBe("Chapter");
    });
  });
});
