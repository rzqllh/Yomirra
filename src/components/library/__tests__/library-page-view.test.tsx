import { render, screen, fireEvent, act } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LibraryPageView } from "../library-page-view";

const refetch = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
}));

vi.mock("@/shared/hooks/use-library-catalog", () => ({
  useLibraryCatalog: () => ({
    isMounted: true,
    searchInput: "",
    setSearchInput: vi.fn(),
    clearSearch: vi.fn(),
    handleSearchSubmit: vi.fn(),
    setQuery: vi.fn(),
    setPage: vi.fn(),
    activeSourceId: "mangadex",
    activeFilterCount: 0,
    sort: "popular",
    handleTabChange: vi.fn(),
    DYNAMIC_SORTS: [],
    selectedFormats: [],
    isDisabled: false,
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch,
    mangas: [],
    viewMode: "grid",
    libraryItems: {},
    selectedCollections: [],
    selectedGenres: [],
    excludedGenres: [],
    selectedStatuses: [],
    selectedReadingStatuses: [],
    query: "",
    page: 1,
    data: { hasNextPage: false },
    resetFilters: vi.fn(),
  }),
}));

vi.mock("../library-toolbar", () => ({
  LibraryToolbar: () => <div data-testid="library-toolbar" />,
}));

vi.mock("../library-status-rail", () => ({
  LibraryStatusRail: () => <div data-testid="library-status-rail" />,
}));

vi.mock("../library-results", () => ({
  LibraryResults: () => <div data-testid="library-results" />,
}));

vi.mock("../guest-sync-banner", () => ({
  GuestSyncBanner: () => <div data-testid="guest-sync-banner" />,
}));

vi.mock("@/components/chrome/header-actions", () => ({
  HeaderActions: () => <div data-testid="header-actions" />,
}));

describe("LibraryPageView hierarchy", () => {
  it("renders accessible page heading and does not render legacy hero header", () => {
    render(<LibraryPageView />);

    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent).toBe("Jelajah");
    expect(heading.className).toContain("text-text-primary");

    expect(screen.queryByText("Rak Bacaan")).toBeNull();
    expect(
      screen.queryByText("Komik yang kamu simpan, siap dibaca lagi kapan saja.")
    ).toBeNull();
  });

  it("renders the shared mobile page header and HeaderActions", () => {
    render(<LibraryPageView />);

    expect(screen.getByTestId("header-actions")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "Jelajah" })).toBeTruthy();
    expect(screen.getByRole("banner").textContent).toContain("Katalog pilihanmu");
  });

  it("renders toolbar and results inside PageContainer", () => {
    const { container } = render(<LibraryPageView />);

    expect(screen.getByTestId("library-toolbar")).toBeTruthy();
    expect(screen.getByTestId("library-status-rail")).toBeTruthy();
    expect(screen.getByTestId("library-results")).toBeTruthy();

    // Check that PageContainer classes are present
    const pageContainer = Array.from(container.querySelectorAll("div")).find((element) =>
      element.getAttribute("data-container-variant") === "wide"
    );
    expect(pageContainer).not.toBeNull();
    expect(pageContainer?.className).toContain("w-full");
    expect(pageContainer?.className).toContain("max-w-none");
    expect(pageContainer?.className).toContain("px-4");
    expect(pageContainer?.className).toContain("md:px-8");
    expect(pageContainer?.className).toContain("xl:px-10");
  });

  it("keeps one Jelajah catalog without redundant discovery tabs", () => {
    render(<LibraryPageView />);
    expect(screen.queryByRole("group", { name: "Tampilan Jelajah" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Radar pembaca" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Pilihan pekan ini" })).toBeNull();
    expect(screen.getByTestId("library-toolbar")).toBeTruthy();
    expect(screen.getByTestId("library-status-rail")).toBeTruthy();
    expect(screen.getByTestId("library-results")).toBeTruthy();
  });

  it("pulls the current catalog once until its query settles", async () => {
    let release!: () => void;
    refetch.mockReturnValueOnce(new Promise<void>(resolve => { release = resolve; }));
    render(<LibraryPageView />);
    const target = screen.getByTestId("library-results");
    const pull = () => {
      fireEvent.touchStart(target, { touches: [{ clientX: 120, clientY: 70 }] });
      fireEvent.touchMove(target, { touches: [{ clientX: 120, clientY: 340 }] });
      fireEvent.touchEnd(target);
    };
    pull();
    pull();
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(refetch).toHaveBeenCalledWith({ cancelRefetch: false });
    await act(async () => release());
    await act(async () => pull());
    expect(refetch).toHaveBeenCalledTimes(2);
  });
});
