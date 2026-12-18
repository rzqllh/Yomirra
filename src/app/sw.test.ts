import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { EXPLICIT_DOWNLOADS_CACHE_NAME, MANGA_IMAGES_CACHE_NAME, PAGES_CACHE_NAME, READING_BUFFER_CACHE_NAME } from "@/shared/lib/pwa-cache-policy";

const worker = vi.hoisted(() => ({
  configure: vi.fn(),
  addEventListener: vi.fn(),
}));

vi.mock("@serwist/next/worker", () => ({ defaultCache: [] }));
vi.mock("serwist", () => {
  class NetworkOnly {
    constructor(readonly options?: { fetchOptions: RequestInit }) {}
  }
  return {
    Serwist: class {
      constructor(options: unknown) { worker.configure(options); }
      addEventListeners() {}
    },
    NetworkOnly, NetworkFirst: class {}, StaleWhileRevalidate: class {}, ExpirationPlugin: class {},
  };
});

beforeAll(async () => {
  vi.stubGlobal("self", worker);
  try { await import("./sw"); } finally { vi.unstubAllGlobals(); }
});
afterEach(() => vi.unstubAllGlobals());

it("routes reader pages and MangaDex images to the network, retaining explicit safe downloads", async () => {
  const rules = worker.configure.mock.calls[0][0].runtimeCaching;
  const handlerFor = (path: string, request = new Request(`https://yomirra.test${path}`)) =>
    rules.find((rule: { matcher: (context: { url: URL; sameOrigin: boolean; request: Request }) => boolean }) =>
      rule.matcher({ url: new URL(request.url), sameOrigin: true, request }))?.handler;
  const safeDownload = "/offline-images/source::manga::chapter/0";
  for (const path of ["/manga/source/manga/read/chapter", "/api/sources/mangadex/manga/work/chapters", "/offline-images/mangadex::manga::chapter/0"]) {
    expect(handlerFor(path).options.fetchOptions.cache).toBe("no-store");
  }
  const match = vi.fn().mockResolvedValue(new Response("fixture", { headers: { "Content-Type": "image/jpeg", "Cache-Control": "public" } }));
  const open = vi.fn().mockResolvedValue({ match });
  vi.stubGlobal("caches", { open });
  expect((await handlerFor(safeDownload)({ request: new Request(`https://yomirra.test${safeDownload}`) })).status).toBe(200);
  expect(open).toHaveBeenCalledWith(EXPLICIT_DOWNLOADS_CACHE_NAME);
});

it("invalidates reader entries and automatic image caches without deleting explicit downloads", async () => {
  const reader = new Request("https://yomirra.test/manga/source/work/read/chapter");
  const downloads = new Request("https://yomirra.test/downloads");
  const removeEntry = vi.fn().mockResolvedValue(true);
  const removeCache = vi.fn().mockResolvedValue(true);
  vi.stubGlobal("caches", {
    keys: async () => [EXPLICIT_DOWNLOADS_CACHE_NAME, MANGA_IMAGES_CACHE_NAME, READING_BUFFER_CACHE_NAME, PAGES_CACHE_NAME],
    delete: removeCache,
    open: async () => ({ keys: async () => [reader, downloads], delete: removeEntry, put: vi.fn() }),
  });
  vi.stubGlobal("fetch", vi.fn(async () => new Response("downloads", {
    headers: { "Content-Type": "text/html", "x-yomirra-offline-cache": "safe-v1" },
  })));
  const waitUntil = vi.fn();
  worker.addEventListener.mock.calls.find(([type]) => type === "activate")?.[1]({ waitUntil });
  await waitUntil.mock.calls[0][0];
  expect(fetch).toHaveBeenCalledWith("/downloads", expect.objectContaining({ credentials: "omit" }));
  expect(removeCache.mock.calls).toEqual([[MANGA_IMAGES_CACHE_NAME], [READING_BUFFER_CACHE_NAME]]);
  expect(removeEntry.mock.calls).toEqual([[reader]]);
});
