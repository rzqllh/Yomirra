import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useReaderSession } from "@/features/reader/hooks/use-reader-session";
import { useReadingTimer } from "@/features/reader/hooks/use-reading-timer";
import { bookmarkSuggestionKey, dismissBookmarkSuggestion, noteCompletedChapter, takeBookmarkSuggestion } from "@/shared/lib/bookmark-suggestion";
import { useHistoryStore } from "../history-store";
import { useReaderStore } from "../reader-store";
import { useSourceQualityStore } from "../source-quality-store";
import { useStatsStore } from "../stats-store";
import { isIncognito, setIncognito } from "../incognito-store";

const item = { sourceId: "s", mangaId: "m", mangaTitle: "Komik", chapterId: "c", readAt: Date.now() };
const suggestion = bookmarkSuggestionKey("s", "m");

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  setIncognito(false);
  localStorage.removeItem(suggestion);
  useStatsStore.getState().clearStats();
  useHistoryStore.setState({ items: {} });
});

describe("incognito reading", () => {
  it("skips persistence for visits, progress, completions, stats and title evidence", () => {
    useHistoryStore.getState().upsertHistory(item);
    const history = useHistoryStore.getState();
    const quality = useSourceQualityStore.getState();
    setIncognito(true);
    const write = vi.spyOn(Storage.prototype, "setItem");
    history.upsertHistory({ ...item, chapterId: "other" });
    history.markChapterProgress("s", "m", "c", 5, 5, 100);
    history.saveProgress("s", "m", "c", 3, 35, 0.6);
    history.saveProgress("s", "m", "c", 2, null);
    useStatsStore.getState().addReadingTime(500);
    quality.record("s", "m", { key: "c", at: Date.now(), ms: 5, ok: true, kind: "image" });
    quality.recordChapters("s", "m", []);
    expect(useHistoryStore.getState()).toBe(history);
    expect(useSourceQualityStore.getState()).toBe(quality);
    expect(useStatsStore.getState().totalReadingTimeMs).toBe(0);
    expect(write).not.toHaveBeenCalled();
  });

  it("never adds, consumes or dismisses bookmark recommendations", () => {
    const saved = JSON.stringify({ chapters: ["1", "2", "3", "4"], offered: false });
    localStorage.setItem(suggestion, saved);
    setIncognito(true);
    noteCompletedChapter("s", "m", "5");
    dismissBookmarkSuggestion("s", "m");
    expect(takeBookmarkSuggestion("s", "m")).toBe(false);
    expect(localStorage.getItem(suggestion)).toBe(saved);
    setIncognito(false);
    expect(takeBookmarkSuggestion("s", "m")).toBe(true);
  });

  it("excludes private decodes from both completion callbacks, including next chapter", () => {
    const pages = [{ index: 1, url: "/one" }];
    useHistoryStore.getState().upsertHistory(item);
    setIncognito(true);
    const { result, unmount } = renderHook(() => useReaderSession({ ...item, pages }));
    act(() => {
      result.current.markPageLoaded(1, 0);
      result.current.savePageProgress(1, null);
      useReaderStore.getState().chapterCompletionHandler?.tryComplete();
    });
    expect(result.current.recordNaturalEndReached()).toBe(false);
    setIncognito(false);
    expect(result.current.completeChapter()).toBe(false);
    expect(useHistoryStore.getState().items["s::m::c"].pageIndex).toBeUndefined();
    expect(localStorage.getItem(suggestion)).toBeNull();
    act(() => { result.current.markPageLoaded(1, 0); result.current.completeChapter(); });
    expect(useHistoryStore.getState().items["s::m::c"].progressPercent).toBe(100);
    unmount();
  });

  it("restarts elapsed time at opt-in even across unload and visibility events", () => {
    vi.useFakeTimers();
    setIncognito(true);
    const { unmount } = renderHook(() => useReadingTimer());
    vi.advanceTimersByTime(20_000);
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(500);
    window.dispatchEvent(new Event("beforeunload"));
    expect(useStatsStore.getState().totalReadingTimeMs).toBe(0);
    setIncognito(false);
    vi.advanceTimersByTime(2000);
    unmount();
    expect(useStatsStore.getState().totalReadingTimeMs).toBe(2000);
  });

  it("observes changes in another tab and stays private if storage denies writes", () => {
    localStorage.setItem("yomirra-incognito", "1");
    window.dispatchEvent(new StorageEvent("storage", { key: "yomirra-incognito" }));
    expect(isIncognito()).toBe(true);
    setIncognito(false);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("denied"); });
    expect(setIncognito(true)).toBe(false);
    expect(isIncognito()).toBe(true);
  });
});
