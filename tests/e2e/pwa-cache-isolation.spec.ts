import { expect, test as base } from "./fixtures";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  EXPLICIT_DOWNLOADS_CACHE_NAME,
  DOWNLOADS_SHELL_CACHE_NAME,
  PAGES_CACHE_NAME,
  SAFE_OFFLINE_PAGE_HEADER,
  SAFE_OFFLINE_PAGE_SCOPE,
} from "../../src/shared/lib/pwa-cache-policy";
import { CONTENT_PREFERENCE_COOKIE } from "../../src/shared/sources/content-policy";
import { getDownloadChapterId, getOfflineImageUrl } from "../../src/shared/utils/download-helpers";

// A dedicated loopback origin can actually disconnect its network independently of Playwright's browser-only offline emulation.
const test = base.extend<{ offlineOrigin: { url: string; disconnect: () => Promise<void> } }>({
  offlineOrigin: async ({ baseURL }, provideOrigin) => {
    if (!baseURL || !["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname)) {
      throw new Error("Offline fixture requires a local production server");
    }
    const upstream = new URL(baseURL);
    const proxy = createServer((incoming, outgoing) => {
      const target = new URL(incoming.url ?? "/", upstream);
      if (target.origin !== upstream.origin) {
        outgoing.writeHead(400).end();
        return;
      }
      const forwarded = request(target, {
        method: incoming.method, headers: incoming.headers,
      }, (response) => {
        outgoing.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(outgoing);
      });
      forwarded.on("error", () => outgoing.destroy());
      outgoing.on("close", () => forwarded.destroy());
      incoming.pipe(forwarded);
    });
    await new Promise<void>((resolve, reject) => {
      proxy.once("error", reject);
      proxy.listen(0, "127.0.0.1", resolve);
    });
    let stopped = false;
    const disconnect = async () => {
      if (stopped) return;
      stopped = true;
      await new Promise<void>((resolve) => {
        proxy.close(() => resolve());
        proxy.closeAllConnections();
      });
    };
    try {
      await provideOrigin({ url: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`, disconnect });
    } finally { await disconnect(); }
  },
});

test("offline cache retains downloads and only stores safe documents", async ({ context, page, offlineOrigin }) => {
  const baseURL = offlineOrigin.url;
  test.skip(process.env.E2E_PRODUCTION_BUILD !== "1", "Requires a production service worker build");

  await page.addInitScript(() => {
    localStorage.setItem("yomirra-onboarding", JSON.stringify({
      state: { hasCompletedOnboarding: true, _hasHydrated: true }, version: 0,
    }));
  });
  await page.goto(new URL("/settings",baseURL).href);
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  const publicPrecachePaths = await page.evaluate(async () => {
    const names = (await caches.keys()).filter((name) => name.includes("precache"));
    const entries = await Promise.all(names.map(async (name) => (await caches.open(name)).keys()));
    return entries.flat().map(({ url }) => new URL(url).pathname).filter((path) => !path.startsWith("/_next/"));
  });
  expect(publicPrecachePaths).toEqual(["/icon-pwa.png"]);
  const safe = await page.reload();
  expect(safe?.headers()[SAFE_OFFLINE_PAGE_HEADER]).toBe(SAFE_OFFLINE_PAGE_SCOPE);
  await expect.poll(() => page.evaluate(async ({ name, header }) => {
    const cache = await caches.open(name);
    return (await cache.match("/settings"))?.headers.get(header);
  }, { name: PAGES_CACHE_NAME, header: SAFE_OFFLINE_PAGE_HEADER })).toBe(SAFE_OFFLINE_PAGE_SCOPE);

  const chapter = { sourceId: "shinigami", mangaId: "offline-manga", chapterId: "1", mangaTitle: "Offline Fixture", chapterTitle: "Chapter 1" };
  const downloadId = getDownloadChapterId(chapter.sourceId, chapter.mangaId, chapter.chapterId);
  const legacyId = getDownloadChapterId(chapter.sourceId, chapter.mangaId, "2");
  const offlineImage = getOfflineImageUrl({ ...chapter, pageIndex: 0 });
  const removedImage = getOfflineImageUrl({ ...chapter, sourceId: "mangadex", pageIndex: 0 });
  const unsafeImage = "/offline-images/regression/legacy.svg";
  await page.evaluate(async ({ unsafeImage, downloads }) => {
    const cache = await caches.open(downloads);
    await cache.put(new URL(unsafeImage, location.origin).href, new Response('<svg xmlns="http://www.w3.org/2000/svg"/>', {
      headers: { "content-type": "image/svg+xml" },
    }));
  }, { unsafeImage, downloads: EXPLICIT_DOWNLOADS_CACHE_NAME });

  expect((await page.goto(new URL(unsafeImage,baseURL).href))?.status()).toBe(404);
  await context.addCookies([
    { name: CONTENT_PREFERENCE_COOKIE, value: "false", url: baseURL! },
    { name: "yomirra_dynamic_sources_urls", value: "[]", url: baseURL! },
  ]);
  const optedIn = await page.goto(new URL("/settings?cache-check=opted-in",baseURL).href);
  expect(optedIn?.headers()[SAFE_OFFLINE_PAGE_HEADER]).toBeUndefined();
  expect(await page.evaluate(async (name) => {
    const cache = await caches.open(name);
    return Boolean(await cache.match("/settings?cache-check=opted-in"));
  }, PAGES_CACHE_NAME)).toBe(false);

  // The user has never visited Downloads. Only the worker may have prepared it.
  expect(await page.evaluate(async (name) => Boolean(await caches.match("/downloads", { cacheName: name })),
    PAGES_CACHE_NAME)).toBe(false);
  await expect.poll(() => page.evaluate(async ({ name, header }) =>
    (await caches.match("/downloads", { cacheName: name }))?.headers.get(header),
  { name: DOWNLOADS_SHELL_CACHE_NAME, header: SAFE_OFFLINE_PAGE_HEADER })).toBe(SAFE_OFFLINE_PAGE_SCOPE);

  await page.evaluate(async ({ chapter, downloadId, legacyId, offlineImage }) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("yomirra-store");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction("keyval", "readwrite");
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        const fixture = {
          ...chapter,
          id: downloadId,
          status: "downloaded",
          offlineSafe: true,
          totalPages: 1,
          downloadedPages: 1,
          progress: 100,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          pages: [{ index: 0, status: "cached", offlineUrl: offlineImage }],
        };
        const legacy = { ...fixture, id: legacyId, chapterId: "2", chapterTitle: "Chapter 2", offlineSafe: undefined };
        tx.objectStore("keyval").put(JSON.stringify({
          state: { downloads: { [downloadId]: fixture, [legacyId]: legacy } }, version: 0,
        }), "yomirra-downloads");
      });
    } finally {
      db.close();
    }
  }, { chapter, downloadId, legacyId, offlineImage });

  // Seed the pre-upgrade caches from the controlled document that starts the upgrade.
  await page.evaluate(async ({ offlineImage, removedImage, downloads }) => {
    const cache = await caches.open(downloads);
    const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC"), (char) => char.charCodeAt(0));
    for (const path of [offlineImage, removedImage]) {
      await cache.put(new URL(path, location.origin).href, new Response(png.slice(), {
        headers: { "content-type": "image/png" },
      }));
    }
    const legacy = await caches.open("pages-rsc");
    await legacy.put("/settings", new Response("legacy-cookie-dependent-payload"));
  }, { offlineImage, removedImage, downloads: EXPLICIT_DOWNLOADS_CACHE_NAME });
  const retainedImageType = () => page.evaluate(async ({ url, cacheName }) => {
    const cached = await caches.match(new URL(url, location.origin).href, { cacheName });
    return cached?.headers.get("content-type");
  }, { url: offlineImage, cacheName: EXPLICIT_DOWNLOADS_CACHE_NAME });
  expect(await retainedImageType(), "raster fixture before worker upgrade").toBe("image/png");

  // Complete the upgrade after all online navigations, which register the canonical worker on mount.
  const workerScriptPath = join(process.cwd(), "public", "sw.js");
  const originalWorkerScript = readFileSync(workerScriptPath);
  writeFileSync(workerScriptPath, Buffer.concat([originalWorkerScript, Buffer.from("\n// E2E worker update fixture\n")]));
  try {
    await page.evaluate(async () => {
      const expectedScriptUrl = new URL("/sw.js?cache-upgrade-regression=1", location.origin).href;
      const controllerClaimed = new Promise<void>((resolve, reject) => {
        const timeout = window.setTimeout(() => {
          navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
          reject(new Error(`Timed out waiting for service worker controller ${expectedScriptUrl}`));
        }, 20_000);
        const onControllerChange = () => {
          if (navigator.serviceWorker.controller?.scriptURL !== expectedScriptUrl) return;
          window.clearTimeout(timeout);
          navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
          resolve();
        };

        navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);
        if (navigator.serviceWorker.controller?.scriptURL === expectedScriptUrl) onControllerChange();
      });

      await navigator.serviceWorker.register(expectedScriptUrl, { updateViaCache: "none" });
      await controllerClaimed;
    });
  } finally {
    writeFileSync(workerScriptPath, originalWorkerScript);
  }
  await expect.poll(() => page.evaluate(() => caches.has("pages-rsc"))).toBe(false);
  expect(await retainedImageType(), "raster fixture after worker upgrade").toBe("image/png");
  await page.close();
  await context.setOffline(true);
  await offlineOrigin.disconnect();

  const offlineDownloads = await context.newPage();
  // Simulate the manifest start_url when the regular page cache has no home document.
  await offlineDownloads.goto(new URL("/",baseURL).href);
  await expect(offlineDownloads).toHaveURL(/\/downloads$/);
  await expect(offlineDownloads.getByRole("heading", { name: "Unduhan", exact: true })).toBeVisible();
  const image = await offlineDownloads.evaluate(async ({ url, cacheName }) => {
    const cache = await caches.open(cacheName);
    const cached = await cache.match(new URL(url, location.origin).href);
    const response = await fetch(url, { headers: { Accept: "image/png" } });
    return {
      cachedContentType: cached?.headers.get("content-type"),
      contentType: response.headers.get("content-type"),
      status: response.status,
    };
  }, { url: offlineImage, cacheName: EXPLICIT_DOWNLOADS_CACHE_NAME });
  expect(image).toEqual({ cachedContentType: "image/png", contentType: "image/png", status: 200 });
  await offlineDownloads.getByRole("button", { name: "Baca Offline Fixture - Chapter 1" }).click();
  const reader = offlineDownloads.getByRole("dialog", { name: "Offline Fixture" });
  await expect(reader).toBeVisible();
  const firstPage = reader.getByRole("img", { name: "Halaman 1" });
  await expect.poll(() => firstPage.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);
  await expect(offlineDownloads).toHaveURL(/\/downloads$/);
  await reader.getByRole("button", { name: "Tutup" }).click();
  await offlineDownloads.getByRole("button", { name: "Baca Offline Fixture - Chapter 2" }).click();
  await expect(reader.getByText("Verifikasi konten unduhan ini memerlukan internet. Buka chapter saat terhubung ke internet.", { exact: true })).toBeVisible();
  await expect(reader.getByRole("img", { name: /^Halaman / })).toHaveCount(0);
  expect(await offlineDownloads.evaluate(async (url) => fetch(url).then((response) => response.ok, () => false), unsafeImage)).toBe(false);
  expect(await offlineDownloads.evaluate(async (url) => fetch(url).then((response) => response.ok, () => false), removedImage)).toBe(false);
  const offlineHealth = await offlineDownloads.evaluate(async () => {
    const cached = Boolean(await caches.match("/api/health/live"));
    try {
      const response = await fetch("/api/health/live", { cache: "no-store" });
      return { rejected: false, cached, online: navigator.onLine, status: response.status, responseType: response.type };
    } catch { return { rejected: true, cached, online: navigator.onLine }; }
  });
  expect(offlineHealth.rejected, JSON.stringify(offlineHealth)).toBe(true);
  expect(offlineHealth.cached).toBe(false);
  const offlineSettings = await context.newPage();
  const cached = await offlineSettings.goto(new URL("/settings",baseURL).href);
  expect(cached?.status()).toBe(200);
  expect(cached?.headers()[SAFE_OFFLINE_PAGE_HEADER]).toBe(SAFE_OFFLINE_PAGE_SCOPE);
  await expect(offlineSettings.getByRole("heading", { name: "Pengaturan", exact: true })).toBeVisible();
  await expect(offlineSettings.getByTestId("offline-banner")).toBeVisible();
  await offlineSettings.getByTestId("offline-banner").getByRole("link", { name: "Buka Unduhan" }).click();
  await expect(offlineSettings.getByRole("heading", { name: "Unduhan", exact: true })).toBeVisible();
});
