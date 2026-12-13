import React from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLibraryCatalog } from "../use-library-catalog";
import { apiClient } from "@/shared/api-client";
import { useLibraryFilterStore } from "@/shared/store/library-filter-store";
import type { SourceMetadata } from "@/shared/sources/source-types";
import { DEFAULT_CAPABILITIES } from "@/shared/sources/source-capabilities";
import type { FilterList } from "@/shared/sources/source-types";

const navigation = vi.hoisted(() => ({
  params: "source=source-a",
  currentParams: null as URLSearchParams | null,
  router: { push: vi.fn(), replace: vi.fn() },
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => {
    if (!navigation.currentParams || navigation.currentParams.toString() !== navigation.params) {
      navigation.currentParams = new URLSearchParams(navigation.params);
    }
    return navigation.currentParams;
  },
  usePathname: () => "/library",
  useRouter: () => navigation.router,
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

describe("useLibraryCatalog source filter contract", () => {
  beforeEach(() => {
    navigation.params = "source=source-a";
    navigation.currentParams = null;
    navigation.router.push.mockClear();
    navigation.router.replace.mockClear();
    vi.clearAllMocks();
    useLibraryFilterStore.setState({
      selectedGenres: ["action"],
      excludedGenres: ["romance"],
      selectedFormats: ["manhwa"],
      selectedStatuses: ["ongoing"],
      selectedCollections: [],
      selectedReadingStatuses: [],
      sort: "popular",
      query: "title query",
      viewMode: "grid",
    });
    vi.mocked(apiClient.getSources).mockResolvedValue([source]);
    vi.mocked(apiClient.getFilters).mockResolvedValue({
      genres: [{ id: "action", name: "Action" }, { id: "romance", name: "Romance" }],
      formats: [{ id: "Manhwa", name: "Manhwa" }],
      statuses: [{ id: "1", name: "Ongoing" }],
      sorts: [{ id: "popularity", name: "Popular" }],
    });
    vi.mocked(apiClient.search).mockResolvedValue({
      sourceId: source.id,
      query: "title query",
      page: 1,
      results: [],
      hasNextPage: false,
    });
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  });

  afterEach(() => queryClient.clear());

  it("keeps a removed genre chip removed until the deep-link genre changes", async () => {
    navigation.params = "source=source-a&genre=action";
    const { result, rerender } = mountCatalog();
    await waitFor(() => expect(apiClient.search).toHaveBeenCalled());

    const chip = result.current.appliedFilters.find(({ key }) => key === "genre:action");
    expect(chip).toBeDefined();
    act(() => chip?.remove());
    expect(useLibraryFilterStore.getState().selectedGenres).toEqual([]);
    await waitFor(() => expect(result.current.appliedFilters.map(({ key }) => key)).not.toContain("genre:action"));

    act(() => useLibraryFilterStore.getState().setFilters({ excludedGenres: ["action"] }));
    await waitFor(() => expect(result.current.appliedFilters.map(({ key }) => key)).toContain("exclude:action"));

    navigation.params = "source=source-a&genre=action&page=3";
    rerender();
    await waitFor(() => expect(result.current.page).toBe(3));
    expect(result.current.appliedFilters.map(({ key }) => key)).not.toContain("genre:action");

    navigation.params = "source=source-a&genre=romance";
    rerender();
    await waitFor(() => expect(result.current.appliedFilters.map(({ key }) => key)).toContain("genre:romance"));
    expect(result.current.appliedFilters.map(({ key }) => key)).not.toContain("exclude:action");
  });

  const allSources = ["source-a", "source-b", "source-c"].map((id) => ({
    ...source,
    id,
    name: id,
  }));

  function sourceFilters(sourceId: string): FilterList {
    if (sourceId === "source-a") {
      return {
        genres: [{ id: "aksi", name: "Action" }, { id: "romansa", name: "Romance" }],
        formats: [{ id: "Manhwa", name: "Manhwa" }],
        statuses: [{ id: "1", name: "Ongoing" }],
        sorts: [],
      };
    }
    if (sourceId === "source-b") {
      return {
        genres: [{ id: "action", name: "Action" }],
        formats: [{ id: "manhwa", name: "Manhwa" }],
        statuses: [{ id: "ongoing", name: "Ongoing" }],
        sorts: [],
      };
    }
    return {
      genres: [{ id: "romance", name: "Romance" }, { id: "action", name: "Action" }],
      formats: [{ id: "manhwa", name: "Manhwa" }],
      statuses: [],
      sorts: [],
    };
  }

  it.each([
    { format: "manhwa", status: "ongoing" },
    { format: "Manhwa", status: "1" },
  ])("maps catalog selections to provider values for $format and $status", async ({ format, status }) => {
    useLibraryFilterStore.setState({ selectedFormats: [format, "unsupported"], selectedStatuses: [status] });
    mountCatalog();
    await waitFor(() => expect(apiClient.search).toHaveBeenCalled());
    await waitFor(() => expect(apiClient.search).toHaveBeenLastCalledWith(
      "source-a",
      "title query",
      1,
      {
        "genre[]": ["action", "-romance"],
        "format[]": ["Manhwa"],
        status: "1",
        sort: "popularity",
      },
      true,
      { signal: expect.any(AbortSignal) },
    ));
  });

  it("requires every selected genre, format, and status and normalizes persisted provider IDs", async () => {
    navigation.params = "source=all";
    useLibraryFilterStore.setState({
      selectedGenres: ["aksi", "romansa"],
      excludedGenres: [],
      selectedFormats: ["Manhwa"],
      selectedStatuses: ["1"],
    });
    vi.mocked(apiClient.getSources).mockResolvedValue(allSources);
    vi.mocked(apiClient.getFilters).mockImplementation(async (sourceId) => sourceFilters(sourceId));
    vi.mocked(apiClient.searchGlobal).mockResolvedValue({
      resultsBySource: {},
      results: [],
      hasNextPage: false,
    } as never);

    const { result } = mountCatalog();
    await waitFor(() => expect(apiClient.searchGlobal).toHaveBeenCalled());
    expect(result.current.appliedFilters.map(item => item.label)).toEqual(["Action", "Romance", "Manhwa", "Ongoing"]);
    const [, sourceIds, , , , options] = vi.mocked(apiClient.searchGlobal).mock.calls.at(-1)!;
    expect(sourceIds).toEqual(["source-a"]);
    expect(options).toMatchObject({
      filtersBySource: {
        "source-a": {
          "genre[]": ["aksi", "romansa"],
          "format[]": ["Manhwa"],
          status: "1",
        },
      },
    });
  });

  it("preserves a selected genre for a source without filter capability", async () => {
    vi.mocked(apiClient.getSources).mockResolvedValue([{ ...source, capabilities: { ...source.capabilities, filters: false } }]);
    useLibraryFilterStore.setState({ selectedGenres: ["action"], excludedGenres: [], selectedFormats: [], selectedStatuses: [], query: "" });
    const { result } = mountCatalog();
    await waitFor(() => expect(result.current.data?.partial).toBe(true));
    expect(useLibraryFilterStore.getState().selectedGenres).toEqual(["action"]);
    expect(apiClient.search).not.toHaveBeenCalled();
    expect(apiClient.getPopular).not.toHaveBeenCalled();
  });

  it("does not silently drop an entire selected facet on a single source", async () => {
    useLibraryFilterStore.setState({ selectedFormats: ["unsupported"], selectedStatuses: [] });
    const { result } = mountCatalog();
    await waitFor(() => expect(result.current.data?.partial).toBe(true));
    expect(apiClient.search).not.toHaveBeenCalled();
  });

  it("allows alternative formats and statuses while reporting incomplete coverage", async () => {
    navigation.params = "source=all";
    useLibraryFilterStore.setState({ selectedGenres: [], excludedGenres: [], selectedFormats: ["manhwa", "manga"], selectedStatuses: ["ongoing", "completed"] });
    vi.mocked(apiClient.getSources).mockResolvedValue(allSources);
    vi.mocked(apiClient.getFilters).mockImplementation(async (sourceId) => sourceFilters(sourceId));
    vi.mocked(apiClient.searchGlobal).mockResolvedValue({ resultsBySource: {}, results: [], hasNextPage: false } as never);
    const { result } = mountCatalog();
    await waitFor(() => expect(result.current.data?.partial).toBe(true));
    expect(vi.mocked(apiClient.searchGlobal).mock.calls.at(-1)?.[1]).toEqual(["source-a", "source-b"]);
  });

  it("keeps the same filter across a sparse page and a later matching page", async () => {
    navigation.params = "source=all";
    useLibraryFilterStore.setState({
      selectedGenres: ["action"], excludedGenres: [], selectedFormats: [], selectedStatuses: [], query: "",
    });
    vi.mocked(apiClient.getSources).mockResolvedValue([allSources[0]]);
    vi.mocked(apiClient.getFilters).mockResolvedValue(sourceFilters("source-a"));
    vi.mocked(apiClient.searchGlobal).mockImplementation(async (_query, _ids, page = 1) => ({
      resultsBySource: {
        "source-a": {
          results: page === 2 ? [] : [{ id: `work-${page}`, title: `Work ${page}`, coverUrl: "", isNsfw: false }],
          hasNextPage: page < 3,
        },
      },
    }));
    const { result, rerender } = mountCatalog();
    await waitFor(() => expect(result.current.data?.mangas.map(item => item.id)).toEqual(["work-1"]));
    navigation.params = "source=all&page=2";
    rerender();
    await waitFor(() => expect(result.current.page).toBe(2));
    await waitFor(() => expect(result.current.data?.mangas).toEqual([]));
    expect(result.current.data?.hasNextPage).toBe(true);
    navigation.params = "source=all&page=3";
    rerender();
    await waitFor(() => expect(result.current.data?.mangas.map(item => item.id)).toEqual(["work-3"]));
    expect(result.current.page).toBe(3);
    expect(result.current.data?.hasNextPage).toBe(false);
    expect(result.current.appliedFilters.map(item => item.label)).toContain("Action");
    expect(vi.mocked(apiClient.searchGlobal).mock.calls.map(call => call[2])).toEqual([1, 2, 3]);
    expect(vi.mocked(apiClient.searchGlobal).mock.calls.every(call =>
      call[5]?.filtersBySource?.["source-a"]?.["genre[]"]?.[0] === "aksi"
    )).toBe(true);
  });

  it("retains partial coverage when a requested provider has no response row", async () => {
    navigation.params = "source=all";
    useLibraryFilterStore.setState({ selectedGenres: ["action"], excludedGenres: [], selectedFormats: [], selectedStatuses: [] });
    vi.mocked(apiClient.getSources).mockResolvedValue([allSources[0]]);
    vi.mocked(apiClient.getFilters).mockResolvedValue(sourceFilters("source-a"));
    vi.mocked(apiClient.searchGlobal).mockResolvedValue({ resultsBySource: {} });
    const { result } = mountCatalog();
    await waitFor(() => expect(result.current.data?.partial).toBe(true));
  });

  it("passes the active query AbortSignal to global search requests", async () => {
    navigation.params = "source=all";
    useLibraryFilterStore.setState({
      selectedGenres: [],
      excludedGenres: [],
      selectedFormats: [],
      selectedStatuses: [],
      query: "title query",
    });
    vi.mocked(apiClient.getSources).mockResolvedValue(allSources);
    vi.mocked(apiClient.searchGlobal).mockResolvedValue({
      resultsBySource: {},
      results: [],
      hasNextPage: false,
    } as never);

    mountCatalog();
    await waitFor(() => expect(apiClient.searchGlobal).toHaveBeenCalled());

    const options = vi.mocked(apiClient.searchGlobal).mock.calls.at(-1)?.[5];
    expect(options?.signal).toBeInstanceOf(AbortSignal);
  });

  it("changes catalog query identity when failed filter metadata recovers", async () => {
    navigation.params = "source=all";
    useLibraryFilterStore.setState({
      selectedGenres: ["action"],
      excludedGenres: [],
      selectedFormats: [],
      selectedStatuses: [],
    });
    vi.mocked(apiClient.getSources).mockResolvedValue([allSources[0]]);
    vi.mocked(apiClient.getFilters).mockRejectedValue(new Error("provider unavailable"));
    vi.mocked(apiClient.searchGlobal).mockResolvedValue({
      resultsBySource: {},
      results: [],
      hasNextPage: false,
    } as never);

    const { result } = mountCatalog();
    await waitFor(() => expect(result.current.isError).toBe(true), { timeout: 5000 });
    expect(apiClient.searchGlobal).not.toHaveBeenCalled();

    queryClient.setQueryData(["sourceFilters", "source-a", true], sourceFilters("source-a"));
    await waitFor(() => expect(apiClient.searchGlobal).toHaveBeenCalled());
  });

  it("rejects stale cached metadata when its refresh fails", async () => {
    navigation.params = "source=all";
    useLibraryFilterStore.setState({
      selectedGenres: ["action"],
      excludedGenres: [],
      selectedFormats: [],
      selectedStatuses: [],
    });
    vi.mocked(apiClient.getSources).mockResolvedValue([allSources[0]]);
    vi.mocked(apiClient.getFilters).mockRejectedValue(new Error("provider refresh failed"));
    vi.mocked(apiClient.searchGlobal).mockResolvedValue({
      resultsBySource: {},
      results: [],
      hasNextPage: false,
    } as never);
    queryClient.setQueryData(
      ["sourceFilters", "source-a", true],
      sourceFilters("source-a"),
      { updatedAt: Date.now() - 16 * 60 * 1000 },
    );

    const { result } = mountCatalog();
    await waitFor(() => expect(result.current.isError).toBe(true), { timeout: 5000 });
    expect(apiClient.getFilters).toHaveBeenCalledWith("source-a");
    expect(apiClient.searchGlobal).not.toHaveBeenCalled();
  });

  it("surfaces single-source filter errors with facets instead of returning silent empty results and recovers via metadata version key", async () => {
    navigation.params = "source=source-a";
    useLibraryFilterStore.setState({
      selectedGenres: ["action"],
      excludedGenres: [],
      selectedFormats: [],
      selectedStatuses: [],
      query: "",
    });
    vi.mocked(apiClient.getFilters).mockRejectedValue(new Error("filter endpoint down"));

    const { result } = mountCatalog();
    await waitFor(() => expect(result.current.isFiltersError).toBe(true), { timeout: 5000 });
    await waitFor(() => expect(result.current.isError).toBe(true), { timeout: 5000 });
    expect(result.current.catalogState).toBe("error");
    expect(apiClient.search).not.toHaveBeenCalled();

    queryClient.setQueryData(["sourceFilters", "source-a", true], sourceFilters("source-a"));
    await waitFor(() => expect(apiClient.search).toHaveBeenCalled());
    await waitFor(() => expect(result.current.catalogState).toBe("ready"));
  });

  it("reports partial state on single-source browse when filter metadata fails without active facets", async () => {
    navigation.params = "source=source-a";
    useLibraryFilterStore.setState({
      selectedGenres: [],
      excludedGenres: [],
      selectedFormats: [],
      selectedStatuses: [],
      query: "",
      sort: "popular",
    });
    vi.mocked(apiClient.getFilters).mockRejectedValue(new Error("filter endpoint down"));
    vi.mocked(apiClient.getPopular).mockResolvedValue({
      mangas: [{ id: "m1", title: "Browse Item", coverUrl: "/c.jpg" }],
      hasNextPage: false,
    });

    const { result } = mountCatalog();
    await waitFor(() => expect(result.current.mangas).toHaveLength(1), { timeout: 5000 });
    expect(result.current.isFiltersError).toBe(true);
    expect(result.current.degradedFilterSources).toEqual(["source-a"]);
    expect(result.current.catalogState).toBe("partial");
  });

  it("isolates per-source filter failures in all-sources mode without throwing globally", async () => {
    navigation.params = "source=all";
    useLibraryFilterStore.setState({
      selectedGenres: ["action"],
      excludedGenres: [],
      selectedFormats: [],
      selectedStatuses: [],
      query: "",
    });
    vi.mocked(apiClient.getSources).mockResolvedValue([allSources[0], allSources[1]]);
    vi.mocked(apiClient.getFilters).mockImplementation(async (sourceId) => {
      if (sourceId === "source-b") throw new Error("source-b filter failure");
      return sourceFilters(sourceId);
    });
    vi.mocked(apiClient.searchGlobal).mockResolvedValue({
      resultsBySource: {
        "source-a": {
          results: [{ id: "m1", title: "Healthy Result", coverUrl: "/c.jpg" }],
          hasNextPage: false,
        },
      },
      results: [],
      hasNextPage: false,
    } as never);

    const { result } = mountCatalog();
    await waitFor(() => expect(apiClient.searchGlobal).toHaveBeenCalled(), { timeout: 5000 });
    const [, targetSourceIds] = vi.mocked(apiClient.searchGlobal).mock.calls.at(-1)!;
    expect(targetSourceIds).toEqual(["source-a"]);
    await waitFor(() => expect(result.current.mangas).toHaveLength(1));
    expect(result.current.isError).toBe(false);
    expect(result.current.degradedFilterSources).toEqual(["source-b"]);
    expect(result.current.catalogState).toBe("partial");
  });
});
