import * as React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { MangaSourceSelector } from "../manga-source-selector";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { useLibraryStore } from "@/shared/store/library-store";
import { bindLocalReadingOwner } from "@/shared/lib/local-data-owner";
import { apiClient } from "@/shared/api-client";
import { toast } from "@/shared/lib/notify";

vi.mock("@/shared/api-client", () => ({ apiClient: { libraryMappings: vi.fn(), searchGlobal: vi.fn() } }));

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

  it("discovers verified sources from the reverse direction", () => {
    render(<MangaSourceSelector sourceId="mangadex" mangaId="frieren-md" title="Sousou no Frieren" />);
    fireEvent.click(screen.getByText("MangaDex"));
    expect(screen.getByText("Komiku")).toBeDefined();
    expect(screen.getByText("Terverifikasi")).toBeDefined();
  });

  it("includes three verified providers without joining an unrelated sequel", () => {
    const original = useLibraryStore.getState().items["komiku::frieren-indo"];
    useLibraryStore.setState({ items: {
      "komiku::one": { ...original, mangaId: "one", title: "Damn Reincarnation", linkedSources: [
        { sourceId: "shinigami", mangaId: "one", addedAt: 1, matchConfidence: "CONFIRMED" },
        { sourceId: "mangadex", mangaId: "one", addedAt: 1, matchConfidence: "CONFIRMED" },
      ] },
      "komiku::two": { ...original, id: "sequel", mangaId: "two", title: "Damn Reincarnation 2", linkedSources: [] },
    } });
    render(<MangaSourceSelector sourceId="shinigami" mangaId="one" title="Damn Reincarnation" />);
    fireEvent.click(screen.getByText("Shinigami"));
    expect(screen.getByText("Komiku")).toBeDefined();
    expect(screen.getByText("MangaDex")).toBeDefined();
    expect(screen.getAllByText("Terverifikasi")).toHaveLength(2);
  });

  it("discovers via canonical lookup and shows same-title unresolved candidates separately", async () => {
    useLibraryStore.setState({ items: {} });
    vi.mocked(apiClient.libraryMappings).mockResolvedValue([
      { sourceId: "komiku", mangaId: "one", canonicalId: "verified-one" },
      { sourceId: "shinigami", mangaId: "one", canonicalId: "verified-one" },
    ]);
    vi.mocked(apiClient.searchGlobal).mockImplementation(async (_title, sources) => ({ resultsBySource: Object.fromEntries(sources.map(id => [id, { results: id === "mangadex" ? [
      { id: "same", title: "Damn Reincarnation", coverUrl: "", isNsfw: false },
      { id: "sequel", title: "Damn Reincarnation 2", coverUrl: "", isNsfw: false },
    ] : [] }])) }));
    render(<MangaSourceSelector sourceId="komiku" mangaId="one" title="Damn Reincarnation" />);
    fireEvent.click(screen.getByText("Komiku"));
    fireEvent.click(screen.getByRole("button", { name: "Cari sumber lain" }));
    expect(await screen.findByText("Shinigami")).toBeDefined();
    expect(await screen.findByText(/Belum terverifikasi sebagai judul yang sama/)).toBeDefined();
    expect(screen.queryByText("Damn Reincarnation 2")).toBeNull();
    expect(screen.getAllByText("Terverifikasi")).toHaveLength(1);
    expect(useLibraryStore.getState().items).toEqual({});
  });

  it("discards authoritative lookup results after a reading account change", async () => {
    bindLocalReadingOwner("fixture-owner-a");
    let finish!: (value: Awaited<ReturnType<typeof apiClient.libraryMappings>>) => void;
    vi.mocked(apiClient.libraryMappings).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    render(<MangaSourceSelector sourceId="komiku" mangaId="one" title="Damn Reincarnation" />);
    fireEvent.click(screen.getByText("Komiku"));
    fireEvent.click(screen.getByRole("button", { name: "Cari sumber lain" }));
    await act(async () => { bindLocalReadingOwner("fixture-owner-b"); finish([
      { sourceId: "komiku", mangaId: "one", canonicalId: "one" },
      { sourceId: "shinigami", mangaId: "one", canonicalId: "one" },
    ]); });
    expect(screen.queryByText("Shinigami")).toBeNull();
    expect(apiClient.searchGlobal).not.toHaveBeenCalled();
    bindLocalReadingOwner(undefined);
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
