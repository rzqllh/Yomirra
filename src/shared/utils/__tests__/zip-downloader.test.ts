import { afterEach, expect, it, vi } from "vitest";
import { saveAs } from "file-saver";
import { apiClient } from "@/shared/api-client";
import { downloadChapterAsZip } from "../zip-downloader";

vi.mock("file-saver", () => ({ saveAs: vi.fn() }));
vi.mock("@/shared/api-client", () => ({
  apiClient: {
    pagesQuery: () => ({
      queryFn: async () => ({
        pages: Array.from({ length: 5 }, (_, index) => ({ index, url: `/image/${index}` })),
      }),
    }),
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const chapter = {
  sourceId: "source", mangaId: "manga", chapterId: "chapter",
  chapterTitle: "Chapter", mangaTitle: "Manga",
};

it.each(["private, max-age=300", "no-store"])("rejects ZIP exports with images marked %s", async (cacheControl) => {
  const response = new Response("image", {
    headers: { "Content-Type": "image/jpeg", "Cache-Control": cacheControl },
  });
  const readImage = vi.spyOn(response, "blob");
  vi.stubGlobal("fetch", vi.fn(async () => response));

  await expect(downloadChapterAsZip(chapter)).rejects.toThrow("Halaman ini tidak tersedia untuk unduhan offline");
  expect(readImage).not.toHaveBeenCalled();
  expect(saveAs).not.toHaveBeenCalled();
});

it("exports a ZIP for publicly cacheable images", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => {
    const response = new Response(null, {
      headers: { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=300" },
    });
    vi.spyOn(response, "blob").mockResolvedValue(new Blob(["image"], { type: "image/jpeg" }));
    return response;
  }));

  await downloadChapterAsZip(chapter);
  expect(saveAs).toHaveBeenCalledWith(expect.any(Blob), "Manga - Chapter.zip");
});

it("blocks MangaDex ZIP export before looking up or fetching pages", async () => {
  const fetchImage = vi.fn();
  const pagesQuery = vi.spyOn(apiClient, "pagesQuery");
  vi.stubGlobal("fetch", fetchImage);
  try {
    await expect(downloadChapterAsZip({
      sourceId: "mangadex", mangaId: "manga", chapterId: "chapter",
      chapterTitle: "Chapter", mangaTitle: "Manga",
    })).rejects.toThrow("Chapter MangaDex tidak bisa diunduh.");
    expect(pagesQuery).not.toHaveBeenCalled();
    expect(fetchImage).not.toHaveBeenCalled();
    expect(saveAs).not.toHaveBeenCalled();
  } finally {
    pagesQuery.mockRestore();
  }
});

it("cancels sibling fetches and leaves queued pages untouched on failure", async () => {
  const aborted: string[] = [];
  const fetchImage = vi.fn(async (url: string, options: RequestInit) => {
    if (url === "/image/0") return new Response(null, { status: 429 });
    return new Promise<Response>((_, reject) => {
      options.signal?.addEventListener("abort", () => {
        aborted.push(url);
        reject(options.signal?.reason);
      }, { once: true });
    });
  });
  vi.stubGlobal("fetch", fetchImage);
  await expect(downloadChapterAsZip({
    sourceId: "source", mangaId: "manga", chapterId: "chapter",
    chapterTitle: "Chapter", mangaTitle: "Manga",
  })).rejects.toThrow("Gagal mengunduh halaman 1");

  expect(fetchImage).toHaveBeenCalledTimes(3);
  expect(aborted).toEqual(["/image/1", "/image/2"]);
  expect(saveAs).not.toHaveBeenCalled();
});

it.each(["ticket=restricted", "sig=signed&scope=restricted"])(
  "rejects %s before fetching any ZIP image",
  async query => {
    const fetchImage = vi.fn();
    vi.stubGlobal("fetch", fetchImage);
    const pagesQuery = vi.spyOn(apiClient, "pagesQuery").mockReturnValue({
      queryKey: ["pages", "/fixture"],
      queryFn: async () => ({
        chapterId: chapter.chapterId,
        pages: [
          { index: 0, url: "/image/0" },
          { index: 1, url: `/api/proxy/image?v=3&${query}` },
        ],
      }),
    });
    try {
      await expect(downloadChapterAsZip(chapter)).rejects.toThrow("tidak tersedia untuk unduhan offline");
      expect(fetchImage).not.toHaveBeenCalled();
      expect(saveAs).not.toHaveBeenCalled();
    } finally {
      pagesQuery.mockRestore();
    }
  },
);

it.each(["private", "no-store"])("does not export a ZIP with a %s response", async cacheControl => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("image", { headers: {
    "content-type": "image/jpeg",
    "cache-control": cacheControl,
  } })));
  await expect(downloadChapterAsZip(chapter)).rejects.toThrow("tidak tersedia untuk unduhan offline");
  expect(saveAs).not.toHaveBeenCalled();
});

it("exports public images after all ZIP pages finish", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => {
    const response = new Response(null, {
      headers: { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=60" },
    });
    vi.spyOn(response, "blob").mockResolvedValue(new Blob(["image"], { type: "image/jpeg" }));
    return response;
  }));
  const onProgress = vi.fn();
  await downloadChapterAsZip({ ...chapter, onProgress });
  expect(onProgress).toHaveBeenLastCalledWith(5, 5);
  expect(saveAs).toHaveBeenCalledOnce();
  expect(saveAs).toHaveBeenCalledWith(expect.any(Blob), "Manga - Chapter.zip");
});
