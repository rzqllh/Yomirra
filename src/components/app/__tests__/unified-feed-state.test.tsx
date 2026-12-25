import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UnifiedFeed } from "@/app/(web)/(home)/components/unified-feed";
import { sourceManager } from "@/server/lib/sources/source-manager";
import { loadSourceCatalog } from "@/server/lib/sources/content-access";
import { sourceContentCacheScope } from "@/shared/sources/content-policy";
import * as redisCache from "@/server/lib/cache/redis-cache";
import * as catalogIndex from "@/server/lib/catalog/catalog-index";
import { resolveHomeUnifiedFeed } from "@/server/lib/catalog/unified-discovery";
import { sourceHealthStore } from "@/server/lib/sources/health/health-store";
import type { SourceHealthSnapshot } from "@/server/lib/sources/health/types";
import type { SourceMetadata } from "@/shared/sources/source-types";

// Keep the real feed cache, but never reuse another case's persisted listings.
vi.mock("@/server/lib/cache/redis", () => ({ isRedisConfigured: false }));
vi.mock("@/server/lib/sources/source-manager", () => ({ sourceManager: { getSource: vi.fn() } }));
vi.mock("@/server/lib/sources/content-access", () => ({ loadSourceCatalog: vi.fn() }));
vi.mock("@/server/lib/sources/server-manifest", () => ({ getManifestUrlFromCookie: vi.fn().mockResolvedValue(undefined) }));

const sources = ["a", "b"].map(id => ({ id, name: `Source ${id}`, isEnabled: true, isInstalled: true, isNsfw: false, capabilities: { popular: true, latest: true } })) as SourceMetadata[];
beforeEach(() => {
  vi.stubEnv("YOMIRRA_UNIFIED_CATALOG_MODE", "off");
  redisCache._resetNearCacheForTesting();
  vi.mocked(sourceManager.getSource).mockReset().mockImplementation(async id => ({ id }) as never);
  vi.mocked(loadSourceCatalog).mockReset().mockResolvedValue({ mangas: [], hasNextPage: false });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function outage(sourceId: string, ageMs = 0): SourceHealthSnapshot {
  const lastCheckedAt = new Date(Date.now() - ageMs).toISOString();
  return {
    sourceId, status: "BROKEN", lastCheckedAt, lastFailureAt: lastCheckedAt,
    lastFailureCode: "UPSTREAM_BLOCKED", lastSuccessAt: null, consecutiveFailures: 3,
    latencyMs: 0, resolvedHost: "", stage: "search",
  };
}

describe("Beranda source outcomes", () => {
  it("uses the same versioned content namespace as individual source reads", async () => {
    const spy = vi.spyOn(redisCache, "withCache");
    try {
      await UnifiedFeed({ activeSources: sources });
      expect(spy).toHaveBeenCalledWith(
        "source:feed:unified:v1:a,b:" + sourceContentCacheScope(),
        expect.any(Function), expect.any(Number), expect.any(Object),
      );
    } finally { spy.mockRestore(); }
  });
  it("retains the home/search surface when every source fails", async () => {
    vi.mocked(loadSourceCatalog).mockRejectedValue(new Error("Provider unreachable"));
    const surface = await UnifiedFeed({ activeSources: sources });
    expect(surface).not.toBeNull();
    expect(surface.props.catalogState).toBe("unavailable");
    expect(surface.props.unifiedLatest).toEqual([]);
  });
  it("distinguishes a healthy empty catalog from provider failure", async () => {
    const surface = await UnifiedFeed({ activeSources: sources });
    expect(surface.props.catalogState).toBe("empty");
  });
  it("keeps successful source content while exposing partial failure", async () => {
    vi.mocked(loadSourceCatalog).mockImplementation(async source => {
      if (source.id === "b") throw new Error("Rate limited");
      return { mangas: [{ id: "work-a", title: "Work A", coverUrl: "", isNsfw: false }], hasNextPage: false };
    });
    const surface = await UnifiedFeed({ activeSources: sources });
    expect(surface.props.catalogState).toBe("partial");
    expect(surface.props.unifiedLatest).toEqual([expect.objectContaining({ id: "work-a", sourceId: "a" })]);
  });
  it("keeps a provider's latest results when its popular catalog fails", async () => {
    vi.mocked(loadSourceCatalog).mockImplementation(async (_source, operation) => {
      if (operation === "popular") throw new Error("Popular catalog unavailable");
      return { mangas: [{ id: "latest-a", title: "Latest A", coverUrl: "", isNsfw: false }], hasNextPage: false };
    });
    const surface = await UnifiedFeed({ activeSources: sources.slice(0, 1) });
    expect(surface.props.catalogState).toBe("partial");
    expect(surface.props.unifiedPopular).toEqual([]);
    expect(surface.props.unifiedLatest).toEqual([expect.objectContaining({ id: "latest-a", sourceId: "a" })]);
  });
  it("retains search with disabled sources without reporting a provider outage", async () => {
    const surface = await UnifiedFeed({ activeSources: [] });
    expect(surface.props.catalogState).toBeUndefined();
    expect(sourceManager.getSource).not.toHaveBeenCalled();
  });

  it("keeps both live lists when the active snapshot expires and six of nine sources fail", async () => {
    vi.stubEnv("YOMIRRA_UNIFIED_CATALOG_MODE", "active");
    const index = vi.spyOn(catalogIndex, "queryCatalogIndex").mockResolvedValue({
      available: false, reason: "unverified-snapshot",
    });
    const healthy = ["komiku-ii", "shinigami", "mangadex"];
    const ids = ["bad1", "bad2", "bad3", "bad4", "bad5", "bad6", ...healthy];
    const options = { hideNsfw: true, preferredLanguages: ["id"] };
    vi.mocked(loadSourceCatalog).mockImplementation(async (source, operation) => {
      if (!healthy.includes(source.id)) throw new Error(source.id === "bad6" ? "HTTP 525" : "HTTP 503");
      return { mangas: [{ id: source.id, title: operation, coverUrl: "" }], hasNextPage: false };
    });
    const surface = await UnifiedFeed({ activeSources: ids.map(id => ({ ...sources[0], id })), options });
    expect(index).toHaveBeenCalledTimes(2);
    expect(surface.props.catalogState).toBe("partial");
    for (const key of ["unifiedLatest", "unifiedPopular"]) {
      expect(surface.props[key].map((item: { sourceId: string }) => item.sourceId)).toEqual(healthy);
    }
    expect(loadSourceCatalog).toHaveBeenCalledTimes(18);
    expect(loadSourceCatalog).toHaveBeenCalledWith(expect.objectContaining({ id: "shinigami" }), "latest", 1, options);
  });

  it("skips fresh blocked sources on default fan-out but retries stale or sole selections", async () => {
    const health = vi.spyOn(sourceHealthStore, "getAllSnapshots").mockResolvedValue({
      a: outage("a"), b: outage("b", 60 * 60_000),
    });
    vi.mocked(loadSourceCatalog).mockResolvedValue({
      mangas: [{ id: "live", title: "Live", coverUrl: "" }], hasNextPage: false,
    });
    const surface = await UnifiedFeed({ activeSources: sources });
    expect(surface.props.catalogState).toBe("partial");
    expect(sourceManager.getSource).toHaveBeenCalledTimes(1);
    expect(sourceManager.getSource).toHaveBeenCalledWith("b", undefined);
    health.mockResolvedValue({ a: outage("a"), b: outage("b") });
    await UnifiedFeed({ activeSources: sources });
    expect(sourceManager.getSource).toHaveBeenCalledTimes(3);
    await UnifiedFeed({ activeSources: sources.slice(0, 1) });
    expect(sourceManager.getSource).toHaveBeenLastCalledWith("a", undefined);
  });

  it("retains the unavailable card when both index and all live sources fail", async () => {
    vi.stubEnv("YOMIRRA_UNIFIED_CATALOG_MODE", "active");
    vi.spyOn(catalogIndex, "queryCatalogIndex").mockRejectedValue(new Error("Index timeout"));
    vi.mocked(loadSourceCatalog).mockRejectedValue(new Error("HTTP 503"));
    const surface = await UnifiedFeed({ activeSources: sources });
    expect(loadSourceCatalog).toHaveBeenCalledTimes(4);
    expect(surface.props).toMatchObject({ catalogState: "unavailable", unifiedLatest: [], unifiedPopular: [] });
  });

  it("keeps a verified list if the other query and live fallback both fail", async () => {
    const snapshot = {
      snapshotId: "verified",
      works: [{ workId: "work", title: "Verified", aliases: [], authors: [], contentRating: "safe" as const, isNsfw: false }],
      bindings: [{
        workId: "work", bindingId: "binding", sourceId: "a", sourceMangaId: "title",
        confidence: "CONFIRMED" as const, isAvailable: true,
      }],
    };
    const snapshotProvider = vi.fn().mockResolvedValueOnce(snapshot).mockRejectedValueOnce(new Error("Timeout"));
    const legacyLoader = vi.fn().mockRejectedValue(new Error("Feed timeout"));
    const result = await resolveHomeUnifiedFeed({
      activeSources: sources, modeOverride: "active", catalogOptions: { snapshotProvider }, legacyLoader,
    });
    expect(legacyLoader).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      mode: "active", fallbackUsed: true, catalogState: "partial", unifiedLatest: [],
      unifiedPopular: [{ title: "Verified", verifiedCatalogIdentity: { workId: "work" } }],
    });
  });

  it("uses live data without combining snapshots during a slot switch", async () => {
    const snapshotProvider = vi.fn()
      .mockResolvedValueOnce({ snapshotId: "A", works: [], bindings: [] })
      .mockResolvedValueOnce({ snapshotId: "B", works: [], bindings: [] });
    const live = { id: "fresh", sourceId: "a", sourceName: "A", title: "Fresh", coverUrl: "" };
    const result = await resolveHomeUnifiedFeed({
      activeSources: sources, modeOverride: "active", catalogOptions: { snapshotProvider },
      legacyLoader: async () => ({ unifiedPopular: [live], unifiedLatest: [live] }),
    });
    expect(result).toEqual({ mode: "active", fallbackUsed: true, unifiedPopular: [live], unifiedLatest: [live] });
  });
});
