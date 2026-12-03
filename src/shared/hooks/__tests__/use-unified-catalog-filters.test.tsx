import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";
import { useSearchCatalog } from "../use-search-catalog";
import { useLibraryCatalog } from "../use-library-catalog";
import { apiClient } from "@/shared/api-client";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { useSearchFilterStore } from "@/shared/store/search-filter-store";
import { useLibraryFilterStore } from "@/shared/store/library-filter-store";

const mockPush = vi.fn();
const mockReplace = vi.fn();
let mockSearchParams = new URLSearchParams();

vi.mock("next/navigation", () => ({
  useSearchParams: () => mockSearchParams,
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
  usePathname: () => "/library",
}));

vi.mock("@/shared/api-client", () => ({
  apiClient: {
    getSources: vi.fn(),
    getFilters: vi.fn(),
    getSiteConfig: vi.fn(),
    queryUnifiedCatalog: vi.fn(),
    getPopular: vi.fn().mockResolvedValue({ mangas: [], hasNextPage: false }),
    getLatest: vi.fn().mockResolvedValue({ mangas: [], hasNextPage: false }),
    search: vi.fn().mockResolvedValue({ results: [], hasNextPage: false }),
    searchGlobal: vi.fn().mockResolvedValue({ resultsBySource: {} }),
    rankSearchIntelligence: vi.fn().mockResolvedValue({
      scores: {},
      catalogMatches: [],
      metadataWorks: [],
      metadataDiscovery: [],
      semanticAvailable: false,
    }),
  },
}));

describe("Unified Catalog filter contract (useSearchCatalog & useLibraryCatalog)", () => {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );

  beforeEach(() => {
    queryClient.clear();
    vi.clearAllMocks();
    mockSearchParams = new URLSearchParams();
    useSettingsStore.setState({ hideNsfw: true, preferredLanguages: [] });
    useSourcePreferencesStore.setState({ disabledSources: [] });
    useSearchFilterStore.getState().resetFilters();
    useLibraryFilterStore.getState().resetFilters();

    vi.mocked(apiClient.getSources).mockResolvedValue([
      {
        id: "shinigami",
        name: "Shinigami",
        isInstalled: true,
        isEnabled: true,
        capabilities: { search: true, filters: true, popular: true, latest: true },
        isNsfw: false,
      } as any,
    ]);

    vi.mocked(apiClient.getFilters).mockResolvedValue({
      genres: [{ id: "legacy-genre", name: "Legacy Genre" }],
      formats: [],
      statuses: [],
      sorts: [{ id: "popular", name: "Populer" }],
    });
  });

  it("avoids legacy getFilters in useSearchCatalog when unifiedCatalogMode is active and uses current snapshot facets", async () => {
    vi.mocked(apiClient.getSiteConfig).mockResolvedValue({
      unifiedCatalogMode: "active",
    } as any);

    vi.mocked(apiClient.queryUnifiedCatalog).mockImplementation(async (req = {}) => ({
      mode: "active",
      enabled: true,
      available: true,
      snapshotId: `snap-p${req.page ?? 1}`,
      items: [],
      facets: {
        genres: [
          {
            id: req.page === 2 ? "fantasy" : "action",
            label: req.page === 2 ? "Fantasy" : "Action",
            count: req.page === 2 ? 0 : 3,
          },
        ],
        formats: [{ id: "manhwa", label: "Manhwa", count: 0 }],
        statuses: [{ id: "ongoing", label: "Ongoing", count: 1 }],
      },
      page: req.page ?? 1,
      pageSize: 24,
      totalMatched: 0,
      hasNextPage: true,
      emptyReason: null,
    }));

    const { result } = renderHook(() => useSearchCatalog(), { wrapper });

    await waitFor(() => {
      expect(result.current.catalogSnapshotId).toBe("snap-p1");
    });

    expect(result.current.allowLegacyFilterFallback).toBe(false);
    expect(result.current.isCatalogFacetsLoading).toBe(false);
    expect(result.current.facets?.genres.map((g) => g.id)).toEqual(["action"]);
    expect(result.current.dynamicFilters.genres.map((g) => g.id)).toEqual(["action"]);
    expect(apiClient.getFilters).not.toHaveBeenCalled();

    // Paginate to page 2 -> facets update to page 2 snapshot without mixing page 1 or legacy
    act(() => {
      result.current.setPage(2);
    });

    await waitFor(() => {
      expect(result.current.catalogSnapshotId).toBe("snap-p2");
    });

    expect(result.current.facets?.genres.map((g) => g.id)).toEqual(["fantasy"]);
    expect(result.current.dynamicFilters.genres.map((g) => g.id)).toEqual(["fantasy"]);
    expect(apiClient.getFilters).not.toHaveBeenCalled();
  });

  it("allows legacy getFilters in useLibraryCatalog when active Unified Catalog fails (Q5 fallback)", async () => {
    vi.mocked(apiClient.getSiteConfig).mockResolvedValue({
      unifiedCatalogMode: "active",
    } as any);

    vi.mocked(apiClient.queryUnifiedCatalog).mockResolvedValue({
      mode: "active",
      enabled: true,
      available: false,
      items: [],
      facets: { genres: [], formats: [], statuses: [] },
      totalMatched: 0,
      hasNextPage: false,
      emptyReason: "sources-unavailable",
    });

    const { result } = renderHook(() => useLibraryCatalog(), { wrapper });

    await waitFor(() => {
      expect(result.current.allowLegacyFilterFallback).toBe(true);
    });

    await waitFor(() => {
      expect(apiClient.getFilters).toHaveBeenCalledWith("shinigami");
    });
    expect(result.current.facets).toBeNull();
  });

  it("allows legacy getFilters when unifiedCatalogMode is off or shadow", async () => {
    vi.mocked(apiClient.getSiteConfig).mockResolvedValue({
      unifiedCatalogMode: "shadow",
    } as any);
    vi.mocked(apiClient.queryUnifiedCatalog).mockResolvedValue({
      mode: "shadow",
      enabled: true,
      available: true,
      snapshotId: "shadow-snap",
      items: [],
      facets: { genres: [], formats: [], statuses: [] },
      totalMatched: 0,
      hasNextPage: false,
      emptyReason: null,
    });

    const { result } = renderHook(() => useLibraryCatalog(), { wrapper });

    await waitFor(() => {
      expect(result.current.allowLegacyFilterFallback).toBe(true);
    });

    await waitFor(() => {
      expect(apiClient.getFilters).toHaveBeenCalledWith("shinigami");
    });
  });
});
