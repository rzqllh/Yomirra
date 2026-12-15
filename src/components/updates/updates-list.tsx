"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  Bell,
  WarningCircle,
  ArrowsClockwise,
  CalendarBlank,
  Play,
  BookOpen
} from "@phosphor-icons/react";
import { toast } from "sonner";

import { getUpdateKey, useUpdateStore } from "@/shared/store/update-store";
import { useLibraryStore, type SourceRef } from "@/shared/store/library-store";
import { useHistoryStore, type HistoryItem } from "@/shared/store/history-store";
import type { MangaUpdateItem } from "@/shared/types/update";
import { useUpdateChecker } from "@/shared/hooks/use-update-checker";
import { CustomSelect } from "@/components/ui/custom-select";
import { useMounted } from "@/shared/hooks/use-mounted";
import { getMangaDetailHref, getReaderHref } from "@/shared/lib/routes";
import { EmptyState } from "@/components/states/empty-state";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { MangaCover } from "@/components/komik/manga-cover";
import {
  MangaCardCoverFrame,
  MangaCardMeta,
  MangaCardTitle,
  mangaCardInteraction,
  mangaCardSurface,
} from "@/components/komik/card";
import { UpdatesSkeleton } from "@/components/skeletons/updates-skeleton";
import { cn } from "@/shared/utils/cn";
import {
  isWeeklyScheduleEligibleStatus,
  normalizePublicationStatus,
} from "@/shared/lib/schedule-policy";

export const WEEKDAYS = [
  { key: "all", name: "Semua", dayIndex: -1 },
  { key: "1", name: "Senin", dayIndex: 1 },
  { key: "2", name: "Selasa", dayIndex: 2 },
  { key: "3", name: "Rabu", dayIndex: 3 },
  { key: "4", name: "Kamis", dayIndex: 4 },
  { key: "5", name: "Jumat", dayIndex: 5 },
  { key: "6", name: "Sabtu", dayIndex: 6 },
  { key: "0", name: "Minggu", dayIndex: 0 },
  { key: "flexible", name: "Fleksibel", dayIndex: -2 },
];

export interface WeeklyMangaItem {
  key: string;
  updateRecordKey?: string;
  sourceId: string;
  mangaId: string;
  mangaTitle: string;
  coverUrl?: string;
  sourceName?: string;
  latestChapterId?: string;
  latestChapterNumber?: number;
  latestChapterTitle?: string;
  latestChapterSource?: { sourceId: string; mangaId: string } | null;
  detectedAt?: string;
  seenAt?: string;
  error?: string;
  releaseDay?: number;
  inferredDay: number;
  effectiveDay: number;
  publicationStatus?: ReturnType<typeof normalizePublicationStatus>;
}

export interface UpdateCardProps {
  item: WeeklyMangaItem;
  historyItem?: HistoryItem;
  onScheduleChange: (value: string) => void;
  onMarkSeen?: (sourceId: string, mangaId: string) => void;
}

function getWeeklyChapter(update?: MangaUpdateItem, linkedSources?: SourceRef[]) {
  const sourceId = update?.detectedSourceId;
  let latestChapterSource: WeeklyMangaItem["latestChapterSource"];
  if (update && sourceId && sourceId !== update.sourceId) {
    latestChapterSource = null;
    const mangaIds = new Set(linkedSources?.flatMap((ref) =>
      ref.sourceId === sourceId && ref.matchConfidence === "CONFIRMED" && ref.mangaId
        ? [ref.mangaId]
        : []
    ));
    if (mangaIds.size === 1) {
      const [mangaId] = mangaIds;
      latestChapterSource = { sourceId, mangaId };
    }
  } else if (update) {
    latestChapterSource = { sourceId: update.sourceId, mangaId: update.mangaId };
  }

  return {
    latestChapterId: update?.latestChapterId,
    latestChapterNumber: update?.latestChapterNumber,
    latestChapterTitle: update?.latestChapterTitle,
    latestChapterSource,
    detectedAt: update?.detectedAt,
    seenAt: update?.seenAt,
  };
}

export function UpdateCard({ item, historyItem, onScheduleChange, onMarkSeen }: UpdateCardProps) {
  const hasHistory = Boolean(historyItem);
  const detailHref = getMangaDetailHref(item.sourceId, item.mangaId, "/updates");
  const chapterSource = item.latestChapterSource === undefined ? item : item.latestChapterSource;
  let readerHref = detailHref;
  if (historyItem?.chapterId) {
    readerHref = getReaderHref(historyItem.sourceId, historyItem.mangaId, historyItem.chapterId, "/updates");
  } else if (item.latestChapterId && chapterSource) {
    readerHref = getReaderHref(chapterSource.sourceId, chapterSource.mangaId, item.latestChapterId, "/updates");
  }
  const isUnread = Boolean(item.latestChapterId && !item.seenAt);
  const isWithin24h = item.detectedAt
    ? Date.now() - new Date(item.detectedAt).getTime() < 24 * 60 * 60 * 1000
    : false;
  const isNewRelease = isUnread || isWithin24h;
  const isCustom = item.releaseDay !== undefined;
  const dayName = WEEKDAYS.find((day) => day.dayIndex === item.effectiveDay)?.name || (item.effectiveDay === -2 ? "Fleksibel" : "Senin");
  const scheduleDisplayLabel = isCustom ? `Kustom · ${dayName}` : `Estimasi · ${dayName}`;

  return (
    <article
      className={cn(
        mangaCardSurface({ kind: "nested" }),
        "p-3 sm:p-3.5 group flex items-center justify-between gap-3 overflow-hidden hover:border-accent/40 hover:bg-surface-hover/70 motion-safe:transition-[background-color,border-color,box-shadow] motion-safe:duration-200"
      )}
    >
      <div className="flex items-center gap-3 min-w-0 flex-1">
        <Link
          href={detailHref}
          className={cn("w-13 sm:w-14 shrink-0 rounded-xs", mangaCardInteraction.link)}
          onClick={() => onMarkSeen?.(item.sourceId, item.mangaId)}
          aria-label={`Lihat detail ${item.mangaTitle}`}
        >
          <MangaCardCoverFrame className="w-full bg-surface-base shadow-xs">
            <MangaCover
              src={item.coverUrl}
              sourceId={item.sourceId}
              mangaId={item.mangaId}
              alt={item.mangaTitle}
              iconSize={18}
              imageClassName={cn("object-cover w-full h-full", mangaCardInteraction.coverImage)}
            />
          </MangaCardCoverFrame>
        </Link>

        <div className="flex-1 min-w-0 space-y-1">
          <Link
            href={detailHref}
            className={cn("block min-w-0 rounded-xs", mangaCardInteraction.link)}
          >
            <MangaCardTitle
              as="h4"
              lines={1}
              className={mangaCardInteraction.title}
            >
              {item.mangaTitle}
            </MangaCardTitle>
          </Link>

          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-2xs px-1.5 py-0.5 rounded-sm bg-surface-base border border-border-subtle/70 font-semibold text-text-secondary">
              {item.sourceName || item.sourceId}
            </span>
            {isNewRelease && (
              <span className="text-2xs px-1.5 py-0.5 rounded-sm bg-semantic-error text-accent-on font-extrabold uppercase tracking-wider shadow-xs">
                Baru
              </span>
            )}
            {item.publicationStatus === "hiatus" && (
              <span className="text-2xs px-1.5 py-0.5 rounded-sm bg-status-warning-bg text-status-warning-fg font-bold uppercase tracking-wider">
                Hiatus
              </span>
            )}
            <MangaCardMeta className="text-text-muted truncate">
              {item.latestChapterTitle || (item.latestChapterNumber ? `Ch. ${item.latestChapterNumber}` : "Siap dibaca")}
            </MangaCardMeta>
          </div>

          <div className="pt-0.5">
            <CustomSelect
              label={`Jadwal rilis untuk ${item.mangaTitle}`}
              value={item.releaseDay !== undefined ? String(item.releaseDay) : ""}
              onChange={onScheduleChange}
              options={[
                { value: "", label: scheduleDisplayLabel },
                { value: "1", label: "📅 Senin" },
                { value: "2", label: "📅 Selasa" },
                { value: "3", label: "📅 Rabu" },
                { value: "4", label: "📅 Kamis" },
                { value: "5", label: "📅 Jumat" },
                { value: "6", label: "📅 Sabtu" },
                { value: "0", label: "📅 Minggu" },
                { value: "-2", label: "📅 Fleksibel" },
              ]}
              buttonClassName="min-h-11 px-2.5 py-0 text-2xs font-semibold text-text-muted hover:text-text-primary bg-surface-base hover:bg-surface-hover border border-border-subtle rounded-sm gap-1.5 cursor-pointer shadow-xs"
              align="left"
            />
          </div>
        </div>
      </div>

      <Link
        href={readerHref}
        className="min-h-11 px-2.5 sm:px-3 rounded-sm bg-accent text-accent-on hover:bg-accent-hover font-semibold text-xs shadow-xs shrink-0 inline-flex items-center gap-1.5 motion-safe:transition-[transform,background-color,border-color] motion-safe:active:scale-95 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        aria-label={`${hasHistory ? "Lanjut" : "Mulai"} baca ${item.mangaTitle}`}
      >
        {hasHistory ? (
          <Play size={13} weight="fill" />
        ) : (
          <BookOpen size={14} weight="regular" />
        )}
        <span>
          {hasHistory
            ? `Lanjut (Ch. ${historyItem?.chapterNumber ?? item.latestChapterNumber ?? "1"})`
            : "Mulai Baca"}
        </span>
      </Link>
    </article>
  );
}

// ErrorBanner


function ErrorBanner({
  errorItems,
  onRetry,
  isScanning,
}: {
  errorItems: WeeklyMangaItem[];
  onRetry: () => void;
  isScanning: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const count = errorItems.length;
  const label = `${count} komik`;

  return (
    <div className="mb-6 rounded-xl bg-semantic-error/8 border border-semantic-error/20 overflow-hidden shadow-xs">
      <div className="flex gap-3 items-start p-3.5">
        <WarningCircle
          size={18}
          className="text-semantic-error shrink-0 mt-0.5"
          weight="fill"
        />
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-semibold text-text-primary">
              {label} gagal dimuat
            </p>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                onClick={() => setExpanded((v) => !v)}
                className="min-h-11 text-2xs font-semibold text-text-muted hover:text-text-primary transition-colors px-2.5 rounded-sm hover:bg-surface-hover"
              >
                {expanded ? "Sembunyikan" : "Lihat detail"}
              </button>
              <button
                onClick={onRetry}
                disabled={isScanning}
                className="flex min-h-11 items-center gap-1 text-2xs font-semibold text-semantic-error hover:text-semantic-error/80 transition-colors px-2.5 rounded-sm hover:bg-semantic-error/10 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <ArrowsClockwise
                  size={12}
                  weight="regular"
                  aria-hidden="true"
                className={isScanning ? "motion-safe:animate-spin" : undefined}
                />
                Coba lagi
              </button>
            </div>
          </div>
          <p className="text-xs text-text-muted mt-0.5">
            Sumber bacaan mungkin sedang sibuk atau tidak bisa dijangkau.
          </p>
        </div>
      </div>

      {expanded && (
        <div className="border-t border-semantic-error/15 px-3.5 pb-3.5 pt-2 space-y-1.5 bg-surface-raised/40">
          {errorItems.map((item) => (
            <div
              key={item.key}
              className="flex items-start gap-2"
            >
              <span className="text-semantic-error/60 text-2xs mt-0.5 shrink-0">•</span>
              <div className="min-w-0">
                <p className="text-xs font-medium text-text-primary truncate">
                  {item.mangaTitle || item.mangaId}
                </p>
                <p className="text-2xs text-text-muted truncate">
                  {item.sourceName || "Sumber"} · Pemeriksaan terakhir gagal.
                </p>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export interface UpdatesListProps {
  /** Passed from page so the Refresh button can live in the header action slot */
  renderRefreshButton?: (props: {
    isScanning: boolean;
    onRefresh: () => void;
  }) => React.ReactNode;
  /** Initial selected day key: 'all' | '0' | '1' | ... | '6' */
  initialDay?: string;
  /** Hide in-component title when used with PageHeader */
  hideHeader?: boolean;
}

function buildWeeklyMangaItems(
  libraryItems: ReturnType<typeof useLibraryStore.getState>["items"],
  updateItems: Record<string, MangaUpdateItem>,
): WeeklyMangaItem[] {
  const validLibEntries = Object.values(libraryItems).filter(
    (lib) =>
      Boolean(lib && lib.sourceId && lib.mangaId) &&
      lib.isBookmarked !== false &&
      isWeeklyScheduleEligibleStatus(lib.status)
  );

  if (validLibEntries.length > 0) {
    const mapped = validLibEntries.map((lib) => {
      const updateKey = getUpdateKey(lib.sourceId, lib.mangaId);
      const legacy = updateItems[updateKey];
      const updateRecordKey = lib.id && updateItems[lib.id] ? lib.id : updateKey;
      const upd = updateItems[updateRecordKey];
      const usesLegacyChapter = !upd?.latestChapterId && Boolean(legacy?.latestChapterId);
      const chapter = getWeeklyChapter(usesLegacyChapter ? legacy : upd, lib.linkedSources);

      const inferredDay = (() => {
        if (chapter.detectedAt) return new Date(chapter.detectedAt).getDay();
        if (lib.updatedAt) return new Date(lib.updatedAt).getDay();
        // SCH-05: Never guess based on addedAt - categorize as flexible (-2)
        return -2;
      })();

      const effectiveDay = lib.releaseDay !== undefined ? lib.releaseDay : inferredDay;

      // Clean up title: if lib.title is missing, fallback to upd.mangaTitle or humanized mangaId
      const rawTitle = lib.title?.trim() || upd?.mangaTitle?.trim() || "";
      const mangaTitle =
        rawTitle ||
        lib.mangaId.replace(/[-_]/g, " ").replace(/\b\w/g, (c: string) => c.toUpperCase());

      return {
        key: updateKey,
        updateRecordKey,
        sourceId: lib.sourceId,
        mangaId: lib.mangaId,
        mangaTitle,
        coverUrl: lib.coverUrl || upd?.coverUrl,
        sourceName: lib.sourceName || upd?.sourceName || lib.sourceId,
        ...chapter,
        detectedAt: chapter.detectedAt || lib.updatedAt || lib.addedAt,
        error: upd?.error,
        releaseDay: lib.releaseDay,
        inferredDay,
        effectiveDay,
        publicationStatus: normalizePublicationStatus(lib.status),
      };
    });

    // Deduplicate by updateKey (sourceId::mangaId) to ensure uniqueness
    const dedupedMap = new Map<string, WeeklyMangaItem>();
    for (const item of mapped) {
      if (!dedupedMap.has(item.key)) {
        dedupedMap.set(item.key, item);
      } else {
        // If collision occurs, pick the one with manual releaseDay or latest detectedAt
        const existing = dedupedMap.get(item.key)!;
        const existingTime = existing.detectedAt ? new Date(existing.detectedAt).getTime() : 0;
        const newTime = item.detectedAt ? new Date(item.detectedAt).getTime() : 0;
        if (item.releaseDay !== undefined && existing.releaseDay === undefined) {
          dedupedMap.set(item.key, item);
        } else if (newTime > existingTime) {
          dedupedMap.set(item.key, item);
        }
      }
    }

    const dedupedItems = Array.from(dedupedMap.values());

    // Sort by detectedAt descending with deterministic tie-breaking by key
    return dedupedItems.sort((a, b) => {
      const timeA = a.detectedAt ? new Date(a.detectedAt).getTime() : 0;
      const timeB = b.detectedAt ? new Date(b.detectedAt).getTime() : 0;
      if (timeB !== timeA) return timeB - timeA;
      return a.key.localeCompare(b.key);
    });
  }

  // Fallback: If library store is empty (e.g. unit tests with mocked update-store), use updateItems
  const validUpdates = Object.entries(updateItems).filter(
    ([, upd]) => Boolean(upd && upd.sourceId && upd.mangaId)
  );
  const fallbackUpdates = new Map<string, [string, MangaUpdateItem]>();
  for (const [recordKey, upd] of validUpdates) {
    const updateKey = getUpdateKey(upd.sourceId, upd.mangaId);
    const existing = fallbackUpdates.get(updateKey);
    if (!existing || (existing[0] === updateKey && recordKey !== updateKey)) {
      fallbackUpdates.set(updateKey, [recordKey, upd]);
    }
  }

  const updateEntries = Array.from(fallbackUpdates, ([updateKey, [updateRecordKey, upd]]) => {
    const legacy = updateItems[updateKey];
    const usesLegacyChapter = !upd.latestChapterId && Boolean(legacy?.latestChapterId);
    const linkedSources = libraryItems[upd.savedTitleId ?? updateRecordKey]?.linkedSources;
    const chapter = getWeeklyChapter(usesLegacyChapter ? legacy : upd, linkedSources);
    const inferredDay = chapter.detectedAt ? new Date(chapter.detectedAt).getDay() : 1;
    const rawTitle = upd.mangaTitle?.trim() || "";
    const mangaTitle =
      rawTitle ||
      upd.mangaId.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

    return {
      key: updateKey,
      updateRecordKey,
      sourceId: upd.sourceId,
      mangaId: upd.mangaId,
      mangaTitle,
      coverUrl: upd.coverUrl,
      sourceName: upd.sourceName || upd.sourceId,
      ...chapter,
      error: upd.error,
      releaseDay: undefined,
      inferredDay,
      effectiveDay: inferredDay,
    };
  });

  return updateEntries.sort((a, b) => {
    const timeA = a.detectedAt ? new Date(a.detectedAt).getTime() : 0;
    const timeB = b.detectedAt ? new Date(b.detectedAt).getTime() : 0;
    if (timeB !== timeA) return timeB - timeA;
    return a.key.localeCompare(b.key);
  });
}

export function UpdatesList({ renderRefreshButton, initialDay, hideHeader = false }: UpdatesListProps = {}) {
  const isMounted = useMounted();
  const libraryItems = useLibraryStore((state) => state.items || {});
  const updateLibraryItem = useLibraryStore((state) => state.updateLibraryItem);
  const { items: updateItems, markAllAsSeen, markAsSeenById } = useUpdateStore();
  const { isScanning, triggerScan } = useUpdateChecker();
  const getLatestForManga = useHistoryStore((state) => state.getLatestForManga);
  const todayKey = useMemo(() => String(new Date().getDay()), []);
  const [selectedDayKey, setSelectedDayKey] = useState<string>(initialDay ?? todayKey);

// Q118: Retain unread badges across route transitions until user actually interacts with or marks them seen

  // Combine library bookmarks with update store data
  const allItems = useMemo<WeeklyMangaItem[]>(
    () => buildWeeklyMangaItems(libraryItems, updateItems),
    [libraryItems, updateItems]
  );

  const errorItems = useMemo(() => allItems.filter((i) => i.error), [allItems]);

  // Filtered list based on selected weekly day
  const displayedItems = useMemo(() => {
    if (selectedDayKey === "all") return allItems;
    if (selectedDayKey === "flexible") return allItems.filter((i) => i.effectiveDay === -2);
    const dayIndex = Number(selectedDayKey);
    return allItems.filter((i) => i.effectiveDay === dayIndex);
  }, [selectedDayKey, allItems]);

  // Segment options (Variant 7 Reusable Quick Rail)
  const quickSegmentOptions = useMemo(() => {
    const todayIndex = new Date().getDay();
    return WEEKDAYS.map((w) => {
      const dayItems = w.key === "all" ? allItems : allItems.filter((i) => i.effectiveDay === w.dayIndex);
      const hasUnread = dayItems.some((i) => i.latestChapterId && !i.seenAt);
      const isCurrentDay = w.dayIndex === todayIndex;
      return {
        value: w.key,
        label: isCurrentDay ? `${w.name} · Hari ini` : w.name,
        badge: dayItems.length > 0 ? dayItems.length : undefined,
        badgeVariant: hasUnread ? ("error" as const) : ("muted" as const),
      };
    });
  }, [allItems]);

  return (
    <div className="w-full space-y-6">
      <div className="flex flex-wrap items-center justify-end gap-3">
        {!hideHeader && (
          <div className="mr-auto">
            <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-text-primary">
              Jadwal Mingguan
            </h2>
            <p className="text-xs sm:text-sm text-text-muted mt-0.5">
              Perkiraan jadwal chapter baru dari komik yang kamu simpan.
            </p>
          </div>
        )}

        {renderRefreshButton ? (
          renderRefreshButton({
            isScanning,
            onRefresh: () => triggerScan({ forceRefresh: true }),
          })
        ) : (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => triggerScan({ forceRefresh: true })}
            disabled={isScanning}
            className="gap-2 rounded-xl shrink-0"
          >
            <ArrowsClockwise
              size={15}
              weight="regular"
              aria-hidden="true"
              className={isScanning ? "motion-safe:animate-spin" : undefined}
            />
            <span>{isScanning ? "Memperbarui…" : "Perbarui"}</span>
          </Button>
        )}
      </div>

      {errorItems.length > 0 && (
        <ErrorBanner
          errorItems={errorItems}
          onRetry={() => triggerScan({ forceRefresh: true })}
          isScanning={isScanning}
        />
      )}

      {(!isMounted || (isScanning && allItems.length === 0)) ? (
        <div className="py-4">
          <UpdatesSkeleton count={6} />
        </div>
      ) : allItems.length === 0 ? (
        <div className="py-12">
          <EmptyState
            icon={<Bell size={48} className="text-text-muted" weight="duotone" />}
            title="Belum ada jadwal untuk ditampilkan"
            description="Simpan komik ke Library agar jadwal pembaruannya muncul di sini."
            action={
              <Button asChild variant="primary" className="rounded-xl mt-4">
                <Link href="/library">Jelajahi komik</Link>
              </Button>
            }
          />
        </div>
      ) : (
        <>
          {/* Weekly day rail */}
          <div className="sticky top-[var(--secondary-sticky-top)] z-20 -mx-1 space-y-2.5 border-b border-border-subtle/60 bg-surface-base/92 px-1 py-2 backdrop-blur-md">
            <div className="overflow-x-auto [scrollbar-width:thin] pb-1">
              <div className="flex items-center gap-2">
                {allItems.some((i) => i.latestChapterId && !i.seenAt) && (
                  <button
                    type="button"
                    onClick={() => {
                      markAllAsSeen();
                      toast.success("Semua pembaruan ditandai telah dilihat");
                    }}
                    className="min-h-11 px-3 rounded-sm text-xs font-semibold text-text-muted hover:text-text-primary hover:bg-surface-hover transition-colors cursor-pointer shrink-0"
                  >
                    Tandai Semua Dilihat
                  </button>
                )}
                <SegmentedControl
                  options={quickSegmentOptions}
                  value={selectedDayKey}
                  onChange={setSelectedDayKey}
                  variant="quick-rail"
                  layoutId="weekly-calendar-pill"
                  size="sm"
                  fullWidth
                  className="min-w-155"
                />
              </div>
            </div>
            <p className="text-2xs text-text-muted px-1 flex items-center gap-1.5">
              <span>Kamu bisa mengubah hari rilis dari setiap kartu.</span>
            </p>
          </div>

          {/* Manga List for Selected Day */}
          {displayedItems.length === 0 ? (
            <div className="py-12 rounded-xl bg-surface-raised/50 border border-border-subtle p-6 text-center space-y-3">
              <CalendarBlank size={36} className="text-text-muted mx-auto" weight="duotone" />
              <div className="space-y-1">
                <h3 className="text-sm font-bold text-text-primary">
                  {selectedDayKey === todayKey
                    ? "Tidak ada komik rilis hari ini"
                    : `Belum ada komik untuk hari ${WEEKDAYS.find((d) => d.key === selectedDayKey)?.name}`}
                </h3>
                <p className="text-xs text-text-muted max-w-sm mx-auto">
                  {selectedDayKey === todayKey
                    ? "Tidak ada komik di bookmark yang dijadwalkan hari ini. Kamu bisa cek hari lain atau atur hari rilis manual."
                    : "Kamu bisa mengatur hari rilis komik favoritmu ke hari ini melalui pilihan jadwal pada kartu komik."}
                </p>
              </div>
              <div className="pt-1 flex items-center justify-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setSelectedDayKey("all")}
                >
                  Lihat semua hari
                </Button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 pb-24 md:pb-8">
              {displayedItems.map((item) => {
                const historyItem = isMounted ? getLatestForManga(item.sourceId, item.mangaId) : undefined;
                return (
                  <UpdateCard
                    key={item.key}
                    item={item}
                    historyItem={historyItem}
                    onMarkSeen={() => {
                      const recordKey = item.updateRecordKey ?? item.key;
                      markAsSeenById(recordKey);
                      const legacy = updateItems[item.key];
                      if (
                        recordKey !== item.key &&
                        legacy?.sourceId === item.sourceId &&
                        legacy.mangaId === item.mangaId &&
                        (!legacy.savedTitleId || legacy.savedTitleId === item.key || legacy.savedTitleId === recordKey)
                      ) {
                        markAsSeenById(item.key);
                      }
                    }}
                    onScheduleChange={(value) => {
                      const releaseDay = value === "" ? undefined : Number(value);
                      updateLibraryItem(item.sourceId, item.mangaId, { releaseDay });
                      const targetName = releaseDay !== undefined
                        ? WEEKDAYS.find((day) => day.dayIndex === releaseDay)?.name
                        : "Otomatis";
                      toast.success("Jadwal diperbarui", {
                        description: `Jadwal ${item.mangaTitle} diatur ke ${targetName}.`,
                      });
                    }}
                  />
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}
