import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { LibraryStatusRail } from "@/components/library/library-status-rail";
import { UnifiedFilterDrawer, isNsfwGenre } from "../unified-filter-drawer";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSearchFilterStore } from "@/shared/store/search-filter-store";
import { useLibraryFilterStore } from "@/shared/store/library-filter-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { SourceMetadata } from "@/shared/sources/source-types";
import React from "react";

// Mock ResizeObserver
global.ResizeObserver = class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
};

// Mock matchMedia
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: vi.fn().mockImplementation((query) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

vi.mock("@/shared/api-client", () => ({
  apiClient: {
    getSources: vi.fn().mockResolvedValue([
      {
        id: "shinigami",
        name: "Shinigami",
        isInstalled: true,
        capabilities: { search: true, filters: true },
        isNsfw: false,
      },
    ]),
    getFilters: vi.fn().mockResolvedValue({
      genres: [
        { id: "action", name: "Action" },
        { id: "comedy", name: "Comedy" },
        { id: "adult", name: "Adult" },
        { id: "ecchi", name: "Ecchi" },
        { id: "mature", name: "Mature" },
      ],
      statuses: [
        { id: "ongoing", name: "Ongoing" },
        { id: "completed", name: "Completed" },
      ],
      sorts: [
        { id: "popular", name: "Populer" },
        { id: "latest", name: "Terbaru" },
      ],
      formats: [
        { id: "manhwa", name: "Manhwa" },
        { id: "manga", name: "Manga" },
      ],
    }),
  },
}));

describe("UnifiedFilterDrawer — Section Consistency & NSFW Gating", () => {
  const queryClient = new QueryClient();
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );

  beforeEach(() => {
    queryClient.clear();
    vi.clearAllMocks();
    useSettingsStore.setState({ hideNsfw: true });
    useSourcePreferencesStore.setState({ disabledSources: [] });
    useSearchFilterStore.setState({
      hasCustomizedSources: false,
      selectedSources: null,
      genres: [],
      genreIncludeMode: "AND",
      genreExcludeMode: "OR",
      formats: [],
      status: "",
      sort: "popular",
    });
    useLibraryFilterStore.getState().resetFilters();
  });

  it("identifies NSFW genres correctly", () => {
    expect(isNsfwGenre({ id: "adult", label: "Adult" })).toBe(true);
    expect(isNsfwGenre({ id: "ecchi", label: "Ecchi" })).toBe(true);
    expect(isNsfwGenre({ id: "mature", label: "Mature" })).toBe(true);
    expect(isNsfwGenre({ id: "smut", label: "Smut" })).toBe(true);
    expect(isNsfwGenre({ id: "yaoi", label: "Yaoi" })).toBe(true);
    expect(isNsfwGenre({ id: "yuri", label: "Yuri" })).toBe(true);
    expect(isNsfwGenre({ id: "action", label: "Action" })).toBe(false);
    expect(isNsfwGenre({ id: "comedy", label: "Comedy" })).toBe(false);
  });

  it("cycles Cari genres, reveals mode toggles only at >=2 selections, and persists independent operator choices on Apply", async () => {
    render(<UnifiedFilterDrawer context="search" />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: /Saring Bacaan/i }));
    const actionBtn = await screen.findByRole("button", { name: "Action" });
    // Hidden with 0 genres selected
    expect(screen.queryByRole("group", { name: "Cocokkan genre yang dipilih" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Kecualikan genre yang dipilih" })).toBeNull();

    // 1 included genre: still hidden
    fireEvent.click(actionBtn);
    expect(screen.queryByRole("group", { name: "Cocokkan genre yang dipilih" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Kecualikan genre yang dipilih" })).toBeNull();

    // 2 included genres: Cocokkan genre appears, Kecualikan stays hidden
    fireEvent.click(screen.getByRole("button", { name: "Comedy" }));
    const includeGroup = screen.getByRole("group", { name: "Cocokkan genre yang dipilih" });
    expect(screen.queryByRole("group", { name: "Kecualikan genre yang dipilih" })).toBeNull();
    fireEvent.click(within(includeGroup).getByRole("button", { name: "Salah satunya" }));

    // Cycle both to excluded: 1 excluded hides both; 2 excluded reveals Kecualikan genre
    fireEvent.click(screen.getByRole("button", { name: "Action, disertakan" }));
    expect(screen.queryByRole("group", { name: "Cocokkan genre yang dipilih" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Kecualikan genre yang dipilih" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Comedy, disertakan" }));
    const excludeGroup = screen.getByRole("group", { name: "Kecualikan genre yang dipilih" });
    fireEvent.click(within(excludeGroup).getByRole("button", { name: "Harus semua" }));

    // Clicking excluded cycles back to unselected
    fireEvent.click(screen.getByRole("button", { name: "Comedy, dikecualikan" }));
    expect(screen.getByRole("button", { name: "Comedy" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByRole("group", { name: "Kecualikan genre yang dipilih" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Tampilkan Komik" }));
    expect(useSearchFilterStore.getState()).toMatchObject({ excludedGenres: ["action"], genreIncludeMode: "OR", genreExcludeMode: "AND" });
  });

  it("reflects positive URL tag intent without persisting it to the search store", async () => {
    render(<UnifiedFilterDrawer context="search" searchQuery="#action" />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: /Saring Bacaan/i }));

    const actionChip = await screen.findByRole("button", {
      name: "Action, disertakan",
    });
    expect(actionChip.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Tampilkan Komik" }));

    expect(useSearchFilterStore.getState().genres).toEqual([]);
  });

  it("reflects excluded URL tag intent as route-owned disabled state", async () => {
    render(<UnifiedFilterDrawer context="search" searchQuery="-#action" />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: /Saring bacaan \(1 aktif\)/i }));

    const actionChip = await screen.findByRole("button", {
      name: "Action, dikecualikan",
    });
    expect(actionChip.getAttribute("aria-pressed")).toBe("true");
    expect(actionChip.hasAttribute("disabled")).toBe(true);
    expect(actionChip.getAttribute("title")).toBe("Dari tag pencarian");

    fireEvent.click(screen.getByRole("button", { name: "Tampilkan Komik" }));
    expect(useSearchFilterStore.getState().genres).toEqual([]);
  });

  it("reset clears filter store and invokes route-intent cleanup", async () => {
    const onResetRouteIntent = vi.fn();
    useSearchFilterStore.setState({
      genres: ["action"],
      formats: ["manga"],
      status: "ongoing",
      sort: "latest",
    });

    render(
      <UnifiedFilterDrawer
        context="search"
        onResetRouteIntent={onResetRouteIntent}
      />,
      { wrapper }
    );
    fireEvent.click(screen.getByRole("button", { name: /Saring bacaan/i }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Reset filter" })).toBeDefined();
    });
    fireEvent.click(screen.getByRole("button", { name: "Reset filter" }));

    const state = useSearchFilterStore.getState();
    expect(state.genres).toEqual([]);
    expect(state.formats).toEqual([]);
    expect(state.status).toBe("");
    expect(state.sort).toBe("popular");
    expect(onResetRouteIntent).toHaveBeenCalledTimes(1);
  });

  it("filters out mature genres when hideNsfw is true in Search context", async () => {
    useSettingsStore.setState({ hideNsfw: true });

    render(<UnifiedFilterDrawer context="search" />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: /Saring bacaan/i }));

    await waitFor(() => {
      expect(screen.getByText("Action")).toBeDefined();
    });

    expect(screen.getByText("Comedy")).toBeDefined();
    expect(screen.queryByText("Adult")).toBeNull();
    expect(screen.queryByText("Ecchi")).toBeNull();
    expect(screen.queryByText("Mature")).toBeNull();

    // Check unified section label "Status Rilis"
    expect(screen.getByText("Status Rilis")).toBeDefined();
  });

  it("reuses active search filters without requesting maintenance sources", async () => {
    const { apiClient } = await import("@/shared/api-client");
    const sources = await apiClient.getSources();
    vi.mocked(apiClient.getSources).mockResolvedValueOnce([
      ...sources,
      {
        ...sources[0],
        id: "komikindo",
        isEnabled: true,
        maintenance: { reason: "Upstream returned 403", since: "2026-11-05" },
      },
    ]);
    const filters = await apiClient.getFilters("shinigami");
    vi.mocked(apiClient.getFilters).mockClear();
    queryClient.setQueryData(["sourceFilters", "shinigami"], filters);

    render(<UnifiedFilterDrawer context="search" />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: /Saring bacaan/i }));

    expect(await screen.findByText("Action")).toBeDefined();
    expect(apiClient.getFilters).not.toHaveBeenCalled();
  });

  it("includes mature genres when hideNsfw is false in Search context", async () => {
    useSettingsStore.setState({ hideNsfw: false });

    render(<UnifiedFilterDrawer context="search" />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: /Saring bacaan/i }));

    await waitFor(() => {
      expect(screen.getByText("Action")).toBeDefined();
    });

    expect(screen.getByText("Adult")).toBeDefined();
    expect(screen.getByText("Ecchi")).toBeDefined();
  });

  it("keeps local Library filters available when provider filters are unsupported", async () => {
    const { apiClient } = await import("@/shared/api-client");
    vi.mocked(apiClient.getSources).mockResolvedValueOnce([
      {
        id: "local-only",
        name: "Local-only source",
        isInstalled: true,
        isEnabled: true,
        capabilities: { search: true, filters: false },
        isNsfw: false,
        isDynamic: false,
      } as unknown as SourceMetadata,
    ]);

    render(<UnifiedFilterDrawer context="library" activeSourceId="local-only" />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: /Saring bacaan/i }));

    await waitFor(() => {
      expect(screen.getByText("Status baca (lokal)")).toBeDefined();
    });
    expect(screen.queryByText("Status Rilis")).toBeNull();
  });

  it("uses unified 'Status Rilis' label in Library context", async () => {
    render(<UnifiedFilterDrawer context="library" activeSourceId="shinigami" />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: /Saring bacaan/i }));

    await waitFor(() => {
      expect(screen.getByText("Status Rilis")).toBeDefined();
    });

    // Make sure old inconsistent "STATUS" alone is not the heading
    expect(screen.getByRole("heading", { name: "Status Rilis" })).toBeDefined();
  });

  it("applies the provider genre ID selected by the shared catalog facet normalization", async () => {
    const { apiClient } = await import("@/shared/api-client");
    vi.mocked(apiClient.getFilters).mockResolvedValueOnce({
      genres: [
        { id: "31", name: "School Life" },
        { id: "57", name: "School" },
      ],
      statuses: [],
      sorts: [],
      formats: [],
    });

    render(<UnifiedFilterDrawer context="library" activeSourceId="shinigami" />, { wrapper });
    fireEvent.click(screen.getByRole("button", { name: /Saring bacaan/i }));
    fireEvent.click(await screen.findByRole("button", { name: "School" }));
    fireEvent.click(screen.getByRole("button", { name: "Tampilkan Komik" }));

    expect(useLibraryFilterStore.getState().selectedGenres).toEqual(["57"]);
  });

  it("updates supported filter sections when activeSourceId transitions", async () => {
    const { apiClient } = await import("@/shared/api-client");
    vi.mocked(apiClient.getSources).mockResolvedValue([
      {
        id: "local-only",
        name: "Local-only source",
        isInstalled: true,
        isEnabled: true,
        capabilities: { search: true, filters: false },
        isNsfw: false,
        isDynamic: false,
      } as unknown as SourceMetadata,
      {
        id: "source-with-filters",
        name: "Source With Filters",
        isInstalled: true,
        isEnabled: true,
        capabilities: { search: true, filters: true },
        isNsfw: false,
        isDynamic: false,
      } as unknown as SourceMetadata,
    ]);

    const { rerender } = render(
      <UnifiedFilterDrawer context="library" activeSourceId="local-only" />,
      { wrapper }
    );
    fireEvent.click(screen.getByRole("button", { name: /Saring bacaan/i }));

    await waitFor(() => {
      expect(screen.getByText("Status baca (lokal)")).toBeDefined();
    });
    expect(screen.queryByText("Status Rilis")).toBeNull();

    // Transition activeSourceId
    rerender(
      <UnifiedFilterDrawer context="library" activeSourceId="source-with-filters" />
    );

    await waitFor(() => {
      expect(screen.getByText("Status Rilis")).toBeDefined();
    });
  });

  it("excludes disabledSources from search filter fetching by default", async () => {
    const { apiClient } = await import("@/shared/api-client");
    useSourcePreferencesStore.setState({ disabledSources: ["disabled-src"] });
    vi.mocked(apiClient.getSources).mockResolvedValue([
      {
        id: "active-src",
        name: "Active Source",
        isInstalled: true,
        isEnabled: true,
        capabilities: { search: true, filters: true },
        isNsfw: false,
      } as unknown as SourceMetadata,
      {
        id: "disabled-src",
        name: "Disabled Source",
        isInstalled: true,
        isEnabled: true,
        capabilities: { search: true, filters: true },
        isNsfw: false,
      } as unknown as SourceMetadata,
    ]);

    render(<UnifiedFilterDrawer context="search" />, { wrapper });

    await waitFor(() => {
      expect(apiClient.getFilters).toHaveBeenCalledWith("active-src");
    });
    expect(apiClient.getFilters).not.toHaveBeenCalledWith("disabled-src");
  });

  it("does not call legacy getFilters or getSources while Unified Catalog is pending", async () => {
    const { apiClient } = await import("@/shared/api-client");

    render(
      <UnifiedFilterDrawer
        context="search"
        catalogFacets={null}
        catalogSnapshotId={null}
        isCatalogFacetsLoading={true}
        allowLegacyFilterFallback={false}
      />,
      { wrapper }
    );

    fireEvent.click(screen.getByRole("button", { name: /Saring bacaan/i }));

    expect(await screen.findByText("Memuat pilihan filter…")).toBeDefined();
    expect(apiClient.getSources).not.toHaveBeenCalled();
    expect(apiClient.getFilters).not.toHaveBeenCalled();
  });

  it("uses active CatalogFacets including 0-count options, NSFW gating, exclusions, and reset without legacy calls", async () => {
    const { apiClient } = await import("@/shared/api-client");
    useSettingsStore.setState({ hideNsfw: true });

    render(
      <UnifiedFilterDrawer
        context="library"
        activeSourceId="all"
        catalogFacets={{
          genres: [
            { id: "action", label: "Action", count: 5 },
            { id: "romance", label: "Romance", count: 0 },
            { id: "ecchi", label: "Ecchi", count: 2 },
          ],
          formats: [{ id: "manhwa", label: "Manhwa", count: 0 }],
          statuses: [{ id: "ongoing", label: "Ongoing", count: 3 }],
        }}
        catalogSnapshotId="snap-1"
        isCatalogFacetsLoading={false}
        allowLegacyFilterFallback={false}
      />,
      { wrapper }
    );

    fireEvent.click(screen.getByRole("button", { name: /Saring bacaan/i }));

    expect(await screen.findByText("Action (5)")).toBeDefined();
    expect(screen.getByText("Romance (0)")).toBeDefined();
    expect(screen.queryByText("Manhwa (0)")).toBeNull();
    const rail = render(<LibraryStatusRail sort="latest" onTabChange={vi.fn()} dynamicSorts={[]}
      formats={[{ id: "manhwa", label: "Manhwa", count: 0 }]} selectedFormats={["manga"]} onPageReset={vi.fn()} />);
    fireEvent.click(rail.getByText("Manhwa (0)"));
    expect(useLibraryFilterStore.getState().selectedFormats).toEqual(["manga", "manhwa"]);
    rail.unmount();
    expect(screen.getByText("Berlanjut (3)")).toBeDefined();
    expect(screen.queryByText(/Ecchi/)).toBeNull();
    expect(apiClient.getSources).not.toHaveBeenCalled();
    expect(apiClient.getFilters).not.toHaveBeenCalled();

    // Tri-state genre: include -> exclude
    const romanceChip = screen.getByRole("button", { name: "Romance (0)" });
    fireEvent.click(romanceChip);
    fireEvent.click(screen.getByRole("button", { name: "Romance (0), disertakan" }));
    expect(screen.getByRole("button", { name: "Romance (0), dikecualikan" })).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Tampilkan Komik" }));
    expect(useLibraryFilterStore.getState().excludedGenres).toEqual(["romance"]);

    // Reset clears selections/exclusions
    fireEvent.click(screen.getByRole("button", { name: /Saring bacaan/i, hidden: true }));
    fireEvent.click(await screen.findByRole("button", { name: "Reset filter" }));
    expect(useLibraryFilterStore.getState().excludedGenres).toEqual([]);
  });

  it("does not mix stale facets across pagination when snapshot changes or reloads", async () => {
    const { apiClient } = await import("@/shared/api-client");

    const { rerender } = render(
      <UnifiedFilterDrawer
        context="search"
        catalogFacets={{
          genres: [{ id: "action", label: "Action", count: 4 }],
          formats: [],
          statuses: [],
        }}
        catalogSnapshotId="snap-page-1"
        isCatalogFacetsLoading={false}
        allowLegacyFilterFallback={false}
      />,
      { wrapper }
    );

    fireEvent.click(screen.getByRole("button", { name: /Saring bacaan/i }));
    expect(await screen.findByText("Action (4)")).toBeDefined();

    // Pagination loading state: no stale snap-page-1 facets or legacy filters
    rerender(
      <UnifiedFilterDrawer
        context="search"
        catalogFacets={null}
        catalogSnapshotId={null}
        isCatalogFacetsLoading={true}
        allowLegacyFilterFallback={false}
      />
    );
    expect(screen.queryByText("Action (4)")).toBeNull();
    expect(screen.getByText("Memuat pilihan filter…")).toBeDefined();

    // Page 2 snapshot arrives with new facets
    rerender(
      <UnifiedFilterDrawer
        context="search"
        catalogFacets={{
          genres: [{ id: "fantasy", label: "Fantasy", count: 0 }],
          formats: [],
          statuses: [],
        }}
        catalogSnapshotId="snap-page-2"
        isCatalogFacetsLoading={false}
        allowLegacyFilterFallback={false}
      />
    );
    expect(await screen.findByText("Fantasy (0)")).toBeDefined();
    expect(screen.queryByText("Action (4)")).toBeNull();
    expect(apiClient.getFilters).not.toHaveBeenCalled();
  });
});
