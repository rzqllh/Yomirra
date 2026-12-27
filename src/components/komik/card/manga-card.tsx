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
  GitMerge,
  CheckCircle,
  SplitHorizontal,
  ArrowCounterClockwise,
} from "@phosphor-icons/react";
import { useReducedMotion } from "motion/react";
import { getMangaDetailHref, getReaderHref } from "@/shared/lib/routes";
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
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { CanonicalSourceDialog } from "../canonical-source-dialog";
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
  DeadSourceFallbackDialog,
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
  const renderIdentityMenuItems = (actions: WorkIdentityMenuActions) => (
    <>
      {actions.onOpenManageSources && (
        <DropdownMenuItem
          onClick={actions.onOpenManageSources}
          className="flex items-center gap-2 cursor-pointer text-xs"
        >
          <Stack size={14} />
          <span>Kelola sumber</span>
        </DropdownMenuItem>
      )}
      {actions.sourceBindingsCount > 1 && actions.onMakeCurrentPrimary && (
        <DropdownMenuItem
          onClick={actions.onMakeCurrentPrimary}
          className="flex items-center gap-2 cursor-pointer text-xs"
        >
          <CheckCircle size={14} />
          <span>Jadikan sumber utama</span>
        </DropdownMenuItem>
      )}
      {actions.onOpenMergePicker && (
        <DropdownMenuItem
          onClick={actions.onOpenMergePicker}
          className="flex items-center gap-2 cursor-pointer text-xs"
        >
          <GitMerge size={14} />
          <span>Gabungkan judul</span>
        </DropdownMenuItem>
      )}
      {actions.sourceBindingsCount > 1 && actions.onSplitCurrentSource && (
        <DropdownMenuItem
          onClick={actions.onSplitCurrentSource}
          className="flex items-center gap-2 cursor-pointer text-xs"
        >
          <SplitHorizontal size={14} />
          <span>Pisahkan sumber</span>
        </DropdownMenuItem>
      )}
      {actions.canUndoMerge && actions.onUndoMerge && (
        <DropdownMenuItem
          onClick={actions.onUndoMerge}
          className="flex items-center gap-2 cursor-pointer text-xs"
        >
          <ArrowCounterClockwise size={14} />
          <span>Batalkan penggabungan</span>
        </DropdownMenuItem>
      )}
    </>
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
  const opensSourcePicker = isMultiSource && !allowCatalogNavigation;
  const [isSourceDialogOpen, setIsSourceDialogOpen] = React.useState(false);
  const [isFallbackDialogOpen, setIsFallbackDialogOpen] = React.useState(false);

  const handleCardOpen = (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (noEligibleSource && !allowCatalogNavigation) {
      event.preventDefault();
      setIsFallbackDialogOpen(true);
      return;
    }
    if (opensSourcePicker) {
      event.preventDefault();
      setIsSourceDialogOpen(true);
    }
  };
  const cardAriaLabel = allowCatalogNavigation
    ? `Lihat katalog ${manga.title}`
    : noEligibleSource
      ? `Sumber tidak aktif untuk ${manga.title}. Klik untuk cari di sumber lain.`
      : isMultiSource
        ? `Pilih sumber untuk ${manga.title}`
        : `Lihat ${manga.title}`;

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
    const displayedBindingAvailable = !noEligibleSource && (
      !sourceBindings?.length || availableBindings.some(ref => ref.sourceId === sourceId && ref.mangaId === manga.id)
    );
    const safeAlternateBinding = displayedBindingAvailable ? null : availableBindings[0] ?? null;
    const sourceDetailHref = displayedBindingAvailable
      ? getMangaDetailHref(sourceId, manga.id, fullPath)
      : safeAlternateBinding
        ? getMangaDetailHref(safeAlternateBinding.sourceId, safeAlternateBinding.mangaId, fullPath)
        : canonicalDetailHref ?? null;
    const detailMenuLabel = displayedBindingAvailable || safeAlternateBinding || workIdentityActions?.onOpenSourcePicker
      ? "Buka detail komik"
      : "Pilih sumber";
    const detailHref = canonicalDetailHref ?? getMangaDetailHref(sourceId, manga.id, fullPath);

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
      if (onDeleteOverride) onDeleteOverride(sourceId, manga.id, manga.title);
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
            <Button asChild variant="primary" className="shrink-0 px-3 text-xs">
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
            </Button>
          </>
        }
      >
        <div className="absolute right-1 top-1 z-20">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton type="button" className="border-0 shadow-none" aria-label={`Opsi untuk ${manga.title}`}>
                <DotsThreeVertical weight="bold" />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52 z-50">
              <DropdownMenuItem asChild className="cursor-pointer text-xs">
                <Link
                  href={readerHref}
                  onClick={() => beginNavigationIntent(readerHref)}
                  className="flex items-center gap-2"
                >
                  <Play size={14} weight="fill" className="text-accent" />
                  <span>Lanjutkan membaca</span>
                </Link>
              </DropdownMenuItem>
              {sourceDetailHref && (
                <DropdownMenuItem asChild className="cursor-pointer text-xs">
                  <Link
                    href={sourceDetailHref}
                    onClick={() => beginNavigationIntent(sourceDetailHref)}
                    className="flex items-center gap-2"
                  >
                    <BookOpen size={14} />
                    <span>{detailMenuLabel}</span>
                  </Link>
                </DropdownMenuItem>
              )}
              {workIdentityActions?.onOpenSourcePicker && (
                <DropdownMenuItem onSelect={workIdentityActions.onOpenSourcePicker} className="min-h-11 text-xs">
                  <Stack size={14} /> Pilih sumber
                </DropdownMenuItem>
              )}
              {workIdentityActions && (
                <>
                  <DropdownMenuSeparator />
                  {renderIdentityMenuItems(workIdentityActions)}
                </>
              )}
              <DropdownMenuSeparator />
              {deletionRefs.length > 1 && (
                <DropdownMenuItem onClick={event => {
                  event.stopPropagation();
                  scheduleRemoval([{ sourceId, mangaId: manga.id }]);
                }} className="min-h-11 text-xs text-semantic-error">
                  Hapus riwayat sumber ini
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                onClick={handleDeleteHistory}
                className="flex items-center gap-2 cursor-pointer text-xs text-semantic-error focus:bg-semantic-error/10 focus:text-semantic-error"
              >
                <Trash size={14} />
                <span>{deletionRefs.length > 1 ? "Hapus riwayat semua sumber (" + deletionRefs.length + ")" : "Hapus dari riwayat"}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </MangaCardLayout>
    );
  }

  const isList = variant === "list" || variant === "rank" || (variant === "discovery" && viewMode === "compact");
  const unavailable = noEligibleSource && !allowCatalogNavigation;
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
      hasMenu={Boolean(workIdentityActions)}
      rank={effectiveRank}
      score={scoreToDisplay}
      style={vtStyle}
      className={className}
      revealIndex={shouldReveal ? index ?? 0 : undefined}
      link={{
        href: unavailable ? "#" : cardDetailHref,
        "aria-description": metadataDescription || undefined,
        "aria-label": variant === "rank" && !noEligibleSource && !isMultiSource ? `Baca ${manga.title}` : cardAriaLabel,
        "aria-disabled": unavailable || undefined,
        "aria-haspopup": opensSourcePicker ? "dialog" : undefined,
        onClick: handleCardOpen,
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
          className={isList ? "manga-card-list-bookmark" : workIdentityActions ? "shiori-btn-with-menu" : undefined}
        />
      )}

      {isList && unavailable && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mx-3 mb-3 min-h-11 self-end"
          aria-haspopup="dialog"
          onClick={() => setIsFallbackDialogOpen(true)}
        >
          Cari sumber lain
        </Button>
      )}

      {workIdentityActions && (
        <div className="absolute right-2 top-2 z-20 flex items-center justify-center">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton type="button" variant={isList ? "ghost" : "surface"} aria-label={`Opsi untuk ${manga.title}`}>
                <DotsThreeVertical weight="bold" />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52 z-50">
              {renderIdentityMenuItems(workIdentityActions)}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}

      {opensSourcePicker && (
        <CanonicalSourceDialog
          open={isSourceDialogOpen}
          onOpenChange={setIsSourceDialogOpen}
          title={manga.title}
          sourceBindings={availableBindings}
          returnTo={fullPath}
        />
      )}

      {unavailable && (
        <DeadSourceFallbackDialog
          open={isFallbackDialogOpen}
          onOpenChange={setIsFallbackDialogOpen}
          title={manga.title}
          sourceName={sourceDisplayName}
          promptSourceChoice={isList && variant !== "rank"}
        />
      )}
    </MangaCardLayout>
  );
}
