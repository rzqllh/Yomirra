import { noteCompletedChapter } from "@/shared/lib/bookmark-suggestion";
import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useReaderStore, useEffectiveReaderPreferences } from "@/shared/store/reader-store"
import { useSettingsStore } from "@/shared/store/settings-store"
import { useHistoryStore } from "@/shared/store/history-store"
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


import { useReadingTimer } from "@/shared/hooks/use-reading-timer"
import { CaretLeft, CaretRight, Flag, BookOpen } from "@phosphor-icons/react"
import { ReportSheet } from "@/components/shared/report-sheet"
import { Button } from "@/components/ui/button"
import { cn } from "@/shared/utils/cn"
import { beginNavigationIntent } from "@/shared/lib/navigation-intent"
import { canCompleteChapter } from "@/shared/lib/chapter-completion"
import {
  advanceReaderReveal,
  getReaderLookAheadWindow,
  getReaderPageLoadState,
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
  onOpenAlternateSource?: () => void;
  onRefreshChapter?: () => Promise<PageItem[] | null>;
  returnTo?: string;
}

export function ContinuousVerticalReader({
  sourceId,
  mangaId,
  mangaTitle,
  chapterId,
  chapterTitle = "Chapter",
  pages,
  chapters: _chapters,
  prevChapterId: _prevChapterId,
  nextChapterId,
  onOpenAlternateSource,
  onRefreshChapter,
  returnTo,
}: ContinuousVerticalReaderProps) {
  const [activePage, setActivePage] = React.useState(0);
  const setPageNavigation = useReaderStore(state => state.setPageNavigation);
  const toggleOverlay = useReaderStore(state => state.toggleOverlay);
  const router = useRouter()
  const detailHref = getMangaDetailHref(sourceId, mangaId, returnTo)
  const preferences = useEffectiveReaderPreferences(sourceId, mangaId)
  const { dataSaver } = useSettingsStore()
  const isDownloaded = useDownloadStore(state => state.isDownloaded(sourceId, mangaId, chapterId))
  const saveProgress = useHistoryStore(state => state.saveProgress)
  const markChapterProgress = useHistoryStore(state => state.markChapterProgress)
  const hasHydrated = useHistoryStore(state => state._hasHydrated)
  const historyItem = useHistoryStore(state => {
    const id = `${sourceId}::${mangaId}::${chapterId}`;
    return state.items[id] || state.getLatestForManga(sourceId, mangaId);
  })
  const [isRestored, setIsRestored] = React.useState(false)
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

  useReadingTimer()

  const [currentPages, setCurrentPages] = React.useState<PageItem[]>(pages);
  React.useEffect(() => {
    setCurrentPages(pages);
  }, [pages]);

  const [failedPageIndices, setFailedPageIndices] = React.useState<Set<number>>(new Set());
  const [decodeVersion, setDecodeVersion] = React.useState(0);
  const settledPageIndicesRef = React.useRef<Set<number>>(new Set());
  const loadedPositionsRef = React.useRef<Set<number>>(new Set());
  // Revalidate decodes whenever source page URLs are refreshed.
  React.useEffect(() => {
    loadedPositionsRef.current = new Set();
  }, [pages]);
  const [queueStartIndex, setQueueStartIndex] = React.useState(0);
  const [revealedThrough, setRevealedThrough] = React.useState(-1);
  const lookAheadWindow = React.useMemo(
    () => getReaderLookAheadWindow(preferences.preloadIntensity, dataSaver, currentPages.length),
    [preferences.preloadIntensity, dataSaver, currentPages.length]
  );

  const resetLoadQueue = React.useCallback((startIndex = 0) => {
    settledPageIndicesRef.current = new Set();
    loadedPositionsRef.current = new Set();
    setQueueStartIndex(startIndex);
    setRevealedThrough(startIndex - 1);
  }, []);

  React.useEffect(() => {
    resetLoadQueue(0);
  }, [chapterId, resetLoadQueue]);

  const markPageSettled = React.useCallback((virtualIndex: number) => {
    settledPageIndicesRef.current.add(virtualIndex);
    setRevealedThrough((current) =>
      advanceReaderReveal(
        settledPageIndicesRef.current,
        current,
        currentPages.length
      )
    );
  }, [currentPages.length]);

  const handleImageLoad = React.useCallback((pageIndex: number, virtualIndex: number) => {
    loadedPositionsRef.current.add(virtualIndex);
    setFailedPageIndices((prev) => {
      if (!prev.has(pageIndex)) return prev;
      const next = new Set(prev);
      next.delete(pageIndex);
      return next;
    });
    setDecodeVersion((v) => v + 1);
    markPageSettled(virtualIndex);
  }, [markPageSettled]);

  const handlePermanentFailure = React.useCallback((pageIndex: number, virtualIndex: number) => {
    loadedPositionsRef.current.delete(virtualIndex);
    setFailedPageIndices((prev) => {
      if (prev.has(pageIndex)) return prev;
      const next = new Set(prev);
      next.add(pageIndex);
      return next;
    });
    setDecodeVersion((v) => v + 1);
    markPageSettled(virtualIndex);
  }, [markPageSettled]);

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
    overscan: 3,
    initialOffset: 0,
    ...(initialCache ? { initialMeasurementsCache: initialCache } : {})
  });

  // Recompute unmounted rows and invalidate old measurements after a
  // genuine width/gap change, not after every page decode or scroll.
  React.useLayoutEffect(()=>{
    if(layoutWidth>0)virtualizer.measure();
  },[virtualizer,layoutWidth,pageGap]);

  React.useEffect(() => {
    const saveCache = () => {
      if (layoutWidth > 0 && typeof sessionStorage !== 'undefined') {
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
  const hasMarkedCompletionRef = React.useRef<string | null>(null);
  const [reachedComicEnd, setReachedComicEnd] = React.useState(false);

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

  React.useEffect(() => {
    let animationFrameId: number;
    const onScrollOrResize = () => {
      if (checkComicEndReached()) {
        setReachedComicEnd(true);
      }
      cancelAnimationFrame(animationFrameId);
      animationFrameId = requestAnimationFrame(() => {
        setScrollProgress(calculateScrollProgress());
      });
    };

    window.addEventListener("scroll", onScrollOrResize, { passive: true });
    window.addEventListener("resize", onScrollOrResize, { passive: true });
    onScrollOrResize();

    return () => {
      cancelAnimationFrame(animationFrameId);
      window.removeEventListener("scroll", onScrollOrResize);
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [calculateScrollProgress, checkComicEndReached, currentPages.length, isRestored]);

  const totalVirtualSize = virtualizer.getTotalSize();
  React.useEffect(() => {
    setScrollProgress(calculateScrollProgress());
    if (checkComicEndReached()) {
      setReachedComicEnd(true);
    }
  }, [totalVirtualSize, calculateScrollProgress, checkComicEndReached]);

  const navigationKey = `${sourceId}::${mangaId}::${chapterId}`;
  const seekPage = React.useCallback((index: number) => {
    const target = Math.max(0, Math.min(index, currentPages.length - 1));
    setQueueStartIndex(target);
    setRevealedThrough(target - 1);
    virtualizer.scrollToIndex(target, { align: "start" });
    setActivePage(target);
  }, [virtualizer, currentPages.length]);
  React.useEffect(() => {
    setPageNavigation({
      key: navigationKey,
      index: activePage,
      total: currentPages.length,
      seek: seekPage,
      mode: "continuous",
      progress: scrollProgress,
      seekProgress,
    });
  }, [navigationKey, activePage, currentPages.length, seekPage, scrollProgress, seekProgress, setPageNavigation]);
  React.useEffect(() => () => {
    if (useReaderStore.getState().pageNavigation?.key === navigationKey) setPageNavigation(null);
  }, [navigationKey, setPageNavigation]);
  React.useEffect(() => {
    if (!isRestored) return;

    const isAtEnd = currentPages.length > 1
      ? activePage === currentPages.length - 1 && reachedComicEnd
      : reachedComicEnd;

    if (isAtEnd && canCompleteChapter(currentPages, loadedPositionsRef.current, failedPageIndices)) {
      if (hasMarkedCompletionRef.current !== chapterId) {
        hasMarkedCompletionRef.current = chapterId;
        noteCompletedChapter(sourceId, mangaId, chapterId);
        if (!nextChapterId) {
          markChapterProgress(sourceId, mangaId, chapterId, currentPages.length - 1, currentPages.length, 100);
        }
      }
    }
  }, [
    isRestored,
    activePage,
    reachedComicEnd,
    decodeVersion,
    revealedThrough,
    totalVirtualSize,
    currentPages,
    failedPageIndices,
    sourceId,
    mangaId,
    chapterId,
    nextChapterId,
    markChapterProgress,
  ]);

  const handleImageError = React.useCallback(() => { }, []);



  useReaderScroll({
    streamItems,
    virtualizer,
    sourceId,
    mangaId,
    chapterId,
    nextChapterId,
    saveProgress,
    queryClient,
    isReadyToTrack: isRestored,
    onPageChange: setActivePage,
  });

  React.useEffect(() => {
    if (isRestored) return;

    const isStoreReady =
      hasHydrated ||
      (useHistoryStore.persist?.hasHydrated ? useHistoryStore.persist.hasHydrated() : false) ||
      !!historyItem;

    if (!isStoreReady) return;

    const saved = historyItem;
    if (saved && saved.chapterId === chapterId && typeof saved.pageIndex === "number" && saved.pageIndex > 0) {
      // Only indexed resume needs measured geometry. A new chapter or
      // page zero must restore immediately, even while layout is unavailable.
      if(layoutWidth<=0)return;
      const targetIndex = Math.min(saved.pageIndex, Math.max(0, streamItems.length - 1));

      resetLoadQueue(targetIndex);
      virtualizer.scrollToIndex(targetIndex, { align: "start" });

      requestAnimationFrame(() => {
        virtualizer.scrollToIndex(targetIndex, { align: "start" });
        setIsRestored(true);
      });

      toast(`Lanjut dari gambar ${targetIndex + 1}`, {
        id: "resume-reading",
        duration: 2000,
        position: "top-center",
        icon: <BookOpen size={15} weight="fill" className="text-accent shrink-0" />,
      });
    } else {
      window.scrollTo({ top: 0, behavior: "instant" });
      setIsRestored(true);
    }
  }, [hasHydrated, historyItem, chapterId, streamItems.length, virtualizer, isRestored, layoutWidth, resetLoadQueue]);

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

    if (isRestored && canCompleteChapter(currentPages, loadedPositionsRef.current, failedPageIndices)) {
      markChapterProgress(sourceId, mangaId, chapterId, currentPages.length - 1, currentPages.length, 100);
      noteCompletedChapter(sourceId, mangaId, chapterId);
    }


    router.replace(href);
  }, [nextChapterId, mangaId, sourceId, chapterId, router,
      isRestored, currentPages, failedPageIndices, markChapterProgress]);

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
            <div
              key={virtualRow.key}
              data-index={virtualRow.index}
              ref={virtualizer.measureElement}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                width: '100%',
                transform: `translateY(${virtualRow.start}px)`,
                paddingBottom: `${pageGap}px`
              }}
            >
              <ReaderImage
                qualityRef={{sourceId,mangaId,chapterId:item.chapterId}}
                pageIndex={item.pageIndex}
                pageUrl={item.url}
                isWebtoon={isWebtoon}
                dataSaver={dataSaver}
                isAllowedToLoad={loadState.shouldLoad}
                isAllowedToReveal={loadState.shouldReveal}
                onLoadComplete={() => handleImageLoad(item.pageIndex, virtualRow.index)}
                onError={handleImageError}
                onPermanentFailure={() => handlePermanentFailure(item.pageIndex, virtualRow.index)}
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
            </div>
          );
        })}
      </div>

      <div className="w-full max-w-4xl h-14 bg-gradient-to-b from-transparent via-black/20 to-transparent pointer-events-none -mt-4 relative z-10" />

      <div className="w-full max-w-70 h-px bg-gradient-to-r from-transparent via-border-subtle to-transparent my-2 relative z-10" />

      {/* End-of-chapter actions; outer Reader padding already reserves space for the dock. */}
      <div data-reader-end-controls className="w-full max-w-md mx-auto px-4 pt-4 pb-4 flex flex-col items-center gap-4 relative z-10 select-none">
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-85 h-50 bg-accent/12 rounded-full blur-3xl pointer-events-none -z-10" />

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
            <span className="text-2xs font-mono text-text-muted shrink-0">
              {pages.length} halaman
            </span>
          </div>

          <div className="flex items-center gap-2.5 w-full">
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
                    if (isRestored && canCompleteChapter(currentPages, loadedPositionsRef.current, failedPageIndices)) {
                      markChapterProgress(sourceId, mangaId, chapterId, currentPages.length - 1, currentPages.length, 100);
                      noteCompletedChapter(sourceId, mangaId, chapterId);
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
