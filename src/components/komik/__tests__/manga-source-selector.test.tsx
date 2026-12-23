import * as React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MangaSourceSelector } from "../manga-source-selector";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { useLibraryStore } from "@/shared/store/library-store";
import { toast } from "@/shared/lib/notify";

vi.mock("@/shared/lib/notify", () => ({
  toast: {
    info: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
  },
}));

describe("MangaSourceSelector (Phase 6 UI)", () => {
  beforeEach(() => {
    useSourcePreferencesStore.setState({ disabledSources: [] });
    useSettingsStore.setState({
      perTitleSourcePreferences: {},
    });
    useLibraryStore.setState({
      items: {
        "komiku::frieren-indo": {
          id: "saved-frieren-123",
          sourceId: "komiku",
          mangaId: "frieren-indo",
          title: "Sousou no Frieren",
          addedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          linkedSources: [
            {
              sourceId: "mangadex",
              mangaId: "frieren-md",
              addedAt: Date.now(),
              matchConfidence: "CONFIRMED",
            },
          ],
        },
      },
    });
    vi.clearAllMocks();
  });

  it("renders current source name badge", () => {
    render(
      <MangaSourceSelector
        sourceId="komiku"
        mangaId="frieren-indo"
        title="Sousou no Frieren"
      />
    );

    expect(screen.getByText("Komiku")).toBeDefined();
  });

  it("indicates temporary fallback when isTemporaryFallback is true", () => {
    render(
      <MangaSourceSelector
        sourceId="mangadex"
        mangaId="frieren-md"
        title="Sousou no Frieren"
        isTemporaryFallback={true}
      />
    );

    expect(screen.getByText(/Sementara/i)).toBeDefined();
  });

  it("does not list or select heuristic-only alternate bindings as a canonical source", () => {
    const original = useLibraryStore.getState().items["komiku::frieren-indo"];
    useLibraryStore.setState({
      items: {
        "komiku::frieren-indo": {
          ...original,
          linkedSources: [
            { sourceId: "mangadex", mangaId: "frieren-md", addedAt: Date.now(),
              matchConfidence: "HIGH_CONFIDENCE" },
          ],
        },
      },
    });
    render(<MangaSourceSelector sourceId="komiku" mangaId="frieren-indo" title="Sousou no Frieren" />);
    fireEvent.click(screen.getByText("Komiku"));
    expect(screen.queryByText("MangaDex")).toBeNull();
    expect(screen.queryByText("Cocok")).toBeNull();
    expect(screen.getByText("Belum ada sumber lain yang terhubung untuk judul ini.")).toBeDefined();
    expect(useSettingsStore.getState().perTitleSourcePreferences["saved-frieren-123"]).toBeUndefined();
  });

  it("opens modal and allows setting per-title preferred source", () => {
    render(
      <MangaSourceSelector
        sourceId="komiku"
        mangaId="frieren-indo"
        title="Sousou no Frieren"
      />
    );

    // Open dialog
    const trigger = screen.getByText("Komiku");
    fireEvent.click(trigger);

    expect(screen.getByText("Sumber Bacaan")).toBeDefined();
    expect(screen.getByText("MangaDex")).toBeDefined();
    expect(screen.getByText("Digunakan untuk membaca judul ini")).toBeDefined();
    expect(screen.getByText("Terverifikasi")).toBeDefined();
    expect(screen.queryByText(/ID:/i)).toBeNull();
    expect(screen.queryByText("CONFIRMED")).toBeNull();

    // Click "Jadikan Pilihan" for current source
    const buttons = screen.getAllByRole("button", { name: /Jadikan Pilihan/i });
    expect(buttons.length).toBeGreaterThan(0);
    fireEvent.click(buttons[0]);

    expect(useSettingsStore.getState().perTitleSourcePreferences["saved-frieren-123"]).toBe("komiku");
    expect(toast.success).toHaveBeenCalledWith(
      "Sumber utama diperbarui", { description: "Komiku untuk Sousou no Frieren" }
    );
  });
});
