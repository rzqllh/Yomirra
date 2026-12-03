import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LibraryResults, type LibraryResultsProps } from "../library-results";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

const baseProps: LibraryResultsProps = {
  isDisabled: false,
  isLoading: false,
  isError: false,
  isFetching: false,
  refetch: vi.fn(),
  mangas: [],
  viewMode: "grid",
  activeSourceId: "source-a",
  libraryItems: {},
  selectedCollections: [],
  selectedGenres: [],
  excludedGenres: [],
  selectedFormats: [],
  selectedStatuses: [],
  selectedReadingStatuses: [],
  query: "",
  page: 1,
  setPage: vi.fn(),
  hasNextPage: false,
  onResetFilters: vi.fn(),
};

describe("LibraryResults pagination-aware empty states", () => {
  it("offers an explicit source switch when the current source rejects requests", () => {
    const onSourceChange = vi.fn();
    const refetch = vi.fn();
    render(
      <LibraryResults
        {...baseProps}
        activeSourceId="westmanga"
        sourceOptions={[
          { value: "westmanga", label: "WestManga" },
          { value: "shinigami", label: "Shinigami" },
        ]}
        isError
        error={{ code: "UPSTREAM_BLOCKED" }}
        refetch={refetch}
        onSourceChange={onSourceChange}
      />
    );

    const trigger = screen.getByRole("button", { name: "Ganti sumber" });
    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Shinigami" }));
    expect(onSourceChange).toHaveBeenCalledWith("shinigami");
    expect(refetch).not.toHaveBeenCalled();
  });

  it("keeps retry available for a temporary upstream error", () => {
    const refetch = vi.fn();
    render(<LibraryResults {...baseProps} isError error={{ code: "UPSTREAM_TIMEOUT" }} refetch={refetch} />);

    fireEvent.click(screen.getByRole("button", { name: "Coba lagi" }));
    expect(refetch).toHaveBeenCalledOnce();
  });

  it("renders pagination and next-page action when active filters return empty on a page with hasNextPage=true", () => {
    const setPage = vi.fn();
    const onResetFilters = vi.fn();

    render(
      <LibraryResults
        {...baseProps}
        selectedReadingStatuses={["reading"]}
        page={1}
        hasNextPage={true}
        setPage={setPage}
        onResetFilters={onResetFilters}
      />
    );

    expect(screen.getByText("Belum ada kecocokan di halaman ini")).toBeTruthy();
    expect(screen.getByText("Belum ada hasil di halaman ini. Masih ada halaman berikutnya.")).toBeTruthy();
    expect(screen.queryByText("Tidak ada yang cocok")).toBeNull();
    expect(screen.getByRole("navigation", { name: "Paginasi" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Halaman berikutnya" }));
    expect(setPage).toHaveBeenCalledTimes(1);
    const updater = setPage.mock.calls[0][0] as (prev: number) => number;
    expect(updater(1)).toBe(2);

    fireEvent.click(screen.getByRole("button", { name: "Hapus filter" }));
    expect(onResetFilters).toHaveBeenCalledTimes(1);
  });

  it("renders true empty state without pagination when active filters return empty on page 1 with hasNextPage=false", () => {
    const onResetFilters = vi.fn();

    render(
      <LibraryResults
        {...baseProps}
        selectedGenres={["action"]}
        page={1}
        hasNextPage={false}
        onResetFilters={onResetFilters}
      />
    );

    expect(screen.getByText("Tidak ada yang cocok")).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Paginasi" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Halaman berikutnya" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Hapus filter" }));
    expect(onResetFilters).toHaveBeenCalledTimes(1);
  });

  it("keeps pagination accessible when active filters return empty on page > 1 with hasNextPage=false", () => {
    const setPage = vi.fn();

    render(
      <LibraryResults
        {...baseProps}
        selectedCollections={["favs"]}
        page={3}
        hasNextPage={false}
        setPage={setPage}
      />
    );

    expect(screen.getByText("Belum ada kecocokan di halaman ini")).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Paginasi" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Halaman sebelumnya" }));
    expect(setPage).toHaveBeenCalledTimes(1);
    const updater = setPage.mock.calls[0][0] as (prev: number) => number;
    expect(updater(3)).toBe(2);
  });

  it("keeps pagination accessible when unfiltered page > 1 returns empty", () => {
    render(
      <LibraryResults
        {...baseProps}
        page={2}
        hasNextPage={false}
      />
    );

    expect(screen.getByText("Belum ada komik di halaman ini")).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Paginasi" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Halaman sebelumnya" })).toBeTruthy();
  });

  it("renders source empty state without pagination when unfiltered page 1 returns empty and hasNextPage=false", () => {
    render(
      <LibraryResults
        {...baseProps}
        page={1}
        hasNextPage={false}
      />
    );

    expect(screen.getByText("Belum ada komik dari sumber ini")).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Paginasi" })).toBeNull();
  });
});
