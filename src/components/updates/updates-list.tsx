"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  Bell,
  WarningCircle,
  ArrowsClockwise,
  CalendarBlank,
  DotsThreeVertical,
  Play,
  BookOpen
} from "@phosphor-icons/react";
import { toast } from "@/shared/lib/notify";

import { getUpdateKey, useUpdateStore } from "@/shared/store/update-store";
import { useLibraryStore, type SourceRef } from "@/shared/store/library-store";
import { useHistoryStore, type HistoryItem } from "@/shared/store/history-store";
import type { MangaUpdateItem } from "@/shared/types/update";
import { useManualUpdateCheck } from "@/shared/hooks/use-manual-update-check";
import { useUpdateGroups } from "@/shared/hooks/use-update-groups";
import { useUpdateVisibility } from "@/shared/hooks/use-update-visibility";
import { useVerifiedSourceGroup } from "@/shared/hooks/use-verified-source-group";
import { useDeviceOffline } from "@/shared/hooks/use-device-offline";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { useDownloadStore } from "@/shared/store/download-store";
import { resolveCanonicalResume } from "@/shared/lib/canonical-resume";
import { canonicalSourceKey } from "@/shared/lib/canonical-identity";
import { collectExplicitNsfwRefs, isWorkContentVisible, isCanonicalBindingAvailable, resolveSourceMetadata } from "@/shared/lib/work-resolution";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useNsfwSourceIds } from "@/shared/hooks/use-nsfw-source-ids";
import { useMounted } from "@/shared/hooks/use-mounted";
import { getMangaDetailHref, getReaderHref } from "@/shared/lib/routes";
import { EmptyState } from "@/components/states/empty-state";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { MangaCover } from "@/components/komik/manga-cover";
import { MangaCardLayout } from "@/components/komik/card/manga-card-layout";
import { MangaCardMeta, mangaCardInteraction } from "@/components/komik/card/primitives";
import { getSourceDisplayName } from "@/shared/sources/source-registry";
import { UpdatesSkeleton } from "@/components/skeletons/updates-skeleton";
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

const AUTO_SCHEDULE = "auto";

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
  detectedSourceId?: string;
  detectedMangaId?: string;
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
  /** Show the release-day estimate as card metadata (redundant inside a weekday tab). */
  showScheduleDay?: boolean;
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
    detectedSourceId: update?.detectedSourceId,
    detectedMangaId: update?.detectedMangaId,
    detectedAt: update?.detectedAt,
    seenAt: update?.seenAt,
  };
}

export function UpdateCard({ item, historyItem, onScheduleChange, onMarkSeen, showScheduleDay = false }: UpdateCardProps) {
  const offline = useDeviceOffline();
  const group = useVerifiedSourceGroup(item.sourceId, item.mangaId);
  const history = useHistoryStore(state => state.items);
  const disabled = useSourcePreferencesStore(state => state.disabledSources);
  const downloads = useDownloadStore(state => state.downloads);
  const saved = useLibraryStore(state => state.items);
  const hideNsfw = useSettingsStore(state => state.hideNsfw);
  const showNonExplicit = useSettingsStore(state => state.showNonExplicit);
  const {status: nsfwStatus, ids: nsfwSourceIds} = useNsfwSourceIds();
  const allBindings = group?.sourceBindings ?? [item];
  const explicitNsfwRefs = collectExplicitNsfwRefs([...Object.values(history), ...Object.values(saved)], showNonExplicit);
  const bindings = allBindings.filter(ref => isWorkContentVisible({ ...ref, hideNsfw, showNonExplicit, nsfwStatus, nsfwSourceIds, explicitNsfwRefs }));
  const keys = new Set(allBindings.map(ref => canonicalSourceKey(ref.sourceId, ref.mangaId)));
  const candidates = [...Object.values(history), ...(historyItem ? [historyItem] : [])].filter(ref =>
    ref.chapterId && keys.has(canonicalSourceKey(ref.sourceId, ref.mangaId)));
  const cache = Object.values(downloads).filter(ref => ref.status === "downloaded");
  const unavailable = bindings.filter(ref => resolveSourceMetadata(ref.sourceId) && !isCanonicalBindingAvailable(ref,disabled)).map(ref => ref.sourceId);
  const decision = resolveCanonicalResume({bindings, lastRead:candidates, disabledSourceIds:disabled, unavailableSourceIds:unavailable, deviceOffline:offline, cachedSourceRefs:cache});
  const latestHistory = candidates.sort((a,b) => b.readAt-a.readAt || JSON.stringify([a.sourceId,a.mangaId,a.chapterId]).localeCompare(JSON.stringify([b.sourceId,b.mangaId,b.chapterId]),"en"))[0];
  const currentHistory = latestHistory && bindings.some(ref => canonicalSourceKey(ref.sourceId, ref.mangaId) === canonicalSourceKey(latestHistory.sourceId, latestHistory.mangaId)) ? latestHistory : undefined;
  const hasHistory = Boolean(latestHistory);
  const unavailableResume = hasHistory && decision.action !== "resume";
  const detailHref = getMangaDetailHref(item.sourceId, item.mangaId, "/updates");
  const chapterSource = item.latestChapterSource === undefined ? item : item.latestChapterSource;
  let readerHref = detailHref;
  if (hasHistory && decision.action === "resume" && decision.chapterId) {
    readerHref = getReaderHref(decision.source.sourceId, decision.source.mangaId, decision.chapterId, "/updates");
  } else if (!hasHistory && !offline && item.latestChapterId && chapterSource && !disabled.includes(chapterSource.sourceId)) {
    readerHref = getReaderHref(chapterSource.sourceId, chapterSource.mangaId, item.latestChapterId, "/updates");
  }
  const actionLabel = unavailableResume ? "Detail" : hasHistory ? "Lanjut" : readerHref === detailHref ? "Detail" : "Rilis terbaru";
  const isUnread = Boolean(item.latestChapterId && !item.seenAt);
  const isWithin24h = item.detectedAt
    ? Date.now() - new Date(item.detectedAt).getTime() < 24 * 60 * 60 * 1000
    : false;
  const isNewRelease = isUnread || (Boolean(item.latestChapterId) && isWithin24h);
  const dayName = WEEKDAYS.find((day) => day.dayIndex === item.effectiveDay)?.name ?? "Fleksibel";
  const inferredDayName = WEEKDAYS.find((day) => day.dayIndex === item.inferredDay)?.name ?? "Fleksibel";
  const scheduleMeta = item.effectiveDay === -2
    ? dayName
    : `${item.releaseDay !== undefined ? "Jadwal" : "Estimasi"} · ${dayName}`;
  const lastRead = currentHistory?.chapterTitle?.trim() ||
    (currentHistory?.chapterNumber != null ? `Chapter ${currentHistory.chapterNumber}` : undefined);
  const latest = item.latestChapterTitle?.trim() ||
    (item.latestChapterNumber != null ? `Chapter ${item.latestChapterNumber}` : undefined);

  return (
    <MangaCardLayout
      variant="schedule"
      title={item.mangaTitle}
      link={{
        href: detailHref,
        "aria-label": `Lihat detail ${item.mangaTitle}`,
        onClick: () => onMarkSeen?.(item.sourceId, item.mangaId),
      }}
      cover={
        <MangaCover
          src={item.coverUrl}
          sourceId={item.sourceId}
          mangaId={item.mangaId}
          alt={item.mangaTitle}
          imageClassName={mangaCardInteraction.coverImage}
        />
      }
      metadata={
        <>
          <MangaCardMeta className="wrap-anywhere font-semibold text-accent">
            {item.sourceName || getSourceDisplayName(item.sourceId) || item.sourceId}
          </MangaCardMeta>
          {isNewRelease && <span className="ink-caption ink-caption-sm ink-caption-accent">Baru</span>}
          {item.publicationStatus === "hiatus" && <span className="ink-caption ink-caption-sm ink-badge-warn">Jeda</span>}
          {showScheduleDay && <MangaCardMeta className="text-text-muted">{scheduleMeta}</MangaCardMeta>}
        </>
      }
      chapter={latest || lastRead}
      details={lastRead && latest && lastRead !== latest && (
        <MangaCardMeta className="line-clamp-2 wrap-anywhere">Terakhir dibaca · {lastRead}</MangaCardMeta>
      )}
      actions={
        <>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="icon"
                className="min-h-11 min-w-11"
                aria-label={`Jadwal rilis untuk ${item.mangaTitle}`}
              >
                <DotsThreeVertical size={20} weight="regular" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuLabel>Hari rilis</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={item.releaseDay !== undefined ? String(item.releaseDay) : AUTO_SCHEDULE}
                onValueChange={(value) => onScheduleChange(value === AUTO_SCHEDULE ? "" : value)}
              >
                <DropdownMenuRadioItem value={AUTO_SCHEDULE}>Otomatis · {inferredDayName}</DropdownMenuRadioItem>
                {WEEKDAYS.slice(1).map((day) => (
                  <DropdownMenuRadioItem key={day.key} value={String(day.dayIndex)}>{day.name}</DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          {unavailableResume && <span role="status" className="text-xs text-text-muted">Chapter terakhir belum tersedia.</span>}
          <Button asChild variant={unavailableResume ? "outline" : "primary"} className="min-w-0 flex-1 gap-1.5 px-3 text-xs">
            <Link
              href={readerHref}
              prefetch={false}
              aria-label={`${actionLabel} ${item.mangaTitle}`}
            >
              {hasHistory && !unavailableResume ? <Play weight="fill" aria-hidden="true" /> : <BookOpen aria-hidden="true" />}
              {actionLabel}
            </Link>
          </Button>
        </>
      }
    />
  );
}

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
  const listId = React.useId();

  return (
    <section className="rounded-xl border border-semantic-error/20 bg-semantic-error/8 p-3">
      <h3 className="flex items-center gap-2 text-sm font-bold text-text-primary">
        <WarningCircle size={18} className="shrink-0 text-semantic-error" weight="fill" aria-hidden="true" />
        {errorItems.length} komik gagal diperiksa
      </h3>
      <p className="mt-1 text-xs text-text-secondary">
        Jadwal terakhir tetap tersedia. Coba periksa lagi judul yang gagal.
      </p>
      <div className="mt-2 flex items-center justify-between gap-2">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={() => setExpanded((value) => !value)}
          className="min-h-11 rounded-sm px-1 text-xs font-semibold text-text-secondary hover:text-text-primary"
        >
          {expanded ? "Sembunyikan" : "Lihat judul"}
        </button>
        <Button
          type="button"
          variant="outline"
          className="px-3 text-xs"
          onClick={onRetry}
          disabled={isScanning}
        >
          <ArrowsClockwise aria-hidden="true" />
          Coba lagi
        </Button>
      </div>
      <ul
        id={listId}
        hidden={!expanded}
        className="mt-3 max-h-60 divide-y divide-border-subtle overflow-y-auto overscroll-contain border-t border-border-default"
      >
        {expanded && errorItems.map((item) => (
          <li key={item.key}>
            <Link
              className="block min-h-11 wrap-anywhere py-2 text-sm font-semibold text-text-primary hover:underline"
              href={getMangaDetailHref(item.sourceId, item.mangaId, "/updates")}
              prefetch={false}
            >
              {item.mangaTitle || item.mangaId}
              {item.sourceName && <span className="block text-xs font-normal text-text-secondary">{item.sourceName}</span>}
            </Link>
          </li>
        ))}
      </ul>
    </section>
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
        sourceName: lib.sourceName || upd?.sourceName,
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
  const groups = useUpdateGroups();
  const isVisible = useUpdateVisibility();
  const { isScanning, triggerScan, refresh, deferred, waiting } = useManualUpdateCheck();
  const getLatestForManga = useHistoryStore((state) => state.getLatestForManga);
  const todayKey = useMemo(() => String(new Date().getDay()), []);
  const [selectedDayKey, setSelectedDayKey] = useState<string>(initialDay ?? todayKey);

// Q118: Retain unread badges across route transitions until user actually interacts with or marks them seen

  // Combine library bookmarks with update store data
  const allItems = useMemo<WeeklyMangaItem[]>(
    () => {
      const byWork = new Map<string, WeeklyMangaItem>();
      for (const item of buildWeeklyMangaItems(libraryItems, updateItems).filter(isVisible)) {
        const key = groups.key(item);
        const previous = byWork.get(key);
        const rank = (entry: WeeklyMangaItem) =>
          (entry.error ? 0 : entry.latestChapterId && !entry.seenAt ? 4 : 2) + Number(groups.isPrimary(entry));
        if (!previous || rank(item) > rank(previous)) byWork.set(key, item);
      }
      return Array.from(byWork.values());
    },
    [libraryItems, updateItems, isVisible, groups]
  );

  const errorItems = useMemo(() => allItems.filter((i) => i.error), [allItems]);
  const hasUnread = allItems.some(item => item.latestChapterId && !item.seenAt);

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
    <div className="w-full space-y-3">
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

        {deferred && !isScanning && (
          <p role="status" className="min-w-0 flex-1 text-xs text-text-secondary">
            {deferred.keys.length} komik belum diperiksa.{" "}
            {waiting ? "Server meminta jeda sebentar." : "Pemeriksaan bisa dilanjutkan."}
          </p>
        )}
        {hideHeader && isMounted && allItems.length > 0 && !deferred && !hasUnread && (
          <div className="min-w-0 flex-1 text-xs text-text-secondary">
            <p className="font-bold text-text-primary">{allItems.length} komik</p>
            <p>Ubah hari rilis di tiap kartu.</p>
          </div>
        )}
        {hasUnread && (
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              markAllAsSeen(isVisible);
              toast.success("Pembaruan ditandai sudah dilihat", { description: "Tidak ada pembaruan belum dibaca." });
            }}
            className="mr-auto min-h-11 border-0 px-1 text-xs shadow-none"
          >
            Tandai semua dilihat
          </Button>
        )}
        {renderRefreshButton ? (
          renderRefreshButton({
            isScanning: isScanning || waiting,
            onRefresh: refresh,
          })
        ) : (
          <Button
            variant="secondary"
            onClick={refresh}
            disabled={isScanning || waiting}
            className="shrink-0 text-xs"
          >
            <ArrowsClockwise
              size={15}
              weight="regular"
              aria-hidden="true"
              className={isScanning ? "motion-safe:animate-spin" : undefined}
            />
            <span>{isScanning ? "Memperbarui…" : deferred ? "Lanjutkan" : "Perbarui"}</span>
          </Button>
        )}
      </div>

      {errorItems.length > 0 && (
        <ErrorBanner
          errorItems={errorItems}
          onRetry={() => triggerScan({
            forceRefresh: true,
            onlyKeys: errorItems.map((item) => getUpdateKey(item.sourceId, item.mangaId)),
          })}
          isScanning={isScanning || Boolean(deferred)}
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
          <div className="sticky top-(--secondary-sticky-top) z-20 bg-surface-base py-2">
            <SegmentedControl
              options={quickSegmentOptions}
              value={selectedDayKey}
              onChange={setSelectedDayKey}
              variant="quick-rail"
              size="sm"
              fullWidth
              scrollable
              ariaLabel="Hari rilis"
            />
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
                    : "Atur jadwal rilis komik ke hari ini melalui menu jadwal pada kartu komik."}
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
                    showScheduleDay={selectedDayKey === "all"}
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
