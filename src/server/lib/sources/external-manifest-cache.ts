import { createHash } from "node:crypto";

const MANIFEST_CACHE_TTL_MS = 30_000;
const MAX_MANIFEST_CACHE_ENTRIES = 64;

interface ManifestCacheEntry<T> {
  expiresAt: number | null;
  promise: Promise<T>;
}

const manifestCache = new Map<string, ManifestCacheEntry<unknown>>();

function cacheKey(sourceId: string, manifestUrl: string): string {
  return createHash("sha256")
    .update(JSON.stringify([sourceId, manifestUrl]))
    .digest("hex");
}

function removeExpiredEntries(now: number): void {
  for (const [key, entry] of manifestCache) {
    if (entry.expiresAt !== null && entry.expiresAt <= now) {
      manifestCache.delete(key);
    }
  }
}

export function loadExternalManifest<T>(
  sourceId: string,
  manifestUrl: string,
  load: () => Promise<T>,
): Promise<T> {
  const key = cacheKey(sourceId, manifestUrl);
  const now = Date.now();
  const existing = manifestCache.get(key) as ManifestCacheEntry<T> | undefined;

  if (existing && (existing.expiresAt === null || existing.expiresAt > now)) {
    manifestCache.delete(key);
    manifestCache.set(key, existing);
    return existing.promise;
  }

  if (existing) manifestCache.delete(key);
  removeExpiredEntries(now);

  while (manifestCache.size >= MAX_MANIFEST_CACHE_ENTRIES) {
    const oldestKey = manifestCache.keys().next().value;
    if (oldestKey === undefined) break;
    manifestCache.delete(oldestKey);
  }

  const entry: ManifestCacheEntry<T> = {
    expiresAt: null,
    promise: Promise.resolve().then(load),
  };
  manifestCache.set(key, entry as ManifestCacheEntry<unknown>);

  void entry.promise.then(
    () => {
      if (manifestCache.get(key) === entry) {
        entry.expiresAt = Date.now() + MANIFEST_CACHE_TTL_MS;
      }
    },
    () => {
      if (manifestCache.get(key) === entry) manifestCache.delete(key);
    },
  );

  return entry.promise;
}
