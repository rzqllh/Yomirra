import { describe, it, expect, beforeEach, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useBookmarkReading } from "../use-bookmark-reading";
import { useHistoryStore } from "@/shared/store/history-store";
import { useLibraryStore } from "@/shared/store/library-store";
import { useSettingsStore } from "@/shared/store/settings-store";

vi.mock("@/shared/hooks/use-mounted", () => ({
  useMounted: () => true,
}));

vi.mock("@/shared/hooks/use-nsfw-source-ids", () => ({
  useNsfwSourceIds: () => ({ status: "KNOWN", ids: new Set() }),
}));

vi.mock("@/shared/store/source-preferences-store", () => ({
  useSourcePreferencesStore: () => ({
    isSourceDisabled: () => false,
  }),
}));

describe("useBookmarkReading - Chapter Progress Alignment", () => {
  beforeEach(() => {
    useHistoryStore.setState({ items: {} });
    useLibraryStore.setState({ items: {} });
  });

  it("sorts chapters descending so that the most recent chapter is chapters[0]", () => {
    // Simulate reading Chapter 4 first (timestamp 1000)
    // and Chapter 43 later (timestamp 5000)
    useHistoryStore.setState({
      items: {
        "item-older": {
          sourceId: "shinigami",
          mangaId: "my-system-is-very-serious",
          chapterId: "ch-4",
          chapterTitle: "Chapter 4",
          chapterNumber: 4,
          mangaTitle: "My System Is Very Serious",
          coverUrl: "https://example.com/cover.jpg",
          pageIndex: 1,
          totalPages: 20,
          readAt: 1000,
        },
        "item-newer": {
          sourceId: "shinigami",
          mangaId: "my-system-is-very-serious",
          chapterId: "ch-43",
          chapterTitle: "Chapter 43",
          chapterNumber: 43,
          mangaTitle: "My System Is Very Serious",
          coverUrl: "https://example.com/cover.jpg",
          pageIndex: 5,
          totalPages: 20,
          readAt: 5000,
        },
      },
    });

    const { result } = renderHook(() => useBookmarkReading());

    expect(result.current.groupedHistory.length).toBe(1);
    const mangaGroup = result.current.groupedHistory[0];
    expect(mangaGroup.mangaTitle).toBe("My System Is Very Serious");
    expect(mangaGroup.chapters.length).toBe(2);
    // The first chapter must be the latest chapter read (Chapter 43)
    expect(mangaGroup.chapters[0].chapterNumber).toBe(43);
    expect(mangaGroup.chapters[0].chapterTitle).toBe("Chapter 43");
  });

  it("updates when reading history changes after the hook mounts", () => {
    const { result } = renderHook(() => useBookmarkReading());

    expect(result.current.groupedHistory).toHaveLength(0);

    act(() => {
      useHistoryStore.setState({
        items: {
          "new-reading": {
            sourceId: "shinigami",
            mangaId: "new-series",
            chapterId: "chapter-1",
            chapterTitle: "Chapter 1",
            chapterNumber: 1,
            mangaTitle: "New Series",
            pageIndex: 1,
            totalPages: 20,
            readAt: 1000,
          },
        },
      });
    });

    expect(result.current.groupedHistory).toHaveLength(1);
    expect(result.current.groupedHistory[0].mangaTitle).toBe("New Series");
  });

  it("handles string ISO dates and legacy timestamps without NaN sorting breakdown", () => {
    useHistoryStore.setState({
      items: {
        "item-iso-older": {
          sourceId: "shinigami",
          mangaId: "sword-hound",
          chapterId: "ch-146",
          chapterTitle: "Chapter 146",
          chapterNumber: 146,
          mangaTitle: "Revenge Of The Iron-Blooded Sword Hound",
          coverUrl: "https://example.com/cover2.jpg",
          pageIndex: 1,
          totalPages: 30,
          readAt: "2026-08-01T00:00:00.000Z" as any,
        },
        "item-iso-newer": {
          sourceId: "shinigami",
          mangaId: "sword-hound",
          chapterId: "ch-180",
          chapterTitle: "Chapter 180",
          chapterNumber: 180,
          mangaTitle: "Revenge Of The Iron-Blooded Sword Hound",
          coverUrl: "https://example.com/cover2.jpg",
          pageIndex: 10,
          totalPages: 30,
          readAt: "2026-09-15T00:00:00.000Z" as any,
        },
      },
    });

    const { result } = renderHook(() => useBookmarkReading());

    expect(result.current.groupedHistory.length).toBe(1);
    const mangaGroup = result.current.groupedHistory[0];
    expect(mangaGroup.chapters[0].chapterNumber).toBe(180);
    expect(mangaGroup.chapters[0].chapterTitle).toBe("Chapter 180");
  });

  it("filters out manga marked as 'completed' in collection reading status", async () => {
    const { useCollectionStore } = await import("@/shared/store/collection-store");
    useCollectionStore.setState({
      readingStatusByManga: {
        "shinigami::sword-hound": "completed",
      },
    });

    useHistoryStore.setState({
      items: {
        "item-1": {
          sourceId: "shinigami",
          mangaId: "sword-hound",
          chapterId: "ch-180",
          chapterTitle: "Chapter 180",
          mangaTitle: "Revenge Of The Iron-Blooded Sword Hound",
          readAt: 5000,
        },
        "item-2": {
          sourceId: "shinigami",
          mangaId: "active-manga",
          chapterId: "ch-1",
          chapterTitle: "Chapter 1",
          mangaTitle: "Active Manga",
          readAt: 4000,
        },
      },
    });

    const { result } = renderHook(() => useBookmarkReading());
    expect(result.current.groupedHistory.length).toBe(1);
    expect(result.current.groupedHistory[0].mangaId).toBe("active-manga");
  });
  it("deduplicates verified multi-source history in presentation but preserves both original cursors", () => {
    const time = new Date().toISOString();
    useLibraryStore.setState({ items: {
      a: { id: "a", sourceId: "shinigami", mangaId: "work-a", title: "Work", addedAt: time, updatedAt: time,
        linkedSources: [{ sourceId: "asurascans", mangaId: "work-b", matchConfidence: "CONFIRMED", addedAt: 1 }] },
      b: { id: "b", sourceId: "asurascans", mangaId: "work-b", title: "Work", addedAt: time, updatedAt: time },
    } });
    useHistoryStore.setState({ items: {
      first: { sourceId: "shinigami", mangaId: "work-a", mangaTitle: "Work", chapterId: "a-10", chapterTitle: "Chapter 10", readAt: 10 },
      second: { sourceId: "asurascans", mangaId: "work-b", mangaTitle: "Work", chapterId: "b-12", chapterTitle: "Chapter 12", readAt: 20 },
    } });
    const { result } = renderHook(() => useBookmarkReading());
    expect(result.current.groupedHistory).toHaveLength(1);
    expect(result.current.groupedHistory[0].chapters).toHaveLength(2);
    expect(result.current.groupedHistory[0].sourceId).toBe("asurascans");
    expect(result.current.groupedHistory[0].preferenceKey).toBe("a");
    expect(Object.keys(useHistoryStore.getState().items)).toHaveLength(2);
  });

  it("groups verified history-only Damn Reincarnation sources and preserves season 2 separately", () => {
    const time = new Date().toISOString();
    useLibraryStore.setState({ items: {
      a: { id: "a", sourceId: "komiku-ii", mangaId: "damn-reincarnation", title: "Damn Reincarnation", addedAt: time, updatedAt: time, isBookmarked: false,
        linkedSources: [{ sourceId: "shinigami", mangaId: "damn-reincarnation", matchConfidence: "CONFIRMED", addedAt: 1 }] },
    } });
    useHistoryStore.setState({ items: {
      first: { sourceId: "komiku-ii", mangaId: "damn-reincarnation", mangaTitle: "Damn Reincarnation", chapterId: "81", chapterTitle: "Chapter 81", progressPercent: 100, readAt: 10 },
      second: { sourceId: "shinigami", mangaId: "damn-reincarnation", mangaTitle: "Damn Reincarnation", chapterId: "season-end", chapterTitle: "SEASON 2 END", progressPercent: 99, readAt: 20 },
      sequel: { sourceId: "komiku-ii", mangaId: "damn-reincarnation-2", mangaTitle: "Damn Reincarnation 2", chapterId: "1", chapterTitle: "Chapter 1", readAt: 30 },
    } });
    const { result } = renderHook(() => useBookmarkReading());
    expect(result.current.groupedHistory).toHaveLength(2);
    expect(result.current.groupedHistory.find(group => group.mangaTitle === "Damn Reincarnation")?.chapters).toHaveLength(2);
    expect(result.current.groupedHistory.find(group => group.mangaTitle === "Damn Reincarnation 2")?.chapters).toHaveLength(1);
    expect(Object.keys(useHistoryStore.getState().items)).toHaveLength(3);
  });

  it("never groups history from an unconfirmed, high-confidence-only link", () => {
    const time = new Date().toISOString();
    useLibraryStore.setState({ items: {
      a: { id: "a", sourceId: "shinigami", mangaId: "work-a", title: "Work", addedAt: time, updatedAt: time,
        linkedSources: [{ sourceId: "asurascans", mangaId: "work-b", matchConfidence: "HIGH_CONFIDENCE", addedAt: 1 }] },
    } });
    useHistoryStore.setState({ items: {
      first: { sourceId: "shinigami", mangaId: "work-a", mangaTitle: "Work", chapterId: "a-10", chapterTitle: "Chapter 10", readAt: 10 },
      second: { sourceId: "asurascans", mangaId: "work-b", mangaTitle: "Work", chapterId: "b-12", chapterTitle: "Chapter 12", readAt: 20 },
    } });
    const { result } = renderHook(() => useBookmarkReading());
    expect(result.current.groupedHistory).toHaveLength(2);
  });

  it("groups Komiku II legacy IDs with their compound ID and retains raw cursors", () => {
    const mangaTitle = "Legend of Star General";
    useHistoryStore.setState({ items: {
      slug: { sourceId: "komiku-ii", mangaId: "legend-of-star-general", mangaTitle, chapterId: "45959::1", readAt: 10 },
      numeric: { sourceId: "komiku-ii", mangaId: "45959", mangaTitle, chapterId: "45959::2", readAt: 20 },
      compound: { sourceId: "komiku-ii", mangaId: "45959::legend-of-star-general", mangaTitle, chapterId: "45959::3", readAt: 30 },
      unrelated: { sourceId: "komiku-ii", mangaId: "999::another-work", mangaTitle, chapterId: "999::4", readAt: 40 },
    } });

    const { result } = renderHook(() => useBookmarkReading());
    expect(result.current.groupedHistory).toHaveLength(2);
    expect(result.current.groupedHistory[1].chapters.map(chapter => chapter.mangaId)).toEqual([
      "45959::legend-of-star-general", "45959", "legend-of-star-general",
    ]);
    expect(Object.keys(useHistoryStore.getState().items)).toHaveLength(4);
  });

  it("leaves an ambiguous Komiku II slug separate from conflicting compound IDs", () => {
    const shared = { sourceId: "komiku-ii", mangaTitle: "Work", readAt: 10 };
    useHistoryStore.setState({ items: {
      slug: { ...shared, mangaId: "work", chapterId: "1" },
      first: { ...shared, mangaId: "101::work", chapterId: "101::1" },
      second: { ...shared, mangaId: "102::work", chapterId: "102::1" },
    } });

    const { result } = renderHook(() => useBookmarkReading());
    expect(result.current.groupedHistory).toHaveLength(3);
  });

  it("does not resurrect a hidden adult chapter through safe canonical grouping", () => {
    const now = "2026-11-23T00:00:00.000Z";
    useSettingsStore.setState({ hideNsfw: true });
    useLibraryStore.setState({ items: {
      a: { id: "a", sourceId: "mangadex", mangaId: "safe", title: "Work", addedAt: now, updatedAt: now,
        isNsfw: false, linkedSources: [
          { sourceId: "komiku", mangaId: "adult", matchConfidence: "CONFIRMED", addedAt: 1 },
        ] },
      b: { id: "b", sourceId: "komiku", mangaId: "adult", title: "Work", addedAt: now, updatedAt: now, isNsfw: true },
    } });
    useHistoryStore.setState({ items: {
      a: { sourceId: "mangadex", mangaId: "safe", mangaTitle: "Work", chapterId: "ch1", readAt: 10 },
      b: { sourceId: "komiku", mangaId: "adult", mangaTitle: "Work", chapterId: "ch2", readAt: 20 },
    } });
    const { result } = renderHook(() => useBookmarkReading());
    expect(result.current.groupedHistory).toHaveLength(1);
    expect(result.current.groupedHistory[0].chapters).toHaveLength(1);
    expect(result.current.groupedHistory[0].chapters[0].sourceId).toBe("mangadex");
    expect(Object.keys(useHistoryStore.getState().items)).toHaveLength(2);
  });

});
