"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import {
  Star,
  TrendUp,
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

export type MangaCardVariant = "discovery" | "rank" | "progress";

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
  showSourceBadge = false,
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

  // Rank variant for popular items
  if (variant === "rank") {
    const timeText = getRelativeTime(effectiveTime);
    const staggerDelay = typeof index === "number" && index < 12 ? index * 0.04 : 0;

    return (
      <motion.article
        initial={shouldReveal ? { opacity: 0, y: 16 } : undefined}
        whileInView={shouldReveal ? { opacity: 1, y: 0 } : undefined}
        viewport={shouldReveal ? { once: true, amount: 0.1 } : undefined}
        whileHover={reducedMotion ? undefined : { y: -2 }}
        whileTap={reducedMotion ? undefined : { scale: 0.98 }}
        transition={{
          ease: "easeOut",
          duration: 0.25,
          delay: shouldReveal ? staggerDelay : 0,
        }}
        className={cn(
          mangaCardSurface({ kind: "enclosed" }),
          "group flex min-h-28 w-full min-w-0",
          className
        )}
        style={vtStyle}
      >
        <div className="koma-clip flex min-w-0 flex-1">
          <Link
            href={noEligibleSource && !allowCatalogNavigation ? "#" : cardDetailHref}
            prefetch={false}
            className={cn(
              mangaCardInteraction.link,
              "flex min-w-0 flex-1 gap-2.5",
              noEligibleSource && !allowCatalogNavigation ? "cursor-not-allowed opacity-60" : "cursor-pointer"
            )}
            aria-label={noEligibleSource || isMultiSource ? cardAriaLabel : `Baca ${manga.title}`}
            aria-disabled={(noEligibleSource && !allowCatalogNavigation) || undefined}
            aria-haspopup={opensSourcePicker ? "dialog" : undefined}
            onClick={handleCardOpen}
          >
            {/* Cover Frame with Ranking Badge Overlay */}
            <MangaCardCoverFrame className="vt-hover h-full w-18.5 rounded-none border-y-0 border-l-0 border-r-2 border-ink-primary">
              <MangaCover
                src={manga.coverUrl}
                sourceId={sourceId}
                mangaId={manga.id}
                alt={manga.title}
                fallbackTitle={manga.title}
                iconSize={24}
                priority={priority}
                imageClassName={mangaCardInteraction.coverImage}
              />

              {/* Top-3 Visual Escalation Badge */}
              {effectiveRank !== undefined && (
                <span
                  className={cn(
                    "ink-caption ink-caption-sm absolute top-1.5 left-1.5 z-10",
                    Number(effectiveRank) <= 3 && "ink-caption-accent"
                  )}
                >
                  {`#${effectiveRank}`}
                </span>
              )}
            </MangaCardCoverFrame>

            {/* Info Section */}
            <div className="flex flex-1 flex-col justify-center bg-transparent p-3 min-w-0 transition-all motion-reduce:transition-none">
              {/* Capped Badge Row */}
              <CollapsibleBadgeRow
                maxVisible={2}
                className="mb-2"
                badges={[
                  publicationStatusLabel ? (
                    <span key="status" className="ink-caption ink-caption-sm ink-caption-accent shrink-0">
                      {publicationStatusLabel}
                    </span>
                  ) : null,
                  formatDisplayFormat(manga.format) ? (
                    <span key="format" className="ink-caption ink-caption-sm shrink-0">
                      {formatDisplayFormat(manga.format)}
                    </span>
                  ) : null,
                ]}
              />

              <MangaCardTitle
                as="h4"
                lines={2}
                className={cn("vt-title-hover font-display font-extrabold leading-snug", mangaCardInteraction.title)}
                title={manga.title}
              >
                {manga.title}
              </MangaCardTitle>

              <div className="mt-1.5 flex items-center justify-between">
                <MangaCardMeta className="truncate pr-2">{manga.latestChapter || "Bab terbaru belum tersedia"}</MangaCardMeta>
                {timeText && <MangaCardMeta className="whitespace-nowrap text-2xs text-text-muted">{timeText}</MangaCardMeta>}
              </div>
              {noEligibleSource && <MangaCardMeta className="text-status-error-fg font-semibold">Sumber tidak tersedia</MangaCardMeta>}
            </div>
          </Link>

          {/* Bookmark & Rating Column */}
          <div className="relative flex w-13 shrink-0 flex-col items-center justify-center gap-2 bg-transparent pr-1.5">
            {showBookmarkAction && <BookmarkButton sourceId={cardSourceId} manga={cardManga} className="size-11" />}
            <div className="h-px w-6 bg-ink-hairline" />
            {Number(scoreToDisplay) > 0 ? (
              <div className="flex flex-col items-center gap-0.5 text-semantic-warning">
                <Star weight="fill" size={12} aria-hidden="true" />
                <span className="font-mono text-2xs font-black" suppressHydrationWarning>
                  {Number(scoreToDisplay).toFixed(1)}
                </span>
              </div>
            ) : null}
          </div>
        </div>

        {opensSourcePicker && (
          <CanonicalSourceDialog
            open={isSourceDialogOpen}
            onOpenChange={setIsSourceDialogOpen}
            title={manga.title}
            sourceBindings={availableBindings}
            returnTo={fullPath}
          />
        )}

        {noEligibleSource && !allowCatalogNavigation && (
          <DeadSourceFallbackDialog
            open={isFallbackDialogOpen}
            onOpenChange={setIsFallbackDialogOpen}
            title={manga.title}
            sourceName={sourceDisplayName}
          />
        )}
      </motion.article>
    );
  }

  // Discovery variant for compact and list view
  if (viewMode === "compact") {
    const mangaFormat = formatDisplayFormat(manga.format || (manga as any).type);
    const isOngoing = publicationStatus === "ongoing";
    const isCompleted = publicationStatus === "completed";

    const rawDesc = manga.description || (manga as any)?.synopsis || (manga as any)?.summary || (manga as any)?.excerpt;
    const cleanedDescription = rawDesc ? normalizeSynopsis(String(rawDesc)) : "";

    const badgesList: React.ReactNode[] = [
      publicationStatusLabel ? (
        <span
          key="status"
          className={cn(
            "font-bold text-2xs px-2 py-0.5 rounded-xs tracking-wide border shrink-0",
            isOngoing && "border-status-info-fg/20 bg-status-info-bg text-status-info-fg",
            isCompleted && "border-status-success-fg/20 bg-status-success-bg text-status-success-fg",
            !isOngoing && !isCompleted && "border-border-subtle bg-surface-base text-text-secondary"
          )}
        >
          {publicationStatusLabel}
        </span>
      ) : null,
      mangaFormat ? (
        <span key="format" className="text-3xs font-black uppercase tracking-wider px-1.5 py-0.5 rounded-xs bg-surface-base border border-border-subtle/80 text-text-muted shrink-0">
          {mangaFormat}
        </span>
      ) : null,
      readingStatus ? (
        <span key="reading" className="text-3xs font-bold px-1.5 py-0.5 rounded-xs bg-accent/20 text-accent uppercase tracking-wider shrink-0">
          {readingStatus === "reading" ? "Dibaca" : readingStatus === "completed" ? "Selesai" : readingStatus}
        </span>
      ) : null,
      isMultiSource ? (
        <span key="sources" className="text-3xs font-bold text-accent px-1.5 py-0.5 rounded-xs bg-accent/10 border border-accent/20 shrink-0">
          {availableBindings.length} Sumber
        </span>
      ) : null,
    ];

    const staggerDelay = typeof index === "number" && index < 12 ? index * 0.04 : 0;

    return (
      <motion.article
        initial={shouldReveal ? { opacity: 0, y: 16 } : undefined}
        whileInView={shouldReveal ? { opacity: 1, y: 0 } : undefined}
        viewport={shouldReveal ? { once: true, amount: 0.1 } : undefined}
        whileHover={reducedMotion ? undefined : { y: -2 }}
        whileTap={reducedMotion ? undefined : { scale: 0.99 }}
        transition={{
          ease: "easeOut",
          duration: 0.25,
          delay: shouldReveal ? staggerDelay : 0,
        }}
        className={cn(
          mangaCardSurface({ kind: "enclosed" }),
          "group relative flex w-full p-3 sm:p-3.5",
          className
        )}
        style={vtStyle}
      >
        <div className="flex w-full items-stretch gap-3 sm:gap-4">
          <div className="w-21 shrink-0 sm:w-24 md:w-26">
            <Link
              href={noEligibleSource && !allowCatalogNavigation ? "#" : cardDetailHref}
              prefetch={false}
              className={cn("block h-full rounded-sm outline-none", noEligibleSource && !allowCatalogNavigation ? "cursor-not-allowed opacity-60" : "cursor-pointer")}
              aria-label={cardAriaLabel}
              aria-disabled={(noEligibleSource && !allowCatalogNavigation) || undefined}
              aria-haspopup={opensSourcePicker ? "dialog" : undefined}
              onClick={handleCardOpen}
            >
              <MangaCardCoverFrame className="ink-cover-box vt-hover h-full w-full rounded-lg">
                <MangaCover
                  src={manga.coverUrl}
                  sourceId={sourceId}
                  mangaId={manga.id}
                  alt={manga.title}
                  priority={priority}
                  imageClassName={mangaCardInteraction.coverImage}
                />
              </MangaCardCoverFrame>
            </Link>
          </div>

          <div className="flex-1 min-w-0 flex flex-col justify-between py-0.5">
            <div>
              <div className="flex items-start justify-between gap-2">
                <Link
                  href={noEligibleSource && !allowCatalogNavigation ? "#" : cardDetailHref}
                  prefetch={false}
                  className={cn(mangaCardInteraction.link, "min-w-0 flex-1 rounded-sm", noEligibleSource && !allowCatalogNavigation && "cursor-not-allowed opacity-60")}
                  aria-label={cardAriaLabel}
                  aria-disabled={(noEligibleSource && !allowCatalogNavigation) || undefined}
                  aria-haspopup={opensSourcePicker ? "dialog" : undefined}
                  onClick={handleCardOpen}
                >
                  <MangaCardTitle lines={2} className={cn("vt-title-hover font-display font-extrabold", mangaCardInteraction.title)} title={manga.title}>
                    {manga.title}
                  </MangaCardTitle>
                </Link>

                <div className="relative z-10 -mt-0.5 -mr-1 shrink-0">
                  <BookmarkButton
                    sourceId={cardSourceId}
                    manga={cardManga}
                    className="size-11"
                  />
                </div>
              </div>

            <div className="mt-1 flex flex-col items-start gap-1">
              <MangaCardMeta className="font-semibold">
                {manga.latestChapter || "Bab terbaru belum tersedia"}
              </MangaCardMeta>
              {noEligibleSource && (
                <MangaCardMeta className="font-semibold text-status-error-fg">
                  Sumber tidak tersedia
                </MangaCardMeta>
              )}
              {badgesList.some(Boolean) && (
                <div className="flex flex-wrap items-center gap-1.5">{badgesList}</div>
              )}
              {noEligibleSource && !allowCatalogNavigation && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="min-h-11"
                  aria-haspopup="dialog"
                  onClick={() => setIsFallbackDialogOpen(true)}
                >
                  Cari sumber lain
                </Button>
              )}
            </div>

            {/* Row 3: Metrics */}
            <div className="flex items-center gap-3 mt-1.5 flex-wrap text-xs">
              {scoreToDisplay !== undefined && Number(scoreToDisplay) > 0 && (
                <span className="flex items-center gap-1 font-black text-semantic-warning">
                  <Star weight="fill" size={13} className="text-semantic-warning shrink-0" />
                  <span>{Number(scoreToDisplay).toFixed(1)}</span>
                </span>
              )}

              {(manga as any).views && (
                <span className="flex items-center gap-1 text-text-muted font-medium">
                  <Eye size={13} weight="regular" className="shrink-0" />
                  <span>{typeof (manga as any).views === "number" ? `${((manga as any).views / 1000).toFixed(1)}k` : (manga as any).views}</span>
                </span>
              )}

              {sourceName && (
                <span className="text-2xs font-semibold text-text-muted px-1.5 py-0.5 rounded-xs bg-surface-base/80 border border-border-subtle/50">
                  {sourceName}
                </span>
              )}
            </div>

            {/* Row 4: Sanitized Synopsis */}
            {cleanedDescription ? (
              <MangaCardMeta as="p" className="mt-1.5 line-clamp-2 leading-relaxed text-text-muted md:line-clamp-3">
                {cleanedDescription}
              </MangaCardMeta>
            ) : (
              <LazySynopsisPreview
                sourceId={cardSourceId}
                mangaId={cardMangaId}
                author={manga.author}
              />
            )}
          </div>
          </div>
        </div>

        {opensSourcePicker && (
          <CanonicalSourceDialog
            open={isSourceDialogOpen}
            onOpenChange={setIsSourceDialogOpen}
            title={manga.title}
            sourceBindings={availableBindings}
            returnTo={fullPath}
          />
        )}

        {noEligibleSource && !allowCatalogNavigation && (
          <DeadSourceFallbackDialog
            open={isFallbackDialogOpen}
            onOpenChange={setIsFallbackDialogOpen}
            title={manga.title}
            sourceName={sourceDisplayName}
            promptSourceChoice
          />
        )}
      </motion.article>
    );
  }

  // Discovery variant for grid view
  const readingStatusMap: Record<string, { label: string; bg: string }> = {
    reading: { label: "Dibaca", bg: "bg-accent-dim text-accent" },
    completed: { label: "Selesai", bg: "bg-status-success-bg text-status-success-fg" },
    "on-hold": { label: "Ditunda", bg: "bg-status-warning-bg text-status-warning-fg" },
    dropped: { label: "Dihentikan", bg: "bg-status-error-bg text-status-error-fg" },
    "plan-to-read": { label: "Rencana", bg: "bg-surface-raised text-text-primary" },
  };

  const currentReadingConfig = readingStatus ? readingStatusMap[readingStatus] : null;
  const staggerDelay = typeof index === "number" && index < 12 ? index * 0.04 : 0;

  return (
    <motion.article
      initial={shouldReveal ? { opacity: 0, y: 16 } : undefined}
      whileInView={shouldReveal ? { opacity: 1, y: 0 } : undefined}
      viewport={shouldReveal ? { once: true, amount: 0.1 } : undefined}
      whileHover={reducedMotion ? undefined : { y: -2 }}
      whileTap={reducedMotion ? undefined : { scale: 0.985 }}
      transition={{
        ease: "easeOut",
        duration: 0.25,
        delay: shouldReveal ? staggerDelay : 0,
      }}
      className={cn(mangaCardSurface({ kind: "enclosed" }), "group relative flex w-full flex-col", className)}
      style={vtStyle}
    >
      <div className="koma-clip flex flex-1 flex-col">
        <Link
          href={noEligibleSource && !allowCatalogNavigation ? "#" : cardDetailHref}
          prefetch={false}
          transitionTypes={["nav-forward"]}
          className={cn(mangaCardInteraction.link, "group flex flex-1 flex-col", noEligibleSource && !allowCatalogNavigation && "cursor-not-allowed opacity-60")}
          aria-label={cardAriaLabel}
          aria-disabled={(noEligibleSource && !allowCatalogNavigation) || undefined}
          aria-haspopup={opensSourcePicker ? "dialog" : undefined}
          onClick={handleCardOpen}
        >
          <MangaCardCoverFrame className="w-full rounded-none border-x-0 border-t-0 border-b-2 border-ink-primary vt-hover">
            <MangaCover
              src={manga.coverUrl}
              sourceId={sourceId}
              mangaId={manga.id}
              alt={manga.title}
              priority={priority}
              fallbackTitle={manga.title}
              imageClassName={mangaCardInteraction.coverImage}
            />

            {/* Over-cover Badges */}
            <div className="absolute top-2 left-2 z-20 flex max-w-4/5 flex-col items-start gap-1.5 pr-1">
              {isUnread && (
                <span className="ink-caption ink-caption-sm ink-caption-accent">
                  Baru
                </span>
              )}

              {isMultiSource && !savedLibraryCard && (
                <span className="ink-caption ink-caption-sm">
                  {availableBindings.length} Sumber
                </span>
              )}

              {effectiveRank !== undefined && (
                <span
                  className={cn(
                    "ink-caption ink-caption-sm",
                    Number(effectiveRank) <= 3 && "ink-caption-accent"
                  )}
                >
                  <TrendUp weight="regular" size={11} aria-hidden="true" />
                  <span>#{effectiveRank}</span>
                </span>
              )}

              {currentReadingConfig && (
                <span
                  className={cn(
                    "ink-caption ink-caption-sm",
                    currentReadingConfig.bg,
                    readingStatus === "reading" && "ink-caption-accent"
                  )}
                >
                  {currentReadingConfig.label}
                </span>
              )}
            </div>

            {noEligibleSource && !savedLibraryCard && (
              <div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-surface-base/75 p-2 text-center opacity-90 backdrop-blur-xs transition-opacity group-hover:opacity-100">
                <div className="ink-badge ink-badge-warn rounded-xs px-2 py-0.5 text-2xs font-bold">
                  Sumber Nonaktif
                </div>
                <span className="mt-1 text-3xs font-semibold text-text-muted">
                  Cari alternatif &rarr;
                </span>
              </div>
            )}
          </MangaCardCoverFrame>

          <div className="flex flex-1 flex-col p-3 pb-4">
            {/* Capped Badge / Metadata Row — single line strictly fixed height */}
            <CollapsibleBadgeRow
              maxVisible={2}
              className="mb-1.5"
              badges={[
                formatDisplayFormat(manga.format) ? (
                  <MangaCardMeta key="format" className="shrink-0 font-mono font-bold">
                    {formatDisplayFormat(manga.format)}
                  </MangaCardMeta>
                ) : null,
                showSourceBadge && (sourceName || isMultiSource || noEligibleSource) ? (
                  noEligibleSource ? (
                    <MangaCardMeta key="source" className="truncate font-semibold text-status-warning-fg">
                      {savedLibraryCard ? "Sumber belum tersedia" : `${sourceDisplayName} · Nonaktif`}
                    </MangaCardMeta>
                  ) : isMultiSource ? (
                    <MangaCardMeta key="source" className="truncate font-mono font-bold text-accent">
                      {savedLibraryCard && availableBindings.length > 1
                        ? `${sourceDisplayName} · +${availableBindings.length - 1} sumber`
                        : `${availableBindings.length} Sumber`}
                    </MangaCardMeta>
                  ) : sourceName ? (
                    <MangaCardMeta key="source" className="truncate font-mono font-bold text-accent">
                      {sourceName}
                    </MangaCardMeta>
                  ) : null
                ) : null,
                publicationStatusLabel ? (
                  <MangaCardMeta key="status" className="shrink-0 font-medium text-text-muted">
                    {publicationStatusLabel}
                  </MangaCardMeta>
                ) : null,
              ]}
            />

            {/* Title - 2 lines fixed height with title attribute for native tooltip fallback */}
            <MangaCardTitle
              lines={2}
              className={cn("vt-title-hover mb-2 min-h-10 font-display font-extrabold", mangaCardInteraction.title)}
              title={manga.title}
            >
              {manga.title}
            </MangaCardTitle>

            {/* Bottom Row - keep clear of bottom-right dog-ear corner */}
            <div className="mt-auto flex min-h-5 items-center justify-between gap-2 pr-4 font-mono">
              {(gridLatestChapter || !savedLibraryCard) && (
                <MangaCardMeta className="max-w-3/4 truncate font-bold text-xs">
                  {gridLatestChapter || "Bab terbaru belum tersedia"}
                </MangaCardMeta>
              )}
              {Number(scoreToDisplay) > 0 ? (
                <span className="flex shrink-0 items-center gap-1 text-xs font-bold tracking-tight text-text-secondary">
                  <Star weight="fill" className="text-semantic-warning text-sm" aria-hidden="true" />
                  <span suppressHydrationWarning>
                    {Number(scoreToDisplay).toFixed(1)}
                  </span>
                </span>
              ) : null}
            </div>
          </div>
        </Link>
      </div>

      {showBookmarkAction && (
        <BookmarkButton
          variant="shiori"
          sourceId={cardSourceId}
          manga={cardManga}
          className={workIdentityActions ? "shiori-btn-with-menu" : undefined}
        />
      )}

      {workIdentityActions && (
        <div className="absolute right-2 top-2 z-20 flex items-center justify-center">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={`Opsi untuk ${manga.title}`}
                className="ink-btn ink-btn-icon size-11"
              >
                <DotsThreeVertical size={18} weight="bold" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52 z-50">
              {renderIdentityMenuItems(workIdentityActions)}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}

      <div className="dogear-bottom" aria-hidden="true" />

      {opensSourcePicker && (
        <CanonicalSourceDialog
          open={isSourceDialogOpen}
          onOpenChange={setIsSourceDialogOpen}
          title={manga.title}
          sourceBindings={availableBindings}
          returnTo={fullPath}
        />
      )}

      {noEligibleSource && !allowCatalogNavigation && (
        <DeadSourceFallbackDialog
          open={isFallbackDialogOpen}
          onOpenChange={setIsFallbackDialogOpen}
          title={manga.title}
          sourceName={sourceDisplayName}
        />
      )}
    </motion.article>
  );
}
