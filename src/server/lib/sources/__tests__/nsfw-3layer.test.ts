import { describe, expect, it, vi } from "vitest";
import { sourceRegistry } from "@/shared/sources/source-registry";
import { isContentVisible } from "@/shared/sources/content-policy";
import { loadSourceDetail } from "@/server/lib/sources/content-access";
import { DoujinDesuSource } from "../adapters/doujindesu";
import { KomikindoSource } from "../adapters/komikindo";
import { KomikNesiaSource } from "../adapters/komiknesia";
import { normalizeKomikNesiaMangaDetail, normalizeKomikNesiaMangaItem } from "../adapters/komiknesia/normalizer";
import { KomikuSource } from "../adapters/komiku";
import { normalizeKomikuIIMangaDetail, normalizeKomikuIIMangaItem } from "../adapters/komiku-ii/normalizer";
import { normalizeMangaDetail as normalizeShinigamiDetail, normalizeMangaItem as normalizeShinigamiItem } from "../adapters/shinigami/normalizer";
import { normalizeAsuraMangaDetail, normalizeAsuraMangaItem } from "../adapters/asurascans/normalizer";
import { WestMangaSource } from "../adapters/westmanga";

vi.mock("@/server/lib/cache/redis-cache", () => ({
  CACHE_TTL: { DISCOVERY: 60, DETAIL: 60, CHAPTERS: 60, PAGES: 60 },
  getSourceCacheKey: (source: { id: string }, op: string, params: string) => `${source.id}:${op}:${params}`,
  withCache: vi.fn(async (_key: string, fn: () => Promise<unknown>) => fn()),
}));

vi.mock("@/server/lib/metadata/local-catalog-index", () => ({
  applyLocalCanonicalMetadata: <T>(item: T) => item,
}));

vi.mock("@/server/lib/metadata/turso-catalog", () => ({
  isTursoCatalogEnabled: () => false,
  lookupTursoCatalog: vi.fn(async () => null),
}));

vi.mock("@/server/lib/sources/admin-source-service", () => ({
  getCoreSourceOverrides: vi.fn(async () => ({})),
}));

describe("3-layer automatic NSFW classification", () => {
  it("Layer 1: keeps only DoujinDesu source-wide NSFW while komikindo and komiknesia are mixed SFW", () => {
    const nsfwIds = sourceRegistry.filter((s) => s.isNsfw).map((s) => s.id);
    expect(nsfwIds).toEqual(["doujindesu"]);
    expect(new DoujinDesuSource().isNsfw).toBe(true);
    expect(new KomikindoSource().isNsfw).toBe(false);
    expect(new KomikNesiaSource().isNsfw).toBe(false);
  });

  it("Layer 3: flags restricted genres across all 7 mixed adapters and hides under hideNsfw=true", async () => {
    // 1. Komikindo detail + card badge
    const komikindo = new KomikindoSource();
    const komikindoClient = {
      getHtml: vi
        .fn()
        .mockResolvedValueOnce(
          `<div class="animepost"><a itemprop="url" href="https://komikindo.ch/komik/ecchi-card/"></a><h3><a href="#">Ecchi Card</a></h3><span class="adult">18+</span><img itemprop="image" src="https://komikindo.ch/a.jpg"/></div>` +
            `<div class="animepost"><a itemprop="url" href="https://komikindo.ch/komik/safe-card/"></a><h3><a href="#">Safe Card</a></h3><img itemprop="image" src="https://komikindo.ch/b.jpg"/></div>`,
        )
        .mockResolvedValueOnce(
          `<h1>Adult Detail</h1><div class="genre-info"><a>Action</a><a>Hentai</a></div><div itemprop="description">Desc</div>`,
        ),
    };
    (komikindo as unknown as { client: unknown }).client = komikindoClient;

    const komikindoList = await komikindo.getPopular(1);
    expect(komikindoList.mangas[0].isNsfw).toBe(true);
    expect(komikindoList.mangas[0].contentRating).toBe("pornographic");
    expect(isContentVisible(komikindoList.mangas[0], true)).toBe(false);
    expect(komikindoList.mangas[1].isNsfw).toBeUndefined();
    expect(isContentVisible(komikindoList.mangas[1], true)).toBe(true);

    await expect(loadSourceDetail(komikindo, "hentai-work", { hideNsfw: true })).rejects.toMatchObject({
      code: "CONTENT_RESTRICTED",
      statusCode: 403,
    });

    // 2. KomikNesia normalizer item & detail
    const knNsfwItem = normalizeKomikNesiaMangaItem({
      slug: "adult-kn",
      title: "KN Adult",
      genres: [{ name: "Smut" }, { name: "Romance" }],
    });
    expect(knNsfwItem.isNsfw).toBe(true);
    expect(knNsfwItem.contentRating).toBe("erotica");
    expect(isContentVisible(knNsfwItem, true)).toBe(false);

    const knSafeDetail = normalizeKomikNesiaMangaDetail({
      slug: "safe-kn",
      title: "KN Safe",
      genres: ["Action"],
      description: "Clean",
    });
    expect(knSafeDetail.isNsfw).toBeUndefined();
    expect(isContentVisible(knSafeDetail, true)).toBe(true);

    // 3. WestManga (is_safe=false and genre-based)
    const wmHttp = {
      get: vi
        .fn()
        .mockResolvedValueOnce({ token: "tok", expires_at: Math.floor(Date.now() / 1000) + 3600 })
        .mockResolvedValueOnce({
          data: [
            { id: 1, title: "Flagged By Safety", slug: "unsafe-wm", cover: "https://v1.westmanga.my/c.jpg", is_safe: false },
            { id: 2, title: "Clean WM", slug: "safe-wm", cover: "https://v1.westmanga.my/d.jpg", is_safe: true },
          ],
          paginator: { current_page: 1, last_page: 1 },
        })
        .mockResolvedValueOnce({
          data: {
            id: 3,
            title: "Adult WM",
            slug: "adult-wm",
            cover: "https://v1.westmanga.my/e.jpg",
            genres: [{ name: "Dewasa" }],
          },
        }),
    };
    const wm = new WestMangaSource(wmHttp as never);
    const wmList = await wm.getPopular(1);
    expect(wmList.mangas[0].isNsfw).toBe(true);
    expect(isContentVisible(wmList.mangas[0], true)).toBe(false);
    expect(wmList.mangas[1].isNsfw).toBeUndefined();
    const wmDetail = await wm.getDetail("adult-wm");
    expect(wmDetail.isNsfw).toBe(true);
    expect(wmDetail.contentRating).toBe("erotica");

    // 4. Komiku detail
    const komiku = new KomikuSource();
    (komiku as unknown as { client: unknown }).client = {
      getHtml: vi.fn().mockResolvedValueOnce(
        `<h1>Komik Ecchi</h1><ul class="genre"><li><a>Ecchi</a></li><li><a>Comedy</a></li></ul>`,
      ),
    };
    const komikuDetail = await komiku.getDetail("ecchi-komiku");
    expect(komikuDetail.isNsfw).toBe(true);
    expect(komikuDetail.contentRating).toBe("suggestive");
    expect(isContentVisible(komikuDetail, true)).toBe(false);

    // 5. Komiku II item & detail
    const k2Item = normalizeKomikuIIMangaItem({
      id: 1,
      slug: "adult-k2",
      title: "Adult K2",
      coverUrl: "",
      genres: ["Action", "Adult"],
    });
    expect(k2Item.isNsfw).toBe(true);
    expect(k2Item.contentRating).toBe("erotica");
    const k2Detail = normalizeKomikuIIMangaDetail({
      id: 2,
      slug: "18plus-k2",
      title: "18+ K2",
      coverUrl: "",
      genres: ["18+"],
    });
    expect(k2Detail.isNsfw).toBe(true);
    expect(k2Detail.contentRating).toBe("pornographic");

    // 6. Shinigami item & detail
    const shItem = normalizeShinigamiItem({
      manga_id: "sh-1",
      title: "SH Ecchi",
      cover_image_url: "",
      taxonomy: { Genre: [{ name: "Ecchi", slug: "ecchi" }] },
    });
    expect(shItem.isNsfw).toBe(true);
    expect(shItem.contentRating).toBe("suggestive");
    const shDetail = normalizeShinigamiDetail({
      manga_id: "sh-2",
      title: "SH Smut",
      cover_image_url: "",
      description: "",
      genres: [{ name: "Smut", slug: "smut" }],
      chapters: [],
    } as never);
    expect(shDetail.isNsfw).toBe(true);
    expect(shDetail.contentRating).toBe("erotica");

    // 7. AsuraScans item & detail
    const asItem = normalizeAsuraMangaItem({
      id: 1,
      slug: "as-18",
      title: "AS 18+",
      cover: "",
      genres: [{ id: 1, name: "Hentai", slug: "hentai" }],
    });
    expect(asItem.isNsfw).toBe(true);
    expect(asItem.contentRating).toBe("pornographic");
    const asDetail = normalizeAsuraMangaDetail({
      id: 2,
      slug: "as-ecchi",
      title: "AS Ecchi",
      cover: "",
      genres: [{ id: 2, name: "Ecchi", slug: "ecchi" }],
    });
    expect(asDetail.isNsfw).toBe(true);
    expect(asDetail.contentRating).toBe("suggestive");
    expect(isContentVisible(asDetail, false)).toBe(true);
  });
});
