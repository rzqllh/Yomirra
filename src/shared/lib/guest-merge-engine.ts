export { compareMilestones } from "@/shared/lib/milestone-comparator";
export type { MilestoneComparison } from "@/shared/lib/milestone-comparator";
export { commitMergedDataToFirestore, commitMergedDataSequentially, PartialBatchCommitError, getMergeRecoveryJournal, clearMergeRecoveryJournal } from "@/shared/lib/firestore-merge-committer";
export type { MergeRecoveryJournal } from "@/shared/lib/firestore-merge-committer";
import { compareMilestones } from "@/shared/lib/milestone-comparator";
import { planVerifiedAliasPreferenceMerge, type AliasPreferenceConflict } from "@/shared/lib/canonical-preference-alias";
import { readCanonicalPreferredSources } from "@/shared/lib/canonical-preference-cloud";
import { useSettingsStore } from "@/shared/store/settings-store";
import type { LibraryItem } from "@/shared/store/library-store";
import type { HistoryItem } from "@/shared/store/history-store";
import { useLibraryStore } from "@/shared/store/library-store";
import { useHistoryStore } from "@/shared/store/history-store";
import { retainHistory } from "./history-retention";
import { readBoundLocalOwner, withReadingScopeLock } from "@/shared/lib/local-data-owner";
import { historySyncId, importedLibraryKeys, protectImportedRows } from "./reading-sync-provenance";
import { switchLocalReadingOwner } from "@/shared/lib/local-data-cleanup";
import { pullCustomCollections, pullSourcePreferences } from "@/shared/lib/sync-utils";
import { useCollectionStore } from "@/shared/store/collection-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";

export interface GuestSnapshot {
  library: Record<string, LibraryItem>;
  history: Record<string, HistoryItem>;
  preferredSources?: Record<string, string>;
}

export interface TombstoneRecord {
  deletedAt: string | number;
  _deleted?: boolean;
}

export interface CloudSnapshot {
  library: Record<string, LibraryItem>;
  history: Record<string, HistoryItem>;
  preferredSources?: Record<string, string>;
  libraryTombstones?: Record<string, TombstoneRecord>;
  historyTombstones?: Record<string, TombstoneRecord>;
  collections?: Awaited<ReturnType<typeof pullCustomCollections>>;
  sourcePreferences?: Awaited<ReturnType<typeof pullSourcePreferences>>;
}

export interface ConflictDetail {
  id: string;
  title: string;
  guestChapterTitle?: string;
  cloudChapterTitle?: string;
  guestMilestoneIndex?: number;
  cloudMilestoneIndex?: number;
  resolvedMilestoneChapter: string;
  resolutionReason: string;
}

export interface MergeDiff {
  hasGuestData: boolean;
  hasCloudData: boolean;
  guestOnlyLibrary: LibraryItem[];
  cloudOnlyLibrary: LibraryItem[];
  conflictingLibrary: ConflictDetail[];
  guestOnlyHistoryCount: number;
  cloudOnlyHistoryCount: number;
  conflictingHistoryCount: number;
  conflictingPreferredSources?: AliasPreferenceConflict[];
  totalMergedLibraryCount: number;
  totalMergedHistoryCount: number;
}

export type MergeStrategy = "merge" | "cloud-replace";

export interface MergeExecutionResult {
  success: boolean;
  strategy: MergeStrategy;
  stats: {
    libraryCount: number;
    historyCount: number;
    actualCloudWrites: number;
    libraryWrites: number;
    historyWrites: number;
    conflictsResolved: number;
  };
  backupKey?: string;
}

function getSafeTime(val: string | number | undefined | null): number {
  if (typeof val === "number" && !Number.isNaN(val)) return val;
  if (typeof val === "string") {
    const t = new Date(val).getTime();
    return Number.isNaN(t) ? 0 : t;
  }
  return 0;
}

export function shouldPromptGuestMerge(guest: GuestSnapshot): boolean {
  const libCount = Object.keys(guest?.library || {}).length;
  const histCount = Object.keys(guest?.history || {}).length;
  return libCount > 0 || histCount > 0 || Object.keys(guest?.preferredSources || {}).length > 0;
}

export async function fetchCloudSnapshot(uid: string): Promise<CloudSnapshot> {
  const { initFirebase } = await import("@/shared/lib/firebase");
  const { loadFirestore, requireConfirmedServerSnapshot, requireNoPendingFirestoreWrites } = await import("@/shared/lib/firestore-runtime");

  const { auth, db: firestore } = await initFirebase();
  if (!firestore) {
    throw new Error("Koneksi Firebase tidak tersedia untuk membaca data cloud.");
  }

  const { collection, getDocsFromServer } = await loadFirestore();
  const assertAccount = () => {
    if (auth?.currentUser?.uid !== uid) throw new Error("Account changed during cloud snapshot read.");
  };
  assertAccount();
  await requireNoPendingFirestoreWrites(firestore);
  assertAccount();
  const library: Record<string, LibraryItem> = {};
  const libraryTombstones: Record<string, TombstoneRecord> = {};
  const history: Record<string, HistoryItem> = {};
  const historyTombstones: Record<string, TombstoneRecord> = {};

  try {
    const libSnap = await getDocsFromServer(collection(firestore, `users/${uid}/libraryV2`));
    requireConfirmedServerSnapshot(libSnap);
    assertAccount();
    libSnap.forEach((docSnap) => {
      const data = docSnap.data() as Record<string, unknown>;
      if (data._deleted || data._compacted) {
        libraryTombstones[docSnap.id] = {
          deletedAt: (data.deletedAt as string | number) || 0,
          _deleted: true,
        };
      } else {
        library[docSnap.id] = { ...data, id: data.id ?? docSnap.id } as LibraryItem;
      }
    });
  } catch (error) {
    console.error("Failed to fetch cloud library snapshot", error);
    throw error;
  }

  const legacySnap = await getDocsFromServer(collection(firestore, `users/${uid}/library`));
  requireConfirmedServerSnapshot(legacySnap);
  assertAccount();
  legacySnap.forEach(docSnap => {
    const data = docSnap.data() as LibraryItem & TombstoneRecord & { _compacted?: boolean };
    if (data._deleted || data._compacted || libraryTombstones[docSnap.id] || library[docSnap.id]) return;
    if (Object.values(library).some(item => item.sourceId === data.sourceId && item.mangaId === data.mangaId)) return;
    library[docSnap.id] = { ...data, id: data.id ?? docSnap.id };
  });

  try {
    const histSnap = await getDocsFromServer(collection(firestore, `users/${uid}/history`));
    requireConfirmedServerSnapshot(histSnap);
    assertAccount();
    histSnap.forEach((docSnap) => {
      const data = docSnap.data() as Record<string, unknown>;
      if (data._deleted || data._compacted) {
        historyTombstones[docSnap.id] = {
          deletedAt: (data.deletedAt as string | number) || 0,
          _deleted: true,
        };
      } else {
        history[docSnap.id] = data as unknown as HistoryItem;
      }
    });
  } catch (error) {
    console.error("Failed to fetch cloud history snapshot", error);
    throw error;
  }

  const preferredSources = await readCanonicalPreferredSources(uid);
  const [collections, sourcePreferences] = await Promise.all([
    pullCustomCollections(uid, true), pullSourcePreferences(uid, true),
  ]);
  assertAccount();

  return {
    library,
    history,
    preferredSources,
    libraryTombstones,
    historyTombstones,
    collections,
    sourcePreferences,
  };
}

export function computeMergeDiff(
  guest: GuestSnapshot,
  cloud: CloudSnapshot
): MergeDiff {
  const guestLibKeys = Object.keys(guest.library || {});
  const cloudLibKeys = Object.keys(cloud.library || {});
  const guestHistKeys = Object.keys(guest.history || {});
  const cloudHistKeys = Object.keys(cloud.history || {});

  const guestOnlyLibrary: LibraryItem[] = [];
  const cloudOnlyLibrary: LibraryItem[] = [];
  const conflictingLibrary: ConflictDetail[] = [];

  const cloudLibSet = new Set(cloudLibKeys);
  const guestLibSet = new Set(guestLibKeys);

  for (const key of guestLibKeys) {
    const guestItem = guest.library[key];
    if (!cloudLibSet.has(key)) {
      guestOnlyLibrary.push(guestItem);
    } else {
      const cloudItem = cloud.library[key];
      const comparison = compareMilestones(guestItem, cloudItem);

      if (guestItem.highestMilestoneChapterId === cloudItem.highestMilestoneChapterId &&
          guestItem.lastReadChapterId === cloudItem.lastReadChapterId &&
          comparison.guestChapterTitle === comparison.cloudChapterTitle &&
          comparison.guestMilestoneIndex === comparison.cloudMilestoneIndex) continue;
      conflictingLibrary.push({
        id: key,
        title: guestItem.title || cloudItem.title,
        guestChapterTitle: comparison.guestChapterTitle,
        cloudChapterTitle: comparison.cloudChapterTitle,
        guestMilestoneIndex: comparison.guestMilestoneIndex,
        cloudMilestoneIndex: comparison.cloudMilestoneIndex,
        resolvedMilestoneChapter: comparison.resolvedChapter,
        resolutionReason: comparison.reason,
      });
    }
  }

  for (const key of cloudLibKeys) {
    if (!guestLibSet.has(key)) {
      cloudOnlyLibrary.push(cloud.library[key]);
    }
  }

  let conflictingHistoryCount = 0;
  for (const key of guestHistKeys) {
    if (cloud.history[key]) {
      conflictingHistoryCount += 1;
    }
  }

  const guestOnlyHistoryCount = guestHistKeys.length - conflictingHistoryCount;
  const cloudOnlyHistoryCount = cloudHistKeys.length - conflictingHistoryCount;

  const totalMergedLibraryCount = new Set([...guestLibKeys, ...cloudLibKeys]).size;
  const totalMergedHistoryCount = new Set([...guestHistKeys, ...cloudHistKeys]).size;
  const prefPlan = planVerifiedAliasPreferenceMerge(
    guest.preferredSources ?? {}, cloud.preferredSources ?? {},
    Object.values(guest.library ?? {}), Object.values(cloud.library ?? {}),
  );

  return {
    hasGuestData: guestLibKeys.length > 0 || guestHistKeys.length > 0 || Object.keys(guest.preferredSources ?? {}).length > 0,
    hasCloudData: cloudLibKeys.length > 0 || cloudHistKeys.length > 0 || Object.keys(cloud.preferredSources ?? {}).length > 0,
    guestOnlyLibrary,
    cloudOnlyLibrary,
    conflictingLibrary,
    guestOnlyHistoryCount,
    cloudOnlyHistoryCount,
    conflictingHistoryCount,
    conflictingPreferredSources: prefPlan.conflicts,
    totalMergedLibraryCount,
    totalMergedHistoryCount,
  };
}

export function resolveMergedState(
  guest: GuestSnapshot,
  cloud: CloudSnapshot
): { library: Record<string, LibraryItem>; history: Record<string, HistoryItem> } {
  const mergedLibrary: Record<string, LibraryItem> = { ...cloud.library };
  const libTombstones = cloud.libraryTombstones || {};

  for (const [key, guestItem] of Object.entries(guest.library || {})) {
    const tombstone = libTombstones[key];
    if (tombstone && getSafeTime(tombstone.deletedAt) >= getSafeTime(guestItem.updatedAt)) {
      // Tombstone is newer than local update; do not resurrect.
      delete mergedLibrary[key];
      continue;
    }

    const cloudItem = mergedLibrary[key];
    if (!cloudItem) {
      mergedLibrary[key] = { ...guestItem };
    } else {
      const comparison = compareMilestones(guestItem, cloudItem);
      const guestWinsMilestone = comparison.guestWins;

      // Deduplicate linked sources
      const linkedMap = new Map<string, unknown>();
      (cloudItem.linkedSources || []).forEach((ref: any) =>
        linkedMap.set(`${ref.sourceId}::${ref.mangaId}`, ref)
      );
      (guestItem.linkedSources || []).forEach((ref: any) =>
        linkedMap.set(`${ref.sourceId}::${ref.mangaId}`, ref)
      );

      // Active reading cursor (lastRead*) follows the most recent readAt timestamp
      const guestLastReadTime = getSafeTime(guestItem.lastReadAt);
      const cloudLastReadTime = getSafeTime(cloudItem.lastReadAt);
      const guestWinsActiveCursor = guestLastReadTime >= cloudLastReadTime;

      mergedLibrary[key] = {
        ...cloudItem,
        ...guestItem,
        // Q52: Milestone reflects the furthest verified progress
        highestMilestoneIndex: guestWinsMilestone
          ? guestItem.highestMilestoneIndex
          : cloudItem.highestMilestoneIndex,
        highestMilestoneChapterId: guestWinsMilestone
          ? guestItem.highestMilestoneChapterId
          : cloudItem.highestMilestoneChapterId,
        highestMilestoneChapterTitle: guestWinsMilestone
          ? guestItem.highestMilestoneChapterTitle
          : cloudItem.highestMilestoneChapterTitle,

        // Active reading cursor: preserves recent reading activity without regressing milestone
        lastReadChapterId: guestWinsActiveCursor
          ? guestItem.lastReadChapterId
          : cloudItem.lastReadChapterId,
        lastReadChapterTitle: guestWinsActiveCursor
          ? guestItem.lastReadChapterTitle
          : cloudItem.lastReadChapterTitle,
        lastReadAt: guestWinsActiveCursor
          ? guestItem.lastReadAt
          : cloudItem.lastReadAt,

        status: guestItem.status === "COMPLETED" || cloudItem.status === "COMPLETED" ? "COMPLETED" : (guestItem.status || cloudItem.status),
        linkedSources: Array.from(linkedMap.values()) as any,
        updatedAt: new Date(
          Math.max(
            getSafeTime(guestItem.updatedAt),
            getSafeTime(cloudItem.updatedAt),
            Date.now()
          )
        ).toISOString(),
      };
    }
  }

  // Q63 resolution for History: every chapter cursor is preserved independently.
  const mergedHistory: Record<string, HistoryItem> = { ...cloud.history };
  const histTombstones = cloud.historyTombstones || {};

  for (const [key, guestItem] of Object.entries(guest.history || {})) {
    const tombstone = histTombstones[key];
    if (tombstone && getSafeTime(tombstone.deletedAt) >= getSafeTime(guestItem.readAt)) {
      delete mergedHistory[key];
      continue;
    }

    const cloudItem = mergedHistory[key];
    if (!cloudItem) {
      mergedHistory[key] = { ...guestItem };
    } else {
      // Overlapping chapter: latest readAt position wins.
      const guestTime = getSafeTime(guestItem.readAt);
      const cloudTime = getSafeTime(cloudItem.readAt);
      if (guestTime >= cloudTime) {
        mergedHistory[key] = { ...cloudItem, ...guestItem };
      } else {
        mergedHistory[key] = { ...guestItem, ...cloudItem };
      }
    }
  }

  return { library: mergedLibrary, history: retainHistory(mergedHistory) };
}

export function restoreGuestBackup(): GuestSnapshot | null {
  try {
    const key = localStorage.getItem("yomirra_last_guest_backup_key");
    if (!key?.startsWith("yomirra_guest_backup_")) return null;
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.library && typeof parsed.library === "object" && !Array.isArray(parsed.library) &&
        parsed.history && typeof parsed.history === "object" && !Array.isArray(parsed.history)) {
      return parsed as GuestSnapshot;
    }
    return null;
  } catch (e) {
    console.error("Failed to restore guest backup", e);
    return null;
  }
}

/**
 * Safely restores the last verified guest session backup directly to active client stores.
 * Returns true if the backup was found, valid, and applied; false otherwise.
 */
export function restoreGuestBackupToStores(): boolean {
  try {
    if (readBoundLocalOwner() !== null) return false;
    const backup = restoreGuestBackup();
    if (!backup) return false;
    useLibraryStore.setState({ items: backup.library });
    useHistoryStore.setState({ items: retainHistory(backup.history) });
    useSettingsStore.setState({ perTitleSourcePreferences: backup.preferredSources ?? {} });
    return true;
  } catch (e) {
    console.error("Failed to restore guest backup to stores", e);
    return false;
  }
}

export interface ExecuteGuestMergeParams {
  uid: string;
  strategy: MergeStrategy;
  guestSnapshot: GuestSnapshot;
  cloudSnapshot: CloudSnapshot;
  preferenceDecisions?: Record<string, string>;
}

export async function executeGuestMerge({
  uid, strategy, guestSnapshot, cloudSnapshot, preferenceDecisions = {},
}: ExecuteGuestMergeParams): Promise<MergeExecutionResult> {
  if (readBoundLocalOwner() !== null) throw new Error("Guest review is no longer active.");
  const verified = await fetchCloudSnapshot(uid);
  const { initFirebase } = await import("./firebase");
  const { auth } = await initFirebase();
  if (auth?.currentUser?.uid !== uid || readBoundLocalOwner() !== null) {
    throw new Error("Account changed before applying guest data.");
  }
  if (JSON.stringify(verified) !== JSON.stringify(cloudSnapshot)) throw new Error("GUEST_REVIEW_STALE_SNAPSHOT");
  const currentGuest = {
    library: useLibraryStore.getState().items,
    history: useHistoryStore.getState().items,
    preferredSources: useSettingsStore.getState().perTitleSourcePreferences,
  };
  if (currentGuest.library !== guestSnapshot.library || currentGuest.history !== guestSnapshot.history ||
      JSON.stringify(currentGuest.preferredSources) !== JSON.stringify(guestSnapshot.preferredSources ?? {})) {
    throw new Error("GUEST_REVIEW_STALE_LOCAL_DATA");
  }

  const plan = strategy === "merge" ? planVerifiedAliasPreferenceMerge(
    currentGuest.preferredSources, verified.preferredSources ?? {},
    Object.values(currentGuest.library), Object.values(verified.library), preferenceDecisions,
  ) : null;
  if (plan && !plan.canCommit) throw new Error("CANONICAL_PREFERENCE_UNRESOLVED");
  const final = strategy === "merge" ? resolveMergedState(currentGuest, verified) : verified;
  const backupKey = `yomirra_guest_backup_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const payload = JSON.stringify(currentGuest);
  localStorage.setItem(backupKey, payload);
  if (localStorage.getItem(backupKey) !== payload) throw new Error("Guest backup verification failed.");
  localStorage.setItem("yomirra_last_guest_backup_key", backupKey);
  if (localStorage.getItem("yomirra_last_guest_backup_key") !== backupKey) throw new Error("Guest backup pointer verification failed.");
  await withReadingScopeLock(() => {
    if (auth?.currentUser?.uid !== uid || readBoundLocalOwner() !== null) {
      throw new Error("Account changed before applying guest data.");
    }
    switchLocalReadingOwner(uid, () => {
      const retainedHistory = retainHistory(final.history);
      protectImportedRows(uid, {
        library: Object.entries(final.library).flatMap(([key, item]) =>
          item === verified.library[key] ? [] : [key, ...importedLibraryKeys(item)]),
        history: strategy === "merge" ? Object.values(currentGuest.history).map(historySyncId) : [],
        preferences: Object.entries(plan?.resolved ?? {}).flatMap(([key, value]) =>
          value === verified.preferredSources?.[key] ? [] : [key]),
      });
      useLibraryStore.setState({ items: final.library });
      useHistoryStore.setState({ items: retainedHistory });
      useSettingsStore.setState({
        perTitleSourcePreferences: plan?.resolved ?? verified.preferredSources ?? {},
        pendingCanonicalSourcePrefs: {}, pendingCanonicalOwnerUid: uid,
      });
      if (verified.collections) {
        const { collections, membershipsByManga, readingStatusByManga } = verified.collections;
        useCollectionStore.setState({
          collections,
          membershipsByManga,
          readingStatusByManga: readingStatusByManga ?? {},
          collectionsDirty: false,
          pendingCollectionOps: [],
        });
      } else {
        useCollectionStore.getState().clearCollections();
      }
      useSourcePreferencesStore.getState().clearPreferences();
      if (verified.sourcePreferences) {
        const { disabledSources, hiddenFromHomeSources, policyVersion } = verified.sourcePreferences;
        useSourcePreferencesStore.getState().syncWithCloud(disabledSources, hiddenFromHomeSources, policyVersion);
      }
    });
  });
  return {
    success: true, strategy, backupKey,
    stats: {
      libraryCount: Object.keys(final.library).length,
      historyCount: Object.keys(final.history).length,
      actualCloudWrites: 0, libraryWrites: 0, historyWrites: 0,
      conflictsResolved: Object.keys(currentGuest.library).filter(key => verified.library[key]).length,
    },
  };
}
