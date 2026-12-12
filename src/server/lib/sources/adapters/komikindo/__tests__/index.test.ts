import { describe, it, expect, vi, beforeEach } from "vitest";
import { KomikindoSource } from "../index";

const mockHttpClient = {
  getHtml: vi.fn(),
  get: vi.fn(),
  getConfig: vi.fn().mockReturnValue({ baseUrl: "https://komikindo.ch" })
};

vi.mock("../../base/http-client", () => {
  return {
    HttpClient: class {
      constructor() {
        return mockHttpClient;
      }
    }
  };
});

// Mock Redis connection attempt inside filter-cache
vi.mock("../filter-cache", () => {
  return {
    komikindoFilterCache: {
      get: vi.fn().mockResolvedValue(null),
      set: vi.fn().mockResolvedValue(true)
    }
  };
});

describe("KomikindoSource", () => {
  let source: KomikindoSource;

  beforeEach(() => {
    vi.clearAllMocks();
    source = new KomikindoSource();
  });

  it("uses one REST taxonomy request and leaves unlabeled works unknown", async () => {
    mockHttpClient.getHtml.mockResolvedValueOnce(["clean", "restricted", "unknown"].map(id =>
      `<div class="animepost"><h3><a itemprop="url" href="/komik/${id}/">${id}</a></h3></div>`
    ).join(""));
    mockHttpClient.get.mockResolvedValueOnce([
      { slug: "clean", class_list: ["genres-action"] },
      { slug: "restricted", class_list: ["genres-ecchi"] },
    ]);
    const { mangas } = await source.getPopular(1);
    expect(mockHttpClient.get).toHaveBeenCalledWith("/wp-json/wp/v2/manga", {
      "slug[]": ["clean", "restricted", "unknown"], per_page: 3, _fields: "slug,class_list",
    });
    expect(mangas[0]).toMatchObject({ id: "clean", genres: ["action"] });
    expect(mangas[1]).toMatchObject({ id: "restricted", isNsfw: true });
    expect(mangas[2].genres).toBeUndefined();
  });

  it("recognizes source chapter permalinks and preserves chapter ordering", async () => {
    mockHttpClient.getHtml.mockResolvedValueOnce(`
      <ul id="chapter_list">
        <li><span class="lchx"><a href="/fixture-chapter-2/">Chapter 2</a></span><span class="dtx">Today</span></li>
        <li><span class="lchx"><a href="https://www.komikindo.ch/fixture-chapter-1/?view=reader">Chapter 1</a></span></li>
        <li><span class="lchx"><a href="https://example.test/unrelated/">Chapter 3</a></span></li>
      </ul>
    `);

    const chapters = await source.getChapters("fixture");
    expect(mockHttpClient.getHtml).toHaveBeenCalledExactlyOnceWith("/komik/fixture/");
    expect(chapters).toEqual([
      { id: "fixture-chapter-2", mangaId: "fixture", number: 2, title: "Chapter 2", date: "Today", isLocked: false },
      { id: "fixture-chapter-1", mangaId: "fixture", number: 1, title: "Chapter 1", date: "", isLocked: false },
    ]);
  });

  it("resolves reader images against the effective chapter URL", async () => {
    source = new KomikindoSource("https://mirror.example.test");
    mockHttpClient.getHtml.mockResolvedValueOnce(`
      <div id="chimg-auh">
        <img src="/images/001.jpg">
        <img data-src="002.jpg">
        <img src="//new-cdn.example.test/cross-origin.jpg">
        <img src="https://CDN.example.test:443/003.jpg?sig=example%2Fsignature">
        <img src="/tracker.gif">
        <a href="/ad/"><img src="/ad.jpg"></a>
      </div>
    `);

    const result = await source.getPages("fixture-chapter-1");
    expect(mockHttpClient.getHtml).toHaveBeenCalledExactlyOnceWith("/fixture-chapter-1/");
    expect(result).toEqual({
      chapterId: "fixture-chapter-1",
      pages: [
        { index: 0, url: "https://mirror.example.test/images/001.jpg", referer: "https://mirror.example.test" },
        { index: 1, url: "https://mirror.example.test/fixture-chapter-1/002.jpg", referer: "https://mirror.example.test" },
        { index: 2, url: "https://CDN.example.test:443/003.jpg?sig=example%2Fsignature", referer: "https://mirror.example.test" },
      ],
    });
  });

  it("limits the configured www origin and its bare alias to the configured scheme and port", async () => {
    source = new KomikindoSource("https://www.mirror.example.test");
    mockHttpClient.getHtml.mockResolvedValueOnce(`
      <ul id="chapter_list">
        <li><span class="lchx"><a href="https://www.mirror.example.test/fixture-chapter-1/">Chapter 1</a></span></li>
        <li><span class="lchx"><a href="https://mirror.example.test/fixture-chapter-2/">Chapter 2</a></span></li>
        <li><span class="lchx"><a href="https://www.www.mirror.example.test/unrelated/">Chapter 3</a></span></li>
        <li><span class="lchx"><a href="http://mirror.example.test/unrelated/">Chapter 4</a></span></li>
        <li><span class="lchx"><a href="https://mirror.example.test:8443/unrelated/">Chapter 5</a></span></li>
      </ul>
    `);

    const chapters = await source.getChapters("fixture");
    expect(chapters.map((chapter) => chapter.id)).toEqual(["fixture-chapter-1", "fixture-chapter-2"]);
  });

  describe("search", () => {
    it("should use /page/X/ route and parse results", async () => {
      const fixture = `
        <div class="animepost">
          <div class="animposx">
            <a itemprop="url" href="https://komikindo.ch/komik/solo-leveling/">
              <img itemprop="image" src="https://komikindo.ch/wp-content/uploads/2020/12/solo.jpg" />
            </a>
            <div class="tt">
              <h4>Solo Leveling</h4>
            </div>
          </div>
        </div>
      `;

      mockHttpClient.getHtml.mockResolvedValueOnce(fixture);

      const results = await source.search("solo", 1);

      expect(mockHttpClient.getHtml).toHaveBeenCalledWith("/page/1/", { s: "solo" });
      expect(results.mangas.length).toBe(1);
      expect(results.mangas[0].title).toBe("Solo Leveling");
      expect(results.mangas[0].id).toBe("solo-leveling");
      expect(results.mangas[0].coverUrl).toBe("https://komikindo.ch/wp-content/uploads/2020/12/solo.jpg");
    });

    it("keeps verified genre matches and marks an inconsistent provider page as partial", async () => {
      const listing = ["card-match", "rest-match", "mismatch", "unknown"].map((id) => `
        <div class="animepost">
          <h3><a itemprop="url" href="/komik/${id}/">${id}</a></h3>
          ${id === "card-match" ? '<div class="genre"><a>Action</a><a>Slice of Life</a></div>' : ""}
        </div>`).join("");
      mockHttpClient.getHtml.mockResolvedValueOnce(`${listing}<div class="pagination"><a class="next"></a></div>`);
      mockHttpClient.get.mockResolvedValueOnce([
        { slug: "rest-match", class_list: ["genres-action", "genres-slice-of-life"] },
        { slug: "mismatch", class_list: ["genres-slice-of-life"] },
      ]);

      const result = await source.search("", 1, { "genre[]": ["action", "slice-of-life"] });

      expect(mockHttpClient.getHtml).toHaveBeenCalledWith("/page/1/", {
        s: "", "genre[]": ["action", "slice-of-life"],
      });
      expect(result.mangas.map(({ id }) => id)).toEqual(["card-match", "rest-match"]);
      expect(result).toMatchObject({ hasNextPage: true, partial: true });
    });

    it.each([
      ["format", { "format[]": ["Manga"], sort: "popular" }, { s: "", type: "Manga", order: "popular" }],
      ["status", { status: "ongoing", sort: "latest" }, { s: "", status: "ongoing", order: "update" }],
    ])(
      "preserves a %s filter on the empty-query listing route",
      async (_facet, filters, expectedParams) => {
      const fixture = "<div class=\"animepost\"></div>";
      mockHttpClient.getHtml.mockResolvedValueOnce(fixture);

      await source.search("", 1, filters);

      expect(mockHttpClient.getHtml).toHaveBeenCalledWith("/page/1/", expectedParams);
      },
    );
  });
});
