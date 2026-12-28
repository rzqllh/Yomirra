import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { DeadSourceRecovery } from "../dead-source-recovery";
import { useLibraryStore } from "@/shared/store/library-store";
import { useDownloadStore } from "@/shared/store/download-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";

const mockPush = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: mockPush,
    back: vi.fn(),
  }),
  usePathname: () => "/komik/test/test",
}));

vi.mock("@/shared/sources/dynamic-source-registry", () => ({
  dynamicSourceRegistry: {
    get: (id: string) => ({ id, name: id.toUpperCase(), status: "unavailable" }),
    getAll: () => [
      { id: "alt-src", name: "ALT-SRC", capabilities: { search: true }, status: "online" }
    ],
  },
}));

vi.mock("@/shared/api-client", () => ({
  apiClient: {
    search: vi.fn().mockResolvedValue({ results: [] }),
    getChapters: vi.fn().mockResolvedValue([]),
  },
}));

describe("DeadSourceRecovery Component", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSourcePreferencesStore.setState({ disabledSources: [] });
    useLibraryStore.setState({ items: {} });
    useDownloadStore.setState({ downloads: {} });
  });

  it("renders warning banner indicating the source is unavailable", () => {
    render(<DeadSourceRecovery sourceId="komikindo" mangaId="solo-leveling" />);

    expect(screen.getByText(/Komikindo tidak tersedia/i)).toBeDefined();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("displays known title from library", () => {
    useLibraryStore.getState().addToLibrary({
      sourceId: "komikindo",
      mangaId: "solo-leveling",
      title: "Solo Leveling Manhwa",
      author: "Chugong",
      addedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    render(<DeadSourceRecovery sourceId="komikindo" mangaId="solo-leveling" />);

    expect(screen.getByText("Solo Leveling Manhwa")).toBeDefined();
    expect(screen.getByText("Chugong")).toBeDefined();
  });

  it("displays offline chapters when available in download store", () => {
    useDownloadStore.setState({
      downloads: {
        "komikindo::solo-leveling::ch1": {
          id: "komikindo::solo-leveling::ch1",
          sourceId: "komikindo",
          mangaId: "solo-leveling",
          mangaTitle: "Solo Leveling",
          chapterId: "ch1",
          chapterTitle: "Chapter 1",
          status: "downloaded",
          progress: 100,
          totalPages: 10,
          downloadedPages: 10,
          pages: [],
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      },
    });

    render(<DeadSourceRecovery sourceId="komikindo" mangaId="solo-leveling" />);

    expect(screen.getByText(/Tersedia Offline \(1 chapter\)/i)).toBeDefined();
    expect(screen.getByText("Chapter 1")).toBeDefined();
    expect(screen.getByText(/Baca Offline/i)).toBeDefined();
  });

  it("opens a confirmed alternative without replacing the saved primary source", () => {
    useLibraryStore.getState().addToLibrary({
      id: "saved-test-01",
      sourceId: "komikindo",
      mangaId: "solo-leveling",
      primarySourceId: "komikindo",
      primaryMangaId: "solo-leveling",
      title: "Solo Leveling",
      author: "Chugong",
      linkedSources: [
        {
          sourceId: "komiku",
          mangaId: "solo-alt",
          matchConfidence: "CONFIRMED",
          addedAt: Date.now(),
        },
      ],
      addedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    render(<DeadSourceRecovery sourceId="komikindo" mangaId="solo-leveling" />);

    const switchBtn = screen.getByRole("button", { name: /Pilih sumber/i });
    expect(switchBtn).toBeDefined();

    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(switchBtn);

    // Original primary source must survive alternative navigation.
    const updated = useLibraryStore.getState().getLibraryItemById("saved-test-01");
    expect(updated?.primarySourceId).toBe("komikindo");
    expect(updated?.primaryMangaId).toBe("solo-leveling");
    // Verify redirection
    expect(screen.getByRole("link", {name: /Komiku/}).getAttribute("href")).toBe("/manga/komiku/solo-alt");
    expect(mockPush).not.toHaveBeenCalled();
  });
});

