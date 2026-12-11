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

  it("refetches an evicted cached page before marking a resumed chapter downloaded", async () => {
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
        { index: 0, status: "cached", originalUrl: "/api/proxy/image?v=2&sig=a", offlineUrl: "/offline/0" },
        { index: 1, status: "pending", originalUrl: "/api/proxy/image?v=2&sig=b", offlineUrl: "/offline/1" },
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
