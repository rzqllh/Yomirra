// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { apiClient } from "@/shared/api-client";
import {
  buildCatalogIdentityLookup,
  isCatalogCoveragePartial,
  overlayCatalogIdentityOnManga,
  projectCatalogItemToLegacyShape,
} from "@/shared/catalog/project-catalog-item";
import { useSearchCatalog } from "@/shared/hooks/use-search-catalog";
import { useLibraryCatalog } from "@/shared/hooks/use-library-catalog";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { useSearchFilterStore } from "@/shared/store/search-filter-store";
import { useLibraryFilterStore } from "@/shared/store/library-filter-store";
import { useDiscoveryScopeStore } from "@/shared/store/discovery-scope-store";
import {
  resolveHomeUnifiedFeed,
  resolvePopularUnifiedFeeds,
} from "@/server/lib/catalog/unified-discovery";
import type { CatalogQueryItem } from "@/shared/catalog/catalog-query-engine";

let mockSearchParams = new URLSearchParams();
vi.mock("next/navigation", () => ({
  useSearchParams: () => mockSearchParams,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/library",
}));

vi.mock("@/shared/api-client", () => ({
  apiClient: {
    getSources: vi.fn(),
    getFilters: vi.fn(),
    getSiteConfig: vi.fn(),
    queryUnifiedCatalog: vi.fn(),
    getPopular: vi.fn(),
    getLatest: vi.fn(),
    search: vi.fn(),
    searchGlobal: vi.fn(),
    rankSearchIntelligence: vi.fn().mockResolvedValue({
      scores: {},
      catalogMatches: [],
      metadataWorks: [],
      metadataDiscovery: [],
      semanticAvailable: false,
    }),
  },
}));

function createPartialReadableDb(): { dir: string; dbPath: string } {
  const dir = mkdtempSync(join(tmpdir(), "yomirra-partial-cov-"));
  const dbPath = join(dir, "partial.sqlite");
  const mod = (
    process as NodeJS.Process & { getBuiltinModule?: (id: string) => unknown }
  ).getBuiltinModule?.("node:sqlite") as {
    DatabaseSync: new (path: string) => {
      exec(sql: string): void;
      prepare(sql: string): { run(...params: unknown[]): void };
      close(): void;
    };
  };
  const db = new mod.DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE manifest (
      schema_version INTEGER NOT NULL, snapshot_id TEXT NOT NULL, source_sha256 TEXT NOT NULL,
      created_at TEXT NOT NULL, provider TEXT NOT NULL, notes TEXT NOT NULL,
      works_count INTEGER NOT NULL, bindings_count INTEGER NOT NULL, chapters_count INTEGER NOT NULL
    );
    INSERT INTO manifest VALUES (
      3, '${"1".repeat(64)}', '${"2".repeat(64)}', '${new Date().toISOString()}',
      'yomirra', 'readable-only-v1', 2, 2, 2
    );
    CREATE TABLE works (
      work_id TEXT PRIMARY KEY, title TEXT NOT NULL, aliases_json TEXT NOT NULL,
      authors_json TEXT NOT NULL, format TEXT, status TEXT, content_rating TEXT NOT NULL,
      is_nsfw INTEGER NOT NULL DEFAULT 0, synopsis_verified TEXT, cover_url TEXT,
      popular_score REAL, latest_chapter_at TEXT, taxonomy_known INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE source_bindings (
      binding_id TEXT PRIMARY KEY, work_id TEXT NOT NULL, source_id TEXT NOT NULL,
      source_manga_id TEXT NOT NULL, confidence TEXT NOT NULL, language TEXT,
      is_available INTEGER NOT NULL DEFAULT 1, cover_url TEXT, latest_chapter_label TEXT,
      updated_at TEXT
    );
    CREATE TABLE chapters (
      chapter_pk TEXT PRIMARY KEY, work_id TEXT NOT NULL, source_id TEXT NOT NULL,
      source_chapter_id TEXT NOT NULL, chapter_number REAL, chapter_label TEXT,
      language TEXT, published_at TEXT
    );
    CREATE TABLE taxonomy_terms (term_id TEXT PRIMARY KEY, label TEXT, category TEXT, aliases_json TEXT);
    CREATE TABLE work_taxonomy (work_id TEXT NOT NULL, term_id TEXT NOT NULL, source_provenance TEXT);
    INSERT INTO works VALUES
      ('work:shini-1', 'Shinigami Sample', '["Shinigami Sample"]', '[]', 'unknown', 'unknown', 'safe', 0, NULL, NULL, 0, '2026-12-10T00:00:00Z', 0),
      ('work:komiku-1', 'Solo Leveling', '["Solo Leveling"]', '[]', 'unknown', 'unknown', 'safe', 0, NULL, NULL, 0, NULL, 0);
    INSERT INTO source_bindings VALUES
      ('b1', 'work:shini-1', 'shinigami', 'sh-1', 'CONFIRMED', 'id', 1, NULL, NULL, '2026-12-10T00:00:00Z'),
      ('b2', 'work:komiku-1', 'komiku', 'solo-leveling', 'CONFIRMED', 'id', 1, NULL, NULL, NULL);
    INSERT INTO chapters VALUES
      ('c1', 'work:shini-1', 'shinigami', 'ch-1', 1, 'Ch. 1', 'id', '2026-12-10T00:00:00Z'),
      ('c2', 'work:komiku-1', 'komiku', 'ch-1', 1, 'Ch. 1', 'id', NULL);
  `);
  db.close();
  return { dir, dbPath };
}

describe("Hybrid Coverage-Aware Routing & Projection Helper", () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  let tempDir: string | null = null;

  beforeEach(() => {
    queryClient.clear();
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    mockSearchParams = new URLSearchParams();
    useSettingsStore.setState({ hideNsfw: true, preferredLanguages: [] });
    useSourcePreferencesStore.setState({ disabledSources: [] });
    useSearchFilterStore.getState().resetFilters();
    useLibraryFilterStore.getState().resetFilters();
    useDiscoveryScopeStore.setState({ sourceId: "kiryuu" });

    vi.mocked(apiClient.getSources).mockResolvedValue([
      {
        id: "kiryuu",
        name: "Kiryuu",
        isInstalled: true,
        isEnabled: true,
        capabilities: { search: true, filters: true, popular: true, latest: true },
        isNsfw: false,
      } as any,
      {
        id: "komiku",
        name: "Komiku",
        isInstalled: true,
        isEnabled: true,
        capabilities: { search: true, filters: true, popular: true, latest: true },
        isNsfw: false,
      } as any,
    ]);
    vi.mocked(apiClient.getFilters).mockResolvedValue({
      genres: [{ id: "action", name: "Action" }],
      formats: [{ id: "manhwa", name: "Manhwa" }],
      statuses: [{ id: "ongoing", name: "Ongoing" }],
      sorts: [{ id: "popular", name: "Populer" }],
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  it("evaluates partial coverage conservatively and preserves live metadata when overlaying identity", () => {
    expect(isCatalogCoveragePartial(undefined, ["kiryuu"])).toBe(false);
    expect(
      isCatalogCoveragePartial(
        {
          coveredSources: ["shinigami", "komiku"],
          hasCovers: false,
          hasFacets: false,
          hasRichMetadata: false,
          isPartialProjection: false,
        },
        ["kiryuu"],
      ),
    ).toBe(true);

    const item: CatalogQueryItem = {
      workId: "work:solo",
      title: "Solo Leveling",
      aliases: [],
      authors: [],
      format: "unknown",
      status: "unknown",
      contentRating: "safe",
      isNsfw: false,
      primaryBinding: {
        bindingId: "b1",
        workId: "work:solo",
        sourceId: "komiku",
        sourceMangaId: "solo-k",
        confidence: "CONFIRMED",
        isAvailable: true,
      },
      bindingConfidence: "CONFIRMED",
      bindings: [
        {
          bindingId: "b1",
          workId: "work:solo",
          sourceId: "komiku",
          sourceMangaId: "solo-k",
          confidence: "CONFIRMED",
          isAvailable: true,
        },
      ],
      isAvailable: true,
      availability: "available",
    };

    const projected = projectCatalogItemToLegacyShape(item);
    expect(projected.catalogWorkId).toBe("work:solo");
    expect(projected.sourceBindings).toHaveLength(1);

    const lookup = buildCatalogIdentityLookup([item]);
    const live = {
      id: "solo-k",
      sourceId: "komiku",
      title: "Solo Leveling",
      coverUrl: "https://live.example/solo.jpg",
      latestChapter: "Ch. 200",
      format: "manhwa",
      status: "completed",
    };
    const overlaid = overlayCatalogIdentityOnManga(live, "komiku", lookup);
    expect(overlaid.workId).toBe("work:solo");
    expect(overlaid.verifiedCatalogIdentity?.workId).toBe("work:solo");
    expect(overlaid.coverUrl).toBe("https://live.example/solo.jpg");
    expect(overlaid.latestChapter).toBe("Ch. 200");
    expect(overlaid.format).toBe("manhwa");
  });

  it("does not attach a work-wide alternate release timestamp or generic binding update to the displayed primary chapter", () => {
    const primary = { bindingId: "primary", workId: "work:multi", sourceId: "shinigami", sourceMangaId: "a", confidence: "CONFIRMED" as const, isAvailable: true, latestChapterLabel: "Chapter 3", updatedAt: "2026-09-10T00:00:00Z" };
    const alternate = { bindingId: "alternate", workId: "work:multi", sourceId: "komiku", sourceMangaId: "b", confidence: "CONFIRMED" as const, isAvailable: true, latestChapterLabel: "Chapter 9", updatedAt: "2026-09-27T00:00:00Z" };
    const item: CatalogQueryItem = { workId: "work:multi", title: "Multiple releases", aliases: [], authors: [], contentRating: "safe", isNsfw: false, primaryBinding: primary, bindingConfidence: "CONFIRMED", bindings: [primary, alternate], latestChapterAt: alternate.updatedAt, isAvailable: true, availability: "available" };
    const projected = projectCatalogItemToLegacyShape(item);
    expect(projected.latestChapter).toBe("Chapter 3");
    expect(projected.latestChapterTime).toBeUndefined();
    const live = { id: "a", title: item.title, coverUrl: "", latestChapter: "Chapter 3", latestChapterTime: "2026-09-09T00:00:00Z" };
    expect(overlayCatalogIdentityOnManga(live, "shinigami", buildCatalogIdentityLookup([item])).latestChapterTime).toBe(live.latestChapterTime);
  });

  it("uses hybrid live feeds on Home and Popular when readable-only-v1 is partial without breaking fail-closed behavior", async () => {
    const { dir, dbPath } = createPartialReadableDb();
    tempDir = dir;
    vi.stubEnv("YOMIRRA_UNIFIED_CATALOG_MODE", "active");
    vi.stubEnv("YOMIRRA_CATALOG_V3_PATH", dbPath);

    const homeRes = await resolveHomeUnifiedFeed({
      activeSources: [
        { id: "shinigami", name: "Shinigami" },
        { id: "komiku", name: "Komiku" },
        { id: "kiryuu", name: "Kiryuu" },
      ],
      options: { hideNsfw: true },
      legacyLoader: async () => ({
        unifiedPopular: [
          {
            id: "sh-1",
            sourceId: "shinigami",
            sourceName: "Shinigami",
            title: "Shinigami Sample",
            coverUrl: "https://cdn.example/sh-1.jpg",
          },
          {
            id: "ky-1",
            sourceId: "kiryuu",
            sourceName: "Kiryuu",
            title: "Kiryuu Hero",
            coverUrl: "https://cdn.example/ky-1.jpg",
          },
        ],
        unifiedLatest: [
          {
            id: "ky-2",
            sourceId: "kiryuu",
            sourceName: "Kiryuu",
            title: "Kiryuu Latest",
            coverUrl: "https://cdn.example/ky-2.jpg",
          },
        ],
      }),
    });

    expect(homeRes.mode).toBe("active");
    expect(homeRes.unifiedPopular.some((m) => m.sourceId === "kiryuu")).toBe(true);
    const shiniHome = homeRes.unifiedPopular.find((m) => m.sourceId === "shinigami");
    expect(shiniHome?.verifiedCatalogIdentity?.workId).toBe("work:shini-1");
    expect(shiniHome?.coverUrl).toBe("https://cdn.example/sh-1.jpg");

    const popRes = await resolvePopularUnifiedFeeds({
      activeSources: [
        { id: "shinigami", name: "Shinigami" },
        { id: "komiku", name: "Komiku" },
        { id: "kiryuu", name: "Kiryuu" },
      ],
      options: { hideNsfw: true },
      legacyLoader: async () => [
        {
          sourceId: "kiryuu",
          sourceName: "Kiryuu",
          mangas: [{ id: "ky-1", title: "Kiryuu Hero", coverUrl: "https://cdn.example/ky-1.jpg" }],
        },
        {
          sourceId: "komiku",
          sourceName: "Komiku",
          mangas: [],
          loadFailed: true,
        },
      ],
    });

    expect(popRes.feeds.find((f) => f.sourceId === "kiryuu")?.mangas).toHaveLength(1);
    const rescuedKomiku = popRes.feeds.find((f) => f.sourceId === "komiku");
    expect(rescuedKomiku?.loadFailed).toBe(false);
    expect(rescuedKomiku?.mangas[0]?.id).toBe("solo-leveling");
  });

  it("restores uncovered live sources and filters in useSearchCatalog & useLibraryCatalog during partial snapshots", async () => {
    vi.mocked(apiClient.getSiteConfig).mockResolvedValue({
      unifiedCatalogMode: "active",
    } as any);

    vi.mocked(apiClient.queryUnifiedCatalog).mockResolvedValue({
      mode: "active",
      enabled: true,
      available: true,
      snapshotId: "partial-snap",
      items: [],
      facets: { genres: [], formats: [], statuses: [] },
      totalMatched: 0,
      hasNextPage: false,
      emptyReason: "no-matches",
      coverage: {
        coveredSources: ["shinigami", "komiku"],
        hasCovers: false,
        hasFacets: false,
        hasRichMetadata: false,
        isPartialProjection: true,
        manifestNotes: "readable-only-v1",
        worksCount: 27,
      },
    });

    vi.mocked(apiClient.getPopular).mockImplementation(async (sourceId: string) => ({
      mangas:
        sourceId === "kiryuu"
          ? [{ id: "ky-10", title: "Kiryuu Popular", coverUrl: "https://cdn.example/ky.jpg" }]
          : [],
      hasNextPage: false,
    }));

    const { result: searchHook } = renderHook(() => useSearchCatalog(), { wrapper });
    await waitFor(() => {
      expect(searchHook.current.allowLegacyFilterFallback).toBe(true);
    });
    await waitFor(() => {
      expect(searchHook.current.searchMangas.some((m) => m.manga.title === "Kiryuu Popular")).toBe(true);
    });
    expect(apiClient.getFilters).toHaveBeenCalledWith("kiryuu");
    expect(searchHook.current.dynamicFilters.genres.map((g) => g.id)).toContain("action");

    mockSearchParams = new URLSearchParams("source=kiryuu");
    const { result: libraryHook } = renderHook(() => useLibraryCatalog(), { wrapper });
    await waitFor(() => {
      expect(libraryHook.current.allowLegacyFilterFallback).toBe(true);
    });
    await waitFor(() => {
      expect(libraryHook.current.mangas.some((m) => m.title === "Kiryuu Popular")).toBe(true);
    });
  });

  it("rescues blocked Komiku live query with verified Turso items on Search without overriding 503 fail-closed", async () => {
    vi.mocked(apiClient.getSiteConfig).mockResolvedValue({
      unifiedCatalogMode: "active",
    } as any);
    useSearchFilterStore.setState({ selectedSources: ["komiku"], hasCustomizedSources: true });

    vi.mocked(apiClient.queryUnifiedCatalog).mockResolvedValue({
      mode: "active",
      enabled: true,
      available: true,
      snapshotId: "partial-snap",
      items: [
        {
          workId: "work:solo",
          title: "Solo Leveling",
          aliases: [],
          authors: [],
          format: "unknown",
          status: "unknown",
          contentRating: "safe",
          isNsfw: false,
          primaryBinding: {
            bindingId: "b1",
            workId: "work:solo",
            sourceId: "komiku",
            sourceMangaId: "solo-leveling",
            confidence: "CONFIRMED",
            isAvailable: true,
          },
          bindingConfidence: "CONFIRMED",
          bindings: [
            {
              bindingId: "b1",
              workId: "work:solo",
              sourceId: "komiku",
              sourceMangaId: "solo-leveling",
              confidence: "CONFIRMED",
              isAvailable: true,
            },
          ],
          isAvailable: true,
          availability: "available",
        },
      ],
      facets: { genres: [], formats: [], statuses: [] },
      totalMatched: 1,
      hasNextPage: false,
      emptyReason: null,
      coverage: {
        coveredSources: ["komiku"],
        hasCovers: false,
        hasFacets: false,
        hasRichMetadata: false,
        isPartialProjection: true,
      },
    });
    vi.mocked(apiClient.getPopular).mockRejectedValue(new Error("UPSTREAM_BLOCKED"));

    const { result } = renderHook(() => useSearchCatalog(), { wrapper });
    await waitFor(() => {
      expect(result.current.searchMangas.some((row) => row.manga.title === "Solo Leveling")).toBe(true);
    });
    expect(result.current.allSourcesFailed).toBe(false);
    expect(result.current.errorsToDisplay).toEqual([]);
  });
});
