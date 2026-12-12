import { afterEach, describe, expect, it, vi } from "vitest";
import { processDownloadQueue } from "../download-engine";
import type { DownloadChapter } from "@/shared/store/download-store";
import { IMAGE_PROXY_VERSION } from "../image-proxy-version";

afterEach(() => vi.unstubAllGlobals());

function processItem(item: DownloadChapter, onProcessComplete = vi.fn()) {
  let queue = [item.id];
  let active: string[] = [];
  return processDownloadQueue({
    getDownloads: () => ({ [item.id]: item }), getQueue: () => queue,
    getActiveDownloads: () => active, getMaxConcurrency: () => 1,
    setQueue: value => { queue = value; }, setActiveDownloads: value => { active = value; },
    updateDownload: (_, updates) => { Object.assign(item, updates); }, onProcessComplete,
  });
}

describe("download cache integrity", () => {
  it("skips a legacy MangaDex job before touching network or cache", async () => {
    const fetch = vi.fn();
    const caches = { open: vi.fn(), delete: vi.fn() };
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("caches", caches);
    const pages = [{ index: 0, status: "cached" as const, originalUrl: "/old.jpg", offlineUrl: "/offline/0" }];
    const item: DownloadChapter = {
      id: "download", sourceId: " MangaDex ", mangaId: "m", mangaTitle: "M", chapterId: "c", chapterTitle: "Chapter",
      status: "queued", progress: 50, downloadedPages: 1, totalPages: 2, createdAt: 1, updatedAt: 1, pages,
    };
    const onProcessComplete = vi.fn();
    await processItem(item, onProcessComplete);
    expect(item).toMatchObject({ status: "failed", downloadedPages: 1 });
    expect(item.pages).toBe(pages);
    expect(fetch).not.toHaveBeenCalled();
    expect(caches.open).not.toHaveBeenCalled();
    expect(caches.delete).not.toHaveBeenCalled();
    expect(onProcessComplete).toHaveBeenCalledOnce();
  });

  it.each([
    { query: "ticket=restricted", cacheControl: "public", fetchesRestrictedPage: false },
    { query: "sig=signed&scope=restricted", cacheControl: "public", fetchesRestrictedPage: false },
    { query: "sig=signed", cacheControl: 'max-age=60, PRIVATE="x-reader"', fetchesRestrictedPage: true },
    { query: "sig=signed", cacheControl: "public, No-Store", fetchesRestrictedPage: true },
  ])("rejects a restricted page while caching a public sibling ($query, $cacheControl)", async ({
    query, cacheControl, fetchesRestrictedPage,
  }) => {
    const entries = new Map<string, Response>();
    vi.stubGlobal("caches", { open: async () => ({
      match: async (key: string) => entries.get(key),
      put: async (key: string, response: Response) => { entries.set(key, response); },
    }) });
    const restrictedUrl = `/api/proxy/image?v=${IMAGE_PROXY_VERSION}&${query}`;
    const publicUrl = `/api/proxy/image?v=${IMAGE_PROXY_VERSION}&sig=public`;
    const pagesUrl = "/api/sources/s/manga/m/chapters/c/pages";
    const fetch = vi.fn(async (url: string) => url === pagesUrl
      ? Response.json({ data: { pages: [{ index: 0, url: restrictedUrl }, { index: 1, url: publicUrl }] } })
      : new Response("image", { headers: {
        "content-type": "image/jpeg",
        "cache-control": url === restrictedUrl ? cacheControl : "public, max-age=60",
      } }));
    vi.stubGlobal("fetch", fetch);
    const item: DownloadChapter = {
      id: "download", sourceId: "s", mangaId: "m", mangaTitle: "M", chapterId: "c", chapterTitle: "Chapter",
      status: "queued", progress: 0, downloadedPages: 0, totalPages: 2, createdAt: 1, updatedAt: 1,
      pages: [
        { index: 0, status: "pending", originalUrl: restrictedUrl, offlineUrl: "/offline/0" },
        { index: 1, status: "pending", originalUrl: publicUrl, offlineUrl: "/offline/1" },
      ],
    };
    const onProcessComplete = vi.fn();
    await processItem(item, onProcessComplete);

    expect(fetch.mock.calls.map(([url]) => url)).toEqual(fetchesRestrictedPage ? [restrictedUrl, publicUrl] : [pagesUrl, publicUrl]);
    expect([...entries.keys()]).toEqual([new URL("/offline/1", window.location.origin).toString()]);
    expect(item.pages.map(page => page.status)).toEqual(["failed", "cached"]);
    expect(item).toMatchObject({ status: "failed", downloadedPages: 1, progress: 50 });
    expect(onProcessComplete).toHaveBeenCalledOnce();
  });

  it("does not count a private legacy cache entry as downloaded", async () => {
    const cache = {
      match: vi.fn(async () => new Response("image", { headers: {
        "content-type": "image/jpeg",
        "cache-control": "private, no-store",
      } })),
      put: vi.fn(),
      delete: vi.fn(),
    };
    vi.stubGlobal("caches", { open: async () => cache });
    const restrictedUrl = `/api/proxy/image?v=${IMAGE_PROXY_VERSION}&ticket=restricted`;
    const fetch = vi.fn(async () => Response.json({ data: { pages: [{ index: 0, url: restrictedUrl }] } }));
    vi.stubGlobal("fetch", fetch);
    const item: DownloadChapter = {
      id: "download", sourceId: "s", mangaId: "m", mangaTitle: "M", chapterId: "c", chapterTitle: "Chapter",
      status: "queued", progress: 100, downloadedPages: 1, totalPages: 1, createdAt: 1, updatedAt: 1,
      pages: [{
        index: 0, status: "cached", originalUrl: restrictedUrl,
        offlineUrl: "/offline/0",
      }],
    };
    await processItem(item);

    expect(item).toMatchObject({ status: "failed", downloadedPages: 0, progress: 0, pages: [{ status: "failed" }] });
    expect(cache.match).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/sources/s/manga/m/chapters/c/pages", expect.anything());
    expect(cache.put).not.toHaveBeenCalled();
    expect(cache.delete).not.toHaveBeenCalled();
  });

  it.each(["v=2&sig=a", `v=${IMAGE_PROXY_VERSION}&ticket=old`])("refreshes an evicted cached page with outdated authorization (%s)", async (previousQuery) => {
    const entries = new Map<string, Response>();
    vi.stubGlobal("caches", { open: async () => ({
      match: async (key: string) => entries.get(key),
      put: async (key: string, response: Response) => { entries.set(key, response); },
    }) });
    const freshPages = [0, 1].map(index => ({ index, url: `/api/proxy/image?v=${IMAGE_PROXY_VERSION}&sig=page${index}` }));
    const fetch = vi.fn(async (url: string) => url.endsWith("/pages")
      ? Response.json({ data: { pages: freshPages } })
      : new Response("image", { headers: { "content-type": "image/jpeg" } }));
    vi.stubGlobal("fetch", fetch);
    const item: DownloadChapter = {
      id: "download", sourceId: "s", mangaId: "m", mangaTitle: "M", chapterId: "c", chapterTitle: "Chapter",
      status: "queued", progress: 50, downloadedPages: 1, totalPages: 2, createdAt: 1, updatedAt: 1,
      pages: [
        { index: 0, status: "cached", originalUrl: `/api/proxy/image?${previousQuery}`, offlineUrl: "/offline/0" },
        { index: 1, status: "pending", originalUrl: `/api/proxy/image?v=${IMAGE_PROXY_VERSION}&sig=page1`, offlineUrl: "/offline/1" },
      ],
    };
    await processItem(item);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      "/api/sources/s/manga/m/chapters/c/pages", ...freshPages.map(page => page.url),
    ]);
    expect(entries.size).toBe(2);
    expect(item.status).toBe("downloaded");
    expect(item.downloadedPages).toBe(2);
  });
});
