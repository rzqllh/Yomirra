import { DOWNLOADS_SHELL_CACHE_NAME, isSafeOfflinePageResponse } from "./pwa-cache-policy";

const path = "/downloads";

export async function prepareDownloadsShell(refresh = false): Promise<void> {
  const cache = await caches.open(DOWNLOADS_SHELL_CACHE_NAME);
  const existing = refresh ? undefined : await cache.match(path);
  if (existing && isSafeOfflinePageResponse(existing)) return;
  const response = await fetch(path, {
    credentials: "omit", redirect: "error", cache: "no-store",
    headers: { Accept: "text/html" }, signal: AbortSignal.timeout(6_000),
  });
  if (!isSafeOfflinePageResponse(response)) throw new Error("Unsafe downloads document");
  await cache.put(path, response);
}

// Only a failed document navigation may fall back. Never serve HTML to RSC or API requests.
export async function downloadsFallback({ request }: { request: Request }) {
  const url = new URL(request.url);
  if (request.mode !== "navigate" || (url.pathname !== path && url.pathname !== "/")) return;
  const shell = await caches.match(path, { cacheName: DOWNLOADS_SHELL_CACHE_NAME });
  if (!shell || !isSafeOfflinePageResponse(shell)) return;
  return url.pathname === path ? shell : Response.redirect(new URL(path, url.origin), 302);
}
