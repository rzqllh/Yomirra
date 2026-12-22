import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CollectionToolbar } from "../collection-toolbar";

vi.mock("vaul", () => ({
  Drawer: {
    Root: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    Trigger: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    Portal: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    Overlay: () => null,
    Content: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    Title: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
    Description: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
  },
}));

function renderToolbar(props: Partial<React.ComponentProps<typeof CollectionToolbar>> = {}) {
  const handlers = {
    onSortChange: vi.fn(),
    onFiltersChange: vi.fn(),
    onSourceFilterChange: vi.fn(),
    onSelectSmartCollectionId: vi.fn(),
  };
  render(
    <CollectionToolbar
      searchQuery=""
      onSearchChange={vi.fn()}
      onSearchClear={vi.fn()}
      sortBy="updatedAt"
      isSelectionMode={false}
      onToggleSelectionMode={vi.fn()}
      totalCount={3}
      availableSources={[{ id: "a", name: "Sumber A" }, { id: "b", name: "Sumber B" }]}
      {...handlers}
      {...props}
    />,
  );
  return handlers;
}

describe("CollectionToolbar filter sheet", () => {
  it("offers only genuine sorts under Urutkan and status filters under Tampilkan", () => {
    renderToolbar();

    for (const label of ["Terbaru", "Judul (A-Z)", "Baru diperbarui", "Terakhir dibaca"]) {
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    }
    for (const label of ["Belum dibaca", "Selesai", "Tersedia offline"]) {
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    }
    // The overflow menu stays separate and no long "Semua Sumber" dropdown is on the toolbar row.
    expect(screen.getByRole("button", { name: "Opsi lainnya" })).toBeTruthy();
    expect(screen.queryByText("Semua Sumber")).toBeNull();
  });

  it("applies sort, composable filters and source only when Terapkan is pressed", () => {
    const handlers = renderToolbar();

    fireEvent.click(screen.getByRole("button", { name: "Judul (A-Z)" }));
    fireEvent.click(screen.getByRole("button", { name: "Tersedia offline" }));
    fireEvent.click(screen.getByRole("button", { name: "Belum dibaca" }));
    fireEvent.click(screen.getByRole("button", { name: "Sumber B" }));
    expect(handlers.onFiltersChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Terapkan" }));
    expect(handlers.onSortChange).toHaveBeenCalledWith("title");
    expect(handlers.onFiltersChange).toHaveBeenCalledWith(["unread", "offline"]);
    expect(handlers.onSourceFilterChange).toHaveBeenCalledWith("b");
    expect(handlers.onSelectSmartCollectionId).not.toHaveBeenCalled();
  });

  it("shows an active-count badge and resets everything immediately", () => {
    const handlers = renderToolbar({
      sortBy: "title",
      filters: ["completed"],
      sourceFilter: "a",
    });

    const trigger = screen.getByRole("button", { name: "Filter dan urutan, 2 aktif" });
    expect(trigger.textContent).toBe("2");

    fireEvent.click(screen.getByRole("button", { name: "Reset filter" }));
    expect(handlers.onSortChange).toHaveBeenCalledWith("updatedAt");
    expect(handlers.onFiltersChange).toHaveBeenCalledWith([]);
    expect(handlers.onSourceFilterChange).toHaveBeenCalledWith(null);
  });
});
