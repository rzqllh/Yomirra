"use client";

import { useEffect, useMemo, useState, useCallback, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiClient } from "@/shared/api-client";
import { ReaderPageSkeleton } from "@/components/skeletons/reader-page-skeleton";
import { ReaderShell } from "@/features/reader/components/reader-shell";
import { useReaderMirrors } from "./reader-mirror-dialog";
import { useValidatedChapters } from "@/shared/hooks/use-short-chapters";
import { chapterIssues } from "@/shared/lib/sources/chapter-validator";
import { ChapterSequenceWarning } from "@/components/komik/chapter-sequence-warning";
import { resolveReadingMode } from "@/shared/lib/reader-load-order";
import { ContinuousVerticalReader } from "@/features/reader/components/continuous-vertical-reader";
import { PagedReader } from "@/features/reader/components/paged-reader";
import { classifyContent, sourceReadScope } from "@/shared/sources/content-policy";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useReaderStore } from "@/shared/store/reader-store";
import { useHistoryStore } from "@/shared/store/history-store";
import { isIncognito, useIncognitoStore } from "@/shared/store/incognito-store";
import { useLibraryStore } from "@/shared/store/library-store";
import { useDownloadStore } from "@/shared/store/download-store";
import { EmptyState } from "@/components/states/empty-state";
import { WarningCircle, LockKey } from "@phosphor-icons/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { consumeChapterFallbackConsent } from "@/shared/lib/chapter-fallback-consent";
import { beginNavigationIntent, NAVIGATION_INTENT_EVENT } from "@/shared/lib/navigation-intent";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { getMangaDetailHref, getReaderHref } from "@/shared/lib/routes";
import { Button } from "@/components/ui/button";
import { getDownloadChapterId, supportsChapterDownloads } from "@/shared/utils/download-helpers";
import type { MangaDetail, Chapter, PageItem, ChapterAttribution } from "@/shared/types/source";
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
  initialAttribution?: ChapterAttribution;
  returnTo?: string;
  verifiedFallback?: {
    workId: string;
    language: string;
    alternatives: ReadonlyArray<{ sourceId: string; mangaId: string; chapterId: string }>;
  };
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
  initialAttribution,
  verifiedFallback,
  returnTo,
}: ReaderViewProps) {
  const router = useRouter();
  const detailHref = getMangaDetailHref(sourceId, mangaId, returnTo);
  const upsertHistory = useHistoryStore(state => state.upsertHistory);
  const incognito = useIncognitoStore(state => state.incognitoActive);
  const getLibraryItem = useLibraryStore(state => state.getLibraryItem);
  const updateLibraryItem = useLibraryStore(state => state.updateLibraryItem);
  const titleKey = sourceId && mangaId ? `${sourceId}::${mangaId}` : null;
  const perTitleReadingMode = useReaderStore((state) =>
    titleKey ? state.perTitlePreferences[titleKey]?.readingMode : undefined
  );
  const globalReadingMode = useReaderStore((state) => state.preferences.readingMode);

  const downloadId = getDownloadChapterId(sourceId, mangaId, chapterId);
  const isDownloaded = useDownloadStore(state => state.isDownloaded(sourceId, mangaId, chapterId));
  const offlineSafe = useDownloadStore(state => state.downloads[downloadId]?.offlineSafe);

  const [offlineResult, setOfflineResult] = useState<{ id: string; pages: PageItem[] | null } | null>(null);
  const currentOfflineResult = isDownloaded && offlineResult?.id === downloadId ? offlineResult : null;
  const offlinePages = currentOfflineResult?.pages;
  const isCheckingOffline = isDownloaded && !currentOfflineResult;

  const readScope = useSettingsStore(sourceReadScope);
  const initialPages = serverPages?.length && (!initialPagesScope || initialPagesScope === readScope) ? serverPages : null;

  let decodedChapterId = chapterId;
  try {
    decodedChapterId = decodeURIComponent(chapterId);
  } catch {
    decodedChapterId = chapterId;
  }

  const matchesCurrentChapter = useCallback(
    (c: Chapter) => c.id === chapterId || c.id === decodedChapterId,
    [chapterId, decodedChapterId]
  );
  const currentChapter = initialChapters?.find(matchesCurrentChapter);
  const resolvedChapterId = currentChapter?.id ?? decodedChapterId;
  const isLockedChapter = Boolean(currentChapter?.isLocked);

  useEffect(() => {
    if (!isDownloaded || offlineSafe !== undefined || isLockedChapter || !navigator.onLine) return;
    if (initialPagesScope !== readScope || (!currentChapter && !initialPages?.length)) return;
    useDownloadStore.getState()._updateDownload(downloadId, { offlineSafe: classifyContent(initialDetail) === "SAFE" });
  }, [currentChapter, downloadId, initialDetail, initialPages, initialPagesScope, isDownloaded, isLockedChapter, offlineSafe, readScope]);

  // Fallback fetching if SSR did not supply pages for the active scope.
  const { data: chapterPages, isLoading: isQueryLoading, isFetching, refetch } = useQuery({
    ...apiClient.pagesQuery(sourceId, mangaId, chapterId),
    enabled: !initialPages && !isLockedChapter && !isCheckingOffline && !offlinePages,
    initialData: initialPages ? { chapterId, pages: initialPages, attribution: initialAttribution } : undefined,
    // Never amplify a weak mobile connection with automatic chapter metadata retries.
    retry: false,
    refetchOnReconnect: false,
  });

  const chapterTitle = currentChapter?.title || "Chapter";
  const attribution = chapterPages?.attribution;

  const alternateSource = useAlternateSource({
    sourceId,
    mangaId,
    currentChapterId: chapterId,
    knownTitle: initialDetail?.title,
    currentChapterTitle: chapterNavigationLabel(currentChapter),
  });

  const fallbackLaunch = useRef<{ href: string; binding: string; allowed: boolean; request?: AbortController } | null>(null);
  const mirrors = useReaderMirrors(sourceId, initialDetail, currentChapter, returnTo);
  const openMirrors = mirrors.open;
  const switchSource = () => {
    const launch = fallbackLaunch.current;
    if (launch) {
      launch.allowed = false;
      launch.request?.abort();
    }
    if (openMirrors) openMirrors();
    else alternateSource.openAndSearch();
  };
  const fallbackWorkId = verifiedFallback?.workId;
  useEffect(() => {
    if (!fallbackWorkId || typeof window === "undefined") return;
    const href = window.location.href;
    const binding = JSON.stringify([fallbackWorkId, sourceId, mangaId, chapterId]);
    if (fallbackLaunch.current?.href !== href || fallbackLaunch.current.binding !== binding) {
      fallbackLaunch.current = { href, binding, allowed: consumeChapterFallbackConsent(fallbackWorkId, { sourceId, mangaId, chapterId }) };
    }
    const launch = fallbackLaunch.current;
    const abandon = () => {
      launch.allowed = false;
      launch.request?.abort();
    };
    window.addEventListener(NAVIGATION_INTENT_EVENT, abandon);
    window.addEventListener("popstate", abandon);
    window.addEventListener("pagehide", abandon);
    return () => {
      launch.request?.abort();
      window.removeEventListener(NAVIGATION_INTENT_EVENT, abandon);
      window.removeEventListener("popstate", abandon);
      window.removeEventListener("pagehide", abandon);
    };
  }, [fallbackWorkId, sourceId, mangaId, chapterId]);

  const tryCanonicalFallback = useCallback(async () => {
    const launch = fallbackLaunch.current;
    if (!verifiedFallback || isDownloaded || isLockedChapter || !launch?.allowed || typeof window === "undefined") return;
    const request = new AbortController();
    const isCurrent = () => !request.signal.aborted && window.location.href === launch.href && window.navigator.onLine
      && sourceReadScope(useSettingsStore.getState()) === readScope;
    if (!isCurrent()) return;
    launch.allowed = false;
    launch.request = request;
    for (const alternative of verifiedFallback.alternatives) {
      if (!isCurrent()) return;
      if (useSourcePreferencesStore.getState().disabledSources.includes(alternative.sourceId)) continue;
      try {
        const candidates = await apiClient.getChapters(alternative.sourceId, alternative.mangaId, {
          signal: AbortSignal.any([request.signal, AbortSignal.timeout(5000)]),
        });
        const exact = candidates.find(chapter => chapter.id === alternative.chapterId && chapter.mangaId === alternative.mangaId);
        if (!exact || exact.isLocked || (exact.language && exact.language.toLowerCase() !== verifiedFallback.language)) continue;
        if (!isCurrent()) return;
        const pages = await apiClient.pagesQuery(alternative.sourceId, alternative.mangaId, alternative.chapterId).queryFn();
        if (pages.chapterId !== alternative.chapterId || !pages.pages.length) continue;
        if (!isCurrent()) return;
        if (useSourcePreferencesStore.getState().disabledSources.includes(alternative.sourceId)) continue;
        const href = getReaderHref(alternative.sourceId, alternative.mangaId, alternative.chapterId, returnTo);
        if (beginNavigationIntent(href, "replace")) router.replace(href);
        return;
      } catch {
        // Try only the remaining reviewed bindings for this exact chapter and language.
      }
    }
  }, [verifiedFallback, isDownloaded, isLockedChapter, readScope, returnTo, router]);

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
  const validatedChapters = useValidatedChapters(sourceId, mangaId, initialChapters, initialDetail,
    undefined, resolvedChapterId, pagesToRender?.length);
  const issues = useMemo(() => chapterIssues(mangaId, validatedChapters ?? [], initialDetail),
    [mangaId, validatedChapters, initialDetail]);
  const readingMode = resolveReadingMode(perTitleReadingMode ?? globalReadingMode, initialDetail?.format, pagesToRender);

  useEffect(() => {
    if (isLoading || isFetching || isDeviceOffline || pagesToRender?.length) return;
    const timer = setTimeout(() => void tryCanonicalFallback(), 0);
    return () => clearTimeout(timer);
  }, [isLoading, isFetching, isDeviceOffline, pagesToRender, tryCanonicalFallback]);

  useEffect(() => {
    if (!initialDetail || incognito || isIncognito()) return;
    
    // Prevent silently advancing reading progress for locked chapters
    const currentChapterForHistory = currentChapter ?? initialChapters?.find(matchesCurrentChapter);
    if (currentChapterForHistory?.isLocked) {
      return;
    }

    // Q52/Q75: opening a chapter is activity, not a verified milestone.
    // Chapter order alone must never manufacture reading progress.
    const chapterIndex = initialChapters?.findIndex(matchesCurrentChapter) ?? -1;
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
      chapterId: resolvedChapterId,
      mangaTitle: initialDetail.title,
      isNsfw: initialDetail.isNsfw,
      contentRating: initialDetail.contentRating,
      genres: initialDetail.genres,
      chapterTitle,
      totalPages: pagesToRender?.length || undefined,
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
        lastReadChapterId: resolvedChapterId,
        lastReadChapterTitle: chapterTitle,
        lastReadAt: new Date().toISOString(),
      });
    }
  }, [initialDetail, incognito, chapterId, decodedChapterId, resolvedChapterId, currentChapter, matchesCurrentChapter, sourceId, mangaId, chapterTitle, initialChapters, pagesToRender?.length, upsertHistory, getLibraryItem, updateLibraryItem]);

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
        onOpenMirrors={openMirrors && switchSource}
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
              ? supportsChapterDownloads(sourceId)
                ? "Periksa sinyal atau Wi-Fi. Gambar yang sudah diunduh tetap bisa dibaca offline."
                : "Chapter MangaDex hanya bisa dibaca saat terhubung ke internet."
              : isDownloaded
                ? "Halaman unduhan belum tersedia. Periksa koneksi lalu coba lagi."
                : "Daftar halaman chapter belum dapat diambil. Periksa koneksi lalu coba lagi."}
            action={
              <div className="flex flex-col sm:flex-row items-center gap-2 mt-2">
                <Button onClick={() => { fallbackLaunch.current?.request?.abort(); void refetch(); }} disabled={isDeviceOffline || isFetching} variant="outline" className="min-h-11 rounded-sm shadow-sm font-bold w-full sm:w-auto">
                  Coba lagi
                </Button>
                <Button onClick={switchSource} disabled={isDeviceOffline} className="min-h-11">
                  Baca dari sumber lain
                </Button>
              </div>
            }
          />
        </div>
        {mirrors.dialog}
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

  const chapterIndex = initialChapters?.findIndex(matchesCurrentChapter) ?? -1;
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

  const issue = issues.get(resolvedChapterId);
  const nextWarning = nextChapterId && issue && (
    <ChapterSequenceWarning issue={issue} context={isDeviceOffline ? undefined : {
      sourceId, detail: initialDetail, returnTo,
      onRescue: () => {
        const handler = useReaderStore.getState().chapterCompletionHandler;
        if (handler?.key === `${sourceId}::${mangaId}::${chapterId}`) handler.tryComplete();
      },
    }} />
  );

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
      chapters={validatedChapters}
      issues={issues}
      nextWarning={nextWarning}
      format={initialDetail?.format}
      readingMode={readingMode}
      onOpenMirrors={openMirrors && switchSource}
    >
      {mirrors.dialog}
      {sourceId === "mangadex" && (
        <p className="px-4 py-2 text-center text-sm text-text-muted">
          Sumber{" "}
          <a className="underline" href={attribution?.sourceUrl ?? "https://mangadex.org"}>{attribution?.sourceName ?? "MangaDex"}</a>
          {attribution?.scanlationGroups.length ? (
            <> · Penerjemah{" "}{attribution.scanlationGroups.map((group, index) => (
              <span key={group.id}>{index > 0 && ", "}<a className="underline" href={group.url}>{group.name}</a></span>
            ))}</>
          ) : currentChapter?.scanlator ? <> · Penerjemah {currentChapter.scanlator}</> : null}
        </p>
      )}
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
          onOpenAlternateSource={switchSource}
          onRefreshChapter={refreshChapter}
          onCurrentChapterImageFailure={tryCanonicalFallback}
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
          nextWarning={nextWarning}
          onOpenAlternateSource={switchSource}
          onRefreshChapter={refreshChapter}
          onCurrentChapterImageFailure={tryCanonicalFallback}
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
