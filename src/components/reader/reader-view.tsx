"use client";

import { useEffect, useState, useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiClient } from "@/shared/api-client";
import { ReaderPageSkeleton } from "@/components/skeletons/reader-page-skeleton";
import { ReaderShell } from "@/components/reader/reader-shell";
import { ContinuousVerticalReader } from "@/components/reader/continuous-vertical-reader";
import { PagedReader } from "@/components/reader/paged-reader";
import { classifyContent, sourceReadScope } from "@/shared/sources/content-policy";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useReaderStore } from "@/shared/store/reader-store";
import { useHistoryStore } from "@/shared/store/history-store";
import { useLibraryStore } from "@/shared/store/library-store";
import { useDownloadStore } from "@/shared/store/download-store";
import { EmptyState } from "@/components/states/empty-state";
import { WarningCircle, LockKey } from "@phosphor-icons/react";
import Link from "next/link";
import { getMangaDetailHref } from "@/shared/lib/routes";
import { Button } from "@/components/ui/button";
import { getDownloadChapterId } from "@/shared/utils/download-helpers";
import type { MangaDetail, Chapter, PageItem } from "@/shared/types/source";
import { useAlternateSource } from "@/shared/hooks/use-alternate-source";
import { AlternateSourceModal } from "@/components/komik/alternate-source-modal";
import { parseChapterNumber } from "@/shared/lib/chapter-parser";
import { chapterNavigationLabel } from "@/shared/lib/alternate-chapter-mapping";
import { rasterImageContentType } from "@/shared/lib/raster-image";
import { EXPLICIT_DOWNLOADS_CACHE_NAME } from "@/shared/lib/pwa-cache-policy";
import { ContentAccessBoundary } from "@/components/komik/content-access-boundary";

interface ReaderViewProps {
  sourceId: string;
  mangaId: string;
  chapterId: string;
  initialDetail: MangaDetail;
  initialChapters: Chapter[];
  initialPages: PageItem[] | null; // null if error on server
  initialPagesScope?: string;
  returnTo?: string;
}

export function ReaderView(props: ReaderViewProps) {
  return <ContentAccessBoundary sourceId={props.sourceId} item={props.initialDetail}><ReaderContent {...props} /></ContentAccessBoundary>;
}

function ReaderContent({
  sourceId,
  mangaId,
  chapterId,
  initialDetail,
  initialChapters,
  initialPages: serverPages,
  initialPagesScope,
  returnTo,
}: ReaderViewProps) {
  const detailHref = getMangaDetailHref(sourceId, mangaId, returnTo);
  const upsertHistory = useHistoryStore(state => state.upsertHistory);
  const getLibraryItem = useLibraryStore(state => state.getLibraryItem);
  const updateLibraryItem = useLibraryStore(state => state.updateLibraryItem);
  const titleKey = sourceId && mangaId ? `${sourceId}::${mangaId}` : null;
  const perTitleReadingMode = useReaderStore((state) =>
    titleKey ? state.perTitlePreferences[titleKey]?.readingMode : undefined
  );
  const globalReadingMode = useReaderStore((state) => state.preferences.readingMode);
  const readingMode = perTitleReadingMode ?? globalReadingMode;

  const downloadId = getDownloadChapterId(sourceId, mangaId, chapterId);
  const downloadStatus = useDownloadStore(state => state.downloads[downloadId]?.status);
  const offlineSafe = useDownloadStore(state => state.downloads[downloadId]?.offlineSafe);

  const [offlineResult, setOfflineResult] = useState<{ id: string; pages: PageItem[] | null } | null>(null);
  const isDownloaded = downloadStatus === "downloaded";
  const currentOfflineResult = isDownloaded && offlineResult?.id === downloadId ? offlineResult : null;
  const offlinePages = currentOfflineResult?.pages;
  const isCheckingOffline = isDownloaded && !currentOfflineResult;

  const readScope = useSettingsStore(sourceReadScope);
  const initialPages = !initialPagesScope || initialPagesScope === readScope ? serverPages : null;

  let decodedChapterId = chapterId;
  try {
    decodedChapterId = decodeURIComponent(chapterId);
  } catch {
    decodedChapterId = chapterId;
  }

  const currentChapter = initialChapters?.find(
    (c) => c.id === chapterId || c.id === decodedChapterId
  );
  const isLockedChapter = Boolean(currentChapter?.isLocked);

  useEffect(() => {
    if (!isDownloaded || offlineSafe !== undefined || isLockedChapter || !navigator.onLine) return;
    if (initialPagesScope !== readScope || (!currentChapter && !initialPages?.length)) return;
    useDownloadStore.getState()._updateDownload(downloadId, { offlineSafe: classifyContent(initialDetail) === "SAFE" });
  }, [currentChapter, downloadId, initialDetail, initialPages, initialPagesScope, isDownloaded, isLockedChapter, offlineSafe, readScope]);

  // Fallback fetching if SSR did not supply pages for the active scope.
  const { data: chapterPages, isLoading: isQueryLoading, refetch } = useQuery({
    ...apiClient.pagesQuery(sourceId, mangaId, chapterId),
    enabled: !initialPages && !isLockedChapter && !isCheckingOffline && !offlinePages,
    initialData: initialPages ? { chapterId, pages: initialPages } : undefined,
    // Never amplify a weak mobile connection with automatic chapter metadata retries.
    retry: false,
    refetchOnReconnect: false,
  });

  const chapterTitle = currentChapter?.title || "Chapter";

  const alternateSource = useAlternateSource({
    sourceId,
    mangaId,
    currentChapterId: chapterId,
    knownTitle: initialDetail?.title,
    currentChapterTitle: chapterNavigationLabel(currentChapter),
  });

  const refreshChapter = useCallback(async (): Promise<PageItem[] | null> => {
    try {
      const res = await refetch();
      if (res.data?.pages && res.data.pages.length > 0) {
        return res.data.pages;
      }
    } catch {}
    return null;
  }, [refetch]);

  useEffect(() => {
    setOfflineResult(null);
    const createdUrls: string[] = [];
    let isMounted = true;

    if (isDownloaded && typeof caches === "undefined") {
      setOfflineResult({ id: downloadId, pages: null });
    } else if (isDownloaded) {
      (async () => {
        let pages: PageItem[] | null = null;
        try {
          const cache = await caches.open(EXPLICIT_DOWNLOADS_CACHE_NAME);
          const keys = await cache.keys();
          const prefix = `/offline-images/${downloadId}/`;
          
          const matchedKeys = keys.filter(req => req.url.includes(prefix));
          let maxIndex = 0;
          const parsedKeys = matchedKeys.map(req => {
            const index = parseInt(req.url.split('/').pop() || "0", 10);
            maxIndex = Math.max(maxIndex, index);
            return { req, index };
          });

          const basePages = initialPages || chapterPages?.pages || [];
          const pageCount = Math.max(basePages.length, maxIndex + 1);

          const blobUrls: PageItem[] = Array.from({ length: pageCount }).map((_, i) => ({
            index: i,
            url: basePages[i]?.url || "", // fallback to network url if missing
            width: basePages[i]?.width,
            height: basePages[i]?.height,
          }));

          const results = await Promise.allSettled(parsedKeys.map(async ({ req, index }) => {
            const res = await cache.match(req);
            if (!res || !rasterImageContentType(res)) return;
            const blob = await res.blob();
            if (blob && isMounted && index < pageCount) {
              const url = URL.createObjectURL(blob);
              createdUrls.push(url);
              blobUrls[index] = {
                index,
                url,
                width: basePages[index]?.width,
                height: basePages[index]?.height,
              };
            }
          }));
          
          const failure = results.find((result) => result.status === "rejected");
          if (failure) throw failure.reason;
          if (createdUrls.length > 0) {
            pages = blobUrls;
          }
        } catch (e) {
          console.error("Failed to load offline pages", e);
          createdUrls.forEach(url => URL.revokeObjectURL(url));
          createdUrls.length = 0;
        } finally {
          if (isMounted) setOfflineResult({ id: downloadId, pages });
        }
      })();
    }

    return () => {
      isMounted = false;
      createdUrls.forEach(url => URL.revokeObjectURL(url));
    };
  }, [isDownloaded, downloadId, chapterPages?.pages, initialPages]);

  const [isDeviceOffline, setIsDeviceOffline] = useState(false);
  useEffect(() => {
    const updateConnectivity = () => setIsDeviceOffline(navigator.onLine === false);
    updateConnectivity();
    window.addEventListener("online", updateConnectivity);
    window.addEventListener("offline", updateConnectivity);
    return () => {
      window.removeEventListener("online", updateConnectivity);
      window.removeEventListener("offline", updateConnectivity);
    };
  }, []);

  const isLoading = isCheckingOffline || (!offlinePages && !initialPages && isQueryLoading);
  const pagesToRender = offlinePages || initialPages || chapterPages?.pages;

  useEffect(() => {
    if (!initialDetail) return;
    
    // Prevent silently advancing reading progress for locked chapters
    const currentChapterForHistory = initialChapters?.find((c) => c.id === chapterId);
    if (currentChapterForHistory?.isLocked) {
      return;
    }

    // Q52/Q75: opening a chapter is activity, not a verified milestone.
    // Chapter order alone must never manufacture reading progress.
    const chapterIndex = initialChapters?.findIndex((c) => c.id === chapterId) ?? -1;
    const readCount = chapterIndex >= 0 && initialChapters
      ? initialChapters.length - chapterIndex
      : undefined;

    const parsedChapterNumber = currentChapterForHistory?.number ?? parseChapterNumber(chapterTitle) ?? undefined;
    const seriesProgressPercent = initialChapters?.length && readCount
      ? Math.min(100, Math.max(1, Math.round((readCount / initialChapters.length) * 100)))
      : undefined;

    upsertHistory({
      sourceId,
      mangaId,
      chapterId,
      mangaTitle: initialDetail.title,
      isNsfw: initialDetail.isNsfw,
      chapterTitle,
      coverUrl: initialDetail.coverUrl,
      sourceName: sourceId,
      chapterIndex: readCount,
      totalChapters: initialChapters?.length,
      seriesProgressPercent,
      chapterNumber: parsedChapterNumber,
      status: initialDetail.status,
      readAt: Date.now(),
    });

    const libItem = getLibraryItem(sourceId, mangaId);
    if (libItem) {
      // Preserve the latest visit independently; only verified reading may
      // advance the highest milestone via a separate completion/progress path.
      updateLibraryItem(sourceId, mangaId, {
        lastReadChapterId: chapterId,
        lastReadChapterTitle: chapterTitle,
        lastReadAt: new Date().toISOString(),
      });
    }
  }, [initialDetail, chapterId, sourceId, mangaId, chapterTitle, initialChapters, upsertHistory, getLibraryItem, updateLibraryItem]);

  if (isLoading) {
    return (
      <ReaderShell
        mangaTitle={initialDetail?.title}
        coverUrl={initialDetail?.coverUrl}
        isNsfw={initialDetail?.isNsfw}
        chapterTitle={chapterTitle}
        currentChapterId={chapterId}
        sourceId={sourceId}
        mangaId={mangaId}
        format={initialDetail?.format}
      >
        <div className="flex min-h-screen w-full items-center justify-center pt-[calc(var(--mobile-header-height)+var(--safe-top))] px-4">
          <ReaderPageSkeleton />
        </div>
      </ReaderShell>
    );
  }

  if (isLockedChapter) {
    return (
      <ReaderShell
        mangaTitle={initialDetail?.title}
        coverUrl={initialDetail?.coverUrl}
        isNsfw={initialDetail?.isNsfw}
        chapterTitle={chapterTitle}
        currentChapterId={chapterId}
        sourceId={sourceId}
        mangaId={mangaId}
        format={initialDetail?.format}
      >
        <div className="flex min-h-screen items-center justify-center pt-16">
          <EmptyState
            icon={<LockKey size={48} weight="duotone" className="text-status-warning-fg" />}
            title="Chapter terkunci"
            description="Chapter ini masih terkunci di sumber aslinya."
            action={
              <Button asChild variant="outline" className="min-h-11 rounded-sm shadow-sm mt-2 font-bold">
                <Link href={detailHref} replace>
                  Kembali ke detail
                </Link>
              </Button>
            }
          />
        </div>
      </ReaderShell>
    );
  }

  // A failed revalidation must not replace a chapter with pages already available.
  if (!pagesToRender || pagesToRender.length === 0) {
    return (
      <ReaderShell
        mangaTitle={initialDetail?.title}
        coverUrl={initialDetail?.coverUrl}
        isNsfw={initialDetail?.isNsfw}
        chapterTitle={chapterTitle}
        currentChapterId={chapterId}
        sourceId={sourceId}
        mangaId={mangaId}
      >
        <div className="flex min-h-screen items-center justify-center pt-16">
          <EmptyState
            icon={<WarningCircle size={48} weight="duotone" className="text-text-muted" />}
            title={isDeviceOffline ? "Koneksi internet terputus" : "Halaman belum bisa dimuat"}
            description={isDeviceOffline
              ? "Periksa sinyal atau Wi-Fi. Gambar yang sudah diunduh tetap tersedia offline."
              : isDownloaded
                ? "Halaman unduhan belum tersedia. Periksa koneksi lalu coba lagi."
                : "Daftar halaman chapter belum dapat diambil. Periksa koneksi lalu coba lagi."}
            action={
              <div className="flex flex-col sm:flex-row items-center gap-2 mt-2">
                <Button onClick={() => void refetch()} disabled={isDeviceOffline} variant="outline" className="min-h-11 rounded-sm shadow-sm font-bold w-full sm:w-auto">
                  Coba lagi
                </Button>
              </div>
            }
          />
        </div>
        <AlternateSourceModal
          isOpen={alternateSource.isOpen}
          onClose={() => alternateSource.setIsOpen(false)}
          deadSourceId={sourceId}
          deadMangaTitle={alternateSource.title}
          candidates={alternateSource.candidates}
          currentChapterTitle={alternateSource.mappingChapterTitle}
          onConfirm={alternateSource.handleConfirm}
          isLoading={alternateSource.isSearching}
        />
      </ReaderShell>
    );
  }

  const chapterIndex = initialChapters?.findIndex(c => c.id === chapterId) ?? -1;
  let prevChapterId: string | undefined;
  let nextChapterId: string | undefined;
  
  if (chapterIndex !== -1 && initialChapters) {
    if (chapterIndex < initialChapters.length - 1) {
      prevChapterId = initialChapters[chapterIndex + 1].id;
    }
    if (chapterIndex > 0) {
      nextChapterId = initialChapters[chapterIndex - 1].id;
    }
  }

  return (
    <ReaderShell 
      mangaTitle={initialDetail?.title}
      coverUrl={initialDetail?.coverUrl}
      isNsfw={initialDetail?.isNsfw}
      chapterTitle={chapterTitle} 
      pageCount={pagesToRender.length}
      currentChapterId={chapterId}
      sourceId={sourceId}
      mangaId={mangaId}
      chapters={initialChapters}
      format={initialDetail?.format}
    >
      {readingMode === "paged" ? (
        <PagedReader
          managedChrome
          key={`paged-${chapterId}`}
          sourceId={sourceId}
          mangaId={mangaId}
          mangaTitle={initialDetail?.title}
          chapterId={chapterId}
          chapterTitle={chapterTitle}
          pages={pagesToRender}
          chapters={initialChapters}
          prevChapterId={prevChapterId}
          nextChapterId={nextChapterId}
          onOpenAlternateSource={alternateSource.openAndSearch}
          onRefreshChapter={refreshChapter}
        />
      ) : (
        <ContinuousVerticalReader
          key={`continuous-${chapterId}`}
          sourceId={sourceId}
          mangaId={mangaId}
          mangaTitle={initialDetail?.title}
          chapterId={chapterId}
          chapterTitle={chapterTitle}
          pages={pagesToRender}
          chapters={initialChapters}
          prevChapterId={prevChapterId}
          nextChapterId={nextChapterId}
          onOpenAlternateSource={alternateSource.openAndSearch}
          onRefreshChapter={refreshChapter}
          returnTo={returnTo}
        />
      )}

      <AlternateSourceModal
        isOpen={alternateSource.isOpen}
        onClose={() => alternateSource.setIsOpen(false)}
        deadSourceId={sourceId}
        deadMangaTitle={alternateSource.title}
        candidates={alternateSource.candidates}
        currentChapterTitle={alternateSource.mappingChapterTitle}
        onConfirm={alternateSource.handleConfirm}
        isLoading={alternateSource.isSearching}
      />
    </ReaderShell>
  );
}
