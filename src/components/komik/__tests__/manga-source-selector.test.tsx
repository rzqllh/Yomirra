import * as React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { MangaSourceSelector } from "../manga-source-selector";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { useHistoryStore } from "@/shared/store/history-store";
import { useLibraryStore } from "@/shared/store/library-store";
import { bindLocalReadingOwner } from "@/shared/lib/local-data-owner";
import { apiClient } from "@/shared/api-client";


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
    useHistoryStore.setState({ items: {} });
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
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    expect(useSettingsStore.getState().perTitleSourcePreferences["saved-frieren-123"]).toBeUndefined();
  });

  it("does not offer unverified observed alternatives", () => {
    render(<MangaSourceSelector sourceId="komiku" mangaId="frieren-indo" title="Sousou no Frieren" alternatives={[{sourceId:"shinigami",mangaId:"other-work"}]} open />);
    expect(screen.queryByText("Shinigami")).toBeNull();
  });

  it("checks the displayed source rather than an unrelated stored preference", () => {
    useSettingsStore.setState({ perTitleSourcePreferences: {"saved-frieren-123":"mangadex"} });
    render(<MangaSourceSelector sourceId="komiku" mangaId="frieren-indo" title="Sousou no Frieren" open />);
    expect(screen.getByRole("button", { name:"Komiku" }).getAttribute("aria-current")).toBe("true");
    expect(screen.getByRole("link", { name:"MangaDex" }).getAttribute("aria-current")).toBeNull();
  });

  it("only displays a cursor belonging to its exact source and title", () => {
    useHistoryStore.setState({ items: {
      older: { sourceId: "komiku", mangaId: "frieren-indo", mangaTitle: "Sousou no Frieren", chapterId: "a", chapterTitle: "Chapter 3", readAt: 1 },
      latest: { sourceId: "komiku", mangaId: "frieren-indo", mangaTitle: "Sousou no Frieren", chapterId: "b", chapterTitle: "Chapter 8", readAt: 2 },
      other: { sourceId: "mangadex", mangaId: "different", mangaTitle: "Other", chapterId: "c", chapterTitle: "Chapter 99", readAt: 3 },
    } });
    render(<MangaSourceSelector sourceId="komiku" mangaId="frieren-indo" title="Sousou no Frieren" open />);
    const descriptionId = screen.getByRole("button", { name: "Komiku" }).getAttribute("aria-describedby");
    expect(descriptionId && document.getElementById(descriptionId)?.textContent).toBe("Terakhir: Chapter 8");
    expect(screen.getByRole("link", { name: "MangaDex" }).getAttribute("aria-describedby")).toBeNull();
    expect(screen.queryByText("Terakhir: Chapter 99")).toBeNull();
  });

  it("discovers verified sources from the reverse direction", () => {
    render(<MangaSourceSelector sourceId="mangadex" mangaId="frieren-md" title="Sousou no Frieren" />);
    fireEvent.click(screen.getByText("MangaDex"));
    expect(screen.getByText("Komiku")).toBeDefined();
    expect(screen.queryByText("Terverifikasi")).toBeNull();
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
    expect(screen.getAllByRole("link")).toHaveLength(2);
  });

  it("discovers via canonical lookup without promoting unresolved candidates", async () => {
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
    expect(await screen.findByText("Shinigami")).toBeDefined();
    expect(screen.queryByText("MangaDex")).toBeNull();
    expect(screen.queryByText("Damn Reincarnation 2")).toBeNull();
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(useLibraryStore.getState().items).toEqual({});
  });

  it("discards authoritative lookup results after a reading account change", async () => {
    bindLocalReadingOwner("fixture-owner-a");
    let finish!: (value: Awaited<ReturnType<typeof apiClient.libraryMappings>>) => void;
    vi.mocked(apiClient.libraryMappings).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    render(<MangaSourceSelector sourceId="komiku" mangaId="one" title="Damn Reincarnation" />);
    fireEvent.click(screen.getByText("Komiku"));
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

    expect(screen.getByRole("dialog", {name: "Pilih sumber"})).toBeDefined();
    expect(screen.queryByText(/Terverifikasi|CONFIRMED|Kualitas sumber/)).toBeNull();
    fireEvent.click(screen.getByRole("button", {name: "Komiku"}));
    expect(useSettingsStore.getState().perTitleSourcePreferences).toEqual({});
    fireEvent.click(trigger);
    const other = screen.getByRole("link", { name: "MangaDex" });
    expect(other.getAttribute("href")).toContain("/manga/mangadex/frieren-md");
    fireEvent.click(other);
    expect(useSettingsStore.getState().perTitleSourcePreferences["saved-frieren-123"]).toBe("mangadex");
  });

  it("requires corroboration for Damn Reincarnation and persists only a chosen verified link", async () => {
    const source = { sourceId: "komiku-ii", mangaId: "damn-reincarnation" };
    const alternative = { sourceId: "shinigami", mangaId: "other-slug" };
    const title = "Damn Reincarnation";
    const original = useLibraryStore.getState().items["komiku::frieren-indo"];
    useLibraryStore.setState({ items: { first: { ...original, ...source, title, id: "first", linkedSources: [] } } });
    vi.mocked(apiClient.libraryMappings).mockImplementation(async refs => refs.length === 1 ? [] :
      [source, alternative].map(ref => ({...ref, canonicalId: "fixture:damn"})));
    vi.mocked(apiClient.searchGlobal).mockImplementation(async (_title, ids) => ({
      resultsBySource: Object.fromEntries(ids.map(id => [id, {results: id === "shinigami" ? [
        { id: "other-slug", title, coverUrl: "", isNsfw: false, contentRating: "safe" },
        { id: "sequel", title: title + " 2", coverUrl: "", isNsfw: false, contentRating: "safe" },
      ] : []}]))
    }));
    render(<MangaSourceSelector {...source} title={title} open />);
    const link = await screen.findByRole("link", {name: "Shinigami"});
    expect(apiClient.libraryMappings).toHaveBeenLastCalledWith([source, alternative], expect.any(AbortSignal));
    expect(useLibraryStore.getState().items.first.linkedSources).toEqual([]);
    fireEvent.click(link);
    expect(useLibraryStore.getState().resolveBySourceRef(alternative.sourceId, alternative.mangaId)?.canonicalWorkId).toBe("fixture:damn");
    expect(useLibraryStore.getState().resolveBySourceRef("shinigami", "sequel")).toBeUndefined();
  });

  it("aborts discovery on close and ignores late responses", async () => {
    let finish!: (value: []) => void;
    vi.mocked(apiClient.libraryMappings).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    render(<MangaSourceSelector sourceId="komiku" mangaId="one" title="Test" />);
    fireEvent.click(screen.getByText("Komiku"));
    fireEvent.click(screen.getByRole("button", {name: "Tutup"}));
    expect(vi.mocked(apiClient.libraryMappings).mock.calls[0][1].aborted).toBe(true);
    await act(async () => finish([]));
    expect(apiClient.searchGlobal).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("rejects a mirror with contradictory canonical IDs even after repeated anchor lookups", async () => {
    const anchor = { sourceId: "komiku", mangaId: "one", canonicalId: "a" };
    const other = { sourceId: "shinigami", mangaId: "two", canonicalId: "a" };
    vi.mocked(apiClient.libraryMappings).mockResolvedValue([anchor, anchor, other, { ...other, canonicalId: "b" }]);
    vi.mocked(apiClient.searchGlobal).mockResolvedValue({ resultsBySource: {} });
    render(<MangaSourceSelector sourceId="komiku" mangaId="one" title="Damn Reincarnation" open />);
    expect(await screen.findByText("Coba lagi")).toBeDefined();
    expect(screen.queryByRole("link")).toBeNull();
    expect(useSettingsStore.getState().perTitleSourcePreferences).toEqual({});
  });
});
