import React from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLibraryCatalog } from "../use-library-catalog";
import { apiClient } from "@/shared/api-client";
import { useLibraryFilterStore } from "@/shared/store/library-filter-store";
import { useSettingsStore } from "@/shared/store/settings-store";
import type { SourceMetadata } from "@/shared/sources/source-types";
import { DEFAULT_CAPABILITIES } from "@/shared/sources/source-capabilities";

const deferredControl = vi.hoisted(() => ({ enabled: false, staleValue: "" }));

vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return {
    ...react,
    useDeferredValue: <T,>(value: T) =>
      deferredControl.enabled ? deferredControl.staleValue as T : value,
  };
});

const navigation = vi.hoisted(() => ({ params: "source=source-a", currentParams: null as URLSearchParams | null }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => {
    if (!navigation.currentParams || navigation.currentParams.toString() !== navigation.params) {
      navigation.currentParams = new URLSearchParams(navigation.params);
    }
    return navigation.currentParams;
  },
  usePathname: () => "/library",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/shared/api-client", () => ({
  apiClient: {
    getSources: vi.fn(),
    getFilters: vi.fn(),
    getPopular: vi.fn(),
    getLatest: vi.fn(),
    search: vi.fn(),
    searchGlobal: vi.fn(),
  },
}));
vi.mock("@/shared/sources/dynamic-source-registry", () => ({
  dynamicSourceRegistry: { getAll: () => [], get: () => undefined },
}));

const source: SourceMetadata = {
  id: "source-a",
  name: "Source A",
  isEnabled: true,
  isInstalled: true,
  isDynamic: false,
  isNsfw: false,
  capabilities: { ...DEFAULT_CAPABILITIES, search: true, filters: true },
};

let queryClient: QueryClient;
function mountCatalog() {
  return renderHook(() => useLibraryCatalog(), {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
}

describe("useLibraryCatalog deferred search submission", () => {
  beforeEach(() => {
    deferredControl.enabled = false;
    deferredControl.staleValue = "";
    navigation.params = "source=source-a";
    navigation.currentParams = null;
    vi.clearAllMocks();
    useLibraryFilterStore.setState({
      selectedGenres: [], excludedGenres: [], selectedFormats: [], selectedStatuses: [],
      selectedCollections: [], selectedReadingStatuses: [], sort: "popular", query: "", viewMode: "grid",
    });
    vi.mocked(apiClient.getSources).mockResolvedValue([source]);
    vi.mocked(apiClient.getFilters).mockResolvedValue({ genres: [], formats: [], statuses: [], sorts: [] });
    vi.mocked(apiClient.getPopular).mockResolvedValue({ mangas: [], hasNextPage: false });
    vi.mocked(apiClient.search).mockResolvedValue({ sourceId: source.id, query: "", page: 1, results: [], hasNextPage: false });
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  });

  afterEach(() => queryClient.clear());

  it.each([
    ["active", false, "smooth"],
    ["calm", false, "instant"],
    ["active", true, "instant"],
  ] as const)("scrolls on page change with motion=%s and reduced-motion=%s", async (mode, prefersReduced, behavior) => {
    const previousMotion = useSettingsStore.getState().motionMode;
    useSettingsStore.setState({ motionMode: mode });
    const scroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    vi.stubGlobal("matchMedia", vi.fn((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)" && prefersReduced,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })));
    try {
      const catalog = mountCatalog();
      await waitFor(() => expect(apiClient.getSources).toHaveBeenCalled());
      expect(scroll).not.toHaveBeenCalled();
      act(() => catalog.result.current.setPage(2));
      expect(scroll).toHaveBeenCalledExactlyOnceWith({ top: 0, behavior });
      catalog.unmount();
    } finally {
      scroll.mockRestore();
      vi.unstubAllGlobals();
      useSettingsStore.setState({ motionMode: previousMotion });
    }
  });

  it("clears the persisted Jelajah query even when navigation unmounts before deferred input settles", async () => {
    useLibraryFilterStore.setState({ query: "old search" });
    const first = mountCatalog();
    await waitFor(() => expect(apiClient.getSources).toHaveBeenCalled());
    expect(first.result.current.searchInput).toBe("old search");
    deferredControl.enabled = true;
    deferredControl.staleValue = "old search";
    act(() => first.result.current.clearSearch());
    expect(useLibraryFilterStore.getState().query).toBe("");
    first.unmount();
    deferredControl.enabled = false;
    const next = mountCatalog();
    expect(next.result.current.searchInput).toBe("");
    expect(next.result.current.query).toBe("");
  });

  it("does not clobber an external store query restore when local input and query already match", async () => {
    const { result } = mountCatalog();
    await waitFor(() => expect(apiClient.getSources).toHaveBeenCalled());
    act(() => {
      useLibraryFilterStore.setState({ query: "restored query" });
    });
    expect(result.current.searchInput).toBe("");
    expect(result.current.query).toBe("");
    expect(useLibraryFilterStore.getState().query).toBe("restored query");
  });

  it("submits only the current search when the deferred input has not caught up", async () => {
    const { result, rerender } = mountCatalog();
    await waitFor(() => expect(apiClient.getSources).toHaveBeenCalled());

    deferredControl.enabled = true;
    const submittedQuery = "catalog-return-search";
    act(() => result.current.setSearchInput(submittedQuery));
    act(() => {
      result.current.handleSearchSubmit({ preventDefault: vi.fn() } as unknown as React.FormEvent);
    });

    expect(result.current.query).toBe(submittedQuery);

    deferredControl.enabled = false;
    rerender();
    await waitFor(() => expect(apiClient.search).toHaveBeenCalled());

    expect(vi.mocked(apiClient.search).mock.calls.map(([, query]) => query)).toEqual([submittedQuery]);
  });

  it("waits for provider filter metadata before searching so sort normalization does not trigger a duplicate request", async () => {
    let resolveFilters!: (value: { genres: []; formats: []; statuses: []; sorts: Array<{ id: string; name: string }> }) => void;
    vi.mocked(apiClient.getFilters).mockImplementation(
      () => new Promise((resolve) => { resolveFilters = resolve; })
    );

    const { result } = mountCatalog();
    await waitFor(() => expect(apiClient.getFilters).toHaveBeenCalled());

    act(() => {
      result.current.setSearchInput("catalog-return-search");
      result.current.setQuery("catalog-return-search");
    });

    expect(apiClient.search).not.toHaveBeenCalled();

    await act(async () => {
      resolveFilters({ genres: [], formats: [], statuses: [], sorts: [{ id: "followedCount", name: "Populer" }] });
    });

    await waitFor(() => expect(apiClient.search).toHaveBeenCalledTimes(1));
    expect(vi.mocked(apiClient.search).mock.calls[0]?.[3]).toMatchObject({ sort: "followedCount" });
  });
});
