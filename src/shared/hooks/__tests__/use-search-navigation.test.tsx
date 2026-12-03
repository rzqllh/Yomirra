import React from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider, focusManager } from "@tanstack/react-query";
import { useSearchCatalog } from "../use-search-catalog";
import { apiClient } from "@/shared/api-client";
import { useSearchFilterStore } from "@/shared/store/search-filter-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { renderToString } from "react-dom/server";
import { hydrateRoot } from "react-dom/client";
import type { SourceMetadata } from "@/shared/sources/source-types";

const navigation = vi.hoisted(() => ({
  params: "q=solo+leveling&keep=1",
  router: { push: vi.fn(), replace: vi.fn() },
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(navigation.params),
  usePathname: () => "/search",
  useRouter: () => navigation.router,
}));
vi.mock("@/shared/api-client", () => ({
  apiClient: {
    getSources: vi.fn(async () => []),
    getFilters: vi.fn(async () => ({ genres: [], formats: [], statuses: [], sorts: [] })),
    getPopular: vi.fn(async () => ({ mangas: [], hasNextPage: false })),
    getLatest: vi.fn(async () => ({ mangas: [], hasNextPage: false })),
    search: vi.fn(async () => ({ results: [], hasNextPage: false })),
    rankSearchIntelligence: vi.fn(async () => ({ scores: {}, catalogMatches: [] })),
  },
}));
vi.mock("@/shared/sources/dynamic-source-registry", () => ({
  dynamicSourceRegistry: { getAll: () => [] },
}));

let client: QueryClient;
function mountSearch() {
  return renderHook(() => useSearchCatalog(), {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

describe("search URL navigation", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.clearAllMocks();
    navigation.params = "q=solo+leveling&keep=1";
    useSearchFilterStore.setState({ genres: [], formats: [], status: "", sort: "popular", selectedSources: null, hasCustomizedSources: false });
    client = new QueryClient({
      defaultOptions: { queries: {
        retry: false, staleTime: 900_000,
        refetchOnMount: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
      } },
    });
    vi.mocked(apiClient.getSources).mockResolvedValue([]);
  });
  afterEach(() => {
    client.clear();
    focusManager.setFocused(undefined);
    vi.useRealTimers();
  });

  it("keeps an immediate submit instead of restoring the old debounced query", async () => {
    const { result, rerender } = mountSearch();
    act(() => result.current.setLocalQuery("naruto"));
    act(() => result.current.handleSearchSubmit({ preventDefault: vi.fn() } as unknown as React.FormEvent));
    expect(navigation.router.push).toHaveBeenCalledWith("/search?q=naruto&keep=1");
    navigation.params = "q=naruto&keep=1";
    rerender();
    act(() => { vi.advanceTimersByTime(1600); });
    expect(navigation.router.push).toHaveBeenCalledTimes(1);
    expect(result.current.localQuery).toBe("naruto");
  });

  it("uses Back/Forward URL values and cancels an unfinished edit", async () => {
    const { result, rerender } = mountSearch();
    act(() => result.current.setLocalQuery("unfinished"));
    navigation.params = "q=bleach&keep=1";
    rerender();
    act(() => { vi.advanceTimersByTime(1600); });
    expect(result.current.localQuery).toBe("bleach");
    expect(navigation.router.push).not.toHaveBeenCalled();
  });

  it("debounces the latest edit once and preserves other parameters", async () => {
    const { result, rerender } = mountSearch();
    act(() => result.current.setLocalQuery("naru"));
    act(() => { vi.advanceTimersByTime(400); });
    act(() => result.current.setLocalQuery("naruto  "));
    act(() => { vi.advanceTimersByTime(799); });
    expect(navigation.router.push).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1); });
    expect(navigation.router.push).toHaveBeenCalledExactlyOnceWith("/search?q=naruto&keep=1");
    navigation.params = "q=naruto&keep=1";
    rerender();
    act(() => { vi.advanceTimersByTime(1600); });
    expect(navigation.router.push).toHaveBeenCalledTimes(1);
  });

  it("clears the query without restoring the previous search", async () => {
    const { result, rerender } = mountSearch();
    act(() => result.current.setLocalQuery(""));
    act(() => { vi.advanceTimersByTime(800); });
    expect(navigation.router.push).toHaveBeenCalledExactlyOnceWith("/search?keep=1");
    navigation.params = "keep=1";
    rerender();
    act(() => { vi.advanceTimersByTime(1600); });
    expect(result.current.localQuery).toBe("");
    expect(navigation.router.push).toHaveBeenCalledTimes(1);
  });

  it("cancels delayed navigation on unmount", async () => {
    const { result, unmount } = mountSearch();
    act(() => result.current.setLocalQuery("naruto"));
    unmount();
    act(() => { vi.advanceTimersByTime(800); });
    expect(navigation.router.push).not.toHaveBeenCalled();
  });

  it("refreshes cached source metadata on mount and when the PWA returns to focus", async () => {
    client.setQueryData(["sources"], []);
    mountSearch();
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(apiClient.getSources).toHaveBeenCalledTimes(1);
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    await act(async () => { vi.runOnlyPendingTimers(); });
    expect(apiClient.getSources).toHaveBeenCalledTimes(2);
  });

  it("hydrates the search registry after the shell has warmed the client cache", async () => {
    vi.useRealTimers();
    navigation.params = "";
    const sources: SourceMetadata[] = [{ id: "source-a", name: "Source A", isEnabled: true, isInstalled: true, isNsfw: false,
      isDynamic: false, status: "online", capabilities: { search: true, popular: true, latest: true, detail: true, chapters: true, pages: true } }];
    vi.mocked(apiClient.getSources).mockResolvedValue(sources);
    function SourceProbe() {
      const search = useSearchCatalog();
      return <div>{search.searchableSources.map(source => <span key={source.id}>{source.name}</span>)}</div>;
    }
    const serverClient = new QueryClient();
    const container = document.createElement("div");
    container.innerHTML = renderToString(<QueryClientProvider client={serverClient}><SourceProbe /></QueryClientProvider>);
    document.body.appendChild(container);
    client.setQueryData(["sources"], sources);
    const recoverableError = vi.fn();
    let root: ReturnType<typeof hydrateRoot> | undefined;
    try {
      await act(async () => {
        root = hydrateRoot(container, <QueryClientProvider client={client}><SourceProbe /></QueryClientProvider>, { onRecoverableError: recoverableError });
      });
      await waitFor(() => expect(container.textContent).toBe("Source A"));
      expect(recoverableError).not.toHaveBeenCalled();
    } finally {
      act(() => root?.unmount());
      container.remove();
      serverClient.clear();
    }
  });

  it("keeps selected facets when the provider cannot establish them", async () => {
    vi.useRealTimers();
    navigation.params = "";
    useSearchFilterStore.setState({ genres: ["action"], formats: [], status: "", sort: "popular" });
    vi.mocked(apiClient.getSources).mockResolvedValue([{
      id: "source-a", name: "Source A", isEnabled: true, isInstalled: true,
      isNsfw: false, isDynamic: false, status: "online",
      capabilities: { search: true, popular: true, latest: true, detail: true, chapters: true, pages: true, filters: true },
    }]);
    vi.mocked(apiClient.getFilters).mockResolvedValue({ genres: [], formats: [], statuses: [], sorts: [] });
    const { result } = mountSearch();
    await waitFor(() => expect(result.current.activeSelectedSources).toEqual(["source-a"]));
    await waitFor(() => expect(result.current.isInitialLoading).toBe(false));
    expect(useSearchFilterStore.getState().genres).toEqual(["action"]);
    expect(result.current.filterPartial).toBe(true);
    expect(apiClient.search).not.toHaveBeenCalled();
    expect(apiClient.getPopular).not.toHaveBeenCalled();
  });

  it("loads the default popular catalog when the query is empty", async () => {
    vi.useRealTimers();
    navigation.params = "";
    vi.mocked(apiClient.getSources).mockResolvedValue([
      {
        id: "source-a",
        name: "Source A",
        isEnabled: true,
        isInstalled: true,
        isNsfw: false,
        status: "online",
        capabilities: { search: true, popular: true, latest: true, filters: true },
      } as any,
    ]);
    vi.mocked(apiClient.getPopular).mockResolvedValue({
      mangas: [{ id: "m1", title: "Popular One", coverUrl: "/popular.jpg" }],
      hasNextPage: false,
    });

    const { result } = mountSearch();
    await waitFor(() => {
      expect(apiClient.getPopular).toHaveBeenCalledWith("source-a", 1);
    });

    expect(apiClient.search).not.toHaveBeenCalled();
    expect(result.current.hasSearchIntent).toBe(true);
    await waitFor(() => {
      expect(result.current.searchMangas.map((item) => item.manga.title)).toEqual([
        "Popular One",
      ]);
    });
  });

  it("uses the latest feed for an empty-query latest sort", async () => {
    vi.useRealTimers();
    navigation.params = "";
    useSearchFilterStore.setState({
      genres: [],
      formats: [],
      status: "",
      sort: "latest",
      selectedSources: null,
      hasCustomizedSources: false,
    });
    vi.mocked(apiClient.getSources).mockResolvedValue([
      {
        id: "source-a",
        name: "Source A",
        isEnabled: true,
        isInstalled: true,
        isNsfw: false,
        status: "online",
        capabilities: { search: true, popular: true, latest: true, filters: true },
      } as any,
    ]);
    vi.mocked(apiClient.getFilters).mockResolvedValue({
      genres: [],
      formats: [],
      statuses: [],
      sorts: [
        { id: "popular", name: "Populer" },
        { id: "latest", name: "Terbaru" },
      ],
    });
    vi.mocked(apiClient.getLatest).mockResolvedValue({
      mangas: [{ id: "m2", title: "Latest One", coverUrl: "/latest.jpg" }],
      hasNextPage: false,
    });

    const { result } = mountSearch();
    await waitFor(() => {
      expect(apiClient.getLatest).toHaveBeenCalledWith("source-a", 1);
    });

    expect(apiClient.search).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(result.current.searchMangas.map((item) => item.manga.title)).toEqual([
        "Latest One",
      ]);
    });
  });

  it("excludes disabledSources by default but preserves explicit manual selection", async () => {
    useSourcePreferencesStore.setState({ disabledSources: ["source-b"] });
    vi.mocked(apiClient.getSources).mockResolvedValue([
      {
        id: "source-a",
        name: "Source A",
        isEnabled: true,
        isInstalled: true,
        isNsfw: false,
        status: "online",
        capabilities: { search: true, popular: true, latest: true, filters: true },
      } as any,
      {
        id: "source-b",
        name: "Source B",
        isEnabled: true,
        isInstalled: true,
        isNsfw: false,
        status: "online",
        capabilities: { search: true, popular: true, latest: true, filters: true },
      } as any,
    ]);

    const { result } = mountSearch();
    await waitFor(() => {
      expect(result.current.activeSelectedSources).toEqual(["source-a"]);
    });

    act(() => {
      result.current.toggleSource("source-b");
    });

    await waitFor(() => {
      expect(useSearchFilterStore.getState().hasCustomizedSources).toBe(true);
      expect(result.current.activeSelectedSources).toEqual(["source-a", "source-b"]);
    });
  });

  it("supports #-tag exclusions, multi-status tags, and operator-aware intelligence signatures", async () => {
    vi.useRealTimers();
    navigation.params = "q=solo+-%23horror+%23ongoing+%23completed";
    vi.mocked(apiClient.getSources).mockResolvedValue([
      {
        id: "source-a",
        name: "Source A",
        isEnabled: true,
        isInstalled: true,
        isNsfw: false,
        status: "online",
        capabilities: { search: true, popular: true, latest: true, filters: true },
      } as any,
    ]);
    vi.mocked(apiClient.getFilters).mockResolvedValue({
      genres: [{ id: "horror", name: "Horror" }],
      formats: [],
      statuses: [
        { id: "ongoing", name: "Ongoing" },
        { id: "completed", name: "Completed" },
      ],
      sorts: [],
    });
    vi.mocked(apiClient.search).mockResolvedValue({
      sourceId: "source-a",
      query: "solo",
      page: 1,
      results: [{ id: "m1", title: "Solo", coverUrl: "/c.jpg", genres: ["Action"] }],
      hasNextPage: false,
    });

    const { result, rerender } = mountSearch();
    await waitFor(() => {
      expect(apiClient.search).toHaveBeenCalledWith(
        "source-a",
        "solo",
        1,
        { "genre[]": ["-horror"], status: ["ongoing", "completed"] },
        true,
        { signal: expect.any(AbortSignal) },
      );
    });
    expect(result.current.excludedGenres).toEqual(["horror"]);
    expect(result.current.statuses).toEqual(["ongoing", "completed"]);
    expect(result.current.catalogState).toBe("ready");

    expect(apiClient.rankSearchIntelligence).not.toHaveBeenCalled();
    navigation.params = "q=solo+%23horror+%23ongoing+%23completed";
    rerender();
    await waitFor(() => {
      expect(apiClient.search).toHaveBeenCalledWith(
        "source-a", "solo", 1,
        expect.objectContaining({ "genre[]": ["horror"] }),
        true, { signal: expect.any(AbortSignal) },
      );
    });
    expect(apiClient.rankSearchIntelligence).not.toHaveBeenCalled();

  });

  it("does not let invalidated or exhausted page-1 queries poison page-2 retries or tag changes", async () => {
    vi.useRealTimers();
    navigation.params = "q=solo&page=2";
    vi.mocked(apiClient.getSources).mockResolvedValue([
      {
        id: "source-a",
        name: "Source A",
        isEnabled: true,
        isInstalled: true,
        isNsfw: false,
        status: "online",
        capabilities: { search: true, popular: true, latest: true, filters: true },
      } as any,
    ]);
    vi.mocked(apiClient.getFilters).mockResolvedValue({
      genres: [{ id: "horror", name: "Horror" }],
      formats: [],
      statuses: [],
      sorts: [],
    });
    client.setQueryData(
      [
        "searchSource",
        "source-a",
        "search",
        "solo",
        true,
        {},
        1,
        ["id", "en"],
        false,
      ],
      { sourceId: "source-a", query: "solo", page: 1, results: [], hasNextPage: false },
    );

    const { result, rerender } = mountSearch();
    await waitFor(() => {
      expect(result.current.activeSelectedSources).toEqual(["source-a"]);
    });
    await waitFor(() => expect(result.current.isInitialLoading).toBe(false));
    expect(apiClient.search).not.toHaveBeenCalled();

    // Invalidating the searchSource cache (retry) clears isExhausted
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["searchSource", "source-a"] });
    });
    await waitFor(() => {
      expect(apiClient.search).toHaveBeenCalledWith(
        "source-a",
        "solo",
        2,
        {},
        true,
        { signal: expect.any(AbortSignal) },
      );
    });

    // Adding -#horror changes payload and runs without being blocked by page-1 {} exhaustion
    vi.mocked(apiClient.search).mockClear();
    await act(async () => {
      navigation.params = "q=solo+-%23horror&page=1";
      rerender();
    });
    await waitFor(() => {
      expect(apiClient.search).toHaveBeenCalledWith(
        "source-a",
        "solo",
        1,
        { "genre[]": ["-horror"] },
        true,
        { signal: expect.any(AbortSignal) },
      );
    });
  });
});
