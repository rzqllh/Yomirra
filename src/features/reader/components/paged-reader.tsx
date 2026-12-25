"use client";

import * as React from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { useReaderStore, useEffectiveReaderPreferences } from "@/shared/store/reader-store";
import { useSettingsStore } from "@/shared/store/settings-store";
import { isIncognito } from "@/shared/store/incognito-store";
import { useDownloadStore } from "@/shared/store/download-store";
import { getOfflineImageUrl } from "@/shared/utils/download-helpers";
import { PageItem, Chapter } from "@/shared/types/source";
import { ReaderImage } from "./reader-image";
import { getReaderChapterHref } from "./reader-navigation";
import { useVisibilityFlush } from "@/shared/hooks/use-visibility-flush";
import {
  resolveRestoredSessionTarget,
  useReaderSession,
} from "@/features/reader/hooks/use-reader-session";
import { CaretLeft, CaretRight, Warning } from "@phosphor-icons/react";
import { ReportSheet } from "@/components/shared/report-sheet";
import { Button } from "@/components/ui/button";
import { motion, PanInfo } from "motion/react";
import { toast } from "@/shared/lib/notify";
import { beginNavigationIntent } from "@/shared/lib/navigation-intent";
import { getReaderLookAheadWindow, preloadTarget, releaseReaderImage } from "@/shared/lib/reader-load-order";
import { useQueryClient } from "@tanstack/react-query";
import { useChapterPreload } from "@/features/reader/hooks/use-chapter-preload";

interface PagedReaderProps {
  managedChrome?: boolean;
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
  onCurrentChapterImageFailure?: () => void;
}

export function PagedReader({
  managedChrome = false,
  sourceId,
  mangaId,
  mangaTitle,
  chapterId,
  chapterTitle = "Chapter",
  pages,
  chapters,
  prevChapterId,
  nextChapterId,
  onOpenAlternateSource,
  onRefreshChapter,
  onCurrentChapterImageFailure,
}: PagedReaderProps) {
  const router = useRouter();
  const preferences = useEffectiveReaderPreferences(sourceId, mangaId);
  const toggleOverlay = useReaderStore(state => state.toggleOverlay);
  const setPagedProgress = useReaderStore(state => state.setPagedProgress);
  const { dataSaver } = useSettingsStore();
  const isDownloaded = useDownloadStore(state => state.isDownloaded(sourceId, mangaId, chapterId));

  const [isReportOpen, setIsReportOpen] = React.useState(false);
  const [reportPageIndex, setReportPageIndex] = React.useState<number | undefined>(undefined);

  const handleReport = React.useCallback((pageIdx?: number) => {
    setReportPageIndex(typeof pageIdx === "number" ? pageIdx : undefined);
    setIsReportOpen(true);
  }, []);

  const [currentPages, setCurrentPages] = React.useState<PageItem[]>(pages);
  React.useEffect(() => {
    setCurrentPages(pages);
  }, [pages]);

  const {
    navigationKey,
    totalPages,
    historyItem,
    isStoreReady,
    savePageProgress,
    failedPageIndices,
    decodeVersion,
    markPageLoaded,
    markPageFailed,
    clearFailedPages,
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

  // Initialize active slot from history once store is hydrated
  const [hasInitialized, setHasInitialized] = React.useState(false);
  const [currentSlot, setCurrentSlot] = React.useState<number>(0);

  React.useEffect(() => {
    if (hasInitialized) return;
    if (!isStoreReady) return;

    const restored = resolveRestoredSessionTarget(
      historyItem,
      chapterId,
      currentPages
    );
    setCurrentSlot(restored.slotIndex);
    setHasInitialized(true);
  }, [isStoreReady, historyItem, chapterId, currentPages, hasInitialized]);

  const isRtl = preferences.readingDirection === "rtl";

  // Clamp slot index when pages prop changes
  React.useEffect(() => {
    if (hasInitialized) {
      setCurrentSlot(prev => Math.max(0, Math.min(prev, currentPages.length - 1)));
    }
  }, [currentPages.length, hasInitialized]);

  const currentPage = currentPages[currentSlot];
  const activePageIndex = currentPage?.index ?? currentSlot;
  const preload = useChapterPreload(useQueryClient(), sourceId, mangaId, chapterId,
    isDownloaded ? undefined : preloadTarget(chapters, mangaId, nextChapterId));
  const previousSlot = React.useRef<number | null>(null);
  React.useEffect(() => {
    if (!hasInitialized || !totalPages) return;
    if (previousSlot.current !== null && currentSlot > previousSlot.current) {
      preload((currentSlot + 1) / totalPages);
    }
    previousSlot.current = currentSlot;
  }, [currentSlot, totalPages, hasInitialized, preload]);

  // Sync page progress to reader store for header progress bar
  React.useEffect(() => {
    if (totalPages > 0 && hasInitialized) {
      setPagedProgress((currentSlot + 1) / totalPages);
    }
  }, [currentSlot, totalPages, setPagedProgress, hasInitialized]);

  const seekPage = React.useCallback((index: number) => setCurrentSlot(Math.max(0, Math.min(index, totalPages - 1))), [totalPages]);
  const previousImage = React.useCallback(() => seekPage(currentSlot - 1), [seekPage, currentSlot]);
  const nextImage = React.useCallback(() => seekPage(currentSlot + 1), [seekPage, currentSlot]);

  React.useEffect(() => {
    if (hasInitialized && totalPages > 0 && currentSlot === totalPages - 1) {
      recordNaturalEndReached();
    }
  }, [hasInitialized, currentSlot, totalPages, decodeVersion, recordNaturalEndReached]);

  // A visibility flush after leaving private mode must not replay a private page.
  const publicPage = React.useRef<number | null>(null);
  const flushProgress = React.useCallback(() => {
    if (totalPages > 0 && hasInitialized && publicPage.current === activePageIndex) {
      // Clear any previous continuous-scroll offset when persisting paged reading.
      savePageProgress(activePageIndex, null);
    }
  }, [activePageIndex, totalPages, savePageProgress, hasInitialized]);

  React.useEffect(() => {
    if (hasInitialized) {
      publicPage.current = isIncognito() ? null : activePageIndex;
      flushProgress();
    }
  }, [activePageIndex, flushProgress, hasInitialized]);

  useVisibilityFlush(flushProgress);

  const goToNextPage = React.useCallback(() => {
    if (currentSlot < totalPages - 1) {
      setCurrentSlot(prev => prev + 1);
    } else if (nextChapterId) {
      const href = getReaderChapterHref(sourceId, mangaId, nextChapterId);
      if (beginNavigationIntent(href, "replace")) {
        completeChapter();
        router.replace(href);
      }
    }
  }, [currentSlot, totalPages, nextChapterId, router, sourceId, mangaId, completeChapter]);

  const goToPrevPage = React.useCallback(() => {
    if (currentSlot > 0) {
      setCurrentSlot(prev => prev - 1);
    } else if (prevChapterId) {
      const href = getReaderChapterHref(sourceId, mangaId, prevChapterId);
      if (beginNavigationIntent(href, "replace")) router.replace(href);
    }
  }, [currentSlot, prevChapterId, router, sourceId, mangaId]);

  // Left & Right Tap Handlers mapping
  const handleLeftTap = React.useCallback(() => {
    if (isRtl) {
      goToNextPage();
    } else {
      goToPrevPage();
    }
  }, [isRtl, goToNextPage, goToPrevPage]);

  React.useEffect(() => {
    if (hasInitialized) publishPageNavigation({ key: navigationKey, index: currentSlot, total: totalPages, seek: seekPage,
      mode: "paged", previous: previousImage, next: nextImage, canPrevious: currentSlot > 0, canNext: currentSlot < totalPages - 1 });
  }, [hasInitialized, publishPageNavigation, navigationKey, currentSlot, totalPages, seekPage, previousImage, nextImage]);

  const handleRightTap = React.useCallback(() => {
    if (isRtl) {
      goToPrevPage();
    } else {
      goToNextPage();
    }
  }, [isRtl, goToNextPage, goToPrevPage]);

  // Keyboard navigation listener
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
          target.isContentEditable)
      ) {
        return;
      }

      if (e.key === "ArrowRight" || e.key === "PageDown") {
        e.preventDefault();
        if (isRtl) {
          goToPrevPage();
        } else {
          goToNextPage();
        }
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        if (isRtl) {
          goToNextPage();
        } else {
          goToPrevPage();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isRtl, goToNextPage, goToPrevPage]);

  // Touch Swipe Handler with iOS Edge-Swipe Isolation
  const [canDrag, setCanDrag] = React.useState(true);

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length !== 1) {
      setCanDrag(false);
      return;
    }
    const touchX = e.touches[0].clientX;
    const edgeThreshold = 32;
    setCanDrag(touchX >= edgeThreshold && touchX <= window.innerWidth - edgeThreshold);
  };

  const handleDragEnd = (
    _event: MouseEvent | TouchEvent | PointerEvent,
    info: PanInfo
  ) => {
    if (!canDrag || _event.type === "pointercancel" || _event.type === "touchcancel") return;
    const offset = info.offset.x;
    const velocity = info.velocity.x;
    const threshold = 50;

    if (offset < -threshold || velocity < -300) {
      // Swiped Left
      if (isRtl) {
        goToPrevPage();
      } else {
        goToNextPage();
      }
    } else if (offset > threshold || velocity > 300) {
      // Swiped Right
      if (isRtl) {
        goToNextPage();
      } else {
        goToPrevPage();
      }
    }
  };

  const currentUrl = isDownloaded
    ? getOfflineImageUrl({ sourceId, mangaId, chapterId, pageIndex: activePageIndex })
    : currentPage?.url ?? "";

  const preloadAheadCount = React.useMemo(
    () => getReaderLookAheadWindow(preferences.preloadIntensity, dataSaver, totalPages),
    [preferences.preloadIntensity, dataSaver, totalPages]
  );

  const preloadPages = React.useMemo(() => {
    if (totalPages === 0) return [];
    const pagesToPreload: { index: number; url: string }[] = [];
    for (let offset = 1; offset <= preloadAheadCount; offset++) {
      const targetSlot = currentSlot + offset;
      if (targetSlot < totalPages) {
        const page = currentPages[targetSlot];
        if (page) {
          const url = isDownloaded
            ? getOfflineImageUrl({ sourceId, mangaId, chapterId, pageIndex: page.index ?? targetSlot })
            : page.url;
          if (url) {
            pagesToPreload.push({ index: targetSlot, url });
          }
        }
      }
    }
    return pagesToPreload;
  }, [totalPages, preloadAheadCount, currentSlot, currentPages, isDownloaded, sourceId, mangaId, chapterId]);

  const leftLabel = isRtl ? "Area ketuk halaman berikutnya" : "Area ketuk halaman sebelumnya";
  const rightLabel = isRtl ? "Area ketuk halaman sebelumnya" : "Area ketuk halaman berikutnya";

  return (
    <div data-reader-tap-owner="paged" className="relative min-h-screen w-full bg-transparent select-none flex flex-col items-center justify-center pt-[calc(var(--mobile-header-height)+var(--safe-top))] pb-[calc(var(--bottom-dock-height)+var(--safe-bottom)+80px)]">
      {/* Chapter Degraded Recovery Banner */}
      {failedPageIndices.size > 0 && (
        <div className="reader-chrome-surface fixed top-[calc(var(--mobile-header-height)+var(--safe-top)+10px)] z-40 max-w-md w-[calc(100%-32px)] mx-auto left-0 right-0 p-3 rounded-full border border-semantic-warning/30 shadow-lg flex items-center justify-between gap-3 text-xs animate-in fade-in slide-in-from-top-2 duration-200">
          <div className="flex items-center gap-2 text-semantic-warning font-medium">
            <Warning size={18} weight="fill" className="shrink-0" />
            <span>{failedPageIndices.size} halaman gagal dimuat</span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {onRefreshChapter && (
              <Button
                size="sm"
                variant="ghost"
                className="min-h-11 text-xs px-3 rounded-lg"
                onClick={async () => {
                  const fresh = await onRefreshChapter();
                  if (fresh) {
                    clearFailedPages();
                    toast.success("Halaman chapter disegarkan", { description: "Daftar gambar telah dimuat ulang." });
                  }
                }}
              >
                Segarkan
              </Button>
            )}
            {onOpenAlternateSource && (
              <Button
                size="sm"
                variant="outline"
                className="min-h-11 text-xs px-3 rounded-lg border-semantic-warning/40 text-semantic-warning hover:bg-semantic-warning/10 font-bold"
                onClick={onOpenAlternateSource}
              >
                Ganti Sumber
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Interactive Tap Zones (MangaDex Standard: 30% Left, 40% Center, 30% Right) */}
      <div className="pointer-events-none absolute inset-0 z-20 grid grid-cols-10">
        <button
          type="button"
          tabIndex={-1}
          className="col-span-3 pointer-events-auto h-full cursor-pointer opacity-0 focus:outline-none"
          aria-label={leftLabel}
          onClick={handleLeftTap}
        />
        <button
          type="button"
          tabIndex={-1}
          className="col-span-4 pointer-events-auto h-full cursor-pointer opacity-0 focus:outline-none"
          aria-label="Buka menu baca"
          onClick={toggleOverlay}
        />
        <button
          type="button"
          tabIndex={-1}
          className="col-span-3 pointer-events-auto h-full cursor-pointer opacity-0 focus:outline-none"
          aria-label={rightLabel}
          onClick={handleRightTap}
        />
      </div>

      {/* Main Single Page Container */}
      {currentPage ? (
        <motion.div
          key={currentSlot}
          drag={canDrag ? "x" : false}
          onTouchStart={handleTouchStart}
          dragConstraints={{ left: 0, right: 0 }}
          dragElastic={0.15}
          onDragEnd={handleDragEnd}
          initial={{ opacity: 0.9, scale: 0.98 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.15, ease: "easeOut" }}
          className="relative max-w-full max-h-screen flex items-center justify-center z-0 px-2 [touch-action:pan-y_pinch-zoom]!"
        >
          <ReaderImage
            qualityRef={{sourceId,mangaId,chapterId}}
            pageIndex={activePageIndex}
            pageUrl={currentUrl}
            isWebtoon={false}
            dataSaver={dataSaver}
            isAllowedToLoad={true}
            priority={true}
            onReport={(idx) => handleReport(idx)}
            onSwitchSource={onOpenAlternateSource}
            onLoadComplete={() => markPageLoaded(activePageIndex, currentSlot)}
            onError={() => {}}
            onPermanentFailure={(idx) => {
              markPageFailed(idx, currentSlot);
              onCurrentChapterImageFailure?.();
            }}
            pageWidth={currentPage.width}
            pageHeight={currentPage.height}
            onRefreshUrl={async () => {
              if (onRefreshChapter) {
                const freshPages = await onRefreshChapter();
                const replacement = freshPages?.find(page => page.index === currentPage.index);
                if (replacement) {
                  return replacement.url;
                }
              }
              return null;
            }}
          />
        </motion.div>
      ) : null}

      {/* Predictive Next Pages Preloader (Controlled Concurrency FIFO) */}
      {preloadPages.length > 0 && (
        <div className="hidden" aria-hidden="true" data-testid="paged-preload-container">
          {preloadPages.map((page) => (
            <Image
              key={`preload-${page.index}`}
              ref={releaseReaderImage}
              src={page.url}
              alt=""
              width={800}
              height={1200}
              sizes="100vw"
              fetchPriority="low"
              quality={dataSaver ? 60 : 85}
              unoptimized={!dataSaver || page.url.startsWith("blob:") || page.url.startsWith("data:") || page.url.startsWith("/api/proxy/image")}
              loading="eager"
              decoding="async"
            />
          ))}
        </div>
      )}

      {/* Standalone/manual fallback; the composed Reader uses its shared bottom scrubber. */}
      {!managedChrome && <div className="reader-chrome-surface fixed bottom-[calc(var(--bottom-dock-height,80px)+16px)] z-30 flex items-center gap-2.5 px-3 py-1.5 rounded-xl border border-border-subtle shadow-md text-xs font-semibold text-text-primary">
        <Button
          variant="ghost"
          size="icon"
          className="rounded-lg text-text-secondary hover:text-text-primary"
          onClick={previousImage}
          disabled={currentSlot === 0}
          aria-label="Halaman sebelumnya"
        >
          <CaretLeft size={16} weight="regular" />
        </Button>

        <span className="tabular-nums font-bold">
          {currentSlot + 1} / {totalPages}
        </span>

        <Button
          variant="ghost"
          size="icon"
          className="rounded-lg text-text-secondary hover:text-text-primary"
          onClick={nextImage}
          disabled={currentSlot >= totalPages - 1}
          aria-label="Halaman berikutnya"
        >
          <CaretRight size={16} weight="regular" />
        </Button>
      </div>}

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
  );
}
