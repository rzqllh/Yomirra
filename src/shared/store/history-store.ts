import { getLibrarySourceProgress, libraryMembershipKeys } from "@/shared/lib/library-identity";
import { validRatio } from "@/shared/lib/reader/scroll-anchor";
import { isIncognito } from "./incognito-store";
import { useSettingsStore } from "./settings-store";
import { useUpdateStore, getUpdateKey } from "./update-store";
import { afterCompletion, completedPosition } from "@/shared/lib/unread-chapters";
import { buildVerifiedSavedWorkGroups, historyDisplayKey, indexKomikuIIHistoryAliases } from "@/shared/lib/work-resolution";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { pushHistoryItem, deleteHistoryItem, deleteMangaHistory, PartialHistoryDeletionError } from "@/shared/lib/sync-utils";
import { historySyncId, readImportedRows, stageHistoryWrite } from "@/shared/lib/reading-sync-provenance";
import { dynamicSourceRegistry } from "@/shared/sources/dynamic-source-registry";
import { sourceRegistry } from "@/shared/sources/source-registry";
import { toast } from "@/shared/lib/notify";
import { useLibraryStore, type LibraryItem } from "@/shared/store/library-store";
import { useLibraryIdentityStore } from "@/shared/store/library-identity-store";
import { parseChapterNumber } from "@/shared/lib/chapter-parser";
import { compareMilestone, retainHistory } from "@/shared/lib/history-retention";
import { getLocalDataOwnerUid } from "@/shared/lib/local-data-owner";
import { areSameSourceMangaIds, decodeMangaIdOnce } from "@/shared/lib/source-identity";
import { isOutboxPathEnabled, enqueueHistoryUpsert, enqueueHistoryDelete, enqueueMangaHistoryBatchDelete } from "@/shared/lib/outbox";

export type HistoryItem = {
  sourceId: string;
  mangaId: string;
  chapterId: string;
  mangaTitle: string;
  chapterTitle?: string;
  coverUrl?: string;
  sourceName?: string;
  pageIndex?: number;
  pageOffset?: number;
  offsetRatio?: number;
  totalPages?: number;
  progressPercent?: number; // Page-level progress inside a chapter
  seriesProgressPercent?: number; // Series-level progress across all chapters
  chapterIndex?: number; // The current chapter index (0-based)
  totalChapters?: number; // Total chapters available for this manga
  scrollPercent?: number;
  readAt: number;
  isNsfw?: boolean;
  contentRating?: import("@/shared/sources/source-types").MangaItem["contentRating"];
  genres?: string[];
  savedTitleId?: string;  // Recoverable via SourceRef lookup if missing
  chapterNumber?: number; // Parsed from chapterTitle for cross-source mapping
  status?: string;        // Publication status: ONGOING | COMPLETED
  isCompact?: boolean;
};

interface HistoryState {
  items: Record<string, HistoryItem>;

  upsertHistory: (item: HistoryItem) => void;
  _setItemLocal: (item: HistoryItem) => void;
  removeHistoryItem: (sourceId: string, mangaId: string, chapterId: string) => void;
  removeMangaHistory: (sourceId: string, mangaId: string) => void;
  clearHistory: () => void;
  getLatestForManga: (sourceId: string, mangaId: string) => HistoryItem | undefined;
  getHighestMilestoneForManga: (sourceId: string, mangaId: string) => HistoryItem | undefined;
  getContinueReading: (limit?: number) => HistoryItem[];
  getContinueReadingBySource: (limit?: number) => HistoryItem[];
  getHistoryList: () => HistoryItem[];
  markChapterProgress: (sourceId: string, mangaId: string, chapterId: string, pageIndex: number, totalPages: number, scrollPercent?: number) => void;
  saveProgress: (sourceId: string, mangaId: string, chapterId: string, pageIndex: number, pageOffset?: number | null, offsetRatio?: number) => void;
  _hasHydrated: boolean;
  setHasHydrated: (state: boolean) => void;
  resolveSavedTitleId: (sourceId: string, mangaId: string) => string | null;
  syncWithCloud: (cloudItems: HistoryItem[]) => void;
}

const getHistoryId = (sourceId: string, mangaId: string, chapterId: string) => `${sourceId}::${mangaId}::${chapterId}`;

function collectKomikuIIHistoryIds(items: Record<string, HistoryItem>, extraMangaId?: string): string[] {
  const ids: string[] = [];
  for (const entry of Object.values(items)) {
    if (entry.sourceId === "komiku-ii" && entry.mangaId) ids.push(entry.mangaId);
  }
  if (extraMangaId) ids.push(extraMangaId);
  return ids;
}

function findEquivalentHistoryEntry(
  items: Record<string, HistoryItem>,
  sourceId: string,
  mangaId: string,
  chapterId: string
): [string, HistoryItem] | undefined {
  const exactId = getHistoryId(sourceId, mangaId, chapterId);
  if (items[exactId]) return [exactId, items[exactId]];

  const decodedMangaId = decodeMangaIdOnce(mangaId);
  const decodedChapterId = decodeMangaIdOnce(chapterId);
  const exactDecoded = Object.entries(items).find(
    ([, item]) =>
      item.sourceId === sourceId &&
      decodeMangaIdOnce(item.mangaId) === decodedMangaId &&
      decodeMangaIdOnce(item.chapterId) === decodedChapterId
  );
  if (exactDecoded) return exactDecoded;

  if (sourceId !== "komiku-ii") return undefined;
  const contextIds = collectKomikuIIHistoryIds(items, mangaId);
  const matches = Object.entries(items).filter(
    ([, item]) =>
      item.sourceId === "komiku-ii" &&
      decodeMangaIdOnce(item.chapterId) === decodedChapterId &&
      areSameSourceMangaIds("komiku-ii", item.mangaId, mangaId, contextIds)
  );
  return matches.length === 1 ? matches[0] : undefined;
}

function listHistoryForManga(
  items: Record<string, HistoryItem>,
  sourceId: string,
  mangaId: string
): HistoryItem[] {
  const contextIds = sourceId === "komiku-ii" ? collectKomikuIIHistoryIds(items, mangaId) : [];
  return Object.values(items).filter((item) =>
    item.sourceId === sourceId &&
    (item.mangaId === mangaId || areSameSourceMangaIds(sourceId, item.mangaId, mangaId, contextIds))
  );
}

function mergeDefinedHistoryMetadata(existing: HistoryItem, incoming: HistoryItem, savedTitleId?: string): HistoryItem {
  const cleanIncoming = Object.fromEntries(
    Object.entries(incoming).filter(([, value]) => value !== undefined && value !== null)
  ) as Partial<HistoryItem>;

  const hasSpecificExistingTitle = Boolean(existing.mangaTitle?.trim()) && existing.mangaTitle !== existing.mangaId;
  const incomingMangaTitle = incoming.mangaTitle?.trim();
  const hasSpecificIncomingTitle = Boolean(incomingMangaTitle) && incomingMangaTitle !== incoming.mangaId;
  const mangaTitle = hasSpecificIncomingTitle
    ? incomingMangaTitle!
    : hasSpecificExistingTitle
      ? existing.mangaTitle
      : incomingMangaTitle || existing.mangaTitle || existing.mangaId;

  const existingChapterTitle = existing.chapterTitle?.trim();
  const incomingChapterTitle = incoming.chapterTitle?.trim();
  const chapterTitle =
    incomingChapterTitle && incomingChapterTitle.toLowerCase() !== "chapter"
      ? incomingChapterTitle
      : existingChapterTitle && existingChapterTitle.toLowerCase() !== "chapter"
        ? existingChapterTitle
        : incomingChapterTitle || existingChapterTitle;

  return {
    ...existing,
    ...cleanIncoming,
    offsetRatio: incoming.pageIndex !== undefined && incoming.pageIndex !== existing.pageIndex
      ? incoming.offsetRatio : incoming.offsetRatio ?? existing.offsetRatio,
    sourceId: existing.sourceId,
    mangaId: existing.mangaId,
    chapterId: existing.chapterId,
    mangaTitle,
    chapterTitle,
    seriesProgressPercent: incoming.seriesProgressPercent ?? existing.seriesProgressPercent,
    savedTitleId: savedTitleId ?? existing.savedTitleId,
    readAt: incoming.readAt,
  };
}

const pendingWrites = new Map<string, Promise<void>>();
let resetVersion = 0;
const historyRevisions = new Map<string, number>();
function bumpHistoryRevision(id: string): number {
  const revision = (historyRevisions.get(id) ?? 0) + 1;
  historyRevisions.set(id, revision);
  return revision;
}
type PendingHistoryDeletion = {
  item?: HistoryItem;
  revision: number;
  pending: number;
  committed: boolean;
  ownerUid: string | null;
  resetVersion: number;
};
const pendingHistoryDeletions = new Map<string, PendingHistoryDeletion>();
function beginHistoryDeletion(id: string, item: HistoryItem | undefined, ownerUid: string | null): PendingHistoryDeletion {
  let deletion = pendingHistoryDeletions.get(id);
  if (item || !deletion || deletion.revision !== historyRevisions.get(id) || deletion.ownerUid !== ownerUid || deletion.resetVersion !== resetVersion) {
    deletion = { item, revision: 0, pending: 0, committed: false, ownerUid, resetVersion };
  }
  deletion.revision = bumpHistoryRevision(id);
  deletion.pending++;
  pendingHistoryDeletions.set(id, deletion);
  return deletion;
}
function settleHistoryDeletion(id: string, deletion: PendingHistoryDeletion, committed: boolean): HistoryItem | undefined {
  deletion.pending--;
  if (committed) deletion.committed = true;
  if (deletion.pending > 0 || pendingHistoryDeletions.get(id) !== deletion) return;
  pendingHistoryDeletions.delete(id);
  // Overlapping deletes share a snapshot until all results are known. Any
  // committed deletion wins; newer reading progress invalidates the snapshot.
  if (!deletion.committed && deletion.ownerUid === getLocalDataOwnerUid() && deletion.resetVersion === resetVersion && deletion.revision === historyRevisions.get(id)) {
    return deletion.item;
  }
}
const PROGRESS_WRITE_DEBOUNCE_MS = 15_000;
const PROGRESS_WRITE_MAX_WAIT_MS = 30_000;
const progressTimers = new Map<
  string,
  { timer: ReturnType<typeof setTimeout>; startedAt: number; item: HistoryItem; ownerUid: string | null }
>();
function clearPendingProgressTimer(key: string): void {
  const pending = progressTimers.get(key);
  if (!pending) return;
  clearTimeout(pending.timer);
  progressTimers.delete(key);
}
export function flushPendingProgressWrites(): void {
  for (const [key, pending] of Array.from(progressTimers.entries())) {
    clearTimeout(pending.timer);
    progressTimers.delete(key);
    if (getLocalDataOwnerUid() === pending.ownerUid) {
      queueHistoryWrite(pending.item);
    }
  }
}
function scheduleProgressWrite(item: HistoryItem): void {
  const key = getHistoryId(item.sourceId, item.mangaId, item.chapterId);
  const previous = progressTimers.get(key);
  if (previous) clearTimeout(previous.timer);
  const ownerUid = getLocalDataOwnerUid();
  if (ownerUid && !item.isNsfw) {
    try {
      const imported = readImportedRows(ownerUid);
      if (imported && !imported.history.has(historySyncId(item))) stageHistoryWrite(ownerUid, item);
    } catch {
      // The account's local progress remains usable when storage cannot stage a cloud retry.
    }
  }
  const startedAt = previous && previous.ownerUid === ownerUid ? previous.startedAt : Date.now();
  const delay = Math.max(
    0,
    Math.min(PROGRESS_WRITE_DEBOUNCE_MS, PROGRESS_WRITE_MAX_WAIT_MS - (Date.now() - startedAt))
  );
  const timer = setTimeout(() => {
    progressTimers.delete(key);
    if (getLocalDataOwnerUid() === ownerUid) queueHistoryWrite(item);
  }, delay);
  progressTimers.set(key, { timer, startedAt, item, ownerUid });
}
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushPendingProgressWrites);
}
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      flushPendingProgressWrites();
    }
  });
}
function queueHistoryWrite(item: HistoryItem): void {
  const ownerUid = getLocalDataOwnerUid();
  if (!ownerUid) return;
  const id = getHistoryId(item.sourceId, item.mangaId, item.chapterId);
  const key = `${ownerUid}:${id}`;
  const previous = pendingWrites.get(key) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(async () => {
    if (getLocalDataOwnerUid() !== ownerUid) return;
    const latest = useHistoryStore.getState().items[id];
    if (latest) await pushHistoryItem(latest, ownerUid);
  });
  pendingWrites.set(key, current);
  void current.then(
    () => { if (pendingWrites.get(key) === current) pendingWrites.delete(key); },
    () => {
      if (pendingWrites.get(key) === current) pendingWrites.delete(key);
    },
  );
}

/**
 * A visit alone has a chapter index, but no measured page progress.
 * Preserve legacy stored Library milestones until a reviewed migration exists;
 * those historical records may predate verified-progress enforcement.
 */
function hasObservedReadingProgress(item: HistoryItem): boolean {
  return (item.progressPercent ?? 0) > 0 || (item.pageIndex ?? 0) > 0;
}

/**
 * Only genuine page progress may advance a saved Library milestone. Compare
 * chapter numbers where possible and use source-local ordering as a fallback;
 * never infer progress across an unverified alternate-source mapping.
 */
function promoteVerifiedLibraryMilestone(item: HistoryItem): void {
  if (!hasObservedReadingProgress(item)) return;
  const library = useLibraryStore.getState();
  const saved = library.getLibraryItem(item.sourceId, item.mangaId);
  if (!saved) return;
  const progress = getLibrarySourceProgress(saved, item.sourceId, item.mangaId);
  if (progress.highestMilestoneChapterId === item.chapterId) return;

  if (progress.highestMilestoneChapterId) {
    const currentNumber = item.chapterNumber ?? parseChapterNumber(item.chapterTitle ?? item.chapterId);
    const highestNumber = parseChapterNumber(progress.highestMilestoneChapterTitle ?? progress.highestMilestoneChapterId);
    if (currentNumber !== null && highestNumber !== null) {
      if (currentNumber <= highestNumber) return;
    } else if (item.chapterIndex !== undefined && progress.highestMilestoneIndex !== undefined) {
      if (item.chapterIndex <= progress.highestMilestoneIndex) return;
    } else {
      // No validated ordering; retain prior progress without guessing.
      return;
    }
  }

  library.updateLibraryItem(item.sourceId, item.mangaId, {
    highestMilestoneChapterId: item.chapterId,
    highestMilestoneChapterTitle: item.chapterTitle,
    // Clear any old ordinal when the new chapter lacks a comparable index.
    highestMilestoneIndex: item.chapterIndex,
  });
}

function chooseReadingMilestone(items: HistoryItem[]): HistoryItem | undefined {
  if (items.length === 0) return undefined;
  const library = useLibraryStore.getState();
  const observed = items.filter(item => {
    const saved = library.getLibraryItem(item.sourceId, item.mangaId);
    return hasObservedReadingProgress(item) || (saved &&
      getLibrarySourceProgress(saved, item.sourceId, item.mangaId).highestMilestoneChapterId === item.chapterId);
  });
  if (observed.length === 0) return undefined;
  return observed.reduce((best, item) => {
    const order = compareMilestone(item, best);
    return order > 0 || (order === 0 && item.readAt > best.readAt) ? item : best;
  });
}

export const useHistoryStore = create<HistoryState>()(
  persist(
    (set, get) => ({
      items: {},
      _hasHydrated: false,
      setHasHydrated: (state) => set({ _hasHydrated: state }),

      upsertHistory: (item) => !isIncognito() && set((state) => {
        const matched = findEquivalentHistoryEntry(state.items, item.sourceId, item.mangaId, item.chapterId);
        const existing = matched?.[1];
        const targetSourceId = existing?.sourceId ?? item.sourceId;
        const targetMangaId = existing?.mangaId ?? item.mangaId;
        const targetChapterId = existing?.chapterId ?? item.chapterId;
        const id = matched?.[0] ?? getHistoryId(targetSourceId, targetMangaId, targetChapterId);

        let isNsfw = item.isNsfw ?? existing?.isNsfw;
        if (isNsfw === undefined) {
          const source = dynamicSourceRegistry.get(targetSourceId) || sourceRegistry.find(s => s.id === targetSourceId);
          isNsfw = source ? source.isNsfw === true : false;
        }
        clearPendingProgressTimer(id);
        bumpHistoryRevision(id);

        const savedTitleId = item.savedTitleId ?? get().resolveSavedTitleId(targetSourceId, targetMangaId) ?? undefined;
        let chapterNumber = item.chapterNumber ?? existing?.chapterNumber;
        if (chapterNumber === undefined || chapterNumber === null) {
          const parsedNum = item.chapterTitle
            ? parseChapterNumber(item.chapterTitle)
            : existing?.chapterTitle
              ? parseChapterNumber(existing.chapterTitle)
              : parseChapterNumber(targetChapterId);
          if (parsedNum !== null) chapterNumber = parsedNum;
        }
        let seriesProgressPercent = item.seriesProgressPercent;
        if (seriesProgressPercent === undefined && item.totalChapters && item.totalChapters > 0) {
          const count = item.chapterIndex ?? chapterNumber;
          if (count !== undefined && count > 0) {
            seriesProgressPercent = Math.min(100, Math.max(1, Math.round((count / item.totalChapters) * 100)));
          }
        }
        const normalizedIncoming: HistoryItem = {
          ...item,
          isNsfw,
          ...(chapterNumber != null ? { chapterNumber } : {}),
          ...(seriesProgressPercent !== undefined ? { seriesProgressPercent } : {}),
        };
        const finalItem = existing
          ? mergeDefinedHistoryMetadata(existing, normalizedIncoming, savedTitleId)
          : { ...normalizedIncoming, savedTitleId };

        if (isOutboxPathEnabled()) {
          void enqueueHistoryUpsert(finalItem);
        } else {
          queueHistoryWrite(finalItem);
        }
        return { items: retainHistory({ ...state.items, [id]: { ...finalItem, isCompact: false } }) };
      }),

      _setItemLocal: (item) => set((state) => {
        const id = getHistoryId(item.sourceId, item.mangaId, item.chapterId);
        bumpHistoryRevision(id);
        const existing = state.items[id];
        let normalizedReadAt: unknown = item.readAt;
        if (typeof normalizedReadAt === 'string') {
          const parsed = new Date(normalizedReadAt).getTime();
          normalizedReadAt = isNaN(parsed) ? Date.now() : parsed;
        } else if (normalizedReadAt && typeof normalizedReadAt === 'object' && 'seconds' in normalizedReadAt) {
          normalizedReadAt = Number(normalizedReadAt.seconds) * 1000;
        }
        const readAt = typeof normalizedReadAt === "number" ? normalizedReadAt : Date.now();
        const finalItem = existing
          ? { ...existing, ...item, readAt, offsetRatio: item.offsetRatio ?? (existing.pageIndex === item.pageIndex ? existing.offsetRatio : undefined) }
          : { ...item, readAt };

        return {
          items: retainHistory({
            ...state.items,
            [id]: finalItem,
          })
        };
      }),

      removeHistoryItem: (sourceId, mangaId, chapterId) => {
        const previousState = get().items;
        const ownerUid = getLocalDataOwnerUid();
        const id = getHistoryId(sourceId, mangaId, chapterId);
        clearPendingProgressTimer(id);

        if (isOutboxPathEnabled()) {
          set((state) => {
            const newItems = { ...state.items };
            delete newItems[id];
            return { items: newItems };
          });
          void enqueueHistoryDelete(sourceId, mangaId, chapterId, { userId: ownerUid ?? undefined });
          return;
        }

        const deletion = beginHistoryDeletion(id, previousState[id], ownerUid);
        set((state) => {
          const id = getHistoryId(sourceId, mangaId, chapterId);
          const newItems = { ...state.items };
          delete newItems[id];
          return { items: newItems };
        });

        void deleteHistoryItem(sourceId, mangaId, chapterId, ownerUid).then(() => {
          settleHistoryDeletion(id, deletion, true);
        }, () => {
          const removedItem = settleHistoryDeletion(id, deletion, false);
          if (!removedItem) return;
          set((state) => {
            if (state.items[id]) return {};
            bumpHistoryRevision(id);
            return { items: retainHistory({ ...state.items, [id]: removedItem }) };
          });
          toast.error("Riwayat gagal dihapus", {
            description: "Riwayat bacaan belum berhasil dihapus dari akunmu.",
          });
        });
      },

      removeMangaHistory: (sourceId, mangaId) => {
        const previousState = get().items;
        const ownerUid = getLocalDataOwnerUid();
        const mutationResetVersion = resetVersion;
        const prefix = `${sourceId}::${mangaId}::`;
        for (const key of Array.from(progressTimers.keys())) {
          if (key.startsWith(prefix)) clearPendingProgressTimer(key);
        }
        const affectedIds = new Set(Object.keys(previousState).filter(key => key.startsWith(prefix)));
        // Pending deletes may already have removed their entries from local state.
        for (const key of pendingHistoryDeletions.keys()) {
          if (key.startsWith(prefix)) affectedIds.add(key);
        }

        if (isOutboxPathEnabled()) {
          const chapterIds = Array.from(affectedIds).map(k => k.slice(prefix.length));
          set((state) => {
            const newItems = { ...state.items };
            Object.keys(newItems).forEach(key => {
              if (key.startsWith(prefix)) {
                delete newItems[key];
              }
            });
            return { items: newItems };
          });
          void enqueueMangaHistoryBatchDelete(sourceId, mangaId, chapterIds, { userId: ownerUid ?? undefined });
          return;
        }

        const deletions = new Map<string, PendingHistoryDeletion>(Array.from(affectedIds, key => [key, beginHistoryDeletion(key, previousState[key], ownerUid)]));
        set((state) => {
          const newItems = { ...state.items };
          Object.keys(newItems).forEach(key => {
            if (key.startsWith(prefix)) {
              delete newItems[key];
            }
          });
          return { items: newItems };
        });

        void deleteMangaHistory(sourceId, mangaId, ownerUid).then(() => {
          for (const [key, deletion] of deletions) settleHistoryDeletion(key, deletion, true);
        }, (error) => {
          const committedChapterIds = new Set(error instanceof PartialHistoryDeletionError ? error.committedChapterIds : []);
          const rollbackItems = new Map<string, HistoryItem>();
          for (const [key, deletion] of deletions) {
            const item = settleHistoryDeletion(key, deletion, committedChapterIds.has(key.slice(prefix.length)));
            if (item) rollbackItems.set(key, item);
          }
          if (getLocalDataOwnerUid() !== ownerUid || mutationResetVersion !== resetVersion) return;
          set((state) => {
            const restored = { ...state.items };
            for (const [key, item] of rollbackItems) {
              if (restored[key]) continue;
              restored[key] = item;
              bumpHistoryRevision(key);
            }
            return { items: retainHistory(restored) };
          });
          toast.error(error instanceof PartialHistoryDeletionError ? "Sebagian Riwayat Berhasil Dihapus" : "Gagal Menghapus Riwayat", {
            description: error instanceof PartialHistoryDeletionError
              ? "Sebagian riwayat chapter sudah dihapus dari cloud. Coba hapus riwayat yang masih tersisa."
              : "Riwayat komik belum berhasil dihapus dari akunmu.",
          });
        });
      },

      clearHistory: () => {
        resetVersion++;
        historyRevisions.clear();
        pendingHistoryDeletions.clear();
        for (const pending of progressTimers.values()) clearTimeout(pending.timer);
        progressTimers.clear();
        set({ items: {} });
      },

      getLatestForManga: (sourceId, mangaId) => {
        const items = get().items;
        let mangaHistory = listHistoryForManga(items, sourceId, mangaId);
        
        if (mangaHistory.length === 0) {
          const savedTitleId = get().resolveSavedTitleId(sourceId, mangaId);
          if (savedTitleId) {
            mangaHistory = Object.values(items).filter(i => i.savedTitleId === savedTitleId || get().resolveSavedTitleId(i.sourceId, i.mangaId) === savedTitleId);
          }
        }

        if (mangaHistory.length === 0) return undefined;
        
        // Sort by readAt descending
        return mangaHistory.sort((a, b) => b.readAt - a.readAt)[0];
      },

      getHighestMilestoneForManga: (sourceId, mangaId) => {
        const items = get().items;
        let mangaHistory = listHistoryForManga(items, sourceId, mangaId);
        
        if (mangaHistory.length === 0) {
          const savedTitleId = get().resolveSavedTitleId(sourceId, mangaId);
          if (savedTitleId) {
            mangaHistory = Object.values(items).filter(i => i.savedTitleId === savedTitleId || get().resolveSavedTitleId(i.sourceId, i.mangaId) === savedTitleId);
          }
        }

        if (mangaHistory.length === 0) return undefined;
        
        return chooseReadingMilestone(mangaHistory);
      },

      getContinueReading: (limit) => {
        const allItems = Object.values(get().items);
        const { groups, groupKeyByRef } = buildVerifiedSavedWorkGroups(
          Object.values(useLibraryStore.getState().items).filter(item => item.isBookmarked !== false),
          {
            historyEntries: allItems.map(item => ({
              sourceId: item.sourceId,
              mangaId: item.mangaId,
              ...(item.savedTitleId ? { savedTitleAliases: [item.savedTitleId] } : {}),
            })) as unknown as LibraryItem[],
            overlay: useLibraryIdentityStore.getState().overlay,
          }
        );
        const aliases = indexKomikuIIHistoryAliases([...allItems, ...groups.flatMap(group => group.sourceBindings)]);
        
        // Sort titles by recent activity, but use *observed* chapter progress
        // for the continue target. A jump into a far-ahead chapter is not enough.
        const grouped = new Map<string, { items: HistoryItem[]; latestActivity: number }>();
        for (const item of allItems) {
          const key = historyDisplayKey(item, aliases, groupKeyByRef);
          const group = grouped.get(key);
          if (group) {
            group.items.push(item);
            group.latestActivity = Math.max(group.latestActivity, item.readAt);
          } else {
            grouped.set(key, { items: [item], latestActivity: item.readAt });
          }
        }
        const sorted = Array.from(grouped.values())
          .sort((a, b) => b.latestActivity - a.latestActivity)
          .map((group) =>
            chooseReadingMilestone(group.items) ??
            [...group.items].sort((a, b) => b.readAt - a.readAt)[0]
          );
        return limit ? sorted.slice(0, limit) : sorted;
      },
      
      /**
       * Canonical presentation requires an independent cursor for every
       * source binding before verified identity grouping. Do not collapse
       * an unverified legacy savedTitleId here.
       */
      getContinueReadingBySource: (limit) => {
        const grouped = new Map<string, { items: HistoryItem[]; latestActivity: number }>();
        for (const item of Object.values(get().items)) {
          const key = JSON.stringify([item.sourceId, item.mangaId]);
          const existing = grouped.get(key);
          if (existing) {
            existing.items.push(item);
            existing.latestActivity = Math.max(existing.latestActivity, item.readAt);
          } else {
            grouped.set(key, { items: [item], latestActivity: item.readAt });
          }
        }
        const sorted = Array.from(grouped.values())
          .sort((a, b) => b.latestActivity - a.latestActivity)
          .map(group => chooseReadingMilestone(group.items) ??
            [...group.items].sort((a, b) => b.readAt - a.readAt)[0]);
        return limit ? sorted.slice(0, limit) : sorted;
      },

      getHistoryList: () => {
        const toTimestamp = (val: unknown) => {
          if (typeof val === 'number' && !isNaN(val)) return val;
          if (typeof val === 'string') {
            const parsed = new Date(val).getTime();
            return isNaN(parsed) ? 0 : parsed;
          }
          if (val && typeof val === 'object' && 'seconds' in val) {
            return Number(val.seconds) * 1000;
          }
          return 0;
        };
        return Object.values(get().items)
          .sort((a, b) => toTimestamp(b.readAt) - toTimestamp(a.readAt));
      },

      markChapterProgress: (sourceId, mangaId, chapterId, pageIndex, totalPages, scrollPercent) => {
        if (isIncognito()) return;
        const previousState = get().items;
        const matched = findEquivalentHistoryEntry(previousState, sourceId, mangaId, chapterId);
        if (!matched) return;
        const [id, existing] = matched;

        let progressPercent = totalPages > 0 ? Math.round((pageIndex / totalPages) * 100) : 0;
        
        if ((scrollPercent ?? 0) > 90 || progressPercent > 90) {
          progressPercent = 100;
        }
        
        let isNsfw = existing.isNsfw;
        if (isNsfw === undefined) {
          const source = dynamicSourceRegistry.get(existing.sourceId) || sourceRegistry.find(s => s.id === existing.sourceId);
          if (source) isNsfw = source.isNsfw === true;
          else isNsfw = false;
        }
        
        const updatedItem = {
          ...existing,
          pageIndex,
          offsetRatio: existing.pageIndex === pageIndex ? existing.offsetRatio : undefined,
          totalPages,
          progressPercent,
          scrollPercent: scrollPercent !== undefined ? scrollPercent : existing.scrollPercent,
          readAt: Date.now(),
          isNsfw,
        };
        
        clearPendingProgressTimer(id);
        bumpHistoryRevision(id);
        set({
          items: retainHistory({
            ...previousState,
            [id]: { ...updatedItem, isCompact: false }
          })
        });
        queueHistoryWrite(updatedItem);
        promoteVerifiedLibraryMilestone(updatedItem);
        if (updatedItem.progressPercent !== 100) return;
        const saved = useLibraryStore.getState().getLibraryItem(sourceId, mangaId);
        const keys = saved ? libraryMembershipKeys(saved) : [getUpdateKey(sourceId, mangaId)];
        const updates = useUpdateStore.getState().items;
        if (!keys.some(key => updates[key]?.unreadChapters)) return;
        const position = completedPosition(updatedItem, saved, useSettingsStore.getState().suppressNoticeUpdates);
        if (!position) return;
        const next = { ...updates };
        let changed = false;
        for (const key of keys) {
          const row = updates[key];
          if (!row || !keys.includes(getUpdateKey(row.sourceId, row.mangaId))) continue;
          next[key] = afterCompletion(row, position);
          if (next[key] !== row) changed = true;
        }
        if (changed) useUpdateStore.setState({ items: next });
      },

      saveProgress: (sourceId, mangaId, chapterId, pageIndex, pageOffset, offsetRatio) => {
        if (isIncognito()) return;
        let updatedId: string | null = null;
        set((state) => {
          const matched = findEquivalentHistoryEntry(state.items, sourceId, mangaId, chapterId);
          if (!matched) return state;

          const [id, existing] = matched;
          updatedId = id;
          bumpHistoryRevision(id);

          const { pageOffset: existingOffset, ...restExisting } = existing;
          const nextPageOffset =
            pageOffset === null
              ? undefined
              : pageOffset !== undefined
                ? pageOffset
                : existingOffset;

          const updatedItem: HistoryItem = {
            ...restExisting,
            pageIndex,
            offsetRatio: pageOffset !== null && validRatio(offsetRatio) ? offsetRatio : undefined,
            ...(nextPageOffset !== undefined ? { pageOffset: nextPageOffset } : {}),
            readAt: Date.now(),
          };

          scheduleProgressWrite(updatedItem);

          return {
            items: retainHistory({
              ...state.items,
              [id]: { ...updatedItem, isCompact: false }
            })
          };
        });
        if (!updatedId) return;
        const saved = get().items[updatedId];
        if (saved) promoteVerifiedLibraryMilestone(saved);
      },

      resolveSavedTitleId: (sourceId, mangaId) => {
        const anyItem = listHistoryForManga(get().items, sourceId, mangaId)[0];
        if (typeof useLibraryStore.persist?.hasHydrated === "function" && !useLibraryStore.persist.hasHydrated()) {
          return anyItem?.savedTitleId ?? null;
        }

        const libraryState = useLibraryStore.getState();
        if (libraryState?.resolveBySourceRef) {
          const match = libraryState.resolveBySourceRef(sourceId, mangaId);
          if (match?.id) return match.id;
          if (anyItem?.savedTitleId) {
            return libraryState.getLibraryItemById?.(anyItem.savedTitleId)?.id ?? anyItem.savedTitleId;
          }
        }

        return null;
      },

      syncWithCloud: (cloudItems) => set((state) => {
        const newItems = { ...state.items };
        let hasChanges = false;
        
        for (const cloudItem of cloudItems) {
          const id = getHistoryId(cloudItem.sourceId, cloudItem.mangaId, cloudItem.chapterId);
          const localItem = newItems[id];
          
          if (!localItem) {
            bumpHistoryRevision(id);
            newItems[id] = cloudItem;
            hasChanges = true;
          } else {
            const localTime = localItem.readAt;
            const cloudTime = cloudItem.readAt;
            
            if (cloudTime > localTime) {
              bumpHistoryRevision(id);
              newItems[id] = cloudItem;
              hasChanges = true;
            } else if (localTime > cloudTime) {
              // Local is newer, push to cloud to sync up
              queueHistoryWrite(localItem);
            }
          }
        }

        // Push any local items that don't exist in the cloud
        const cloudIds = new Set(cloudItems.map(item => getHistoryId(item.sourceId, item.mangaId, item.chapterId)));
        for (const [id, localItem] of Object.entries(state.items)) {
          if (!cloudIds.has(id)) {
            queueHistoryWrite(localItem);
          }
        }

        return hasChanges ? { items: retainHistory(newItems) } : state;
      }),
    }),
    {
      name: "yomirra-history",
      version: 2,
      onRehydrateStorage: () => (state) => {
        if (state) state.items = retainHistory(state.items);
        state?.setHasHydrated(true);
      },
      partialize: (state) => ({
        items: retainHistory(Object.fromEntries(
          Object.entries(state.items).filter(([ , item]) => !item.isNsfw)
        ))
      }),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      migrate: (persistedState: any, version: number) => {
        if (version === 0) {
          const state = persistedState;
          if (state.items) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            Object.values(state.items).forEach((item: any) => {
              if (typeof item.readAt === 'string') {
                item.readAt = new Date(item.readAt).getTime();
              }
            });
          }
          return { ...state, items: retainHistory(state.items ?? {}) };
        }
        return { ...persistedState, items: retainHistory(persistedState.items ?? {}) };
      }
    }
  )
);
