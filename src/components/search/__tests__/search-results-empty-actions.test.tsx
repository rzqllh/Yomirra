import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SearchResults, type SearchResultsProps } from "../search-results";

const baseProps: SearchResultsProps = {
  activeSelectedSources: [],
  explicitSearchSourceIds: [],
  searchableSources: [],
  errorsToDisplay: [],
  isInitialLoading: false,
  allSourcesFailed: false,
  searchMangas: [],
  metadataOnly: [],
  query: "",
  hasActiveFilters: false,
  page: 1,
  setPage: vi.fn(),
  hasNextPage: false,
  queryClient: { invalidateQueries: vi.fn() },
  hasSearchIntent: false,
};

describe("SearchResults empty actions", () => {
  it("keeps decorative dots out of the single-source error state", () => {
    const { container } = render(
      <SearchResults {...baseProps} activeSelectedSources={["komiknesia"]} allSourcesFailed hasSearchIntent />
    );
    expect(screen.getByText("Sumber tidak dapat dimuat")).toBeTruthy();
    expect(container.querySelector(".thought-dots")).toBeNull();
  });

  it("offers source management when no source is active", () => {
    render(<SearchResults {...baseProps} activeSelectedSources={[]} />);

    expect(screen.getByText("Pilih sumber untuk mulai mencari")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Kelola sumber" }).getAttribute("href")
    ).toBe("/sources");
  });

  it("offers catalog browsing on the initial search state", () => {
    render(
      <SearchResults
        {...baseProps}
        activeSelectedSources={["sourceA"]}
        hasSearchIntent={false}
      />
    );

    expect(screen.getByText("Cari komik")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Jelajahi komik" }).getAttribute("href")
    ).toBe("/library");
  });
});
