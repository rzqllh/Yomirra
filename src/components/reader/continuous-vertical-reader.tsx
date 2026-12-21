import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useScroll, useMotionValueEvent } from "motion/react"
import { useReaderStore, useEffectiveReaderPreferences } from "@/shared/store/reader-store"
import { useSettingsStore } from "@/shared/store/settings-store"
import { isIncognito } from "@/shared/store/incognito-store"
import { PageItem } from "@/shared/types/source"
import { getMangaDetailHref } from "@/shared/lib/routes"
import { getReaderChapterHref } from "./reader-navigation"
import { ReaderImage } from "./reader-image"
import { Chapter } from "@/shared/types/source"
import { useDownloadStore } from "@/shared/store/download-store"
import { getOfflineImageUrl } from "@/shared/utils/download-helpers"
import { toast } from "sonner"
import { useQueryClient } from "@tanstack/react-query"
import { useWindowVirtualizer } from "@tanstack/react-virtual"
import { useReaderScroll } from "@/shared/hooks/use-reader-scroll"
import { measureScrollAnchor, restoreScrollAnchor, validRatio } from "@/shared/lib/reader/scroll-anchor"
import {
  resolvePageIndexFromSlot,
  resolveRestoredSessionTarget,
  resolveSlotFromPageIndex,
  useReaderSession,
} from "@/shared/hooks/use-reader-session"
import { CaretLeft, CaretRight, Flag, BookOpen } from "@phosphor-icons/react"
import { ReportSheet } from "@/components/shared/report-sheet"
import { Button } from "@/components/ui/button"
import { cn } from "@/shared/utils/cn"
import { beginNavigationIntent } from "@/shared/lib/navigation-intent"
import {
  advanceReaderReveal,
  getReaderLookAheadWindow,
  getReaderPageLoadState,
  preloadTarget,
  estimateVerticalPageSize,
} from "@/shared/lib/reader-load-order"

export type StreamItem = { type: "image"; chapterId: string; pageIndex: number; url: string; index: number; width?: number; height?: number };

interface ContinuousVerticalReaderProps {
  sourceId: string;
  mangaId: string;
  mangaTitle?: string;
  chapterId: string;
  chapterTitle?: string;
  pages: PageItem[];
  chapters?: Chapter[];
  prevChapterId?: string;
  nextChapterId?: string;
  nextWarning?: React.ReactNode;
  onOpenAlternateSource?: () => void;
  onRefreshChapter?: () => Promise<PageItem[] | null>;
  onCurrentChapterImageFailure?: () => void;
  returnTo?: string;
}

function VirtualPageRow({
  virtualIndex,
  pageIndex,
  start,
  pageGap,
  onRegisterElement,
  children,
}: {
  virtualIndex: number;
  pageIndex: number;
  start: number;
  pageGap: number;
  onRegisterElement: (virtualIndex: number, el: HTMLDivElement | null) => void;
  children: React.ReactNode;
}) {
  const refCallback = React.useCallback(
    (el: HTMLDivElement | null) => {
      onRegisterElement(virtualIndex, el);
    },
    [onRegisterElement, virtualIndex],
  );

  return (
    <div
      data-index={virtualIndex}
      data-page-index={pageIndex}
      ref={refCallback}
      className="absolute top-0 left-0 w-full"
      style={{
        transform: `translateY(${start}px)`,
        paddingBottom: `${pageGap}px`,
      }}
    >
      {children}
    </div>
  );
}

export function ContinuousVerticalReader({
  sourceId,
  mangaId,
  mangaTitle,
  chapterId,
  chapterTitle = "Chapter",
  pages,
  chapters,
  prevChapterId: _prevChapterId,
  nextChapterId,
  nextWarning,
  onOpenAlternateSource,
  onRefreshChapter,
  onCurrentChapterImageFailure,
  returnTo,
}: ContinuousVerticalReaderProps) {
  const warningId = React.useId();
  const toggleOverlay = useReaderStore(state => state.toggleOverlay);
  const router = useRouter()
  const detailHref = getMangaDetailHref(sourceId, mangaId, returnTo)
  const preferences = useEffectiveReaderPreferences(sourceId, mangaId)
  const { dataSaver } = useSettingsStore()
  const isDownloaded = useDownloadStore(state => state.isDownloaded(sourceId, mangaId, chapterId))
  const [isRestored, setIsRestored] = React.useState(false)
  const isRestoredRef = React.useRef(isRestored);
  React.useLayoutEffect(() => {
    isRestoredRef.current = isRestored;
  }, [isRestored]);
  const [isReportOpen, setIsReportOpen] = React.useState(false)
  const [reportPageIndex, setReportPageIndex] = React.useState<number | undefined>(undefined)

  const pointerStartRef = React.useRef<{ id:number; x: number; y: number; time: number; scrollY:number } | null>(null);

  const handlePointerDown = React.useCallback((e: React.PointerEvent) => {
    pointerStartRef.current=null;
    if (!e.isPrimary || e.button !== 0 || (e.target instanceof Element && e.target.closest("button,a,input,select,textarea,[data-interactive=true],[role=button],[role=dialog],[data-reader-end-controls]"))) return;
    pointerStartRef.current = { id:e.pointerId,x: e.clientX, y: e.clientY, time: Date.now(),scrollY:window.scrollY };
  }, []);

  const handlePointerUp = React.useCallback((e: React.PointerEvent) => {
    if (!pointerStartRef.current) return;
    const start = pointerStartRef.current;
    pointerStartRef.current = null;

    const dx = Math.abs(e.clientX - start.x);
    const dy = Math.abs(e.clientY - start.y);
    const dt = Date.now() - start.time;

    // Must be a tap without drag/scroll movement
    if (start.id!==e.pointerId||!e.isPrimary||dx > 10 || dy > 10 || dt > 350||Math.abs(window.scrollY-start.scrollY)>10) return;

    // Check if target is an interactive element
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, a, input, select, textarea, [data-interactive='true'], [role='button'], [role='dialog'], [data-reader-end-controls]")) {
      return;
    }

    const width = window.innerWidth;
    const xRatio = e.clientX / width;

    // MangaDex Standard: 30% left (scroll up 85vh), 40% center (toggle controls), 30% right (scroll down 85vh)
    if (xRatio < 0.3) {
      window.scrollBy({ top: -window.innerHeight * 0.85, behavior: "smooth" });
    } else if (xRatio > 0.7) {
      window.scrollBy({ top: window.innerHeight * 0.85, behavior: "smooth" });
    } else {
      toggleOverlay();
    }
  }, [toggleOverlay]);


  const queryClient = useQueryClient()

  const [currentPages, setCurrentPages] = React.useState<PageItem[]>(pages);
  React.useEffect(() => {
    setCurrentPages(pages);
  }, [pages]);

  const {
    navigationKey,
    totalPages,
    lastPageIndex,
    historyItem,
    isStoreReady,
    saveProgress,
    failedPageIndices,
    decodeVersion,
    resetLoadedPositions,
    markPageLoaded,
    markPageFailed,
    completeChapter,
    recordNaturalEndReached,
    publishPageNavigation,
  } = useReaderSession({
    sourceId,
    mangaId,
    chapterId,
    pages: currentPages,
    nextChapterId,
  });

  const [activePageIndex, setActivePageIndex] = React.useState<number>(
    () => pages[0]?.index ?? 0
  );
  React.useEffect(() => {
    if (currentPages.length === 0) return;
    if (!currentPages.some((page) => page.index === activePageIndex)) {
      setActivePageIndex(currentPages[0].index);
    }
  }, [currentPages, activePageIndex]);

  const activeSlot = React.useMemo(
    () => resolveSlotFromPageIndex(currentPages, activePageIndex),
    [currentPages, activePageIndex]
  );

  const settledPositionsRef = React.useRef<Set<number>>(new Set());
  const [queueStartIndex, setQueueStartIndex] = React.useState(0);
  const [revealedThrough, setRevealedThrough] = React.useState(-1);
  const lookAheadWindow = React.useMemo(
    () => getReaderLookAheadWindow(preferences.preloadIntensity, dataSaver, totalPages),
    [preferences.preloadIntensity, dataSaver, totalPages]
  );

  const resetLoadQueue = React.useCallback((startIndex = 0) => {
    settledPositionsRef.current = new Set();
    resetLoadedPositions();
    setQueueStartIndex(startIndex);
    setRevealedThrough(startIndex - 1);
  }, [resetLoadedPositions]);

  React.useEffect(() => {
    resetLoadQueue(0);
  }, [chapterId, resetLoadQueue]);

  const markPositionSettled = React.useCallback((virtualIndex: number) => {
    settledPositionsRef.current.add(virtualIndex);
    setRevealedThrough((current) =>
      advanceReaderReveal(
        settledPositionsRef.current,
        current,
        totalPages
      )
    );
  }, [totalPages]);

  const handleImageLoad = React.useCallback((pageIndex: number, virtualIndex: number) => {
    markPageLoaded(pageIndex, virtualIndex);
    markPositionSettled(virtualIndex);
  }, [markPageLoaded, markPositionSettled]);

  const handlePermanentFailure = React.useCallback((pageIndex: number, virtualIndex: number) => {
    markPageFailed(pageIndex, virtualIndex);
    markPositionSettled(virtualIndex);
  }, [markPageFailed, markPositionSettled]);

  const streamItems = React.useMemo<StreamItem[]>(() => {
    return currentPages.map(p => ({
      type: "image",
      chapterId: chapterId,
      pageIndex: p.index,
      url: p.url,
      index: p.index,
      width: p.width,
      height: p.height
    }));
  }, [currentPages, chapterId]);

  const comicContainerRef = React.useRef<HTMLDivElement>(null);
  const [layoutWidth,setLayoutWidth]=React.useState(0);
  const pageGap=preferences.pageGap==="none"?0:preferences.pageGap==="small"?4:16;
  React.useLayoutEffect(()=>{
    const el=comicContainerRef.current;
    if(!el)return;
    const measureWidth=()=>{const width=el.clientWidth;if(width>0)setLayoutWidth(width);};
    measureWidth();
    const observer=typeof ResizeObserver!=="undefined"?new ResizeObserver(measureWidth):null;
    observer?.observe(el);
    window.addEventListener("resize",measureWidth);
    return()=>{observer?.disconnect();window.removeEventListener("resize",measureWidth);};
  },[]);
  // Measurements from another viewport or page-gap setting are not reusable.
  const cacheKey = `yomirra-virtualizer-cache-v2-${sourceId}-${mangaId}-${chapterId}-${layoutWidth}-${pageGap}`;

  const initialCache = React.useMemo(() => {
    if (layoutWidth > 0 && typeof sessionStorage !== 'undefined') {
      const cached = sessionStorage.getItem(cacheKey);
      if (cached) {
        try {
          return JSON.parse(cached);
        } catch { }
      }
    }
    return undefined;
  }, [cacheKey,layoutWidth]);

  const virtualizer = useWindowVirtualizer({
    count: streamItems.length,
    estimateSize: index => estimateVerticalPageSize(streamItems[index],layoutWidth,pageGap),
    overscan: Math.max(3, lookAheadWindow),
    initialOffset: 0,
    ...(initialCache ? { initialMeasurementsCache: initialCache } : {}),
  });

  React.useLayoutEffect(() => {
    if (layoutWidth > 0) virtualizer.measure();
  }, [virtualizer, layoutWidth, pageGap]);

  React.useEffect(() => {
    const saveCache = () => {
      if (!isIncognito() && layoutWidth > 0 && typeof sessionStorage !== 'undefined') {
        const measurements = virtualizer.measurementsCache;
        if (measurements && measurements.length > 0) {
          sessionStorage.setItem(cacheKey, JSON.stringify(measurements));
        }
      }
    };

    window.addEventListener('beforeunload', saveCache);
    return () => {
      saveCache();
      window.removeEventListener('beforeunload', saveCache);
    };
  }, [virtualizer, cacheKey,layoutWidth]);

  const virtualItems = virtualizer.getVirtualItems();

  const firstMountedIndex = virtualItems[0]?.index;
  React.useEffect(() => {
    if (
      isRestored &&
      typeof firstMountedIndex === "number" &&
      firstMountedIndex > revealedThrough + 1
    ) {
      setQueueStartIndex(firstMountedIndex);
      setRevealedThrough((prev) => Math.max(prev, firstMountedIndex - 1));
    }
  }, [isRestored, firstMountedIndex, revealedThrough]);

  const [scrollProgress, setScrollProgress] = React.useState(0);
  const [reachedComicEnd, setReachedComicEnd] = React.useState(false);
  const comicEndSentinelRef = React.useRef<HTMLDivElement | null>(null);
  const pageObserverRef = React.useRef<IntersectionObserver | null>(null);
  const observedRowElementsRef = React.useRef<Map<number, HTMLDivElement>>(new Map());
  const centerRow = React.useRef<Element | null>(null);
  const virtualizerRef = React.useRef(virtualizer);

  React.useLayoutEffect(() => {
    virtualizerRef.current = virtualizer;
    // TanStack Virtual v3 exposes this hook on the instance, not in VirtualizerOptions.
    virtualizerRef.current.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) =>
      isRestoredRef.current && item.start < (instance.scrollOffset ?? 0);
  }, [virtualizer]);

  const registerRowElement = React.useCallback((virtualIndex: number, el: HTMLDivElement | null) => {
    const prev = observedRowElementsRef.current.get(virtualIndex);
    if (prev && prev !== el) {
      pageObserverRef.current?.unobserve(prev);
    }
    if (el) {
      observedRowElementsRef.current.set(virtualIndex, el);
      pageObserverRef.current?.observe(el);
      virtualizerRef.current.measureElement(el);
    } else {
      observedRowElementsRef.current.delete(virtualIndex);
    }
  }, []);

  React.useEffect(() => {
    setReachedComicEnd(false);
  }, [chapterId]);

  const checkComicEndReached = React.useCallback((): boolean => {
    if (typeof window === "undefined" || !comicContainerRef.current) return false;
    const rect = comicContainerRef.current.getBoundingClientRect();
    // Continuous vertical reader: content end is reached when the bottom of the comic
    // image container enters or passes the viewport (window.innerHeight + tolerance)
    const TOLERANCE_PX = 48;
    return rect.bottom <= window.innerHeight + TOLERANCE_PX;
  }, []);

  const calculateScrollProgress = React.useCallback(() => {
    if (typeof window === "undefined") return 0;
    const scrollEl = document.documentElement;
    const maxScroll = scrollEl.scrollHeight - window.innerHeight;
    if (maxScroll <= 0) return 0;
    return Math.min(100, Math.max(0, (window.scrollY / maxScroll) * 100));
  }, []);

  const seekProgress = React.useCallback((percent: number) => {
    if (typeof window === "undefined") return;
    const scrollEl = document.documentElement;
    const maxScroll = scrollEl.scrollHeight - window.innerHeight;
    if (maxScroll <= 0) return;
    const targetY = (Math.max(0, Math.min(100, percent)) / 100) * maxScroll;
    window.scrollTo({ top: targetY, behavior: "smooth" });
  }, []);

  const { scrollYProgress } = useScroll();
  useMotionValueEvent(scrollYProgress, "change", (latest) => {
    setScrollProgress(Math.min(100, Math.max(0, latest * 100)));
  });

  React.useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!isRestoredRef.current) return;
        let bestPageIndex: number | null = null;
        let bestDistance = Infinity;
        const viewportMid = typeof window !== "undefined" ? window.innerHeight / 2 : 0;

        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const rawPageIndex = entry.target.getAttribute("data-page-index");
          if (rawPageIndex === null) continue;
          const parsed = Number(rawPageIndex);
          if (Number.isNaN(parsed)) continue;
          const rect = entry.boundingClientRect;
          const distance = rect
            ? Math.abs(rect.top + rect.height / 2 - viewportMid)
            : 0;
          if (bestPageIndex === null || distance < bestDistance) {
            bestPageIndex = parsed;
            bestDistance = distance;
            centerRow.current = entry.target;
          }
        }

        if (bestPageIndex !== null) {
          setActivePageIndex(bestPageIndex);
        }
      },
      { rootMargin: "-45% 0px -45% 0px", threshold: 0 }
    );
    pageObserverRef.current = observer;
    observedRowElementsRef.current.forEach((el) => observer.observe(el));
    return () => {
      observer.disconnect();
      pageObserverRef.current = null;
    };
  }, []);

  React.useEffect(() => {
    const sentinel = comicEndSentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === "undefined") {
      if (checkComicEndReached()) {
        setReachedComicEnd(true);
      }
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const lastEntry = entries[entries.length - 1];
        if (!lastEntry) return;
        if (lastEntry.isIntersecting) {
          setReachedComicEnd(true);
          return;
        }
        const viewportBottom =
          lastEntry.rootBounds?.bottom ??
          (typeof window !== "undefined" ? window.innerHeight : 0);
        const hasMeasuredRect =
          Boolean(lastEntry.boundingClientRect) &&
          (lastEntry.boundingClientRect.height > 0 ||
            lastEntry.boundingClientRect.top !== 0);
        const isPastEnd = hasMeasuredRect
          ? lastEntry.boundingClientRect.bottom <= viewportBottom + 48
          : false;
        setReachedComicEnd(isPastEnd);
      },
      { rootMargin: "0px 0px 48px 0px", threshold: 0 }
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [checkComicEndReached, chapterId, isRestored, currentPages.length]);

  const totalVirtualSize = virtualizer.getTotalSize();
  React.useEffect(() => {
    setScrollProgress(calculateScrollProgress());
    if (typeof IntersectionObserver === "undefined" && checkComicEndReached()) {
      setReachedComicEnd(true);
    }
  }, [totalVirtualSize, calculateScrollProgress, checkComicEndReached]);

  const seekPage = React.useCallback((slotIndex: number) => {
    if (currentPages.length === 0) return;
    const targetSlot = Math.max(0, Math.min(slotIndex, currentPages.length - 1));
    const targetPageIndex = resolvePageIndexFromSlot(currentPages, targetSlot);
    setQueueStartIndex(targetSlot);
    setRevealedThrough(targetSlot - 1);
    virtualizer.scrollToIndex(targetSlot, { align: "start" });
    setActivePageIndex(targetPageIndex);
  }, [virtualizer, currentPages]);

  React.useEffect(() => {
    publishPageNavigation({
      key: navigationKey,
      index: activeSlot,
      total: totalPages,
      seek: seekPage,
      mode: "continuous",
      progress: scrollProgress,
      seekProgress,
    });
  }, [publishPageNavigation, navigationKey, activeSlot, totalPages, seekPage, scrollProgress, seekProgress]);

  React.useEffect(() => {
    if (!isRestored) return;

    const isAtEnd = currentPages.length > 1
      ? activePageIndex === lastPageIndex && reachedComicEnd
      : reachedComicEnd;

    if (isAtEnd) {
      recordNaturalEndReached();
    }
  }, [
    isRestored,
    activePageIndex,
    lastPageIndex,
    reachedComicEnd,
    decodeVersion,
    revealedThrough,
    totalVirtualSize,
    currentPages.length,
    recordNaturalEndReached,
  ]);

  const handleImageError = React.useCallback(() => { }, []);

  const readAnchor = React.useCallback((slot: number) => {
    if (typeof window === "undefined") return;
    const observed = centerRow.current;
    const rows = observedRowElementsRef.current;
    for (const row of [observed, rows.get(slot), rows.get(slot - 1), rows.get(slot + 1)]) {
      if (!row?.isConnected) continue;
      const rect = row.querySelector(".reader-page-container")?.getBoundingClientRect();
      if (!rect || rect.top > window.innerHeight / 2 || rect.bottom < window.innerHeight / 2) continue;
      return measureScrollAnchor(chapterId, Number(row.getAttribute("data-page-index")), rect, window.innerHeight);
    }
  }, [chapterId]);

  useReaderScroll({
    streamItems,
    virtualizer,
    sourceId,
    mangaId,
    chapterId,
    nextChapterId: isDownloaded ? undefined : preloadTarget(chapters, mangaId, nextChapterId),
    saveProgress,
    queryClient,
    isReadyToTrack: isRestored,
    readAnchor,
    onPageChange: setActivePageIndex,
  });

  React.useEffect(() => {
    if (isRestored) return;
    if (!isStoreReady) return;

    const restored = resolveRestoredSessionTarget(
      historyItem,
      chapterId,
      currentPages
    );

    const ratio = historyItem?.pageIndex === restored.pageIndex ? historyItem.offsetRatio : undefined;
    if (restored.hasSavedPosition && (restored.slotIndex > 0 || validRatio(ratio))) {
      if (layoutWidth <= 0) return;

      resetLoadQueue(restored.slotIndex);
      setActivePageIndex(restored.pageIndex);
      virtualizer.scrollToIndex(restored.slotIndex, { align: "start" });

      toast(`Lanjut dari gambar ${restored.slotIndex + 1}`, {
        id: "resume-reading",
        duration: 2000,
        position: "top-center",
        icon: <BookOpen size={15} weight="fill" className="text-accent shrink-0" />,
      });
      if (validRatio(ratio) && comicContainerRef.current) {
        useReaderStore.getState().setRestoringScroll(true);
        const stopRestore = restoreScrollAnchor(
          comicContainerRef.current,
          { chapterId, imageIndex: restored.pageIndex, offsetRatio: ratio },
          () => {
            useReaderStore.getState().setRestoringScroll(false);
            setIsRestored(true);
          },
          { seekTarget: () => virtualizerRef.current.scrollToIndex(restored.slotIndex, { align: "start" }) },
        );
        return () => {
          stopRestore?.();
          useReaderStore.getState().setRestoringScroll(false);
        };
      }
      useReaderStore.getState().setRestoringScroll(true);
      const frame = requestAnimationFrame(() => {
        virtualizer.scrollToIndex(restored.slotIndex, { align: "start" });
        useReaderStore.getState().setRestoringScroll(false);
        setIsRestored(true);
      });
      return () => {
        cancelAnimationFrame(frame);
        useReaderStore.getState().setRestoringScroll(false);
      };
    } else {
      setActivePageIndex(restored.pageIndex);
      if (typeof window !== "undefined") {
        window.scrollTo({ top: 0, behavior: "instant" });
      }
      setIsRestored(true);
    }
  }, [isStoreReady, historyItem, chapterId, currentPages, virtualizer, isRestored, layoutWidth, resetLoadQueue]);

  const isWebtoon = true;

  React.useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector('[role="dialog"][aria-modal="true"]')) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.tagName === "BUTTON" ||
          target.tagName === "A" ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.key === " " || e.code === "Space") {
        // Only handle if overlay isn't capturing it
        e.preventDefault();
        const scrollAmount = window.innerHeight * 0.9;
        window.scrollBy({
          top: e.shiftKey ? -scrollAmount : scrollAmount,
          behavior: 'smooth'
        });
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const handleNextChapter = React.useCallback(() => {
    if (!nextChapterId) return;

    const href = getReaderChapterHref(sourceId, mangaId, nextChapterId);
    if (!beginNavigationIntent(href, "replace")) return;

    if (isRestored) {
      completeChapter();
    }

    router.replace(href);
  }, [nextChapterId, mangaId, sourceId, router, isRestored, completeChapter]);

  const handleReport = React.useCallback((pageIdx?: number) => {
    setReportPageIndex(typeof pageIdx === "number" ? pageIdx : undefined);
    setIsReportOpen(true);
  }, []);

  return (
    <div
      data-reader-tap-owner="vertical"
      onPointerDown={handlePointerDown}
      onPointerMove={event=>{const p=pointerStartRef.current;if(p&&(Math.abs(event.clientX-p.x)>10||Math.abs(event.clientY-p.y)>10))pointerStartRef.current=null;}}
      onPointerCancel={()=>{pointerStartRef.current=null;}}
      onPointerUp={handlePointerUp}
      className="flex min-h-screen w-full flex-col items-center select-none pb-[calc(var(--safe-bottom)+180px)] bg-transparent"
    >
      <div
        ref={comicContainerRef}
        className="flex w-full max-w-4xl flex-col items-center pt-[calc(var(--mobile-header-height)+var(--safe-top))]"
        style={{
          height: `${virtualizer.getTotalSize()}px`,
          width: '100%',
          position: 'relative',
          // Virtualizer owns row-size compensation; browser anchoring must
          // not apply a second adjustment to the same virtual rows.
          overflowAnchor: 'none'
        }}
        suppressHydrationWarning
      >
        {virtualItems.map((virtualRow) => {
          const item = streamItems[virtualRow.index];
          const loadState = getReaderPageLoadState(
            virtualRow.index,
            queueStartIndex,
            revealedThrough,
            lookAheadWindow
          );
          return (
            <VirtualPageRow
              key={virtualRow.key}
              virtualIndex={virtualRow.index}
              pageIndex={item.pageIndex}
              start={virtualRow.start}
              pageGap={pageGap}
              onRegisterElement={registerRowElement}
            >
              <ReaderImage
                qualityRef={{sourceId,mangaId,chapterId:item.chapterId}}
                pageIndex={item.pageIndex}
                pageUrl={item.url}
                isWebtoon={isWebtoon}
                dataSaver={dataSaver}
                isAllowedToLoad={loadState.shouldLoad && virtualRow.index <= (virtualizer.range?.endIndex ?? activeSlot) + lookAheadWindow}
                isAllowedToReveal={loadState.shouldReveal}
                onLoadComplete={() => handleImageLoad(item.pageIndex, virtualRow.index)}
                onError={handleImageError}
                onPermanentFailure={() => {
                  handlePermanentFailure(item.pageIndex, virtualRow.index);
                  if (item.chapterId === chapterId) onCurrentChapterImageFailure?.();
                }}
                onReport={(idx) => handleReport(idx)}
                onSwitchSource={onOpenAlternateSource}
                onRefreshUrl={async () => {
                  if (onRefreshChapter) {
                    const fresh = await onRefreshChapter();
                    const replacement = fresh?.find(page => page.index === item.pageIndex);
                    if (replacement) {
                      return replacement.url;
                    }
                  }
                  return null;
                }}
                priority={virtualRow.index === queueStartIndex}
                offlineUrl={isDownloaded ? getOfflineImageUrl({ sourceId, mangaId, chapterId: item.chapterId, pageIndex: item.pageIndex }) : undefined}
                imageFit={preferences.imageFit}
                dataIndex={virtualRow.index}
                totalPages={pages.length}
                pageWidth={item.width}
                pageHeight={item.height}
              />
            </VirtualPageRow>
          );
        })}
      </div>

      <div
        ref={comicEndSentinelRef}
        data-reader-comic-end
        aria-hidden="true"
        className="h-px w-full pointer-events-none"
      />

      <div className="w-full max-w-4xl h-14 bg-gradient-to-b from-transparent via-black/20 to-transparent pointer-events-none -mt-4 relative z-10" />

      <div className="w-full max-w-70 h-px bg-gradient-to-r from-transparent via-border-subtle to-transparent my-2 relative z-10" />

      {/* End-of-chapter actions; outer Reader padding already reserves space for the dock. */}
      <div data-reader-end-controls className="w-full max-w-md mx-auto px-4 pt-4 pb-4 flex flex-col items-center gap-4 relative z-10 select-none">
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-85 max-w-full h-50 bg-accent/12 rounded-full blur-3xl pointer-events-none -z-10" />

        {/* Milestone Card Dock */}
        <div className="w-full rounded-xl bg-surface-raised/85 border border-border-glass backdrop-blur-2xl p-4 sm:p-5 flex flex-col gap-4 shadow-heavy relative">
          {/* Header Status Line */}
          <div className="flex items-center justify-between border-b border-border-subtle pb-3.5">
            <div className="flex items-center gap-2 min-w-0 pr-2">
              <span className="size-2 rounded-full bg-text-muted shrink-0" />
              <span className="text-xs font-semibold text-text-primary truncate">
                {failedPageIndices.size > 0
                  ? `${chapterTitle}: ada halaman yang gagal dimuat`
                  : `Akhir ${chapterTitle}`}
              </span>
            </div>
            <span className="text-xs font-mono text-text-muted shrink-0">
              {pages.length} halaman
            </span>
          </div>

          {nextWarning && <div id={warningId}>{nextWarning}</div>}
          <div className="flex flex-wrap items-center gap-2.5 w-full">
            {_prevChapterId && (
              <Button
                variant="outline"
                className="h-11 px-4 font-semibold text-xs sm:text-sm bg-surface-overlay hover:bg-surface-hover active:bg-surface-muted border-border-subtle text-text-secondary hover:text-text-primary flex-1 flex items-center justify-center gap-2 active:scale-98 transition-all cursor-pointer shadow-none"
                onClick={() => {
                  const href = getReaderChapterHref(sourceId, mangaId, _prevChapterId);
                  if (beginNavigationIntent(href, "replace")) router.replace(href);
                }}
              >
                <CaretLeft size={16} weight="regular" />
                <span>Sebelumnya</span>
              </Button>
            )}

            {nextChapterId ? (
              <Button
                className={cn(
                  "h-11 px-4 font-semibold text-xs sm:text-sm bg-accent hover:bg-accent-hover text-accent-on flex items-center justify-center gap-2 active:scale-98 transition-all cursor-pointer shadow-sm",
                  _prevChapterId ? "flex-1" : "w-full"
                )}
                onClick={handleNextChapter}
                aria-describedby={nextWarning ? warningId : undefined}
              >
                <span>{_prevChapterId ? "Selanjutnya" : "Lanjut chapter berikutnya"}</span>
                <CaretRight size={16} weight="regular" />
              </Button>
            ) : (
              <Button
                asChild
                className={cn(
                  "h-11 px-4 font-semibold text-xs sm:text-sm bg-accent hover:bg-accent-hover text-accent-on flex items-center justify-center gap-2 active:scale-98 transition-all shadow-sm",
                  _prevChapterId ? "flex-1" : "w-full"
                )}
              >
                <Link
                  href={detailHref}
                  replace
                  prefetch={false}
                  onClick={() => {
                    if (isRestored) {
                      completeChapter();
                    }
                  }}
                >
                  <BookOpen size={16} weight="regular" />
                  <span>Detail Komik</span>
                </Link>
              </Button>
            )}
          </div>

          <div className="flex items-center justify-center gap-3 text-xs text-text-muted pt-0.5">
            {nextChapterId && (
              <>
                <Link
                  href={detailHref}
                  replace
                  prefetch={false}
                  className="hover:text-text-primary transition-colors flex items-center gap-1.5 py-1"
                >
                  <BookOpen size={13} />
                  <span>Detail Komik</span>
                </Link>
                <span className="text-text-muted/40">·</span>
              </>
            )}

            <button
              type="button"
              onClick={() => handleReport(undefined)}
              className="hover:text-semantic-error/90 transition-colors flex items-center gap-1.5 py-1 cursor-pointer"
            >
              <Flag size={13} />
              <span>Laporkan kendala</span>
            </button>
          </div>
        </div>
      </div>

      <ReportSheet
        open={isReportOpen}
        onOpenChange={setIsReportOpen}
        context="chapter"
        subject={chapterTitle}
        sourceId={sourceId}
        mangaId={mangaId}
        mangaTitle={mangaTitle}
        chapterId={chapterId}
        chapterTitle={chapterTitle}
        pageIndex={reportPageIndex}
      />
    </div>
  )
}
