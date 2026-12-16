"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import {
  Star,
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
import { motion, useReducedMotion } from "motion/react";
import { getMangaDetailHref, getReaderHref } from "@/shared/lib/routes";
import { beginNavigationIntent } from "@/shared/lib/navigation-intent";
import { spawnComicBurst } from "@/shared/lib/ink-fx";
import { resolveMangaCardWork } from "@/shared/lib/work-resolution";
import { MangaCover } from "../manga-cover";
import { BookmarkButton } from "../bookmark-button";
import { Button } from "@/components/ui/button";
import { useCollectionStore } from "@/shared/store/collection-store";
import { useUpdateStore, getUpdateKey } from "@/shared/store/update-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { useHistoryStore, type HistoryItem } from "@/shared/store/history-store";
import { useSettingsStore } from "@/shared/store/settings-store";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { CanonicalSourceDialog } from "../canonical-source-dialog";
import type { SourceBinding } from "@/shared/lib/canonical-search";
import type { MangaKey } from "@/shared/types/collection";
import type { MangaUpdateItem } from "@/shared/types/update";
import type { BaseCardProps, WorkIdentityMenuActions } from "./types";
import { cn } from "@/shared/utils/cn";
import { getRelativeTime } from "@/shared/utils/date";
import { getMangaTransitionNames } from "@/shared/lib/motion/transition-identity";
import { normalizePublicationStatus } from "@/shared/lib/schedule-policy";
import { normalizeSynopsis } from "@/shared/utils/normalize";

import { formatDisplayFormat, formatDisplayStatus } from "@/shared/lib/comic-display-labels";

import { toast } from "sonner";
import {
  MangaCardCoverFrame,
  MangaCardMeta,
  MangaCardTitle,
  mangaCardInteraction,
  mangaCardSurface,
} from "./primitives";
import {
  DeadSourceFallbackDialog,
  CollapsibleBadgeRow,
  LazySynopsisPreview,
  type CollapsibleBadgeRowProps,
} from "./manga-card-parts";

export { CollapsibleBadgeRow, type CollapsibleBadgeRowProps };

export type MangaCardVariant = "grid" | "list" | "discovery" | "rank" | "progress";

export interface MangaCardProps extends BaseCardProps {
  variant?: MangaCardVariant;
  viewMode?: "grid" | "compact";
  showSourceBadge?: boolean;
  savedLibraryCard?: boolean;
  savedChapterUpdates?: MangaUpdateItem[];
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
  sourceId,
  explicitSearchSourceIds,
  variant = "discovery",
  viewMode = "grid",
  priority = false,
  displayScore,
  showSourceBadge = true,
  savedLibraryCard = false,
  savedChapterUpdates,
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
  const reducedMotion = useReducedMotion();
  const hasIntersectionObserver = typeof window !== "undefined" && typeof (window as any).IntersectionObserver !== "undefined";
  const shouldReveal = Boolean(animateReveal && !reducedMotion && hasIntersectionObserver);

  const mangaKey = `${sourceId}::${manga.id}` as MangaKey;
  const readingStatus = useCollectionStore(
    (state) => state.readingStatusByManga[mangaKey]
  );
  const savedTitleId = historyItem?.savedTitleId;
  const legacyUpdateKey = getUpdateKey(sourceId, manga.id);
  const isUnread = useUpdateStore((state) => {
    const byId = state.items[manga.id];
    if (byId && !byId.seenAt) return true;
    const byLegacy = state.items[legacyUpdateKey];
    return Boolean(byLegacy && !byLegacy.seenAt);
  });
  const progressUpdateItem = useUpdateStore((state) =>
    variant === "progress"
      ? (savedTitleId ? state.items[savedTitleId] : undefined) ||
        state.items[manga.id] ||
        state.items[legacyUpdateKey]
      : undefined
  );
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
  if (!isContentAllowed) {
    return (
      <article role="status" className={cn("koma-panel flex min-h-24 items-center justify-center p-4 text-center text-sm text-text-secondary", className)}>
        Konten disembunyikan oleh pengaturan NSFW
      </article>
    );
  }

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

    const updateItem = progressUpdateItem;

    const hasNewChapter = Boolean(
      (updateItem && !updateItem.seenAt) ||
      (updateItem?.latestChapterId && effChapterId && updateItem.latestChapterId !== effChapterId)
    );

    const isOngoingStatus = historyItem?.status?.toUpperCase() === "ONGOING" || (manga as any).status?.toUpperCase() === "ONGOING";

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
    let progress = Math.min(100, Math.max(0, Math.round(rawProgress)));

    // Badge "Baru" only displays if user was previously caught up (rawProgress >= 100) and a new release dropped
    const wasCaughtUp = rawProgress >= 100;
    const hasFreshUpdate = Boolean(hasNewChapter || isUnread);
    const showNewBadge = hasFreshUpdate && wasCaughtUp;

    // If there is an unread update / new chapter or manga is ongoing, it cannot be 100% completed
    if ((hasFreshUpdate || isOngoingStatus) && progress === 100) {
      progress = 95;
    }

    const isCompleted = progress === 100 && !hasFreshUpdate && !isOngoingStatus;
    const hasMissingPosition = progress === 0 && !resolvedChapterTitle;
    const progressStyle = {
      "--progress-width": `${progress}%`,
    } as React.CSSProperties;

    const handleDeleteHistory = (event: React.MouseEvent) => {
      event.stopPropagation();
      if (onDeleteOverride) {
        onDeleteOverride(sourceId, manga.id, manga.title);
      } else {
        removeMangaHistory(sourceId, manga.id);
        toast.info("Dihapus dari riwayat");
      }
    };

    const sourceBadgeCount = Math.max(
      sourceBindings?.length ?? 0,
      availableBindings.length,
      workIdentityActions?.sourceBindingsCount ?? 1
    );

    return (
      <article
        className={cn(
          "fukidashi-card group relative flex flex-col select-none transition-colors duration-200 motion-reduce:transition-none",
          className
        )}
      >
        <div
          className={cn(
            "koma-clip flex flex-1 min-h-24 sm:min-h-26 gap-3.5 p-3 sm:p-3.5 rounded-xl",
            mangaCardInteraction.link
          )}
        >
          {/* Cover Frame: Ink print outline + shadow */}
          <Link
            href={detailHref}
            prefetch={false}
            onClick={() => beginNavigationIntent(detailHref)}
            aria-label={`Buka katalog ${manga.title}`}
            className="ink-cover-box relative aspect-2/3 w-18 sm:w-20 shrink-0 self-start overflow-hidden rounded-lg bg-surface-muted focus-visible:outline-2 focus-visible:outline-accent"
          >
            <MangaCover
              src={manga.coverUrl}
              sourceId={sourceId}
              mangaId={manga.id}
              alt={manga.title}
              className="w-full h-full"
              imageClassName={cn("w-full h-full object-cover", mangaCardInteraction.coverImage)}
            />
          </Link>

          {/* Content Body: Clear 2-tier hierarchy */}
          <div className="flex flex-col flex-1 min-w-0 justify-between py-0.5">
            {/* Top Tier: Source Badge & Primary Title */}
            <div className="min-w-0 pr-8">
              <div className="flex items-center gap-1.5 mb-1">
                <span className="ink-caption ink-caption-sm truncate">
                  {sourceBadgeCount > 1
                    ? `${sourceDisplayName} · +${sourceBadgeCount - 1} sumber`
                    : sourceDisplayName}
                </span>
                {showNewBadge && (
                  <span className="ink-caption ink-caption-sm ink-caption-accent">
                    Baru
                  </span>
                )}
              </div>

              <Link href={detailHref} prefetch={false} onClick={() => beginNavigationIntent(detailHref)}
                className="block min-h-11 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-accent">
                <h3
                  className="font-display text-xs sm:text-sm font-extrabold leading-snug text-text-primary line-clamp-2 transition-colors duration-200 group-hover:text-accent motion-reduce:transition-none"
                  title={manga.title}
                >
                  {manga.title}
                </h3>
              </Link>
            </div>

            {/* Bottom Tier: Unified Reading Progress & Primary Ink CTA */}
            <div className="mt-1 flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 flex-col gap-0.5 text-xs">
                  {hasMissingPosition ? (
                    <span className="font-semibold text-text-muted truncate text-2xs sm:text-xs">
                      Posisi baca belum tersedia
                    </span>
                  ) : (
                    <>
                      <span className="font-mono font-bold text-text-muted truncate text-2xs sm:text-xs">
                        {effChapterTitle}
                      </span>
                      <span
                        className={cn(
                          "font-mono text-2xs font-bold tabular-nums",
                          isCompleted
                            ? "text-status-success-fg status-success"
                            : "text-accent"
                        )}
                        title={progressKind === "series" ? "Perkiraan progres seluruh judul" : progressKind === "chapter" ? "Posisi baca chapter" : undefined}
                      >
                        {progress > 0 ? `${progress}%${progressKind ? ` ${progressKind === "series" ? "judul" : "chapter"}` : ""}` : "Baru mulai"}
                      </span>
                    </>
                  )}
                </div>

                <Link
                  href={readerHref}
                  prefetch={false}
                  onClick={(e) => {
                    spawnComicBurst(e);
                    beginNavigationIntent(readerHref);
                  }}
                  aria-label={
                    hasMissingPosition || !effChapterTitle || (resumeHref && !resumeHref.includes("/read/"))
                      ? `Lanjut baca ${manga.title}`
                      : `Lanjut baca ${manga.title}, ${effChapterTitle}`
                  }
                  className="ink-btn ink-btn-primary ink-btn-sm shrink-0"
                >
                  <Play size={11} weight="fill" aria-hidden="true" />
                  <span>Lanjut</span>
                </Link>
              </div>

              {/* Integrated Striped Ink Progress Bar */}
              <div className="ink-progress-track relative w-full">
                <div
                  className={cn(
                    "ink-progress-fill",
                    isCompleted && "bg-status-success-fg"
                  )}
                  style={progressStyle}
                  role="progressbar"
                  aria-label={progressKind === "series" ? "Perkiraan progres judul" : progressKind === "chapter" ? "Posisi baca chapter" : undefined}
                  aria-valuenow={progress}
                  aria-valuemin={0}
                  aria-valuemax={100}
                />
              </div>
            </div>
          </div>
        </div>

        {/* Compact Dropdown Options Button: 44px Apple HIG touch target on mobile, hover-revealed on desktop */}
        <div className="absolute right-1.5 top-1.5 z-20">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={`Opsi untuk ${manga.title}`}
                className="ink-btn ink-btn-icon ink-btn-secondary size-11 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 data-[state=open]:text-text-primary sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 data-[state=open]:opacity-100"
              >
                <DotsThreeVertical size={18} weight="bold" />
              </button>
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
              <DropdownMenuItem asChild className="cursor-pointer text-xs">
                <Link
                  href={detailHref}
                  onClick={() => beginNavigationIntent(detailHref)}
                  className="flex items-center gap-2"
                >
                  <BookOpen size={14} />
                  <span>Buka detail komik</span>
                </Link>
              </DropdownMenuItem>
              {workIdentityActions && (
                <>
                  <DropdownMenuSeparator />
                  {renderIdentityMenuItems(workIdentityActions)}
                </>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={handleDeleteHistory}
                className="flex items-center gap-2 cursor-pointer text-xs text-semantic-error focus:bg-semantic-error/10 focus:text-semantic-error"
              >
                <Trash size={14} />
                <span>Hapus dari riwayat</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {/* Seamless border-matched SVG tail */}
        <svg className="fukidashi-tail" viewBox="0 0 26 16" aria-hidden="true">
          <path
            d="M2 0 L13 13 L24 0"
            fill="var(--bg-paper)"
            stroke="var(--ink-primary)"
            strokeWidth={2}
            strokeLinejoin="miter"
          />
          <line x1="1" y1="0" x2="25" y2="0" stroke="var(--bg-paper)" strokeWidth={3.2} />
        </svg>
      </article>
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
  const description = isList && (manga.description || extras.synopsis || extras.summary || extras.excerpt);
  const synopsis = description ? normalizeSynopsis(description) : "";
  const format = formatDisplayFormat(manga.format || extras.type);
  const time = isList && getRelativeTime(effectiveTime);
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
      ? savedLibraryCard
        ? `${sourceDisplayName} · +${availableBindings.length - 1} sumber`
        : `${availableBindings.length} Sumber`
      : sourceName;

  return (
    <MangaCardLayout
      variant={isList ? "list" : "grid"}
      title={manga.title}
      rank={effectiveRank}
      score={scoreToDisplay}
      style={vtStyle}
      className={className}
      revealIndex={shouldReveal ? index ?? 0 : undefined}
      link={{
        href: unavailable ? "#" : cardDetailHref,
        "aria-label": variant === "rank" && !noEligibleSource && !isMultiSource ? `Baca ${manga.title}` : cardAriaLabel,
        "aria-disabled": unavailable || undefined,
        "aria-haspopup": opensSourcePicker ? "dialog" : undefined,
        onClick: handleCardOpen,
      }}
      cover={
        <MangaCover
          src={manga.coverUrl}
          sourceId={sourceId}
          mangaId={manga.id}
          alt={manga.title}
          priority={priority}
          imageClassName={mangaCardInteraction.coverImage}
        />
      }
      stamps={
        <>
          {isUnread && <span className="ink-caption ink-caption-sm ink-caption-accent">Baru</span>}
          {readingLabel && <span className="ink-caption ink-caption-sm">{readingLabel}</span>}
          {publicationStatusLabel && !readingLabel && (
            <span className="ink-caption ink-caption-sm">{publicationStatusLabel}</span>
          )}
        </>
      }
      metadata={
        <>
          {source && (
            <MangaCardMeta className={cn("truncate font-bold", noEligibleSource ? "text-status-warning-fg" : "text-accent")} title={source}>
              {source}
            </MangaCardMeta>
          )}
          {format && <MangaCardMeta className="shrink-0 font-semibold">{format}</MangaCardMeta>}
        </>
      }
      chapter={gridLatestChapter || (!savedLibraryCard && "Bab terbaru belum tersedia")}
      details={
        isList && (
          <>
            {Boolean(time || extras.views) && (
              <MangaCardMeta as="div" className="flex flex-wrap items-center gap-x-3" suppressHydrationWarning>
                {time}
                {Boolean(extras.views) && (
                  <span className="inline-flex items-center gap-1">
                    <Eye size={13} />
                    {typeof extras.views === "number" ? extras.views.toLocaleString("id-ID") : extras.views}
                  </span>
                )}
              </MangaCardMeta>
            )}
            {synopsis ? (
              <MangaCardMeta as="p" className="line-clamp-2 wrap-anywhere">{synopsis}</MangaCardMeta>
            ) : !noEligibleSource && variant !== "rank" && rank === undefined ? (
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
          className={isList ? "left-15 right-auto sm:left-20" : workIdentityActions ? "shiori-btn-with-menu" : undefined}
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
              <button type="button" aria-label={`Opsi untuk ${manga.title}`} className="ink-btn ink-btn-icon size-11">
                <DotsThreeVertical size={18} weight="bold" />
              </button>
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

// External rankings share the same slots without acquiring a reading-source identity.
interface MangaCardLayoutProps {
  variant: "grid" | "list";
  title: string;
  cover: React.ReactNode;
  metadata: React.ReactNode;
  chapter?: React.ReactNode;
  score?: number | null;
  rank?: number;
  stamps?: React.ReactNode;
  details?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
  revealIndex?: number;
  link?: Pick<React.ComponentProps<typeof Link>, "href" | "aria-label" | "aria-disabled" | "aria-haspopup" | "onClick">;
}

export function MangaCardLayout({
  variant, title, cover, metadata, chapter, score, rank, stamps, details,
  children, className, style, revealIndex, link,
}: MangaCardLayoutProps) {
  const list = variant === "list";
  const body = (
    <>
      <MangaCardCoverFrame className={cn(
        "vt-hover",
        list ? "w-24 self-start rounded-none border-l-0 border-t-0 sm:w-29" : "w-full rounded-none border-x-0 border-t-0 border-b-2"
      )}>
        {cover}
        {rank !== undefined && (
          <span className={cn("ink-caption ink-caption-sm absolute top-1.5 left-1.5", Number(rank) <= 3 && "ink-caption-accent")}>
            {`#${String(rank).padStart(2, "0")}`}
          </span>
        )}
        <div className="absolute bottom-1.5 left-1.5 flex flex-col items-start gap-1">
          {stamps}
        </div>
      </MangaCardCoverFrame>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 p-3 pb-4">
        <div className={cn("flex min-h-5 min-w-0 items-center gap-x-2 gap-y-1", list ? "flex-wrap" : "overflow-hidden")}>
          {metadata}
        </div>
        <MangaCardTitle lines={2} className={cn("vt-title-hover min-h-11 font-display font-extrabold", mangaCardInteraction.title)} title={title}>
          {title}
        </MangaCardTitle>
        <div className={cn("flex min-h-5 flex-wrap items-center justify-between gap-x-2 gap-y-1 pr-3", !list && "mt-auto")}>
          {chapter && <MangaCardMeta className="line-clamp-2 wrap-anywhere font-bold">{chapter}</MangaCardMeta>}
          {Number(score) > 0 && (
            <span className="inline-flex shrink-0 items-center gap-1 text-xs font-bold text-text-secondary">
              <Star weight="fill" size={14} className="text-semantic-warning" aria-hidden="true" />
              {Number(score).toFixed(1)}
            </span>
          )}
        </div>
        {details}
      </div>
    </>
  );
  const layout = cn("flex min-w-0 flex-1", !list && "flex-col");

  return (
    <motion.article
      data-manga-card={variant}
      initial={revealIndex !== undefined ? { opacity: 0, y: 16 } : undefined}
      whileInView={revealIndex !== undefined ? { opacity: 1, y: 0 } : undefined}
      viewport={{ once: true, amount: 0.1 }}
      transition={{ ease: "easeOut", duration: 0.25, delay: revealIndex !== undefined && revealIndex < 12 ? revealIndex * 0.04 : 0 }}
      className={cn(mangaCardSurface({ kind: "enclosed" }), "group relative flex h-full w-full min-w-0 flex-col", className)}
      style={style}
    >
      <div className="koma-clip flex min-w-0 flex-1 flex-col">
        {link ? (
          <Link
            {...link}
            prefetch={false}
            transitionTypes={["nav-forward"]}
            className={cn(layout, mangaCardInteraction.link, "focus-visible:ring-inset", link["aria-disabled"] && "cursor-not-allowed")}
          >
            {body}
          </Link>
        ) : <div className={layout}>{body}</div>}
      </div>
      {children}
      <div className="dogear-bottom" aria-hidden="true" />
    </motion.article>
  );
}
