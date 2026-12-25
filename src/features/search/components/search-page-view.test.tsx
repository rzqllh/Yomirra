import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SearchPageView } from "./search-page-view";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/components/chrome/header", () => ({
  DestinationHeader: () => <h1>Cari</h1>,
}));

vi.mock("@/features/search/hooks/use-search-catalog", () => ({
  useSearchCatalog: () => ({
    localQuery: "",
    setLocalQuery: vi.fn(),
    handleSearchSubmit: vi.fn(),
    dynamicFilters: { genres: [], formats: [], statuses: [], sorts: [] },
    query: "",
    resetFilterRouteIntent: vi.fn(),
    facets: null,
    catalogSnapshotId: null,
    isCatalogFacetsLoading: false,
    allowLegacyFilterFallback: false,
    searchableSources: [],
    activeSelectedSources: [],
    explicitSearchSourceIds: [],
    toggleSource: vi.fn(),
    appliedFilters: [],
    resetAppliedFilters: vi.fn(),
    hasLanguageFilter: false,
    catalogState: "ready",
    errorsToDisplay: [],
    isInitialLoading: false,
    allSourcesFailed: false,
    searchMangas: [],
    metadataOnly: [],
    hasActiveFilters: false,
    filterPartial: false,
    page: 1,
    setPage: vi.fn(),
    hasNextPage: false,
    queryClient: {},
    hasSearchIntent: false,
    titleSearchSettled: true,
  }),
}));

vi.mock("./search-toolbar", () => ({ SearchToolbar: () => <div data-testid="search-toolbar" /> }));
vi.mock("./search-source-rail", () => ({ SearchSourceRail: () => <div data-testid="search-source-rail" /> }));
vi.mock("./search-results", () => ({ SearchResults: () => <div data-testid="search-results" /> }));
vi.mock("./vibe-search", () => ({ VibeSearch: () => <div data-testid="vibe-search" /> }));
vi.mock("./plot-detective", () => ({ PlotDetective: () => <div data-testid="plot-detective" /> }));

describe("SearchPageView segmented mode tabs", () => {
  it("renders Judul / Vibe / Lupa Judul in a single-row scrollable segmented tray", () => {
    render(<SearchPageView />);

    const group = screen.getByRole("group", { name: "Mode pencarian" });
    expect(group.className).toContain("ink-tray");
    expect(group.className).toContain("flex-nowrap");
    expect(group.className).toContain("overflow-x-auto");
    expect(group.className).not.toContain("flex-wrap");

    expect(screen.getByRole("button", { name: "Judul" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Lupa Judul" }));
    expect(screen.getByRole("button", { name: "Lupa Judul" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("plot-detective")).toBeTruthy();
  });
});
