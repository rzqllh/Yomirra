import { describe, it, expect, beforeEach, vi } from "vitest";
import { useCoverCacheStore, resolveMangaCover } from "../cover-cache-store";
import { useLibraryStore } from "../library-store";
import { useHistoryStore } from "../history-store";
import { IMAGE_PROXY_VERSION } from "@/shared/lib/image-proxy-version";

describe("coverCacheStore and resolveMangaCover", () => {
  beforeEach(() => {
    useCoverCacheStore.setState({ resolutions: {} });
    vi.restoreAllMocks();
  });

  it("stores and retrieves a resolved cover from local cache", () => {
    const store = useCoverCacheStore.getState();
    expect(store.getResolvedCover("shinigami", "manga-1")).toBeNull();

    store.setResolvedCover("shinigami", "manga-1", "https://cdn.example.com/cover1.jpg", "upstream");
    expect(store.getResolvedCover("shinigami", "manga-1")).toBe("https://cdn.example.com/cover1.jpg");
  });

  it.each(["2", IMAGE_PROXY_VERSION])("keeps v%s signed fallback URLs out of persistent cover storage", (version) => {
    const store = useCoverCacheStore.getState();
    const original = "https://uploads.mangadex.org/covers/manga-id/cover-id.png";
    const proxy = `/api/proxy/image?v=${version}&url=${encodeURIComponent(original)}&sig=${"a".repeat(64)}`;
    store.setResolvedCover("mangadex", "manga-id", proxy);
    store.setResolvedCover("mangadex", "other-manga", original);

    expect(store.getResolvedCover("mangadex", "manga-id")).toBe(proxy);
    const stored = JSON.parse(localStorage.getItem("yomirra-cover-cache") ?? "{}");
    expect(stored.state.resolutions["mangadex::manga-id"]).toBeUndefined();
    expect(stored.state.resolutions["mangadex::other-manga"].coverUrl).toBe(original);
  });

  it("enforces cooldown when failure count >= 2", () => {
    const store = useCoverCacheStore.getState();
    expect(store.isFailedCooldown("shinigami", "manga-fail")).toBe(false);

    store.markFailed("shinigami", "manga-fail");
    expect(store.isFailedCooldown("shinigami", "manga-fail")).toBe(false);

    store.markFailed("shinigami", "manga-fail");
    expect(store.isFailedCooldown("shinigami", "manga-fail")).toBe(true);
  });

  it("counts a failed cover fetch once across concurrent callers", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    const store = useCoverCacheStore.getState();

    await expect(Promise.all([
      resolveMangaCover("shinigami", "shared"),
      resolveMangaCover("shinigami", "shared"),
    ])).resolves.toEqual([null, null]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(useCoverCacheStore.getState().resolutions["shinigami::shared"].retryCount).toBe(1);
    expect(store.isFailedCooldown("shinigami", "shared")).toBe(false);
  });

  it("resolves from Tier 1 local cache without making any fetch request", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    useCoverCacheStore.getState().setResolvedCover("shinigami", "manga-tier1", "https://cdn.example.com/tier1.jpg");

    const resolved = await resolveMangaCover("shinigami", "manga-tier1", ["https://old.example.com/dead.jpg"]);
    expect(resolved).toBe("https://cdn.example.com/tier1.jpg");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("resolves from Tier 2 libraryStore when present", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    vi.spyOn(useLibraryStore, "getState").mockReturnValue({
      getLibraryItem: (sourceId: string, mangaId: string) => {
        if (sourceId === "shinigami" && mangaId === "manga-lib") {
          return { coverUrl: "https://lib.example.com/fresh.jpg" } as any;
        }
        return null;
      },
    } as any);

    const resolved = await resolveMangaCover("shinigami", "manga-lib", ["https://old.example.com/stale.jpg"]);
    expect(resolved).toBe("https://lib.example.com/fresh.jpg");
    expect(fetchSpy).not.toHaveBeenCalled();

    // Verify it was cached in Tier 1
    expect(useCoverCacheStore.getState().getResolvedCover("shinigami", "manga-lib")).toBe(
      "https://lib.example.com/fresh.jpg"
    );
  });

  it("does not return the failed URL when both the cache and refreshed details contain it", async () => {
    const failed = "https://cdn.example.com/broken.jpg";
    useCoverCacheStore.getState().setResolvedCover("shinigami", "broken", failed);
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      json: async () => ({ data: { coverUrl: failed } }),
    } as Response);

    await expect(resolveMangaCover("shinigami", "broken", [failed])).resolves.toBeNull();
    expect(useCoverCacheStore.getState().getResolvedCover("shinigami", "broken")).toBeNull();
  });

  it("skips previously failed cache and Library covers and keeps a fresh upstream cover", async () => {
    const cached = "https://cdn.example.com/broken.jpg";
    const saved = "https://lib.example.com/broken.jpg";
    const fresh = "https://cdn.example.com/fresh.jpg";
    useCoverCacheStore.getState().setResolvedCover("shinigami", "healed", cached);
    const library = useLibraryStore.getState();
    vi.spyOn(useLibraryStore, "getState").mockReturnValue({
      ...library,
      getLibraryItem: () => ({ sourceId: "shinigami", mangaId: "healed", title: "Fixture", coverUrl: saved }) as ReturnType<typeof library.getLibraryItem>,
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ data: { coverUrl: fresh } }));

    await expect(resolveMangaCover("shinigami", "healed", [cached, saved])).resolves.toBe(fresh);
    expect(useCoverCacheStore.getState().getResolvedCover("shinigami", "healed")).toBe(fresh);
  });

  it("INVARIANT: Zero writes to historyStore or Firestore during cover resolution", async () => {
    const upsertSpy = vi.spyOn(useHistoryStore.getState(), "upsertHistory");
    const setItemLocalSpy = vi.spyOn(useHistoryStore.getState(), "_setItemLocal");

    // Mock successful fetch
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      json: async () => ({ data: { coverUrl: "https://cdn.example.com/healed.jpg" } }),
    } as any);

    const resolved = await resolveMangaCover("shinigami", "manga-heal", ["https://dead.example.com/broken.jpg"]);
    expect(resolved).toBe("https://cdn.example.com/healed.jpg");

    // History store MUST NEVER be called
    expect(upsertSpy).not.toHaveBeenCalled();
    expect(setItemLocalSpy).not.toHaveBeenCalled();
  });

  it("keeps the fetch timeout active until the response body is read", async () => {
    vi.useFakeTimers();
    try {
      let requestSignal: AbortSignal | undefined;
      let rejectBody: ((reason: Error) => void) | undefined;
      vi.spyOn(globalThis, "fetch").mockImplementationOnce(async (_input, init) => {
        requestSignal = init?.signal as AbortSignal;
        return {
          ok: true,
          json: () => new Promise((_resolve, reject) => {
            rejectBody = reject;
            requestSignal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          }),
        } as Response;
      });

      const result = resolveMangaCover("shinigami", "slow-body");
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      expect(rejectBody).toBeDefined();
      await vi.advanceTimersByTimeAsync(8000);
      const abortedWhileReadingBody = requestSignal?.aborted;
      rejectBody?.(new Error("test cleanup"));
      await expect(result).resolves.toBeNull();
      expect(abortedWhileReadingBody).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("prunes expired failed resolutions when clearExpired is invoked", () => {
    const store = useCoverCacheStore.getState();
    const keyExpired = "shinigami::expired";
    const keyRecent = "shinigami::recent";

    useCoverCacheStore.setState({
      resolutions: {
        [keyExpired]: {
          coverUrl: "",
          status: "FAILED",
          source: "initial",
          retryCount: 2,
          lastAttemptAt: Date.now() - 25 * 60 * 60 * 1000, // 25 hours ago
        },
        [keyRecent]: {
          coverUrl: "",
          status: "FAILED",
          source: "initial",
          retryCount: 2,
          lastAttemptAt: Date.now() - 1000, // 1 second ago
        },
      },
    });

    store.clearExpired();
    const remaining = useCoverCacheStore.getState().resolutions;
    expect(remaining[keyExpired]).toBeUndefined();
    expect(remaining[keyRecent]).toBeDefined();
  });
});
