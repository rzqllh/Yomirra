import { defaultCache } from "@serwist/next/worker";
import type { PrecacheEntry, SerwistGlobalConfig } from "serwist";
import { Serwist, NetworkFirst, NetworkOnly, StaleWhileRevalidate, ExpirationPlugin } from "serwist";
import {
  EXPLICIT_DOWNLOADS_CACHE_NAME,
  MANGA_IMAGES_CACHE_NAME,
  MANGA_METADATA_CACHE_NAME,
  PAGES_CACHE_NAME,
  READING_BUFFER_CACHE_NAME,
  RETIRED_SERWIST_CACHES,
  cleanupOutdatedAppCaches,
  forbidsOfflineMedia,
  isNetworkOnlyApiPath,
  isOfflineCacheableNavigationPath,
  isSafeOfflinePageResponse,
  isSafeSourceMetadataRequest,
  isSessionSensitivePath,
} from "@/shared/lib/pwa-cache-policy";

import { rasterImageContentType } from "@/shared/lib/raster-image";
import { IMAGE_PROXY_VERSION } from "@/shared/lib/image-proxy-version";
import { downloadsFallback, prepareDownloadsShell } from "@/shared/lib/downloads-shell";

const READER_PATH = /^\/manga\/[^/]+\/[^/]+\/read\//;
const CHAPTER_PAGES_PATH = /^\/api\/sources\/[^/]+\/manga\/[^/]+\/chapters\/[^/]+\/pages\/?$/;
const MANGADEX_API_PATH = /^\/api\/sources\/mangadex(?:\/|$)/i;
const MANGADEX_DOWNLOAD_PATH = /^\/offline-images\/mangadex::/i;
const liveOnly = new NetworkOnly({ fetchOptions: { cache: "no-store" } });

function virtualImageCache(cacheName: string) {
  return async ({ request }: { request: Request }): Promise<Response> => {
    const cache = await caches.open(cacheName);
    const response = await cache.match(request.url);
    return response && rasterImageContentType(response) &&
      !forbidsOfflineMedia(response)
      ? response : new Response(null, { status: 404 });
  };
}

declare global {
  interface WorkerGlobalScope extends SerwistGlobalConfig {
    __SW_MANIFEST: (PrecacheEntry | string)[] | undefined;
  }
}

interface ServiceWorkerActivateEvent {
  waitUntil(promise: Promise<unknown>): void;
}

declare const self: WorkerGlobalScope & {
  addEventListener(
    type: "activate",
    listener: (event: ServiceWorkerActivateEvent) => void
  ): void;
};

const serwist = new Serwist({
  precacheEntries: self.__SW_MANIFEST,
  skipWaiting: true,
  clientsClaim: true,
  navigationPreload: true,
  runtimeCaching: [
    // Never cache account/admin/auth surfaces. This rule must stay before defaultCache
    // because @serwist/next also provides page/RSC runtime caching rules.
    {
      matcher: ({ sameOrigin, url }) =>
        sameOrigin && isSessionSensitivePath(url.pathname),
      handler: new NetworkOnly(),
    },
    {
      matcher: ({ sameOrigin, url }) => sameOrigin && (
        READER_PATH.test(url.pathname) || CHAPTER_PAGES_PATH.test(url.pathname) ||
        MANGADEX_API_PATH.test(url.pathname) || MANGADEX_DOWNLOAD_PATH.test(url.pathname) ||
        url.pathname.startsWith("/reading-buffer/") ||
        (url.pathname === "/api/proxy/image" && (url.searchParams.has("ticket") ||
          url.searchParams.has("scope") || url.searchParams.get("v") !== IMAGE_PROXY_VERSION))
      ),
      handler: liveOnly,
    },
    {
      matcher: ({ request, sameOrigin, url }) => sameOrigin && url.pathname.startsWith("/offline-images/") &&
        request.mode !== "navigate" && request.destination !== "document" &&
        !request.headers.get("Accept")?.includes("text/html"),
      handler: virtualImageCache(EXPLICIT_DOWNLOADS_CACHE_NAME),
    },
    {
      matcher: ({ sameOrigin, url }) => sameOrigin && url.pathname.startsWith("/offline-images/"),
      handler: liveOnly,
    },
    // The server always filters this explicit scope, even with an adult-content cookie.
    {
      matcher: ({ sameOrigin, url }) => sameOrigin && isSafeSourceMetadataRequest(url),
      handler: new StaleWhileRevalidate({
        cacheName: MANGA_METADATA_CACHE_NAME,
        plugins: [
          new ExpirationPlugin({
            maxEntries: 200,
            maxAgeSeconds: 7 * 24 * 60 * 60, // 7 Days
          }),
        ],
      }),
    },
    // Cookie-dependent responses and health probes must not fall through to Serwist's API cache.
    {
      matcher: ({ sameOrigin, url }) => sameOrigin && isNetworkOnlyApiPath(url.pathname),
      handler: new NetworkOnly(),
    },
    // Cache only the explicit offline navigation surface. Sensitive routes are
    // handled by the NetworkOnly guard above and never fall through to defaultCache.
    {
      matcher: ({ request, sameOrigin, url }) =>
        sameOrigin &&
        request.mode === "navigate" &&
        isOfflineCacheableNavigationPath(url.pathname),
      handler: new NetworkFirst({
        cacheName: PAGES_CACHE_NAME,
        networkTimeoutSeconds: 3, // fallback to cache quickly if offline
        plugins: [
          {
            cacheWillUpdate: async ({ response }) => isSafeOfflinePageResponse(response) ? response : null,
            handlerDidError: downloadsFallback,
          },
          new ExpirationPlugin({ maxEntries: 32, maxAgeSeconds: 24 * 60 * 60 }),
        ],
      }),
    },
    {
      matcher: ({ request, sameOrigin }) => sameOrigin && (
        request.mode === "navigate" || request.headers.get("RSC") === "1" ||
        Boolean(request.headers.get("Accept")?.includes("text/html"))
      ),
      handler: new NetworkOnly(),
    },
    // Retain the stock asset strategies while disabling unscoped document and catch-all caches.
    ...defaultCache.filter(({ handler }) =>
      !("cacheName" in handler && typeof handler.cacheName === "string" && RETIRED_SERWIST_CACHES.has(handler.cacheName))
    ),
  ],
});

self.addEventListener("activate", (event) => {
  event.waitUntil(Promise.all([
    // Refresh HTML alongside the worker's precached chunks, even for an SPA-only visit.
    prepareDownloadsShell(true).catch(() => console.warn("Downloads shell unavailable during activation")),
    cleanupOutdatedAppCaches(caches),
    caches.delete(MANGA_IMAGES_CACHE_NAME),
    caches.delete(READING_BUFFER_CACHE_NAME),
    caches.open(PAGES_CACHE_NAME).then(async (cache) => {
      const entries = await cache.keys();
      await Promise.all(entries.filter(entry => READER_PATH.test(new URL(entry.url).pathname)).map(entry => cache.delete(entry)));
    }),
  ]));
});

serwist.addEventListeners();
