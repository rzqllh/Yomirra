import { create } from "zustand";
import { persist } from "zustand/middleware";
import { isCurrentImageProxyUrl } from "@/shared/lib/image-proxy-version";
import { getMangaDexOriginalCoverUrl } from "@/shared/lib/mangadex-cover";
import { useLibraryStore } from "./library-store";

const COOLDOWN_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_CONCURRENT_FETCHES = 2;

export interface CoverResolutionEntry {
  coverUrl: string;
  status: "RESOLVED" | "FAILED" | "PENDING";
  source: "initial" | "library" | "upstream";
  retryCount: number;
  lastAttemptAt: number;
}

interface CoverCacheState {
  resolutions: Record<string, CoverResolutionEntry>;
  getResolvedCover: (sourceId: string, mangaId: string) => string | null;
  setResolvedCover: (
    sourceId: string,
    mangaId: string,
    coverUrl: string,
    source?: "library" | "upstream"
  ) => void;
  markFailed: (sourceId: string, mangaId: string) => void;
  isFailedCooldown: (sourceId: string, mangaId: string) => boolean;
  clearExpired: () => void;
}

export const useCoverCacheStore = create<CoverCacheState>()(
  persist(
    (set, get) => ({
      resolutions: {},

      getResolvedCover: (sourceId, mangaId) => {
        const key = `${sourceId}::${mangaId}`;
        const entry = get().resolutions[key];
        if (!entry) return null;
        if (entry.status === "RESOLVED" && entry.coverUrl) {
          return entry.coverUrl;
        }
        return null;
      },

      setResolvedCover: (sourceId, mangaId, coverUrl, source = "upstream") => {
        if (!coverUrl) return;
        const key = `${sourceId}::${mangaId}`;
        set((state) => ({
          resolutions: {
            ...state.resolutions,
            [key]: {
              coverUrl,
              status: "RESOLVED",
              source,
              retryCount: 0,
              lastAttemptAt: Date.now(),
            },
          },
        }));
      },

      markFailed: (sourceId, mangaId) => {
        const key = `${sourceId}::${mangaId}`;
        const existing = get().resolutions[key];
        const count = (existing?.retryCount ?? 0) + 1;
        set((state) => ({
          resolutions: {
            ...state.resolutions,
            [key]: {
              coverUrl: existing?.coverUrl || "",
              status: "FAILED",
              source: existing?.source || "initial",
              retryCount: count,
              lastAttemptAt: Date.now(),
            },
          },
        }));
      },

      isFailedCooldown: (sourceId, mangaId) => {
        const key = `${sourceId}::${mangaId}`;
        const entry = get().resolutions[key];
        if (!entry || entry.status !== "FAILED") return false;
        if (entry.retryCount >= 2) {
          const elapsed = Date.now() - entry.lastAttemptAt;
          return elapsed < COOLDOWN_MS;
        }
        return false;
      },

      clearExpired: () => {
        const now = Date.now();
        set((state) => {
          const next: Record<string, CoverResolutionEntry> = {};
          for (const [k, v] of Object.entries(state.resolutions)) {
            if (v.status === "FAILED" && now - v.lastAttemptAt > COOLDOWN_MS) {
              continue; // prune expired failure cooldowns
            }
            next[k] = v;
          }
          return { resolutions: next };
        });
      },
    }),
    {
      name: "yomirra-cover-cache",
      partialize: (state) => ({
        resolutions: Object.fromEntries(Object.entries(state.resolutions).filter(
          ([, entry]) => !entry.coverUrl.startsWith("/api/proxy/image?")
        )),
      }),
      onRehydrateStorage: () => (state) => {
        state?.clearExpired();
      },
    }
  )
);

// In-flight request deduplication map
interface CoverDetailResponse {
  coverUrl?: string;
  coverProxyUrl?: string;
}

interface CoverRequest {
  response: Promise<CoverDetailResponse | null>;
  failureRecorded: boolean;
}

const inFlightRequests = new Map<string, CoverRequest>();
let activeFetchCount = 0;
const fetchQueue: (() => void)[] = [];

function acquireFetchSlot(): Promise<void> {
  if (activeFetchCount < MAX_CONCURRENT_FETCHES) {
    activeFetchCount++;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    fetchQueue.push(() => {
      activeFetchCount++;
      resolve();
    });
  });
}

function releaseFetchSlot(): void {
  activeFetchCount--;
  const next = fetchQueue.shift();
  if (next) {
    next();
  }
}

/**
 * 4-Tier Waterfall Cover Resolver (Client-Only, Zero Cloud Sync Mutations)
 * Tier 0: Direct coverUrl if not failed
 * Tier 1: Local coverCacheStore
 * Tier 2: Local libraryStore item
 * Tier 3: Bounded Upstream Fetch via internal API with concurrency limiter
 * Tier 4: Null (graceful branded fallback)
 */
export async function resolveMangaCover(
  sourceId: string,
  mangaId: string,
  failedCoverUrls: readonly string[] = []
): Promise<string | null> {
  if (!sourceId || !mangaId) return null;

  const store = useCoverCacheStore.getState();

  // If in active 24h failure cooldown, skip network calls
  if (store.isFailedCooldown(sourceId, mangaId)) {
    return null;
  }

  // Tier 1: Local cover resolution cache
  const cached = store.getResolvedCover(sourceId, mangaId);
  if (cached && !failedCoverUrls.includes(cached)) {
    return cached;
  }
  if (cached) store.markFailed(sourceId, mangaId);

  // Tier 2: Check libraryStore for fresh metadata
  try {
    const libState = useLibraryStore.getState();
    const libItem = libState.getLibraryItem?.(sourceId, mangaId);
    if (libItem?.coverUrl && !failedCoverUrls.includes(libItem.coverUrl)) {
      store.setResolvedCover(sourceId, mangaId, libItem.coverUrl, "library");
      return libItem.coverUrl;
    }
  } catch {
    // Non-blocking library store check
  }

  const withCoverFallback = failedCoverUrls.some((url) => {
    if (sourceId === "mangadex") {
      return getMangaDexOriginalCoverUrl(url, mangaId) === url;
    }
    return /^https:\/\//i.test(url) && !isCurrentImageProxyUrl(url);
  });
  const url = `/api/sources/${encodeURIComponent(sourceId)}/manga/${encodeURIComponent(mangaId)}${withCoverFallback ? "?coverFallback=1" : ""}`;
  let request = inFlightRequests.get(url);

  // Tier 3: Bounded Upstream Fetch
  if (!request) {
    const response = (async () => {
      await acquireFetchSlot();
      // AbortSignal.timeout is unavailable before Safari 16; keep a manual timer.
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      try {
        const res = await fetch(url, {
          headers: { Accept: "application/json" },
          signal: controller.signal,
        });
        if (!res.ok) return null;
        const response = (await res.json()) as CoverDetailResponse & { data?: CoverDetailResponse };
        return response.data ?? response;
      } catch {
        return null;
      } finally {
        clearTimeout(timeout);
        releaseFetchSlot();
        inFlightRequests.delete(url);
      }
    })();
    request = { response, failureRecorded: false };
    inFlightRequests.set(url, request);
  }

  const detail = await request.response;
  const latest = store.getResolvedCover(sourceId, mangaId);
  if (latest && !failedCoverUrls.includes(latest)) return latest;
  const proxy = detail?.coverProxyUrl;
  const candidate = [detail?.coverUrl, withCoverFallback && typeof proxy === "string" && isCurrentImageProxyUrl(proxy) ? proxy : undefined]
    .find((cover) => typeof cover === "string" && cover.length > 0 && !failedCoverUrls.includes(cover));
  if (candidate) {
    store.setResolvedCover(sourceId, mangaId, candidate, "upstream");
    return candidate;
  }
  if (!latest && !request.failureRecorded) {
    request.failureRecorded = true;
    store.markFailed(sourceId, mangaId);
  }
  return null;
}
