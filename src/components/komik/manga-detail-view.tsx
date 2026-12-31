"use client";

import { useState, useMemo, useDeferredValue, useEffect } from "react";
import { Play, SortAscending, SortDescending, Book, MagnifyingGlass } from "@phosphor-icons/react";
import { MangaCover } from "@/components/komik/manga-cover";
import Link from "next/link";
import { useMounted } from "@/shared/hooks/use-mounted";
import { useValidatedChapters } from "@/shared/hooks/use-short-chapters";
import { chapterIssues, isShortForm } from "@/shared/lib/sources/chapter-validator";
import { useMediaQuery } from "@/shared/hooks/use-media-query";
import { formatDisplayFormat, formatDisplayStatus } from "@/shared/lib/comic-display-labels";
import { getReaderHref, getSafeMangaDetailBackHref } from "@/shared/lib/routes";
import { beginNavigationIntent } from "@/shared/lib/navigation-intent";
import { MangaActions } from "@/components/komik/manga-actions";
import { useVerifiedSourceGroup } from "@/shared/hooks/use-verified-source-group";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { useLibraryStore } from "@/shared/store/library-store";
import { collectExplicitNsfwRefs, resolveVerifiedWorkResume } from "@/shared/lib/work-resolution";
import { readingProgress } from "./card/reading-progress";
import { useDeviceOffline } from "@/shared/hooks/use-device-offline";
import { useDownloadStore } from "@/shared/store/download-store";
import { useHistoryStore } from "@/shared/store/history-store";
import { Button } from "@/components/ui/button";
import { classifyContent } from "@/shared/sources/content-policy";
import { ChapterRow } from "@/components/komik/chapter-row";
import { ChapterSequenceWarning } from "./chapter-sequence-warning";
import { MangaRecommendations } from "@/components/komik/manga-recommendations";
import { MangaStatusButton } from "@/components/komik/manga-status-button";
import { MangaCollectionButton } from "@/components/komik/manga-collection-button";
import { PageHeader } from "@/components/chrome/header";
import { MangaHeaderActions } from "./manga-header-actions";
import { MangaSourceSelector } from "./manga-source-selector";
import { ReaderRadarBadges } from "./reader-radar-badges";
import { Star } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { apiClient } from "@/shared/api-client";
import { useRef } from "react";
import { useVirtualizer } from '@tanstack/react-virtual';
import { useSearchParams, useRouter } from "next/navigation";
import { SearchInput } from "@/components/ui/search-input";
import { EmptyState } from "@/components/states/empty-state";
import { cn } from "@/shared/utils/cn";
import { MangaDetailLayout } from "./manga-detail-layout";
import { normalizeSynopsis } from "@/shared/utils/normalize";
import { getMangaTransitionNames } from "@/shared/lib/motion/transition-identity";
import { MorphIcon } from "@/components/motion/morph-icon";
import { ContentAccessBoundary } from "@/components/komik/content-access-boundary";
import { morphIconPairs } from "@/shared/lib/motion/morph-icons";
import { transitions } from "@/shared/lib/motion/tokens";
import { motion, useReducedMotion } from "motion/react";
import type { MangaDetail, Chapter } from "@/shared/types/source";
import { mangaUpdatesReferenceHref, type MangaUpdatesReference } from "@/shared/lib/manga-updates-reference";
import {
  resolveChapterAnchorIndex,
} from "@/shared/lib/chapter-continuity";

const CHAPTER_ITEM_ESTIMATED_SIZE = 70;

function formatAuthor(author?: string | null): string | null {
  if (!author) return null;
  const trimmed = author.trim();
  const lower = trimmed.toLowerCase();
  if (
    !trimmed ||
    lower === "unknown" ||
    lower === "-" ||
    lower === "tbd" ||
    lower === "n/a" ||
    lower === "?" ||
    lower === "undefined"
  ) {
    return null;
  }
  if (lower === "menyusul") {
    return "Penulis: Menyusul";
  }
  if (lower.startsWith("penulis:")) {
    return trimmed;
  }
  return `Penulis: ${trimmed}`;
}

interface MangaDetailViewProps {
  sourceId: string;
  mangaId: string;
  detail: MangaDetail;
  chapters: Chapter[];
  chapterLoadError?: string;
  metadataReference?: MangaUpdatesReference;
}

export function MangaDetailView(props: MangaDetailViewProps) {
  return <ContentAccessBoundary sourceId={props.sourceId} item={props.detail}><MangaDetailContent {...props} /></ContentAccessBoundary>;
}

function MangaDetailContent({
  sourceId,
  mangaId,
  detail,
  chapters: sourceChapters,
  chapterLoadError,
  metadataReference,
}: MangaDetailViewProps) {
  const router = useRouter();
  const [sortOrder, setSortOrder] = useState<"desc" | "asc">("desc");
  const [searchQuery, setSearchQuery] = useState("");
  const [isExpanded, setIsExpanded] = useState(false);
  const [mobileTab, setMobileTab] = useState<"chapters" | "info">("chapters");
  const isMounted = useMounted();
  const isDesktop = useMediaQuery("(min-width: 768px)");
  const MobileTitleTag = isDesktop ? "p" : "h1";
  const DesktopTitleTag = isDesktop ? "h1" : "p";
  const displayFormat = formatDisplayFormat(detail.format);
  const displayStatus = formatDisplayStatus(detail.status);
  const reducedMotion = useReducedMotion();

  const metadataHref = metadataReference && mangaUpdatesReferenceHref(metadataReference.id);
  const authorDisplay = useMemo(() => formatAuthor(detail.author), [detail.author]);
  const cleanedSynopsis = useMemo(() => normalizeSynopsis(detail.description || ""), [detail.description]);

  const { data: ratingData } = useQuery({
    queryKey: ["rating-score", sourceId, mangaId],
    queryFn: () => apiClient.getRatingScore(detail.title),
    retry: false,
    staleTime: 1000 * 60 * 60, // 1 hour
    enabled: true,
  });

  const ratingScore = ratingData?.score;
  const displayScore = ratingScore ?? detail.score;

  const transitionNames = getMangaTransitionNames(sourceId, mangaId);
  const coverTransitionName = transitionNames.cover;
  const titleTransitionName = transitionNames.title;

  const searchParams = useSearchParams();
  const returnTo = searchParams.get("returnTo");
  const backHref = getSafeMangaDetailBackHref(returnTo);
  const readerReturnTo = backHref;

  const getLatestForManga = useHistoryStore((state) => state.getLatestForManga);
  const offline = useDeviceOffline();
  const downloads = useDownloadStore(state => state.downloads);
  const historyItems = useHistoryStore((state) => state.items); // keep subscription
  const chapters = useValidatedChapters(sourceId, mangaId, sourceChapters, detail, historyItems);
  const issues = useMemo(() => chapterIssues(mangaId, chapters ?? [], detail), [mangaId, chapters, detail]);
  const savedTags = detail.vibeTags
    ? [...new Set([...detail.vibeTags, ...detail.genres.filter(tag => isShortForm(tag))])]
    : detail.genres;
  const latestRead = isMounted ? getLatestForManga(sourceId, mangaId) : undefined;
  const historyItem = latestRead?.sourceId === sourceId && latestRead.mangaId === mangaId ? latestRead : undefined;
  const verifiedSources = [...(detail.mirrors?.filter(mirror => detail.canonicalId && mirror.canonicalId === detail.canonicalId && mirror.sourceId !== sourceId).map(mirror => ({ sourceId: mirror.sourceId, mangaId: mirror.sourceSlug })) ?? []), ...(detail.verifiedCatalogIdentity?.refs.some(ref => ref.sourceId === sourceId && ref.mangaId === mangaId) ? detail.verifiedCatalogIdentity.refs : [])];
  const group = useVerifiedSourceGroup(sourceId, mangaId, verifiedSources);
  const disabledSources = useSourcePreferencesStore(state => state.disabledSources);
  const sourceDisabled = disabledSources.includes(sourceId);
  const hideNsfw = useSettingsStore(state => state.hideNsfw);
  const showNonExplicit = useSettingsStore(state => state.showNonExplicit);
  const saved = useLibraryStore(state => state.items);
  const decision = isMounted && group ? resolveVerifiedWorkResume({
    group, historyItems, disabledSources, hideNsfw, perTitlePrefs: {},
    deviceOffline: offline, cachedSourceRefs: Object.values(downloads).filter(item=>item.status==="downloaded"),
    explicitNsfwRefs: collectExplicitNsfwRefs([...Object.values(saved), ...Object.values(historyItems)], showNonExplicit),
  }).decision : null;
  const cursor = decision?.action === "resume" && decision.chapterId
    ? Object.values(historyItems).find(row => row.sourceId === decision.source.sourceId &&
        row.mangaId === decision.source.mangaId && row.chapterId === decision.chapterId)
    : historyItem;
  const sameSource = !cursor || (cursor.sourceId === sourceId && cursor.mangaId === mangaId);

  const deferredSearchQuery = useDeferredValue(searchQuery);

  const sortedChapters = useMemo(() => {
    if (!chapters) return [];
    let result = chapters;
    if (deferredSearchQuery.trim()) {
      const lowerQuery = deferredSearchQuery.trim().toLowerCase();
      result = result.filter(c =>
        (c.title || "").toLowerCase().includes(lowerQuery) ||
        String(c.number).includes(lowerQuery)
      );
    }
    if (sortOrder === "asc") return [...result].reverse();
    return result;
  }, [chapters, sortOrder, deferredSearchQuery]);

  const parentRef = useRef<HTMLDivElement>(null);
  // TanStack Virtual returns non-memoizable helpers; the existing reader list
  // relies on this pattern and remains excluded from React Compiler memoization.
  // eslint-disable-next-line react-hooks/incompatible-library
  const rowVirtualizer = useVirtualizer({
    count: sortedChapters.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => CHAPTER_ITEM_ESTIMATED_SIZE,
    overscan: 20,
  });

  // Entering a new detail starts at its hero, while the chapter viewport is
  // anchored separately to reading history below.
  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  }, [sourceId, mangaId]);

  const anchorKeyRef = useRef("");
  const chapterAnchorIndex = useMemo(
    () => resolveChapterAnchorIndex(sortedChapters, historyItem?.chapterId),
    [sortedChapters, historyItem?.chapterId]
  );

  useEffect(() => {
    if (
      !isMounted ||
      !historyItem?.chapterId ||
      deferredSearchQuery.trim() ||
      chapterAnchorIndex < 0
    ) {
      return;
    }

    const anchorKey = `${sourceId}::${mangaId}::${historyItem.chapterId}::${sortOrder}`;
    if (anchorKeyRef.current === anchorKey) return;

    const doScroll = () => {
      rowVirtualizer.scrollToIndex(chapterAnchorIndex, { align: "center" });
      anchorKeyRef.current = anchorKey;
    };

    const frame = requestAnimationFrame(doScroll);
    const timer = setTimeout(doScroll, 150);

    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [
    chapterAnchorIndex,
    deferredSearchQuery,
    historyItem?.chapterId,
    isMounted,
    mangaId,
    rowVirtualizer,
    sortOrder,
    sourceId,
  ]);

  const coverUrl = detail.coverUrl;
  const firstChapter = chapters?.findLast(chapter => !chapter.isLocked);

  const showContinue = !!cursor;
  const continueChapterId = cursor?.chapterId;
  const startChapterId = firstChapter?.id;

  const continueChapterLabel = useMemo(() => {
    if (!continueChapterId) return "";
    if (!sameSource) return cursor?.chapterTitle || "Chapter";
    const match = chapters?.find(c => c.id === continueChapterId);
    if (match) return match.title || `Chapter ${match.number}`;
    if (historyItem?.chapterId === continueChapterId && historyItem?.chapterTitle) {
      return historyItem.chapterTitle;
    }
    return "Chapter";
  }, [continueChapterId, chapters, historyItem, sameSource, cursor]);

  const renderMainAction = () => {
    if (sourceDisabled && (!cursor || cursor.sourceId === sourceId)) return <p role="status">Sumber ini dinonaktifkan.</p>;
    if (decision?.action === "unavailable" || decision?.action === "offline" || (!offline && sameSource && continueChapterId && !chapters?.some(ch => ch.id === continueChapterId && !ch.isLocked))) {
      return <p role="status">Chapter terakhir belum tersedia. Riwayatmu tetap tersimpan.</p>;
    }
    if ((!offline && sameSource && chapterLoadError) || (!startChapterId && !continueChapterId) || (offline && !continueChapterId)) {
      return (
        <div className="w-full md:w-auto mt-2 md:mt-0">
          <Button disabled variant="outline" size="lg" className="w-full px-3 md:w-auto md:min-w-52">
            {chapterLoadError ? "Chapter belum bisa dimuat" : "Belum ada chapter"}
          </Button>
        </div>
      );
    }

    const isContinue = showContinue && !!continueChapterId;
    const targetChapterId = (isContinue ? continueChapterId : startChapterId)!;
    const primaryLabel = isContinue ? "Lanjutkan" : "Mulai Baca";
    const companionLabel = isContinue
      ? continueChapterLabel.replace('Chapter', 'Ch.')
      : (firstChapter ? (firstChapter.title?.startsWith('Ch') ? firstChapter.title : `Chapter ${firstChapter.number ?? 1}`) : "Chapter 1");
    const position = isContinue && cursor ? readingProgress(cursor) : null;
    const progressLabel = position?.percent ? `${position.percent}% ${position.series ? "judul" : "chapter"}` : null;
    const targetHref = getReaderHref(cursor?.sourceId ?? sourceId, cursor?.mangaId ?? mangaId, targetChapterId, readerReturnTo);

    return (
      <div className="w-full md:w-auto mt-2 md:mt-0">
        <Button
          asChild
          variant="primary"
          size="lg"
          className="w-full gap-2 px-3 md:w-auto md:min-w-52 md:px-5"
        >
          <Link
            href={targetHref}
            onClick={() => beginNavigationIntent(targetHref)}
            aria-label={`${primaryLabel} - ${companionLabel}`}
          >
            <Play size={18} className="shrink-0" fill="currentColor" weight="fill" />
            <span className="tracking-tight">{primaryLabel}</span>
            <span aria-hidden="true" className="font-normal select-none">•</span>
            <span className="max-w-40 truncate text-sm font-medium tracking-tight">
              {companionLabel}
            </span>
            {progressLabel && (
              <span className="border-s border-current ps-2 text-xs font-bold tracking-tight">
                {progressLabel}
              </span>
            )}
          </Link>
        </Button>
      </div>
    );
  };

  const metadata = (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {displayFormat && <span className="ink-caption">{displayFormat}</span>}
        {Number(displayScore) > 0 && (
          <span className="ink-caption">
            <Star weight="fill" size={12} aria-hidden="true" />
            <span className="sr-only">Nilai </span>
            <span suppressHydrationWarning>{Number(displayScore).toFixed(1)}</span>
          </span>
        )}
        {displayStatus && <span className="ink-caption">{displayStatus}</span>}
        <MangaSourceSelector sourceId={sourceId} mangaId={mangaId} title={detail.title} verifiedSources={verifiedSources} returnTo={backHref} replaceDetail />
      </div>
    </>
  );

  const renderActions = () => (
    <>
      <MangaActions
        canonicalId={detail.canonicalId}
        vibeTags={savedTags}
        format={detail.format}
        sourceId={sourceId}
        mangaId={mangaId}
        title={detail.title}
        isNsfw={detail.isNsfw}
        coverUrl={detail.coverUrl}
        author={detail.author}
        status={detail.status}
      />
      <MangaStatusButton sourceId={sourceId} mangaId={mangaId} />
      <MangaCollectionButton
        sourceId={sourceId}
        mangaId={mangaId}
        mangaDetail={{
          title: detail.title,
          canonicalId: detail.canonicalId,
          vibeTags: savedTags,
          format: detail.format,
          isNsfw: detail.isNsfw,
          coverUrl: detail.coverUrl,
          author: detail.author,
          status: detail.status,
        }}
      />
    </>
  );

  return (
    <div
      className="contents"
      style={{ "--vt-cover": coverTransitionName, "--vt-title": titleTransitionName } as React.CSSProperties}
    >
      <MangaDetailLayout
        activeMobileTab={mobileTab}
        onMobileTabChange={setMobileTab}
        chapterCount={chapters?.length ?? 0}
        backdrop={detail.coverUrl && (
          <MangaCover
            src={detail.coverUrl}
            alt=""
            className="bg-transparent"
            imageClassName="scale-110 opacity-30 dark:opacity-65 blur-md brightness-95 dark:brightness-75 transition-opacity"
          />
        )}
        header={
          <PageHeader
            title={detail.title}
            showBack={true}
            backHref={backHref}
            desktopPresentation="compact"
            headingOwner="content"
            mode="detail"
            variant="auto"
            detailTitleAnchorId="manga-detail-title-mobile"
            actions={
              <MangaHeaderActions
                sourceId={sourceId}
                mangaId={mangaId}
                title={detail.title}
              />
            }
          />
        }
        mobileTitle={
          <div id="manga-detail-title-mobile" className="min-w-0 space-y-1">
            <MobileTitleTag className="vt-title-mobile wrap-anywhere text-pretty text-lg leading-tight font-bold tracking-tight text-text-primary sm:text-2xl">
              {detail.title}
            </MobileTitleTag>
            {detail.originalTitle && detail.originalTitle.trim() !== detail.title.trim() && (
              <p className="wrap-anywhere text-sm text-text-secondary">{detail.originalTitle}</p>
            )}
          </div>
        }
        mobileCoverClassName="vt-cover-mobile"
        mobileCover={
          <MangaCover src={coverUrl} sourceId={sourceId} mangaId={mangaId} alt={detail.title} priority />
        }
        mobileMeta={
          <>
            {authorDisplay && (
              <p className="wrap-anywhere text-sm font-semibold text-text-primary">{authorDisplay}</p>
            )}
            {metadata}
          </>
        }
        desktopCoverClassName="vt-cover-desktop"
        desktopCover={
          <MangaCover src={coverUrl} sourceId={sourceId} mangaId={mangaId} alt={detail.title} priority />
        }
        desktopMeta={
          <>
            <div id="manga-detail-title-desktop" className="min-w-0">
              <DesktopTitleTag className="text-2xl lg:text-3xl font-bold tracking-tight leading-tight text-text-primary wrap-anywhere vt-title-desktop max-w-4xl">
                {detail.title}
              </DesktopTitleTag>
              {detail.originalTitle && detail.originalTitle.trim() !== detail.title.trim() && (
                <p className="mt-1 text-sm text-text-secondary wrap-break-word">
                  {detail.originalTitle}
                </p>
              )}
              {authorDisplay && <p className="mt-1 text-sm font-medium text-text-secondary wrap-break-word">{authorDisplay}</p>}
            </div>

            {metadata}
          </>
        }
        mainAction={renderMainAction()}
        actions={renderActions()}
        synopsis={
          <>
            <div className="mb-1 flex flex-wrap items-center justify-between gap-x-3">
              <h2 className="text-base font-bold tracking-tight text-text-primary">Sinopsis</h2>
              {cleanedSynopsis.length > 240 && (
                <button
                  type="button"
                  aria-expanded={isExpanded}
                  onClick={() => setIsExpanded(!isExpanded)}
                  className="inline-flex min-h-11 items-center gap-1 rounded-sm text-xs font-semibold text-accent transition-colors hover:text-accent-hover focus-visible:outline-2 focus-visible:outline-accent"
                >
                  {isExpanded ? "Lebih sedikit" : "Selengkapnya"}
                  <MorphIcon
                    icon={isExpanded ? morphIconPairs.disclosure.on : morphIconPairs.disclosure.off}
                    className="size-3"
                    aria-hidden="true"
                  />
                </button>
              )}
            </div>

            <motion.div
              layout={reducedMotion ? false : "size"}
              transition={reducedMotion ? { duration: 0 } : transitions.layout}
              className="overflow-hidden"
            >
              <p className={cn(
                "text-xs md:text-sm leading-relaxed text-text-secondary break-words",
                !isExpanded && cleanedSynopsis.length > 240 && "line-clamp-4"
              )}>
                {cleanedSynopsis || "Sinopsis belum tersedia"}
              </p>
            </motion.div>

            {metadataHref && metadataReference && (
              <p className="mt-2 text-xs text-text-secondary">
                Referensi metadata: <a href={metadataHref} className="text-accent underline" rel="noreferrer">{metadataReference.title} (MangaUpdates)</a>.
              </p>
            )}
            {detail.readerRadar && <ReaderRadarBadges radar={detail.readerRadar} />}
            {detail.genres && detail.genres.length > 0 && (
              <div className="mt-3.5 flex flex-wrap gap-2.5">
                {detail.genres.map((g) => (
                  <Link
                    key={g}
                    href={`/library?source=${sourceId}&genre=${encodeURIComponent(g)}`}
                    className="ink-chip min-h-11 max-w-full wrap-anywhere focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  >
                    {g}
                  </Link>
                ))}
              </div>
            )}
          </>
        }
        chapters={
          <>
            <div className="sticky top-(--chapter-header-sticky-top) z-20 flex flex-col gap-3 border-b border-border-default/40 bg-surface-raised/95 px-0.5 py-3.5 backdrop-blur-md">
              <div className="flex items-center justify-between">
                <h2 id="detail-chapters" className="flex flex-wrap items-center gap-x-2 text-lg font-bold tracking-tight text-text-primary md:text-xl">
                  Daftar chapter
                  <span className="ink-caption">
                    {searchQuery.trim() ? `${sortedChapters.length} / ${chapters?.length ?? 0}` : (chapters?.length ?? 0)}
                  </span>
                </h2>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setSortOrder(prev => prev === "desc" ? "asc" : "desc")}
                  className="shrink-0 gap-1.5 px-3 text-xs"
                >
                  {sortOrder === "desc" ? "Terbaru" : "Terlama"}
                  {sortOrder === "desc" ? <SortDescending size={16} /> : <SortAscending size={16} />}
                </Button>
              </div>

              {chapters && chapters.length > 20 && (
                <div className="flex items-center gap-2.5 w-full">
                  <SearchInput
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Cari chapter…"
                    aria-label="Cari chapter"
                    containerClassName="h-11 min-w-0 flex-1"
                  />
                </div>
              )}
            </div>

            {sourceDisabled ? <p role="status" className="my-6 text-sm text-text-secondary">Sumber ini dinonaktifkan.</p> : chapterLoadError ? (
              <div role="status" className="koma-inset my-6 space-y-3 p-4">
                <p className="text-sm leading-relaxed text-text-secondary">{chapterLoadError}</p>
                <div className="flex flex-wrap items-center gap-2.5">
                  <Button variant="outline" className="min-h-11" onClick={() => router.refresh()}>
                    Muat ulang chapter
                  </Button>
                  <Button asChild variant="primary" className="min-h-11 gap-2">
                    <Link href={`/search?q=${encodeURIComponent(detail.title)}`}>
                      <MagnifyingGlass size={16} weight="regular" />
                      Cari di sumber lain
                    </Link>
                  </Button>
                </div>
              </div>
            ) : !chapters || chapters.length === 0 ? (
              <EmptyState
                icon={<Book size={32} weight="duotone" />}
                title="Belum ada chapter"
                description="Belum ada chapter dalam bahasa yang dipilih di sumber ini."
                className="my-6"
              />
            ) : (
              <div
                ref={parentRef}
                tabIndex={0}
                role="region"
                aria-labelledby="detail-chapters"
                className="chapter-scroll-viewport flex flex-col overflow-x-hidden overflow-y-auto outline-none focus-visible:outline-2 focus-visible:outline-accent"
              >
                <div
                  style={{
                    height: `${rowVirtualizer.getTotalSize()}px`,
                    width: '100%',
                    position: 'relative',
                  }}
                >
                  {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                    const chapter = sortedChapters[virtualRow.index];
                    const isRead = historyItems[`${sourceId}::${mangaId}::${chapter.id}`] !== undefined;
                    const isLastRead = historyItem?.chapterId === chapter.id;
                    const issue = issues.get(chapter.id);
                    const warning = issue && (
                      <ChapterSequenceWarning issue={issue} context={{ sourceId, detail, returnTo: readerReturnTo }} />
                    );

                    return (
                      <div
                        key={virtualRow.key}
                        data-index={virtualRow.index}
                        ref={rowVirtualizer.measureElement}
                        style={{
                          position: 'absolute',
                          top: 0,
                          left: 0,
                          width: '100%',
                          transform: `translateY(${virtualRow.start}px)`,
                        }}
                      >
                        {sortOrder === "desc" && warning}
                        <ChapterRow
                          sourceId={sourceId}
                          mangaId={mangaId}
                          chapterId={chapter.id}
                          chapterTitle={chapter.title}
                          mangaTitle={detail.title}
                          offlineSafe={classifyContent(detail) === "SAFE"}
                          returnTo={readerReturnTo}
                          date={chapter.date}
                          isRead={isRead}
                          isLastRead={isLastRead}
                          isLocked={chapter.isLocked}
                          isNotice={chapter.isNotice}
                        />
                        {sortOrder === "asc" && warning}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </>
        }
        recommendations={
          <MangaRecommendations
            sourceId={sourceId}
            currentMangaId={mangaId}
            title={detail.title}
            genres={detail.genres || []}
            description={detail.description}
            author={detail.author}
            format={detail.format}
            status={detail.status}
            originalTitle={detail.originalTitle}
            alternativeTitles={detail.alternativeTitles}
            coverUrl={detail.coverUrl}
          />
        }
      />
    </div>
  );
}
