import { renderHook, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  resolvePageIndexFromSlot,
  resolveRestoredSessionTarget,
  resolveSlotFromPageIndex,
  useReaderSession,
} from "../use-reader-session";
import { useHistoryStore, type HistoryItem } from "@/shared/store/history-store";
import { useReaderStore } from "@/shared/store/reader-store";
import type { PageItem } from "@/shared/types/source";

const noteCompletedChapterMock = vi.hoisted(() => vi.fn());

vi.mock("@/shared/lib/bookmark-suggestion", () => ({
  noteCompletedChapter: noteCompletedChapterMock,
}));

describe("useReaderSession helpers & hook", () => {
  const sparsePages: PageItem[] = [
    { index: 10, url: "https://example.com/10.jpg" },
    { index: 20, url: "https://example.com/20.jpg" },
    { index: 30, url: "https://example.com/30.jpg" },
  ];

  const baseHistoryItem: HistoryItem = {
    sourceId: "src1",
    mangaId: "manga1",
    chapterId: "ch1",
    mangaTitle: "Manga 1",
    readAt: 1_700_000_000_000,
    pageIndex: 0,
    totalPages: 3,
    progressPercent: 0,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    useHistoryStore.setState({
      _hasHydrated: true,
      items: {
        "src1::manga1::ch1": baseHistoryItem,
      },
    });
    useReaderStore.setState({
      pageNavigation: null,
      chapterCompletionHandler: null,
    });
  });

  describe("slot / pageIndex mapping", () => {
    it("maps sparse PageItem.index values to 0-based virtual slots and back", () => {
      expect(resolveSlotFromPageIndex(sparsePages, 10)).toBe(0);
      expect(resolveSlotFromPageIndex(sparsePages, 20)).toBe(1);
      expect(resolveSlotFromPageIndex(sparsePages, 30)).toBe(2);

      expect(resolvePageIndexFromSlot(sparsePages, 0)).toBe(10);
      expect(resolvePageIndexFromSlot(sparsePages, 1)).toBe(20);
      expect(resolvePageIndexFromSlot(sparsePages, 2)).toBe(30);
    });

    it("clamps missing indices and empty page arrays safely", () => {
      expect(resolveSlotFromPageIndex([], 5)).toBe(0);
      expect(resolvePageIndexFromSlot([], 5)).toBe(0);
      expect(resolveSlotFromPageIndex(sparsePages, 99)).toBe(2);
      expect(resolvePageIndexFromSlot(sparsePages, -3)).toBe(10);
      expect(resolvePageIndexFromSlot(sparsePages, 99)).toBe(30);
    });

    it("resolves saved restoration target without conflating virtual slot and real pageIndex", () => {
      const restored = resolveRestoredSessionTarget(
        { ...baseHistoryItem, pageIndex: 20 },
        "ch1",
        sparsePages
      );
      expect(restored).toEqual({
        hasSavedPosition: true,
        slotIndex: 1,
        pageIndex: 20,
      });

      const mismatchedChapter = resolveRestoredSessionTarget(
        { ...baseHistoryItem, chapterId: "ch0", pageIndex: 20 },
        "ch1",
        sparsePages
      );
      expect(mismatchedChapter).toEqual({
        hasSavedPosition: false,
        slotIndex: 0,
        pageIndex: 10,
      });
    });
  });

  describe("useReaderSession hook", () => {
    it("D-010: gates chapterCompletionHandler via canCompleteChapter and saves real lastPageIndex on completion", () => {
      const twoSparsePages: PageItem[] = [
        { index: 10, url: "https://example.com/10.jpg" },
        { index: 20, url: "https://example.com/20.jpg" },
      ];

      const { result, unmount } = renderHook(() =>
        useReaderSession({
          sourceId: "src1",
          mangaId: "manga1",
          chapterId: "ch1",
          pages: twoSparsePages,
          nextChapterId: "ch2",
        })
      );

      expect(result.current.lastPageIndex).toBe(20);
      expect(result.current.canCompleteChapterNow()).toBe(false);

      // Load slot 0 only -> handler refuses completion
      act(() => {
        result.current.markPageLoaded(10, 0);
      });
      expect(result.current.canCompleteChapterNow()).toBe(false);
      act(() => {
        useReaderStore.getState().chapterCompletionHandler?.tryComplete();
      });
      expect(
        useHistoryStore.getState().items["src1::manga1::ch1"]?.progressPercent
      ).toBe(0);

      // Mark slot 1 failed -> still blocked and exposed in failedPageIndices
      act(() => {
        result.current.markPageFailed(20, 1);
      });
      expect(result.current.failedPageIndices.has(20)).toBe(true);
      expect(result.current.canCompleteChapterNow()).toBe(false);

      // Recover slot 1 -> allowed to complete using real lastPageIndex (20)
      act(() => {
        result.current.markPageLoaded(20, 1);
      });
      expect(result.current.failedPageIndices.size).toBe(0);
      expect(result.current.canCompleteChapterNow()).toBe(true);

      act(() => {
        useReaderStore.getState().chapterCompletionHandler?.tryComplete();
      });

      const updated = useHistoryStore.getState().items["src1::manga1::ch1"];
      expect(updated?.progressPercent).toBe(100);
      expect(updated?.pageIndex).toBe(20);
      expect(noteCompletedChapterMock).toHaveBeenCalledWith(
        "src1",
        "manga1",
        "ch1"
      );

      unmount();
      expect(useReaderStore.getState().chapterCompletionHandler).toBeNull();
    });

    it("deduplicates recordNaturalEndReached and respects nextChapterId distinction", () => {
      const pages: PageItem[] = [{ index: 10, url: "https://example.com/10.jpg" }];

      // Without nextChapterId -> marks 100% and notifies once
      const { result, unmount } = renderHook(() =>
        useReaderSession({
          sourceId: "src1",
          mangaId: "manga1",
          chapterId: "ch1",
          pages,
        })
      );

      act(() => {
        result.current.markPageLoaded(10, 0);
      });

      let firstCall = false;
      let secondCall = false;
      act(() => {
        firstCall = result.current.recordNaturalEndReached();
        secondCall = result.current.recordNaturalEndReached();
      });

      expect(firstCall).toBe(true);
      expect(secondCall).toBe(false);
      expect(noteCompletedChapterMock).toHaveBeenCalledTimes(1);
      expect(
        useHistoryStore.getState().items["src1::manga1::ch1"]?.progressPercent
      ).toBe(100);

      unmount();
    });

    it("publishes and cleans up pageNavigation and saves progress using real pageIndex", () => {
      const { result, unmount } = renderHook(() =>
        useReaderSession({
          sourceId: "src1",
          mangaId: "manga1",
          chapterId: "ch1",
          pages: sparsePages,
        })
      );

      const seekSpy = vi.fn();
      act(() => {
        result.current.publishPageNavigation({
          key: result.current.navigationKey,
          index: 1,
          total: 3,
          seek: seekSpy,
          mode: "continuous",
          progress: 50,
        });
        result.current.savePageProgress(20, 125);
      });

      expect(useReaderStore.getState().pageNavigation?.key).toBe(
        "src1::manga1::ch1"
      );
      expect(useReaderStore.getState().pageNavigation?.index).toBe(1);
      const saved = useHistoryStore.getState().items["src1::manga1::ch1"];
      expect(saved?.pageIndex).toBe(20);
      expect(saved?.pageOffset).toBe(125);

      unmount();
      expect(useReaderStore.getState().pageNavigation).toBeNull();
    });

    it("clears failed pages on explicit refresh reset", () => {
      const { result } = renderHook(() =>
        useReaderSession({
          sourceId: "src1",
          mangaId: "manga1",
          chapterId: "ch1",
          pages: sparsePages,
        })
      );

      act(() => {
        result.current.markPageFailed(20, 1);
      });
      expect(result.current.failedPageIndices.has(20)).toBe(true);

      act(() => {
        result.current.clearFailedPages();
      });
      expect(result.current.failedPageIndices.size).toBe(0);
    });
  });
});
