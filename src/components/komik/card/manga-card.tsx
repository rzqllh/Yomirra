"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import {
  Play,
  DotsThreeVertical,
  BookOpen,
  Trash,
  Eye,
  Stack,
} from "@phosphor-icons/react";
import { useReducedMotion } from "motion/react";
import { getCanonicalSavedDetailHref, getMangaDetailHref, getReaderHref } from "@/shared/lib/routes";
import { beginNavigationIntent } from "@/shared/lib/navigation-intent";
import { IconButton } from "@/components/ui/icon-button";
import { resolveMangaCardWork } from "@/shared/lib/work-resolution";
import { MangaCover } from "../manga-cover";
import { BookmarkButton } from "../bookmark-button";
import { Button } from "@/components/ui/button";
import { useCollectionStore } from "@/shared/store/collection-store";
import { useUpdateStore, getUpdateKey } from "@/shared/store/update-store";
import { unreadCount } from "@/shared/lib/unread-chapters";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { getReadingOwnerRevision, isLocalReadingOwnerInvalidated } from "@/shared/lib/local-data-owner";
import { useHistoryStore, type HistoryItem } from "@/shared/store/history-store";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useMounted } from "@/shared/hooks/use-mounted";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { MangaSourceSelector } from "../manga-source-selector";
import type { SourceBinding } from "@/shared/lib/canonical-search";
import type { MangaKey, ReadingStatus } from "@/shared/types/collection";
import type { MangaUpdateItem } from "@/shared/types/update";
import type { BaseCardProps, WorkIdentityMenuActions } from "./types";
import { cn } from "@/shared/utils/cn";
import { getReleaseRelativeTime } from "@/shared/utils/date";
import { getMangaTransitionNames } from "@/shared/lib/motion/transition-identity";
import { normalizePublicationStatus } from "@/shared/lib/schedule-policy";
import { normalizeSynopsis } from "@/shared/utils/normalize";

import { formatDisplayFormat, formatDisplayStatus } from "@/shared/lib/comic-display-labels";

import { toast } from "@/shared/lib/notify";
import { MangaCardMeta, mangaCardInteraction } from "./primitives";
import { MangaCardLayout } from "./manga-card-layout";
import {
  CollapsibleBadgeRow,
  LazySynopsisPreview,
  type CollapsibleBadgeRowProps,
} from "./manga-card-parts";

export { CollapsibleBadgeRow, type CollapsibleBadgeRowProps, MangaCardLayout };

export type MangaCardVariant = "grid" | "list" | "discovery" | "rank" | "progress";

export interface MangaCardProps extends BaseCardProps {
  /** Precomputed results must not fetch missing covers or synopses from a source. */
  allowDetailFetch?: boolean;
  variant?: MangaCardVariant;
  viewMode?: "grid" | "compact";
  showSourceBadge?: boolean;
  /** Keep list cards scannable: skip the synopsis line and its lazy fetch. */
  hideSynopsis?: boolean;
  savedLibraryCard?: boolean;
  savedChapterUpdates?: MangaUpdateItem[];
  savedReadingStatus?: ReadingStatus;
  savedUnread?: boolean | number;
  sourceBindings?: SourceBinding[];
  canonicalDetailHref?: string;
  resumeHref?: string;
  showBookmarkAction?: boolean;
  rank?: number;
  latestChapterTime?: string;
  historyItem?: HistoryItem;
  progressPercent?: number;
  progressKind?: "series" | "chapter";
  chapterTitle?: string;
  chapterId?: string;
  onDeleteOverride?: (sourceId: string, mangaId: string, title: string) => void;
  workIdentityActions?: WorkIdentityMenuActions;
  animateReveal?: boolean;
  index?: number;
  className?: string;
}

export function MangaCard({
  manga,
  allowDetailFetch = true,
  sourceId,
  explicitSearchSourceIds,
  variant = "discovery",
  viewMode = "grid",
  priority = false,
  displayScore,
  showSourceBadge = true,
  hideSynopsis = false,
  savedLibraryCard = false,
  savedChapterUpdates,
  savedReadingStatus,
  savedUnread,
  sourceBindings,
  canonicalDetailHref,
  resumeHref,
  showBookmarkAction = true,
  rank,
  latestChapterTime,
  historyItem,
  progressPercent,
  progressKind,
  chapterTitle,
  chapterId,
  onDeleteOverride,
  workIdentityActions,
  animateReveal,
  index,
  className,
}: MangaCardProps) {
  const [managementOpen, setManagementOpen] = React.useState(false);
  const hasCollectionManagement = Boolean(workIdentityActions?.onOpenManageSources ||
    workIdentityActions?.onOpenMergePicker || (workIdentityActions?.canUndoMerge && workIdentityActions.onUndoMerge));
  const launchManagementAction = (action: () => void) => {
    setManagementOpen(false);
    // Allow the current dialog to close before opening its task-specific sheet.
    requestAnimationFrame(action);
  };
  const managementDialog = (title: string, extra?: React.ReactNode) => (
    <Dialog open={managementOpen} onOpenChange={setManagementOpen}>
      <DialogContent className="max-w-sm" onCloseAutoFocus={event => {
        event.preventDefault();
        menuTrigger.current?.focus({ preventScroll: true });
      }}>
        <DialogHeader className="pr-12">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{manga.title}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          {workIdentityActions?.onOpenManageSources && <Button variant="outline" onClick={() => launchManagementAction(workIdentityActions.onOpenManageSources!)}>Kelola sumber</Button>}
          {workIdentityActions?.onOpenMergePicker && <Button variant="outline" onClick={() => launchManagementAction(workIdentityActions.onOpenMergePicker!)}>Gabungkan judul</Button>}
          {workIdentityActions?.canUndoMerge && workIdentityActions.onUndoMerge && <Button variant="outline" onClick={() => launchManagementAction(workIdentityActions.onUndoMerge!)}>Batalkan penggabungan</Button>}
          {extra}
        </div>
      </DialogContent>
    </Dialog>
  );
  const publicationStatus = normalizePublicationStatus(manga.status);
  const publicationStatusLabel = formatDisplayStatus(publicationStatus);
  const pathname = usePathname() || "";
  const searchParams = useSearchParams();
  const mounted = useMounted();
  const prefersReducedMotion = useReducedMotion();
  const calmMotion = useSettingsStore((state) => state.motionMode === "calm");
  const reducedMotion = mounted ? Boolean(prefersReducedMotion || calmMotion) : false;
  const hasIntersectionObserver = mounted && typeof window !== "undefined" && typeof window.IntersectionObserver !== "undefined";
  const shouldReveal = Boolean(animateReveal && !reducedMotion && hasIntersectionObserver);

  const mangaKey = `${sourceId}::${manga.id}` as MangaKey;
  const readingStatus = useCollectionStore(
    (state) => savedReadingStatus ?? state.readingStatusByManga[mangaKey]
  );
  const savedTitleId = historyItem?.savedTitleId;
  const legacyUpdateKey = getUpdateKey(sourceId, manga.id);
  const progressUpdateItem = useUpdateStore((state) => {
    if (savedUnread !== undefined && variant !== "progress") return;
    const byId = savedTitleId ? state.items[savedTitleId] : undefined;
    if (byId) return byId;
    return state.items[legacyUpdateKey] ?? Object.values(state.items).find(
      row => row.sourceId === sourceId && row.mangaId === manga.id,
    );
  });
  const count = useHistoryStore((state) => typeof savedUnread === "number" ? savedUnread :
    unreadCount(progressUpdateItem, variant === "progress" ? state.items : undefined, sourceBindings));
  const isUnread = count !== undefined ? count > 0 : savedUnread ?? Boolean(progressUpdateItem?.latestChapterId && !progressUpdateItem.seenAt);
  const unreadLabel = count ? count + " chapter belum dibaca" : undefined;
  const unreadBadge = count ? (
    <span className="inline-flex items-center gap-1 rounded-sm bg-accent px-1.5 py-0.5 text-xs font-bold tabular-nums text-accent-on"
      data-testid="unread-chapters" title={unreadLabel}>
      <BookOpen size={14} weight="bold" aria-hidden="true" />{count}
    </span>
  ) : null;
  const storedDisabledSources = useSourcePreferencesStore((state) => state.disabledSources);
  const disabledSources = Array.isArray(storedDisabledSources) ? storedDisabledSources : [];
  const hideNsfw = useSettingsStore((state) => state.hideNsfw);
  const showNonExplicit = useSettingsStore((state) => state.showNonExplicit);
  const removeMangaHistory = useHistoryStore((state) => state.removeMangaHistory);

  const fullPath = (pathname || "") + (searchParams?.toString() ? `?${searchParams.toString()}` : "");

  const transitionNames = getMangaTransitionNames(sourceId, manga.id);
  const vtStyle = {
    "--vt-name": transitionNames.cover,
    "--vt-title-name": transitionNames.title,
  } as React.CSSProperties;

  const scoreToDisplay = displayScore ?? manga.score;
  const effectiveRank = rank ?? manga.rank;
  const effectiveTime = latestChapterTime ?? manga.latestChapterTime;

  const {
    sourceDisplayName,
    availableBindings,
    isMultiSource,
    noEligibleSource,
    cardSourceId,
    cardMangaId,
    cardManga,
    gridLatestChapter,
    sourceName,
    cardDetailHref,
    allowCatalogNavigation,
    isContentAllowed,
  } = resolveMangaCardWork({
    sourceId,
    manga: manga as typeof manga & { sourceBindings?: SourceBinding[] },
    sourceBindings,
    canonicalDetailHref,
    savedLibraryCard,
    savedChapterUpdates,
    disabledSources,
    explicitSearchSourceIds,
    hideNsfw,
    showNonExplicit,
    fullPath,
    showSourceBadge,
  });
  const [isSourceDialogOpen, setIsSourceDialogOpen] = React.useState(false);
  const menuTrigger = React.useRef<HTMLButtonElement>(null);
  const pickerItem = (
    <DropdownMenuItem className="min-h-11 text-xs" onSelect={() => setIsSourceDialogOpen(true)}>
      <Stack size={14} /> Pilih sumber
    </DropdownMenuItem>
  );
  const picker = isSourceDialogOpen && (
    <MangaSourceSelector open onOpenChange={setIsSourceDialogOpen} triggerRef={menuTrigger}
      sourceId={cardSourceId} mangaId={cardMangaId} title={manga.title}
      verifiedSources={manga.verifiedCatalogIdentity?.refs.some(ref => ref.sourceId === cardSourceId && ref.mangaId === cardMangaId) ? manga.verifiedCatalogIdentity.refs : undefined}
      returnTo={fullPath} />
  );
  const cardAriaLabel = allowCatalogNavigation ? `Lihat katalog ${manga.title}` : `Lihat ${manga.title}`;

  // Fail closed at render time as well as at the API boundary. This also
  // protects already-mounted and cached lists when NSFW is switched OFF.
  // Do not mount card covers, synopsis queries, bookmark or reader links.
  if (!isContentAllowed) return null;

  // Progress variant for bookmarks and history
  if (variant === "progress") {
    const effChapterId = chapterId || historyItem?.chapterId || "";
    const rawChapterTitle = (chapterTitle || historyItem?.chapterTitle || "").trim();
    const resolvedChapterNumber =
      historyItem?.chapterNumber != null && Number.isFinite(historyItem.chapterNumber)
        ? historyItem.chapterNumber
        : null;
    const resolvedChapterTitle =
      rawChapterTitle && rawChapterTitle.toLowerCase() !== "chapter"
        ? rawChapterTitle
        : resolvedChapterNumber !== null
          ? `Chapter ${resolvedChapterNumber}`
          : null;
    const effChapterTitle = resolvedChapterTitle ?? (effChapterId ? "Chapter" : "Detail");
    const readerHref = resumeHref ?? (effChapterId ? getReaderHref(sourceId, manga.id, effChapterId, fullPath) : getMangaDetailHref(sourceId, manga.id, fullPath));
    const detailHref = canonicalDetailHref ?? getMangaDetailHref(sourceId, manga.id, fullPath);
    const unavailableResume = !readerHref.includes("/read/");

    const updateItem = progressUpdateItem;

    const hasNewChapter = count === undefined && Boolean(
      (updateItem && !updateItem.seenAt) ||
      (updateItem?.latestChapterId && effChapterId && updateItem.latestChapterId !== effChapterId)
    );

    const isOngoingStatus = historyItem?.status?.toUpperCase() === "ONGOING" || manga.status?.toUpperCase() === "ONGOING";

    const computeSeriesProgress = () => {
      if (progressPercent !== undefined) return progressPercent;
      if (historyItem?.seriesProgressPercent !== undefined && historyItem.seriesProgressPercent > 0) {
        return historyItem.seriesProgressPercent;
      }
      if (historyItem?.totalChapters && historyItem.totalChapters > 0) {
        const count = historyItem.chapterIndex ?? historyItem.chapterNumber;
        if (count !== undefined && count > 0) {
          return Math.min(100, Math.max(1, Math.round((count / historyItem.totalChapters) * 100)));
        }
      }
      return historyItem?.progressPercent ?? 0;
    };

    const rawProgress = computeSeriesProgress();
    const progress = Math.min(100, Math.max(0, Math.round(rawProgress)));

    // Badge "Baru" only displays if user was previously caught up (rawProgress >= 100) and a new release dropped
    const wasCaughtUp = rawProgress >= 100;
    const hasFreshUpdate = Boolean(hasNewChapter || isUnread);
    const showNewBadge = hasFreshUpdate && wasCaughtUp;

    const isCompleted = progress === 100 && !hasFreshUpdate && !isOngoingStatus;
    const hasMissingPosition = progress === 0 && !resolvedChapterTitle;
    const progressStyle = {
      "--progress-width": `${progress}%`,
    } as React.CSSProperties;

    const deletionRefs = sourceBindings?.length ? sourceBindings : [{ sourceId, mangaId: manga.id }];
    const scheduleRemoval = (refs: typeof deletionRefs) => {
      if (!window.confirm(`Hapus riwayat ${manga.title} dari ${refs.length > 1 ? "semua sumber" : "sumber ini"}?`)) return;
      const revision = getReadingOwnerRevision();
      const expiresAt = Date.now() + 4500;
      const timer = setTimeout(() => {
        if (revision !== getReadingOwnerRevision() || isLocalReadingOwnerInvalidated()) return;
        for (const ref of refs) removeMangaHistory(ref.sourceId, ref.mangaId);
      }, Math.max(0, expiresAt - Date.now()));
      toast.info(refs.length > 1 ? "Riwayat semua sumber akan dihapus" : "Riwayat sumber ini akan dihapus", {
        expiresAt, description: manga.title, action: { label: "Urungkan", onClick: () => clearTimeout(timer) }
      });
    };
    const handleDeleteHistory = (event: React.MouseEvent) => {
      event.stopPropagation();
      if (onDeleteOverride) {
        if (window.confirm(`Hapus riwayat ${manga.title} dari ${deletionRefs.length > 1 ? "semua sumber" : "sumber ini"}?`)) {
          onDeleteOverride(sourceId, manga.id, manga.title);
        }
      }
      else scheduleRemoval(deletionRefs);
    };

    const sourceBadgeCount = Math.max(
      sourceBindings?.length ?? 0,
      availableBindings.length,
      workIdentityActions?.sourceBindingsCount ?? 1
    );

    return (
      <MangaCardLayout
        variant="progress"
        className={className}
        title={manga.title}
        hasMenu
        link={{
          href: detailHref,
          "aria-description": unreadLabel,
          "aria-label": `Buka katalog ${manga.title}`,
          onClick: () => beginNavigationIntent(detailHref),
        }}
        cover={
          <MangaCover
            src={manga.coverUrl}
            sourceId={sourceId}
            mangaId={allowDetailFetch ? manga.id : undefined}
            alt={manga.title}
            imageClassName={mangaCardInteraction.coverImage}
          />
        }
        metadata={
          <>
            <MangaCardMeta className="wrap-anywhere font-semibold text-accent">
              {sourceBadgeCount > 1 ? `${sourceDisplayName} · +${sourceBadgeCount - 1} sumber` : sourceDisplayName}
            </MangaCardMeta>
            {unreadBadge ?? (showNewBadge && <span className="ink-caption ink-caption-sm ink-caption-accent">Baru</span>)}
          </>
        }
        chapter={hasMissingPosition ? "Posisi baca belum tersedia" : effChapterTitle}
        actions={
          <>
            <div className="min-w-0 flex-1 space-y-1.5">
              {!hasMissingPosition && (
                <span
                  className={cn("block text-xs font-bold tabular-nums", isCompleted ? "text-status-success-fg status-success" : "text-accent")}
                  title={progressKind === "series" ? "Perkiraan progres seluruh judul" : progressKind === "chapter" ? "Posisi baca chapter" : undefined}
                >
                  {progress === 100 && isOngoingStatus && progressKind === "series" && !hasFreshUpdate ? "100% · Sudah menyusul" : progress > 0 ? `${progress}%${progressKind ? ` ${progressKind === "series" ? "judul" : "chapter"}` : ""}` : "Baru mulai"}
                </span>
              )}
              <div className="ink-progress-track">
                <div
                  className={cn("ink-progress-fill", isCompleted && "bg-status-success-fg")}
                  style={progressStyle}
                  role="progressbar"
                  aria-label={progressKind === "series" ? "Perkiraan progres judul" : "Posisi baca chapter"}
                  aria-valuenow={progress}
                  aria-valuemin={0}
                  aria-valuemax={100}
                />
              </div>
            </div>
            {unavailableResume ? <div className="flex min-w-0 flex-col gap-1 text-xs"><span role="status">Chapter terakhir belum tersedia.</span><Link href={detailHref} aria-label={`Lihat detail komik ${manga.title}`} className="text-accent underline min-h-11 inline-flex items-center">Lihat detail</Link></div> : <Button asChild variant="primary" className="shrink-0 px-3 text-xs">
              <Link
                href={readerHref}
                prefetch={false}
                onClick={() => beginNavigationIntent(readerHref)}
                aria-label={
                  hasMissingPosition || !effChapterTitle || (resumeHref && !resumeHref.includes("/read/"))
                    ? `Lanjut baca ${manga.title}`
                    : `Lanjut baca ${manga.title}, ${effChapterTitle}`
                }
              >
                <Play weight="fill" aria-hidden="true" />
                Lanjut
              </Link>
            </Button>}
          </>
        }
      >
        <div className="absolute right-1 top-1 z-20">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton ref={menuTrigger} type="button" className="border-0 shadow-none" aria-label={`Opsi untuk ${manga.title}`}>
                <DotsThreeVertical weight="bold" />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52 z-50">
              {pickerItem}
              <DropdownMenuItem onSelect={() => setManagementOpen(true)}>Kelola riwayat</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {managementDialog("Kelola riwayat", <>
          {deletionRefs.length > 1 && <Button variant="outline" className="text-semantic-error" onClick={() => {setManagementOpen(false); scheduleRemoval([{sourceId,mangaId:manga.id}]);}}>Hapus riwayat sumber ini</Button>}
          <Button variant="outline" className="text-semantic-error" onClick={event => {setManagementOpen(false); handleDeleteHistory(event);}}>
            <Trash size={14} /> {deletionRefs.length > 1 ? "Hapus riwayat semua sumber (" + deletionRefs.length + ")" : "Hapus dari riwayat"}
          </Button>
        </>)}
        {picker}
      </MangaCardLayout>
    );
  }

  const isList = variant === "list" || variant === "rank" || (variant === "discovery" && viewMode === "compact");
  const unavailable = noEligibleSource && !allowCatalogNavigation;
  const navigationHref = unavailable ? getCanonicalSavedDetailHref(`${sourceId}::${manga.id}`) : cardDetailHref;
  const extras = manga as typeof manga & {
    type?: string;
    synopsis?: string;
    summary?: string;
    excerpt?: string;
    views?: string | number;
  };
  const description = isList && !hideSynopsis && (manga.description || extras.synopsis || extras.summary || extras.excerpt);
  const synopsis = description ? normalizeSynopsis(description) : "";
  const format = formatDisplayFormat(manga.format || extras.type);
  // A timestamp from the primary listing must not describe an alternate or a newer saved chapter.
  const time = mounted && !noEligibleSource && cardSourceId === sourceId && cardMangaId === manga.id &&
    gridLatestChapter && gridLatestChapter === manga.latestChapter ? getReleaseRelativeTime(effectiveTime) : null;
  const readingLabel = readingStatus && {
    reading: "Dibaca",
    completed: "Selesai",
    "on-hold": "Ditunda",
    dropped: "Dihentikan",
    "plan-to-read": "Rencana",
  }[readingStatus];
  const source = noEligibleSource
    ? savedLibraryCard ? "Sumber belum tersedia" : "Sumber tidak tersedia"
    : isMultiSource
      ? availableBindings.some(binding => binding.sourceId === sourceId && binding.mangaId === manga.id)
        ? `${sourceDisplayName} · +${availableBindings.length - 1} sumber`
        : `${availableBindings.length} Sumber`
      : sourceName;

  const chapterLabel = gridLatestChapter || (!savedLibraryCard && "Chapter terbaru belum tersedia");
  const viewCount = isList && extras.views ? typeof extras.views === "number" ? extras.views.toLocaleString("id-ID") : extras.views : null;
  const secondaryMetadata = viewCount ? <span className="inline-flex items-center gap-2">
    {format}<span className="inline-flex items-center gap-1"><Eye size={12} aria-hidden="true" />{viewCount}</span>
  </span> : format;
  const metadataDescription = [source, chapterLabel, Number(scoreToDisplay) > 0 && `Nilai ${Number(scoreToDisplay).toFixed(1)}`, time?.label, format, unreadLabel].filter(Boolean).join(" · ");

  return (
    <MangaCardLayout
      variant={isList ? "list" : "grid"}
      title={manga.title}
      hasMenu
      rank={effectiveRank}
      score={scoreToDisplay}
      style={vtStyle}
      className={className}
      revealIndex={shouldReveal ? index ?? 0 : undefined}
      link={{
        href: navigationHref,
        "aria-description": metadataDescription || undefined,
        "aria-label": variant === "rank" && !noEligibleSource && !isMultiSource ? `Baca ${manga.title}` : cardAriaLabel,
        onClick: () => beginNavigationIntent(navigationHref),
      }}
      cover={
        <MangaCover
          src={manga.coverUrl}
          sourceId={sourceId}
          mangaId={allowDetailFetch ? manga.id : undefined}
          alt={manga.title}
          priority={priority}
          imageClassName={mangaCardInteraction.coverImage}
        />
      }
      stamps={
        <>
          {unreadBadge ?? (isUnread && <span className="ink-caption ink-caption-sm ink-caption-accent">{savedLibraryCard ? "Belum dibaca" : "Baru"}</span>)}
          {readingLabel && <span className="ink-caption ink-caption-sm">{readingLabel}</span>}
          {publicationStatusLabel && !readingLabel && (
            <span className="ink-caption ink-caption-sm">{publicationStatusLabel}</span>
          )}
        </>
      }
      metadata={source ? <MangaCardMeta className={cn("block truncate font-semibold", noEligibleSource ? "text-status-warning-fg" : "text-accent")} title={source}>{source}</MangaCardMeta> : undefined}
      chapter={chapterLabel}
      releaseTime={time}
      format={secondaryMetadata}
      details={
        isList && (
          <>
            {synopsis ? (
              <MangaCardMeta as="p" data-card-slot="synopsis" className="manga-card-synopsis wrap-anywhere">{synopsis}</MangaCardMeta>
            ) : !hideSynopsis && allowDetailFetch && !noEligibleSource && variant !== "rank" && rank === undefined ? (
              <LazySynopsisPreview sourceId={cardSourceId} mangaId={cardMangaId} author={manga.author} />
            ) : null}
          </>
        )
      }
    >
      {showBookmarkAction && (
        <BookmarkButton
          variant="shiori"
          sourceId={cardSourceId}
          manga={cardManga}
          className={isList ? "manga-card-list-bookmark" : "shiori-btn-with-menu"}
        />
      )}

      <>
        <div className={cn("absolute z-20 flex items-center justify-center", isList ? cn("left-1", effectiveRank !== undefined ? "top-8" : "top-1") : "right-2 top-2")}>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton ref={menuTrigger} type="button" variant="surface" aria-label={`Opsi untuk ${manga.title}`}>
                <DotsThreeVertical weight="bold" />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52 z-50">
              {pickerItem}
              {hasCollectionManagement && <DropdownMenuItem onSelect={() => setManagementOpen(true)}>Kelola koleksi</DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </>
      {picker}
      {hasCollectionManagement && managementDialog("Kelola koleksi")}
    </MangaCardLayout>
  );
}
