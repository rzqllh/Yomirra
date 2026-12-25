import * as React from "react";
import { noteCompletedChapter } from "@/shared/lib/bookmark-suggestion";
import { canCompleteChapter } from "@/shared/lib/chapter-completion";
import { useReadingTimer } from "@/features/reader/hooks/use-reading-timer";
import { isIncognito } from "@/shared/store/incognito-store";
import { useHistoryStore, type HistoryItem } from "@/shared/store/history-store";
import {
  useReaderStore,
  type ReaderPageNavigation,
} from "@/shared/store/reader-store";
import type { PageItem } from "@/shared/types/source";

export interface RestoredSessionTarget {
  hasSavedPosition: boolean;
  slotIndex: number;
  pageIndex: number;
}

/**
 * Map a persisted real pageIndex (PageItem.index) to the corresponding 0-based slot in pages.
 */
export function resolveSlotFromPageIndex(
  pages: ReadonlyArray<Pick<PageItem, "index">>,
  pageIndex: number
): number {
  if (pages.length === 0) return 0;
  const matched = pages.findIndex((page) => page.index === pageIndex);
  if (matched >= 0) return matched;
  return Math.max(0, Math.min(pageIndex, pages.length - 1));
}

/**
 * Map a 0-based display/virtual slot index to the underlying PageItem.index.
 */
export function resolvePageIndexFromSlot(
  pages: ReadonlyArray<Pick<PageItem, "index">>,
  slotIndex: number
): number {
  if (pages.length === 0) return 0;
  const clamped = Math.max(0, Math.min(slotIndex, pages.length - 1));
  return pages[clamped]?.index ?? clamped;
}

/**
 * Resolve restoration target for the active chapter without conflating virtualizer/slot positions with real pageIndex values.
 */
export function resolveRestoredSessionTarget(
  historyItem: HistoryItem | undefined,
  chapterId: string,
  pages: ReadonlyArray<Pick<PageItem, "index">>
): RestoredSessionTarget {
  if (
    historyItem &&
    historyItem.chapterId === chapterId &&
    typeof historyItem.pageIndex === "number"
  ) {
    const slotIndex = resolveSlotFromPageIndex(pages, historyItem.pageIndex);
    const pageIndex = resolvePageIndexFromSlot(pages, slotIndex);
    return {
      hasSavedPosition: true,
      slotIndex,
      pageIndex,
    };
  }

  return {
    hasSavedPosition: false,
    slotIndex: 0,
    pageIndex: pages[0]?.index ?? 0,
  };
}

export interface UseReaderSessionOptions {
  sourceId: string;
  mangaId: string;
  chapterId: string;
  pages: PageItem[];
  nextChapterId?: string;
}

export function useReaderSession({
  sourceId,
  mangaId,
  chapterId,
  pages,
  nextChapterId,
}: UseReaderSessionOptions) {
  useReadingTimer();

  const saveProgress = useHistoryStore((state) => state.saveProgress);
  const markChapterProgress = useHistoryStore(
    (state) => state.markChapterProgress
  );
  const hasHydrated = useHistoryStore((state) => state._hasHydrated);
  const historyItem = useHistoryStore((state) => {
    const id = `${sourceId}::${mangaId}::${chapterId}`;
    return state.items[id] || state.getLatestForManga(sourceId, mangaId);
  });

  const setPageNavigation = useReaderStore((state) => state.setPageNavigation);
  const setChapterCompletionHandler = useReaderStore(
    (state) => state.setChapterCompletionHandler
  );
  const clearChapterCompletionHandler = useReaderStore(
    (state) => state.clearChapterCompletionHandler
  );

  const navigationKey = `${sourceId}::${mangaId}::${chapterId}`;
  const totalPages = pages.length;
  const lastPageIndex =
    pages.length > 0 ? (pages[pages.length - 1]?.index ?? pages.length - 1) : 0;

  const isStoreReady =
    hasHydrated ||
    (useHistoryStore.persist?.hasHydrated
      ? useHistoryStore.persist.hasHydrated()
      : false) ||
    Boolean(historyItem);

  const loadedPositionsRef = React.useRef<Set<number>>(new Set());
  const failedPageIndicesRef = React.useRef<Set<number>>(new Set());
  const [failedPageIndices, setFailedPageIndices] = React.useState<Set<number>>(
    () => new Set()
  );
  const [decodeVersion, setDecodeVersion] = React.useState(0);
  const hasMarkedCompletionRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    loadedPositionsRef.current = new Set();
    failedPageIndicesRef.current = new Set();
    setFailedPageIndices(new Set());
  }, [pages, chapterId]);

  const resetLoadedPositions = React.useCallback(() => {
    loadedPositionsRef.current = new Set();
  }, []);

  const markPageLoaded = React.useCallback(
    (pageIndex: number, slotIndex: number) => {
      if (!isIncognito()) loadedPositionsRef.current.add(slotIndex);
      if (failedPageIndicesRef.current.has(pageIndex)) {
        const next = new Set(failedPageIndicesRef.current);
        next.delete(pageIndex);
        failedPageIndicesRef.current = next;
        setFailedPageIndices(next);
      }
      setDecodeVersion((version) => version + 1);
    },
    []
  );

  const markPageFailed = React.useCallback(
    (pageIndex: number, slotIndex: number) => {
      loadedPositionsRef.current.delete(slotIndex);
      if (!failedPageIndicesRef.current.has(pageIndex)) {
        const next = new Set(failedPageIndicesRef.current);
        next.add(pageIndex);
        failedPageIndicesRef.current = next;
        setFailedPageIndices(next);
      }
      setDecodeVersion((version) => version + 1);
    },
    []
  );

  const clearFailedPages = React.useCallback(() => {
    failedPageIndicesRef.current = new Set();
    setFailedPageIndices(new Set());
  }, []);

  const canCompleteChapterNow = React.useCallback(
    () =>
      canCompleteChapter(
        pages,
        loadedPositionsRef.current,
        failedPageIndicesRef.current
      ),
    [pages]
  );

  const completeChapter = React.useCallback(() => {
    if (isIncognito() || !canCompleteChapterNow()) return false;
    markChapterProgress(
      sourceId,
      mangaId,
      chapterId,
      lastPageIndex,
      pages.length,
      100
    );
    noteCompletedChapter(sourceId, mangaId, chapterId);
    return true;
  }, [
    canCompleteChapterNow,
    markChapterProgress,
    sourceId,
    mangaId,
    chapterId,
    lastPageIndex,
    pages.length,
  ]);

  const recordNaturalEndReached = React.useCallback(() => {
    if (isIncognito() || !canCompleteChapterNow()) return false;
    if (hasMarkedCompletionRef.current === chapterId) return false;
    hasMarkedCompletionRef.current = chapterId;
    noteCompletedChapter(sourceId, mangaId, chapterId);
    if (!nextChapterId) {
      markChapterProgress(
        sourceId,
        mangaId,
        chapterId,
        lastPageIndex,
        pages.length,
        100
      );
    }
    return true;
  }, [
    canCompleteChapterNow,
    chapterId,
    sourceId,
    mangaId,
    nextChapterId,
    markChapterProgress,
    lastPageIndex,
    pages.length,
  ]);

  React.useEffect(() => {
    setChapterCompletionHandler({
      key: navigationKey,
      tryComplete: () => {
        completeChapter();
      },
    });
  }, [navigationKey, completeChapter, setChapterCompletionHandler]);

  React.useEffect(
    () => () => {
      clearChapterCompletionHandler(navigationKey);
    },
    [navigationKey, clearChapterCompletionHandler]
  );

  React.useEffect(
    () => () => {
      if (useReaderStore.getState().pageNavigation?.key === navigationKey) {
        setPageNavigation(null);
      }
    },
    [navigationKey, setPageNavigation]
  );

  const publishPageNavigation = React.useCallback(
    (navigation: ReaderPageNavigation) => {
      setPageNavigation(navigation);
    },
    [setPageNavigation]
  );

  const savePageProgress = React.useCallback(
    (pageIndex: number, pageOffset?: number | null) => {
      if (isIncognito()) return;
      saveProgress(sourceId, mangaId, chapterId, pageIndex, pageOffset);
    },
    [saveProgress, sourceId, mangaId, chapterId]
  );

  return {
    navigationKey,
    totalPages,
    lastPageIndex,
    historyItem,
    isStoreReady,
    saveProgress,
    savePageProgress,
    markChapterProgress,
    loadedPositionsRef,
    failedPageIndices,
    decodeVersion,
    resetLoadedPositions,
    markPageLoaded,
    markPageFailed,
    clearFailedPages,
    canCompleteChapterNow,
    completeChapter,
    recordNaturalEndReached,
    publishPageNavigation,
  };
}
