import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { sourceManager } from "@/server/lib/sources/source-manager";
import { verifyImageUrl } from "@/server/lib/sign-proxy-url";
import type { MangaSource } from "@/shared/sources/source-types";

vi.mock("@/server/lib/cache/redis", () => ({
  isRedisConfigured: false,
  isRedisCommandAllowed: () => false,
  redis: null,
}));

vi.mock("@/server/lib/metadata/turso-catalog", () => ({ isTursoCatalogEnabled: () => false }));

vi.mock("@/server/lib/security/rate-limit", () => ({
  checkRateLimitPolicy: vi.fn().mockResolvedValue({
    success: true,
    headers: {
      "X-RateLimit-Limit": "120",
      "X-RateLimit-Remaining": "119",
      "X-RateLimit-Reset": "60",
    },
  }),
  createRateLimitRejection: vi.fn(),
  applyRateLimitHeaders: vi.fn((response: Response, rateLimit: { headers: Record<string, string> }) => {
    Object.entries(rateLimit.headers).forEach(([key, value]) => response.headers.set(key, value));
    return response;
  }),
}));

import { GET as getFilters } from "../[sourceId]/filters/route";
import { GET as getPopular } from "../[sourceId]/popular/route";
import { GET as getLatest } from "../[sourceId]/latest/route";
import { GET as searchSource } from "../[sourceId]/search/route";
import { GET as getMangaDetail } from "../[sourceId]/manga/[mangaId]/route";
import { GET as getMangaChapters } from "../[sourceId]/manga/[mangaId]/chapters/route";
import { GET as getChapterPages } from "../[sourceId]/manga/[mangaId]/chapters/[chapterId]/pages/route";

function createTestSource(overrides: Partial<MangaSource> = {}): MangaSource {
  return {
    id: "test-source",
    name: "Test Source",
    baseUrl: "https://provider.example",
    isEnabled: true,
    isInstalled: true,
    isNsfw: false,
    isDynamic: false,
    capabilities: {
      popular: true,
      latest: true,
      search: true,
      detail: true,
      chapters: true,
      pages: true,
      filters: true,
    },
    getPopular: vi.fn(async () => ({
      mangas: [{ id: "m1", title: "Safe Work", coverUrl: "https://cdn.example/c.jpg", contentRating: "safe" as const }],
      hasNextPage: false,
    })),
    getLatest: vi.fn(async () => ({
      mangas: [{ id: "m1", title: "Latest Work", coverUrl: "https://cdn.example/c.jpg", contentRating: "safe" as const }],
      hasNextPage: true,
    })),
    search: vi.fn(async () => ({
      mangas: [
        { id: "m1", title: "Safe Match", coverUrl: "https://cdn.example/c.jpg", contentRating: "safe" as const },
        { id: "m2", title: "Adult Match", coverUrl: "https://cdn.example/a.jpg", contentRating: "erotica" as const },
      ],
      hasNextPage: false,
    })),
    getDetail: vi.fn(async (id: string) => ({
      id,
      title: "Detail Title",
      coverUrl: "https://cdn.example/d.jpg",
      description: "Desc",
      genres: ["Action"],
      status: "ONGOING" as const,
      contentRating: "safe" as const,
    })),
    getChapters: vi.fn(async (mangaId: string) => [
      { id: "ch-1", mangaId, number: 1, title: "Chapter 1", date: "2026-01-01", isLocked: false },
    ]),
    getPages: vi.fn(async (chapterId: string) => ({
      chapterId,
      pages: [{ index: 0, url: "https://cdn.example/p1.jpg" }],
    })),
    getFilters: vi.fn(async () => ({
      genres: [{ id: "action", name: "Action" }],
      formats: [],
      statuses: [],
      sorts: [],
    })),
    ...overrides,
  };
}

describe("Refactored /api/sources/[sourceId]/* routes via SourceExecutionSeam", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("removes sensitive genre choices in safe mode", async () => {
    const source = createTestSource({ getFilters: vi.fn(async () => ({
      genres: [{ id: "action", name: "Action" }, { id: "ecchi", name: "Ecchi" }, { id: "x", name: "Erotica" }],
      formats: [], statuses: [], sorts: [],
    })) });
    vi.spyOn(sourceManager, "getSource").mockResolvedValue(source);
    const response = await getFilters(
      new NextRequest("https://yomirra.example/api/sources/test-source/filters"),
      { params: Promise.resolve({ sourceId: "test-source" }) },
    );
    expect(response.status).toBe(200);
    expect((await response.json()).data.genres).toEqual([{ id: "action", name: "Action" }]);
  });

  it("keeps an opted-in chapter private with an HMAC-signed image and exact ID", async () => {
    const chapterId = "Chapter-Exact";
    const source = createTestSource();
    const getChapters = vi.fn(async (id: string) => (await source.getChapters(id)).map((chapter) => ({ ...chapter, id: chapterId })));
    vi.spyOn(sourceManager, "getSource").mockResolvedValue({ ...source, getChapters });
    const pages = (optedIn = false) => getChapterPages(
      new NextRequest(`https://yomirra.example/api/sources/test-source/manga/restricted/chapters/${chapterId}/pages?hideNsfw=${optedIn ? "false" : "true"}`, {
        ...(optedIn ? { headers: { cookie: "yomirra-hide-nsfw=false" } } : {}),
      }),
      { params: Promise.resolve({ sourceId: source.id, mangaId: "restricted", chapterId }) },
    );

    const safe = await pages();
    expect(safe.status).toBe(200);
    expect(source.getPages).toHaveBeenCalledWith(chapterId, expect.anything());
    const allowed = await pages(true);
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("Cache-Control")).toBe("private, no-store");
    expect(allowed.headers.get("CDN-Cache-Control")).toBeNull();
    const { data } = await allowed.json();
    expect(data.chapterId).toBe(chapterId);
    const url = new URL(data.pages[0].url, "https://yomirra.example");
    expect(url.searchParams.get("url")).toBe("https://cdn.example/p1.jpg");
    expect(verifyImageUrl(
      "https://cdn.example/p1.jpg",
      url.searchParams.get("sig") ?? "",
      "https://provider.example",
      undefined,
      true,
    )).toBe(true);
  });
  it("keeps komiku-ii detail, chapter and reader-page API parity for UNKNOWN metadata", async () => {
    const source = createTestSource({
      id: "komiku-ii",
      getDetail: vi.fn(async (id: string) => ({
        id,
        title: "Komiku II fixture",
        coverUrl: "https://cdn.example/d.jpg",
        description: "Unknown-rating fixture",
        genres: [],
        status: "UNKNOWN" as const,
        contentRating: "unknown" as const,
      })),
    });
    vi.spyOn(sourceManager, "getSource").mockResolvedValue(source);

    const detail = await getMangaDetail(
      new NextRequest("https://yomirra.example/api/sources/komiku-ii/manga/work-1"),
      { params: Promise.resolve({ sourceId: "komiku-ii", mangaId: "work-1" }) },
    );
    const chapter = await getMangaChapters(
      new NextRequest("https://yomirra.example/api/sources/komiku-ii/manga/work-1/chapters"),
      { params: Promise.resolve({ sourceId: "komiku-ii", mangaId: "work-1" }) },
    );
    const pages = await getChapterPages(
      new NextRequest("https://yomirra.example/api/sources/komiku-ii/manga/work-1/chapters/ch-1/pages"),
      { params: Promise.resolve({ sourceId: "komiku-ii", mangaId: "work-1", chapterId: "ch-1" }) },
    );

    expect(detail.status).toBe(200);
    expect((await detail.json()).data.contentRating).toBe("unknown");
    expect(chapter.status).toBe(200);
    expect((await chapter.json()).data[0].id).toBe("ch-1");
    expect(pages.status).toBe(200);
    expect((await pages.json()).data.chapterId).toBe("ch-1");
  });
  it("signs the original MangaDex cover only for a matching safe detail", async () => {
    const original = "https://uploads.mangadex.org/covers/manga-safe/cover-id.png";
    const base = createTestSource({ id: "mangadex" });
    const getDetail = vi.fn(async (id: string) => ({
      ...await base.getDetail(id),
      coverUrl: id === "manga-safe" || id === "manga-adult" ? `${original}.512.jpg` : "https://cdn.example.com/other.png",
      contentRating: id === "manga-adult" ? "erotica" as const : "safe" as const,
    }));
    vi.spyOn(sourceManager, "getSource").mockResolvedValue({ ...base, getDetail });
    const detail = (mangaId: string, query = "") => getMangaDetail(
      new NextRequest(`https://yomirra.example/api/sources/mangadex/manga/${mangaId}${query}`),
      { params: Promise.resolve({ sourceId: "mangadex", mangaId }) }
    );

    expect((await (await detail("manga-safe")).json()).data.coverProxyUrl).toBeUndefined();
    const response = await detail("manga-safe", "?coverFallback=1&url=https://cdn.example.com/ignore.png");
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, max-age=120");
    const proxy = new URL((await response.json()).data.coverProxyUrl, "https://yomirra.example");
    expect(proxy.pathname).toBe("/api/proxy/image");
    expect(proxy.searchParams.get("url")).toBe(original);
    expect(verifyImageUrl(original, proxy.searchParams.get("sig") ?? "")).toBe(true);
    expect((await (await detail("manga-other", "?coverFallback=1")).json()).data.coverProxyUrl).toBeUndefined();
    expect((await detail("manga-adult", "?coverFallback=1")).status).toBe(403);
  });

  it("handles filters, popular, latest, search, detail, and chapters with Wave 1A cache headers", async () => {
    const src = createTestSource();
    vi.spyOn(sourceManager, "getSource").mockResolvedValue(src);

    const filtersRes = await getFilters(
      new NextRequest("https://yomirra.example/api/sources/test-source/filters"),
      { params: Promise.resolve({ sourceId: "test-source" }) }
    );
    expect(filtersRes.status).toBe(200);
    expect(filtersRes.headers.get("Cache-Control")).toContain("public, max-age=300");

    const popularRes = await getPopular(
      new NextRequest("https://yomirra.example/api/sources/test-source/popular"),
      { params: Promise.resolve({ sourceId: "test-source" }) }
    );
    expect(popularRes.status).toBe(200);
    expect(popularRes.headers.get("Cache-Control")).toContain("public, max-age=120");

    const latestRes = await getLatest(
      new NextRequest("https://yomirra.example/api/sources/test-source/latest?page=2"),
      { params: Promise.resolve({ sourceId: "test-source" }) }
    );
    expect(latestRes.status).toBe(200);
    expect(src.getLatest).toHaveBeenCalledWith(2, expect.objectContaining({ hideNsfw: true }));

    const searchRes = await searchSource(
      new NextRequest("https://yomirra.example/api/sources/test-source/search?q=solo&page=1"),
      { params: Promise.resolve({ sourceId: "test-source" }) }
    );
    expect(searchRes.status).toBe(200);
    const searchJson = await searchRes.json();
    expect(searchJson.data.mangas.map((m: { id: string }) => m.id)).toEqual(["m1"]);

    const detailRes = await getMangaDetail(
      new NextRequest("https://yomirra.example/api/sources/test-source/manga/m1"),
      { params: Promise.resolve({ sourceId: "test-source", mangaId: "m1" }) }
    );
    expect(detailRes.status).toBe(200);

    const chaptersRes = await getMangaChapters(
      new NextRequest("https://yomirra.example/api/sources/test-source/manga/m1/chapters"),
      { params: Promise.resolve({ sourceId: "test-source", mangaId: "m1" }) }
    );
    expect(chaptersRes.status).toBe(200);
  });

  it("returns empty filter structure when filters capability is disabled", async () => {
    const src = createTestSource({
      capabilities: {
        popular: true,
        latest: true,
        search: true,
        detail: true,
        chapters: true,
        pages: true,
        filters: false,
      },
    });
    vi.spyOn(sourceManager, "getSource").mockResolvedValue(src);

    const res = await getFilters(
      new NextRequest("https://yomirra.example/api/sources/test-source/filters"),
      { params: Promise.resolve({ sourceId: "test-source" }) }
    );
    expect(res.status).toBe(200);
    expect(src.getFilters).not.toHaveBeenCalled();
    expect(await res.json()).toEqual({ data: { genres: [], formats: [], statuses: [], sorts: [] } });
  });

  it("marks pages route as private max-age=120 using capabilities.ephemeralPageUrls and directParentVerification", async () => {
    const ephemeralProvider = createTestSource({
      id: "ephemeral-provider",
      capabilities: {
        popular: true,
        latest: true,
        search: true,
        detail: true,
        chapters: true,
        pages: true,
        ephemeralPageUrls: true,
        directParentVerification: true,
      },
    });
    vi.spyOn(sourceManager, "getSource").mockResolvedValue(ephemeralProvider);

    const res = await getChapterPages(
      new NextRequest("https://yomirra.example/api/sources/ephemeral-provider/manga/m1/chapters/ch-alt/pages"),
      { params: Promise.resolve({ sourceId: "ephemeral-provider", mangaId: "m1", chapterId: "ch-alt" }) }
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, max-age=120");
    expect(res.headers.get("CDN-Cache-Control")).toBeNull();
    expect(ephemeralProvider.getChapters).not.toHaveBeenCalled();
    expect(ephemeralProvider.getPages).toHaveBeenCalledWith("ch-alt", {
      hideNsfw: true,
      preferredLanguages: undefined,
      dataSaver: false,
      mangaId: "m1",
    });
  });

  it("keeps non-ephemeral pages publicly cacheable when request is safe", async () => {
    const staticProvider = createTestSource({
      id: "static-provider",
      capabilities: {
        popular: true,
        latest: true,
        search: true,
        detail: true,
        chapters: true,
        pages: true,
        ephemeralPageUrls: false,
        directParentVerification: false,
      },
    });
    vi.spyOn(sourceManager, "getSource").mockResolvedValue(staticProvider);

    const res = await getChapterPages(
      new NextRequest("https://yomirra.example/api/sources/static-provider/manga/m1/chapters/ch-1/pages"),
      { params: Promise.resolve({ sourceId: "static-provider", mangaId: "m1", chapterId: "ch-1" }) }
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=300, s-maxage=3600, stale-while-revalidate=86400");
    expect(res.headers.get("CDN-Cache-Control")).toBe("public, s-maxage=3600, stale-while-revalidate=86400");
    expect(staticProvider.getChapters).toHaveBeenCalledWith("m1", expect.any(Object));
  });
});
