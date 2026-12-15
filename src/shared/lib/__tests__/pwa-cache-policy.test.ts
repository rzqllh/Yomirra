import { describe, expect, it, vi } from "vitest";
import {
  EXPLICIT_DOWNLOADS_CACHE_NAME,
  MANGA_IMAGES_CACHE_NAME,
  MANGA_METADATA_CACHE_NAME,
  PAGES_CACHE_NAME,
  READING_BUFFER_CACHE_NAME,
  cleanupOutdatedAppCaches,
  forbidsOfflineMedia,
  isOfflineCacheableNavigationPath,
  isOutdatedAppCacheName,
  isSafeOfflinePageResponse,
  SAFE_OFFLINE_PAGE_HEADER,
  isSessionSensitivePath,
} from "../pwa-cache-policy";

function createCacheStorage(cacheNames: string[]) {
  const names = new Set(cacheNames);
  return {
    keys: vi.fn(async () => Array.from(names)),
    delete: vi.fn(async (name: string) => names.delete(name)),
    has: (name: string) => names.has(name),
  };
}

describe("PWA cache policy", () => {
  it("keeps explicit downloads durable while automatic caches use the current version", () => {
    expect(EXPLICIT_DOWNLOADS_CACHE_NAME).toBe("yomirra-chapter-cache-v1");
    expect(READING_BUFFER_CACHE_NAME).toBe("yomirra-reading-buffer-v5");
    expect(MANGA_IMAGES_CACHE_NAME).toBe("yomirra-manga-images-v5");
    expect(MANGA_METADATA_CACHE_NAME).toBe("yomirra-manga-metadata-v5");
    expect(PAGES_CACHE_NAME).toBe("yomirra-pages-v5");
  });

  it("treats account, admin, and auth surfaces as session-sensitive without overmatching siblings", () => {
    expect(isSessionSensitivePath("/account")).toBe(true);
    expect(isSessionSensitivePath("/account/security")).toBe(true);
    expect(isSessionSensitivePath("/admin")).toBe(true);
    expect(isSessionSensitivePath("/api/admin/sources")).toBe(true);
    expect(isSessionSensitivePath("/api/auth/session")).toBe(true);

    expect(isSessionSensitivePath("/accounting")).toBe(false);
    expect(isSessionSensitivePath("/api/sources")).toBe(false);
  });

  it("only allows the intended offline navigation surface into the app page cache", () => {
    expect(isOfflineCacheableNavigationPath("/")).toBe(true);
    expect(isOfflineCacheableNavigationPath("/library")).toBe(true);
    expect(isOfflineCacheableNavigationPath("/manga/source/title/read/chapter")).toBe(true);
    expect(isOfflineCacheableNavigationPath("/account")).toBe(false);
    expect(isOfflineCacheableNavigationPath("/admin/overview")).toBe(false);
    expect(isOfflineCacheableNavigationPath("/unknown-private-route")).toBe(false);
  });

  it.each([
    ["public, max-age=300", true],
    ["PRIVATE, max-age=300", false],
    ["max-age=300, no-store", false],
    ['private="Content-Type", max-age=300', false],
  ])("honors cache restrictions on image responses with %s", (cacheControl, expected) => {
    const response = new Response("image", {
      headers: {
        "Cache-Control": cacheControl,
      },
    });
    expect(forbidsOfflineMedia(response)).toBe(!expected);
  });

  it("only stores documents explicitly marked safe by the server", () => {
    expect(isSafeOfflinePageResponse(new Response("unscoped"))).toBe(false);
    const headers = { [SAFE_OFFLINE_PAGE_HEADER]: "safe-v1", "Content-Type": "text/html; charset=utf-8" };
    expect(isSafeOfflinePageResponse(new Response("safe", { headers }))).toBe(true);
    expect(isSafeOfflinePageResponse(new Response("rsc", { headers: { ...headers, "Content-Type": "text/x-component" } }))).toBe(false);
    expect(isSafeOfflinePageResponse(new Response("error", { status: 503, headers }))).toBe(false);
  });

  it("migrates previous production runtime caches without deleting downloads or current caches", async () => {
    const cacheStorage = createCacheStorage([
      EXPLICIT_DOWNLOADS_CACHE_NAME,
      "yomirra-reading-buffer-v1",
      "yomirra-manga-images",
      "yomirra-manga-metadata",
      "yomirra-pages",
      "yomirra-reading-buffer-v2",
      "yomirra-manga-images-v2",
      "yomirra-manga-images-v3",
      "yomirra-manga-images-v4",
      "yomirra-manga-metadata-v2",
      "yomirra-manga-metadata-v3",
      "yomirra-manga-metadata-v4",
      "yomirra-pages-v2",
      "yomirra-pages-v3",
      "yomirra-pages-v4",
      READING_BUFFER_CACHE_NAME,
      MANGA_IMAGES_CACHE_NAME,
      MANGA_METADATA_CACHE_NAME,
      PAGES_CACHE_NAME,
      "pages",
      "pages-rsc",
      "pages-rsc-prefetch",
      "others",
      "serwist-precache-v1",
      "yomirra-user-export-v1",
      "yomirra-saved-offline-notes-v1",
    ]);

    const deleted = await cleanupOutdatedAppCaches(cacheStorage);

    expect(deleted).toEqual(
      expect.arrayContaining([
        "yomirra-reading-buffer-v1",
        "yomirra-manga-images",
        "yomirra-manga-images-v3",
        "yomirra-manga-images-v4",
        "yomirra-manga-metadata",
        "yomirra-pages",
        "yomirra-pages-v2",
        "yomirra-pages-v3",
        "yomirra-pages-v4",
        "pages",
        "pages-rsc",
        "pages-rsc-prefetch",
        "others",
        "yomirra-manga-metadata-v2",
        "yomirra-manga-metadata-v3",
        "yomirra-manga-metadata-v4",
      ])
    );
    expect(cacheStorage.has(EXPLICIT_DOWNLOADS_CACHE_NAME)).toBe(true);
    expect(cacheStorage.has(READING_BUFFER_CACHE_NAME)).toBe(true);
    expect(cacheStorage.has(PAGES_CACHE_NAME)).toBe(true);
    expect(cacheStorage.has("serwist-precache-v1")).toBe(true);
    expect(cacheStorage.has("yomirra-user-export-v1")).toBe(true);
    expect(cacheStorage.has("yomirra-saved-offline-notes-v1")).toBe(true);
  });

  it("classifies unknown old Yomirra cache versions as migratable but never the durable download cache", () => {
    expect(isOutdatedAppCacheName("yomirra-pages-v1")).toBe(true);
    expect(isOutdatedAppCacheName("yomirra-pages-v99")).toBe(true);
    expect(isOutdatedAppCacheName(EXPLICIT_DOWNLOADS_CACHE_NAME)).toBe(false);
    expect(isOutdatedAppCacheName("pages-rsc")).toBe(true);
    expect(isOutdatedAppCacheName("yomirra-user-export-v1")).toBe(false);
    expect(isOutdatedAppCacheName("yomirra-saved-offline-notes-v1")).toBe(false);
  });
});
