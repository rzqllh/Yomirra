import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { contentCacheKey, findMangaChapter, getRequestReadOptions, getVerifiedRequestReadOptions, loadReadableSourcePages, loadSourceCatalog, loadSourceDetail, loadSourcePages } from "../content-access";
import type { MangaSource } from "@/shared/sources/source-types";
import { withCache } from "@/server/lib/cache/redis-cache";
import { MemoryCanonicalStore, setCanonicalStoreForTesting } from "../canonical-store";
import { resolveCanonicalCandidate } from "../canonical-matcher";

vi.mock("@/server/lib/cache/redis-cache", () => ({
  CACHE_TTL: { DISCOVERY: 1800, DETAIL: 86400, CHAPTERS: 1800, PAGES: 604800 },
  getSourceCacheKey: (source: MangaSource, operation: string, params: string) => `${source.id}:${operation}:${params}`,
  withCache: vi.fn((_key, fetcher) => fetcher()),
}));

function source(overrides: Partial<MangaSource> = {}): MangaSource {
  return { id: "test", name: "Test", isEnabled: true, isInstalled: true, isNsfw: false, isDynamic: false,
    capabilities: { popular: true, latest: true, search: true, detail: true, chapters: true, pages: true, filters: false },
    getPopular: vi.fn(async () => ({ mangas: [{ id: "safe", title: "Safe", coverUrl: "", contentRating: "safe" as const }, { id: "adult", title: "Adult", coverUrl: "", contentRating: "erotica" as const }, { id: "unknown", title: "Unknown", coverUrl: "", contentRating: "unknown" as const }, { id: "unclassified", title: "Unclassified", coverUrl: "" }], hasNextPage: false })),
    search: vi.fn(), getLatest: vi.fn(), getDetail: vi.fn(), getChapters: vi.fn(), getPages: vi.fn(async () => ({ chapterId: "c", pages: [] })), getFilters: vi.fn(), ...overrides };
}

describe("read request policy boundaries", () => {
  it("requires the non-authenticated 18+ cookie for the unrestricted preference", async () => {
    expect(getRequestReadOptions(new NextRequest("http://localhost/api"))).toMatchObject({ hideNsfw: true });
    expect(getRequestReadOptions(new NextRequest("http://localhost/api?hideNsfw=false"))).toMatchObject({ hideNsfw: true });
    expect(getRequestReadOptions(new NextRequest("http://localhost/api?hideNsfw=false", { headers: { cookie: "yomirra-hide-nsfw=true" } }))).toMatchObject({ hideNsfw: true });
    expect(getRequestReadOptions(new NextRequest("http://localhost/api?hideNsfw=false", { headers: { cookie: "yomirra-hide-nsfw=false" } }))).toMatchObject({ hideNsfw: true });
    expect(getRequestReadOptions(new NextRequest("http://localhost/api", { headers: { cookie: "yomirra-hide-nsfw=false" } }))).toMatchObject({ hideNsfw: true });
    expect(getRequestReadOptions(new NextRequest("http://localhost/api?hideNsfw=true", { headers: { cookie: "yomirra-hide-nsfw=false" } }))).toMatchObject({ hideNsfw: true });
    expect(getRequestReadOptions(new NextRequest("http://localhost/api?hideNsfw=invalid", { headers: { cookie: "yomirra-hide-nsfw=false" } }))).toMatchObject({ hideNsfw: true });
    expect((await getVerifiedRequestReadOptions(new NextRequest("http://localhost/api", {
      headers: { cookie: "yomirra-hide-nsfw=false" },
    }))).hideNsfw).toBe(false);
    expect((await getVerifiedRequestReadOptions(new NextRequest("http://localhost/api", {
      headers: { cookie: "yomirra-hide-nsfw=false" },
    }))).allowRestrictedSources).toBe(true);
    await expect(loadSourceCatalog(source({ isNsfw: true }), "popular", 1, await getVerifiedRequestReadOptions(new NextRequest("http://localhost/api", {
      headers: { cookie: "yomirra-hide-nsfw=false" },
    })))).resolves.toHaveProperty("mangas");
    expect((await getVerifiedRequestReadOptions(new NextRequest("http://localhost/api?hideNsfw=false", {
      headers: { cookie: "yomirra-hide-nsfw=false" },
    }))).hideNsfw).toBe(false);
    expect((await getVerifiedRequestReadOptions(new NextRequest("http://localhost/api?hideNsfw=false"))).hideNsfw).toBe(true);
  });
  it("treats ordinary opt-in as a preference and not a restricted source entitlement", async () => {
    const request = new NextRequest("http://localhost/api?showNonExplicit=true", {
      headers: { cookie: "yomirra-show-nonexplicit=true" },
    });
    const options = await getVerifiedRequestReadOptions(request);
    expect(options).toMatchObject({ hideNsfw: true, showNonExplicit: true });
    expect(options.allowRestrictedSources).not.toBe(true);
    const adapter = source({
      getPopular: vi.fn(async () => ({ mangas: [
        { id: "non-explicit", title: "Fixture", coverUrl: "", contentRating: "suggestive" as const, genres: ["Ecchi"] },
        { id: "restricted", title: "Restricted fixture", coverUrl: "", contentRating: "erotica" as const, genres: ["Ecchi"] },
      ], hasNextPage: false })),
    });
    expect((await loadSourceCatalog(adapter, "popular", 1, options)).mangas.map(item => item.id)).toEqual(["non-explicit"]);
    await expect(loadSourceCatalog(source({ isNsfw: true }), "popular", 1, options)).rejects.toMatchObject({ code: "CONTENT_RESTRICTED" });
    const cookieOnly = await getVerifiedRequestReadOptions(new NextRequest("http://localhost/api?hideNsfw=true", {
      headers: { cookie: "yomirra-show-nonexplicit=true" },
    }));
    expect(cookieOnly).toMatchObject({ hideNsfw: true, showNonExplicit: true });
    expect(cookieOnly.allowRestrictedSources).not.toBe(true);
    for (const value of ["false", "invalid"]) {
      const denied = await getVerifiedRequestReadOptions(new NextRequest(`http://localhost/api?showNonExplicit=${value}`, {
        headers: { cookie: "yomirra-show-nonexplicit=true" },
      }));
      expect(denied.showNonExplicit).not.toBe(true);
    }
    const queryOnly = await getVerifiedRequestReadOptions(new NextRequest("http://localhost/api?showNonExplicit=true"));
    expect(queryOnly.showNonExplicit).not.toBe(true);
  });

  it("does not fetch disabled or adult-only sources by default", async () => {
    const adult = source({ isNsfw: true });
    await expect(loadSourceCatalog(adult, "popular", 1)).rejects.toMatchObject({ code: "CONTENT_RESTRICTED" });
    expect(adult.getPopular).not.toHaveBeenCalled();
    await expect(loadSourceCatalog(adult, "popular", 1, { hideNsfw: false })).rejects.toMatchObject({ code: "CONTENT_RESTRICTED" });
    expect(adult.getPopular).not.toHaveBeenCalled();
    await expect(loadSourceCatalog(adult, "popular", 1, { hideNsfw: false, allowRestrictedSources: true })).resolves.toHaveProperty("mangas");
    await expect(loadSourceCatalog(source({ isEnabled: false }), "popular", 1)).rejects.toMatchObject({ code: "SOURCE_DISABLED" });
  });
  it("filters restricted catalog entries before returning them", async () => {
    expect((await loadSourceCatalog(source(), "popular", 1)).mangas.map((item) => item.id)).toEqual(["safe", "unknown", "unclassified"]);
  });
  it("keeps unclassified Kiryuu titles available in safe-mode discovery and reading", async () => {
    const item = source({
      id: "kiryuu",
      getDetail: vi.fn(async () => ({ id: "work", title: "Unknown", coverUrl: "" }) as Awaited<ReturnType<MangaSource["getDetail"]>>),
      getChapters: vi.fn(async () => [{ id: "c", mangaId: "work", number: 1, title: "One", date: "" }]),
    });

    expect((await loadSourceCatalog(item, "popular", 1)).mangas.map(({ id }) => id)).toEqual(["safe", "unknown", "unclassified"]);
    await expect(loadReadableSourcePages(item, "work", "c")).resolves.toMatchObject({ chapterId: "c" });
    expect(item.getPages).toHaveBeenCalled();
    await expect(loadReadableSourcePages(item, "work", "c", { hideNsfw: false })).resolves.toMatchObject({ chapterId: "c" });
  });

  it("separates opt-in, language and quality cache variants", () => {
    const item = source();
    const safe = contentCacheKey(item, "pages", "work:c");
    expect(contentCacheKey(item, "pages", "work:c", { hideNsfw: false })).not.toBe(safe);
    expect(contentCacheKey(item, "pages", "work:c", { preferredLanguages: ["en"] })).not.toBe(safe);
    expect(contentCacheKey(item, "pages", "work:c", { dataSaver: true })).not.toBe(safe);
  });
  it("rejects pages from another manga or a locked chapter without calling the page adapter", async () => {
    const item = source({
      getDetail: vi.fn(async () => ({ id: "work", title: "Work", coverUrl: "" }) as Awaited<ReturnType<MangaSource["getDetail"]>>),
      getChapters: vi.fn(async () => [
        { id: "locked", mangaId: "work", number: 2, title: "Two", date: "", isLocked: true },
      ]),
    });
    await expect(loadReadableSourcePages(item, "work", "foreign")).rejects.toMatchObject({ code: "CHAPTER_UNAVAILABLE" });
    await expect(loadReadableSourcePages(item, "work", "locked")).rejects.toMatchObject({ statusCode: 403 });
    expect(item.getPages).not.toHaveBeenCalled();
    expect(() => findMangaChapter(item.id, "foreign", [])).toThrow();
  });

  it("enforces title safety before returning signed-page candidates", async () => {
    const item = source({
      getDetail: vi.fn(async () => ({ id: "work", title: "Adult", coverUrl: "", isNsfw: true }) as Awaited<ReturnType<MangaSource["getDetail"]>>),
      getChapters: vi.fn(async () => [{ id: "c", mangaId: "work", number: 1, title: "One", date: "" }]),
    });
    await expect(loadReadableSourcePages(item, "work", "c")).rejects.toMatchObject({ code: "CONTENT_RESTRICTED" });
    expect(item.getPages).not.toHaveBeenCalled();
    await expect(loadReadableSourcePages(item, "work", "c", { hideNsfw: false })).resolves.toMatchObject({ chapterId: "c" });
  });

  it("never revives stale ephemeral page URLs and passes the expected parent identity", async () => {
    const item = source({
      id: "ephemeral-cdn",
      capabilities: {
        popular: true,
        latest: true,
        search: true,
        detail: true,
        chapters: true,
        pages: true,
        ephemeralPageUrls: true,
      },
    });
    await loadSourcePages(item, "work", "c");
    expect(withCache).toHaveBeenLastCalledWith(expect.any(String), expect.any(Function), 300, { allowStaleOnError: false });
    expect(item.getPages).toHaveBeenCalledWith("c", { mangaId: "work" });
  });

  it("verifies parent directly without listing chapters when directParentVerification is enabled", async () => {
    const item = source({
      id: "direct-parent-provider",
      capabilities: {
        popular: true,
        latest: true,
        search: true,
        detail: true,
        chapters: true,
        pages: true,
        directParentVerification: true,
      },
      getDetail: vi.fn(async () => ({ id: "work", title: "Work", coverUrl: "" }) as Awaited<ReturnType<MangaSource["getDetail"]>>),
    });

    await expect(loadReadableSourcePages(item, "work", "unlisted-chapter")).resolves.toMatchObject({ chapterId: "c" });
    expect(item.getChapters).not.toHaveBeenCalled();
    expect(item.getPages).toHaveBeenCalledWith("unlisted-chapter", { mangaId: "work" });
  });

  it("exposes canonicalId and all mirrors on the series detail data layer", async () => {
    const store = new MemoryCanonicalStore();
    setCanonicalStoreForTesting(store);
    try {
      const first = await resolveCanonicalCandidate(
        { sourceId: "test", sourceSlug: "work", title: "Work", author: "Author" },
        { store, gateway: null },
      );
      await resolveCanonicalCandidate(
        { sourceId: "other", sourceSlug: "work-alt", title: "Work", author: "Author" },
        { store, gateway: null },
      );
      const item = source({
        getDetail: vi.fn(async () => ({ id: "work", title: "Work", coverUrl: "", author: "Author" }) as Awaited<ReturnType<MangaSource["getDetail"]>>),
      });
      const detail = await loadSourceDetail(item, "work");
      expect(detail.canonicalId).toBe(first.canonicalId);
      expect(detail.mirrors?.map((mirror) => mirror.sourceId)).toEqual(["other", "test"]);
    } finally {
      setCanonicalStoreForTesting(null);
    }
  });
});
