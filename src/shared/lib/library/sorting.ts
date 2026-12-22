import type { LibraryItem } from "@/shared/store/library-store";
import type { HistoryItem } from "@/shared/store/history-store";
import type { DownloadChapter } from "@/shared/store/download-store";
import type { MangaUpdateItem } from "@/shared/types/update";
import type { ReadingStatus } from "@/shared/types/collection";
import type { VerifiedCatalogGroup } from "../canonical-identity";
import { libraryMembershipKeys } from "../library-identity";
import { furthestChapter } from "./hygiene";
import { unreadCount } from "../unread-chapters";

export const librarySortOptions = [
  { value: "updatedAt", label: "Terbaru" },
  { value: "title", label: "Judul (A-Z)" },
  { value: "release", label: "Baru diperbarui" },
  { value: "activity", label: "Terakhir dibaca" },
] as const;
export type LibrarySort = typeof librarySortOptions[number]["value"];

export const libraryFilterOptions = [
  { value: "unread", label: "Belum dibaca" },
  { value: "completed", label: "Selesai" },
  { value: "offline", label: "Tersedia offline" },
] as const;
export type LibraryFilter = typeof libraryFilterOptions[number]["value"];

export type SavedGroup = VerifiedCatalogGroup<LibraryItem>;
export function librarySort(value: unknown): LibrarySort {
  return librarySortOptions.find((entry) => entry.value === value)?.value ?? "updatedAt";
}

/** Valid, de-duplicated filters in display order. Anything unknown is dropped. */
export function libraryFilters(value: unknown): LibraryFilter[] {
  const wanted = new Set(Array.isArray(value) ? value : []);
  return libraryFilterOptions.filter((entry) => wanted.has(entry.value)).map((entry) => entry.value);
}

/**
 * Older builds stored "unread" | "completed" | "offline" in `bookmarkSort`.
 * Those were filters, so map them to the matching filter and a safe default sort.
 */
export function splitLegacyLibrarySort(value: unknown): { sort: LibrarySort; filters: LibraryFilter[] } {
  return { sort: librarySort(value), filters: libraryFilters([value]) };
}

const timestamp = (date?: string) => date ? Date.parse(date) || 0 : 0;
const ref = (item: { sourceId: string; mangaId: string }) => item.sourceId + "::" + item.mangaId;

function unreadScore(
  group: SavedGroup, keys: string[], updates: Record<string, MangaUpdateItem>, history: Record<string, HistoryItem>,
) {
  const progress = furthestChapter(group.members);
  let score = 0;
  for (const key of keys) {
    const update = updates[key];
    if (!update) continue;
    const unread = unreadCount(update, history, group.sourceBindings);
    if (unread !== undefined) score = Math.max(score, unread);
    else if (!update.seenAt && (update.latestChapterId || update.manualUnread)) {
      const lastRead = progress ?? update.lastKnownChapterNumber;
      // A release on two mirrors counts once. Avoid subtracting volume-local chapter numbers.
      const count = lastRead !== undefined && update.latestChapterNumber !== undefined && update.latestChapterVolume === undefined
        ? Math.ceil(update.latestChapterNumber - lastRead) : 1;
      score = Math.max(score, 1, count);
    }
  }
  return score;
}

/** Keeps items matching every active filter. Filters compose with AND and preserve order. */
export function filterLibrary(
  items: LibraryItem[], groups: SavedGroup[], filters: readonly LibraryFilter[], statuses: Record<string, ReadingStatus>,
  updates: Record<string, MangaUpdateItem>, history: Record<string, HistoryItem>, downloads: Record<string, DownloadChapter>,
) {
  if (filters.length === 0) return items;
  const groupByItem = new Map(groups.map((group) => [group.representative, group]));
  const offline = new Set(filters.includes("offline") ? Object.values(downloads)
    .filter((chapter) => chapter.status === "downloaded").map(ref) : []);
  return items.filter((item) => {
    const group = groupByItem.get(item);
    if (!group) return false;
    const keys = group.members.flatMap(libraryMembershipKeys);
    return filters.every((filter) => {
      if (filter === "offline") return keys.some((key) => offline.has(key));
      if (filter === "completed") return keys.map((key) => statuses[key]).find(Boolean) === "completed";
      return unreadScore(group, keys, updates, history) > 0;
    });
  });
}

export function sortLibrary(
  items: LibraryItem[], groups: SavedGroup[], by: LibrarySort,
  updates: Record<string, MangaUpdateItem>, history: Record<string, HistoryItem>,
) {
  if (by === "title") return items.sort((a, b) => a.title.localeCompare(b.title));
  if (by === "updatedAt") return items.sort((a, b) => timestamp(b.updatedAt) - timestamp(a.updatedAt));
  const activity = new Map<string, number>();
  if (by === "activity") {
    for (const entry of Object.values(history)) {
      const key = ref(entry);
      activity.set(key, Math.max(activity.get(key) ?? 0, entry.readAt));
    }
  }
  const scores = new Map<LibraryItem, number>();
  for (const group of groups) {
    const keys = group.members.flatMap(libraryMembershipKeys);
    let score = 0;
    if (by === "activity") {
      for (const key of keys) score = Math.max(score, activity.get(key) ?? 0);
      for (const item of group.members) {
        for (const cursor of [item, ...Object.values(item.progressBySource ?? {})]) {
          score = Math.max(score, timestamp(cursor.lastReadAt));
        }
      }
    }
    if (by === "release") {
      for (const key of keys) {
        const update = updates[key];
        if (update) score = Math.max(score, timestamp(update.detectedAt));
      }
    }
    scores.set(group.representative, score);
  }
  return items.sort((a, b) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0) || a.title.localeCompare(b.title));
}
