import { useSyncDiagnosticsStore } from "@/shared/store/sync-diagnostics-store";
import { useGuestMergeStore } from "@/shared/store/guest-merge-store";
import { useEffect, useRef, useState } from 'react';
import { useAuth } from './use-auth';
import { useLibraryStore, LibraryItem } from "@/shared/store/library-store";
import { useHistoryStore, HistoryItem } from "@/shared/store/history-store";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { initFirebase } from '@/shared/lib/firebase';
import { isConfirmedServerSnapshot, loadFirestore, requireConfirmedServerSnapshot } from "@/shared/lib/firestore-runtime";
import { getLocalDataOwnerUid, getReadingOwnerRevision } from "@/shared/lib/local-data-owner";
import { pullSourcePreferences, pullLegacyLibraryData, pullCustomCollections, retryPendingHistoryWrites } from '@/shared/lib/sync-utils';
import { historySyncId, isDeviceOnlyLibraryRow, readImportedRows } from "@/shared/lib/reading-sync-provenance";
import { confirmedReadingChanges } from "@/shared/lib/confirmed-reading-changes";
import { useCollectionStore } from '@/shared/store/collection-store';
import { libraryItemKey, reconcileLibraryItem } from "@/shared/lib/library-identity";
import { retainHistory } from '@/shared/lib/history-retention';
import { nextSyncRetryDelayMs } from '@/shared/lib/sync-retry';

type Tombstone = {
  _deleted: true;
  _compacted?: boolean;
  mergedInto?: string;
  deletedAt: unknown;
  id?: string;
  sourceId?: string;
  mangaId?: string;
  chapterId?: string;
};

const inFlightSyncs = new Map<string, Promise<void>>();

function applyCanonicalPreferences(uid: string, cloud: Record<string, string>) {
  const imported = readImportedRows(uid);
  if (!imported) return;
  const settings = useSettingsStore.getState();
  const resolved = { ...cloud };
  for (const id of imported.preferences) {
    const local = settings.perTitleSourcePreferences[id];
    if (local === undefined) delete resolved[id];
    else resolved[id] = local;
  }
  settings.applyCloudCanonicalSourcePrefs(uid, resolved);
}

function guestMergeBlocksSync(): boolean {
  const state = useGuestMergeStore.getState();
  return state.isMergePending || Boolean(state.mergeError);
}

const getSafeTimestamp = (value: unknown): number => {
  if (typeof value === "number" && !Number.isNaN(value)) return value;
  if (typeof value === "string") {
    const parsed = new Date(value).getTime();
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  if (value && typeof value === "object" && "seconds" in value) {
    return Number((value as { seconds: unknown }).seconds) * 1000 || 0;
  }
  return 0;
};

const sameLibraryRecord = (a: Record<string, unknown>, b: Record<string, unknown>) => {
  const ordered = (value: Record<string, unknown>) => JSON.stringify(Object.keys(value).sort().map(key =>
    [key, key === "linkedSources" && Array.isArray(value[key])
      ? value[key].map(link => [link.sourceId, link.mangaId, link.addedAt, link.matchConfidence])
      : value[key]],
  ));
  return ordered(a) === ordered(b);
};

const removeLibraryItemLocal = (id: string, item?: Partial<LibraryItem>) => {
  useLibraryStore.setState((state) => {
    const items = { ...state.items };
    for (const [key, localItem] of Object.entries(items)) {
      if (
        key === id ||
        localItem.id === id ||
        (item?.sourceId === localItem.sourceId && item.mangaId === localItem.mangaId)
      ) {
        delete items[key];
      }
    }
    return { items };
  });
};

const findLibraryItemLocal = (id: string, item?: Partial<LibraryItem>) => {
  const items = useLibraryStore.getState().items;
  return items[id] ?? Object.values(items).find((localItem) =>
    localItem.id === id ||
    (item?.sourceId === localItem.sourceId && item.mangaId === localItem.mangaId),
  );
};

const removeHistoryItemLocal = (id: string, item?: Partial<HistoryItem>) => {
  useHistoryStore.setState((state) => {
    const items = { ...state.items };
    for (const [key, localItem] of Object.entries(items)) {
      if (
        key === id ||
        (item?.sourceId === localItem.sourceId && item.mangaId === localItem.mangaId && item.chapterId === localItem.chapterId)
      ) {
        delete items[key];
      }
    }
    return { items };
  });
};

export function useSync(options: { autoSync: boolean; listenRealtime?: boolean } = { autoSync: true }) {
  const isMergePending = useGuestMergeStore((state) => state.isMergePending);
  const mergeError = useGuestMergeStore((state) => state.mergeError);
  const isBlockedByMerge = isMergePending || Boolean(mergeError);
  const { user } = useAuth();
  const userUid = user?.uid;
  const [isSyncing, setIsSyncing] = useState(false);
  const currentUidRef = useRef<string | undefined>(userUid);
  const initialSyncUidRef = useRef<string | undefined>(undefined);
  const syncOperationTokenRef = useRef(0);

  useEffect(() => {
    currentUidRef.current = userUid;
  }, [userUid, isBlockedByMerge]);

  const runSync = (skipBulkWrites: boolean): Promise<void> => {
    if (isBlockedByMerge || guestMergeBlocksSync()) {
      return Promise.reject(new Error("Sync is blocked while guest merge review is active."));
    }
    const uid = userUid;
    if (!uid) return Promise.reject(new Error("No authenticated user is available for sync."));
    if (getLocalDataOwnerUid() !== uid) return Promise.reject(new Error("Local reading data does not belong to this account."));
    useSyncDiagnosticsStore.getState().recordSyncStart();

    const revision = getReadingOwnerRevision();
    const operationKey = `${uid}:${revision}:${skipBulkWrites ? "reconcile" : "sync"}`;
    const existing = inFlightSyncs.get(operationKey);
    const trackSyncLifecycle = (syncOperation: Promise<void>) => {
      const operationToken = ++syncOperationTokenRef.current;
      setIsSyncing(true);
      const finish = () => {
        if (operationToken === syncOperationTokenRef.current && currentUidRef.current === uid) {
          setIsSyncing(false);
        }
      };
      syncOperation.then(finish, finish);
    };
    if (existing) {
      trackSyncLifecycle(existing);
      return existing;
    }

    const operation = (async () => {
      const { auth, db: firestore } = await initFirebase();
      if (!firestore) throw new Error("Firebase is unavailable for sync.");
      if (!auth?.currentUser) throw new Error("No authenticated user is available for sync.");
      const isCurrentUser = () => currentUidRef.current === uid && auth.currentUser?.uid === uid &&
        getLocalDataOwnerUid() === uid && getReadingOwnerRevision() === revision && !guestMergeBlocksSync();
      if (!isCurrentUser()) return;
      if (useHistoryStore.getState()._hasHydrated) await retryPendingHistoryWrites(uid, () => useHistoryStore.getState().items);
      if (!isCurrentUser()) return;
      const { collection, doc, getDocsFromServer, writeBatch } = await loadFirestore();
      if (!isCurrentUser()) return;

      let batch: ReturnType<typeof writeBatch> | undefined;
      let batchCount = 0;
      let totalSynced = 0;
      let syncedLibCount = 0;
      let syncedHistCount = 0;
      let cloudPrefsResult: unknown = null;
      let cloudCollectionsResult: unknown = null;
      const commits: Array<() => Promise<void>> = [];
      const commitCurrentBatch = () => {
        if (batch && batchCount > 0) {
          const batchToCommit = batch;
          commits.push(() => batchToCommit.commit());
          totalSynced += batchCount;
          batch = undefined;
          batchCount = 0;
        }
      };
      const pushToBatch = (reference: Parameters<ReturnType<typeof writeBatch>["set"]>[0], data: Record<string, unknown>) => {
        if (skipBulkWrites) return;
        (batch ??= writeBatch(firestore)).set(reference, data);
        batchCount += 1;
        if (batchCount === 450) commitCurrentBatch();
      };

      const remoteLibrarySnapshot = await getDocsFromServer(collection(firestore, `users/${uid}/libraryV2`));
      requireConfirmedServerSnapshot(remoteLibrarySnapshot);
      if (!isCurrentUser()) return;

      const remoteLibrary: Record<string, LibraryItem> = {};
      const libraryTombstones: Record<string, Tombstone> = {};
      remoteLibrarySnapshot.forEach((remoteDoc) => {
        const item = remoteDoc.data() as LibraryItem & Tombstone;
        if (item._deleted || item._compacted) libraryTombstones[remoteDoc.id] = item;
        else remoteLibrary[remoteDoc.id] = { ...item, id: item.id ?? remoteDoc.id };
      });

      const migrationKey = `yomirra-libraryV2-migrated:${uid}`;
      const legacyEmptyKey = `yomirra-library-legacy-empty:${uid}`;
      let isMigrationComplete = false;
      let isLegacyConfirmedEmpty = false;
      try {
        isMigrationComplete = localStorage.getItem(migrationKey) === 'true';
        isLegacyConfirmedEmpty = localStorage.getItem(legacyEmptyKey) === 'true';
      } catch { /* optional storage */ }
      const needsInitialMigration = !skipBulkWrites && !isMigrationComplete && remoteLibrarySnapshot.empty;
      let legacyScanConfirmedEmpty = false;
      if (needsInitialMigration) {
        const legacyItems = await pullLegacyLibraryData({ strict: true, expectedUid: uid });
        if (!isCurrentUser()) return;
        for (const legacyItem of legacyItems) {
          const savedTitleId = legacyItem.id ?? `${legacyItem.sourceId}::${legacyItem.mangaId}`;
          if (!remoteLibrary[savedTitleId] && !libraryTombstones[savedTitleId]) {
            const enriched: LibraryItem = {
              ...legacyItem,
              id: savedTitleId,
              schemaVersion: 2,
              primarySourceId: legacyItem.sourceId,
              primaryMangaId: legacyItem.mangaId,
              linkedSources: legacyItem.linkedSources ?? [],
            };
            pushToBatch(doc(firestore, `users/${uid}/libraryV2`, savedTitleId), cleanRecord(enriched));
            if (!skipBulkWrites) syncedLibCount++;
            remoteLibrary[savedTitleId] = enriched;
          }
        }
      }

      // Reconcile legacy-only titles even when canonical data already exists,
      // skipping once both migration completion and an empty legacy scan are confirmed.
      if (!needsInitialMigration && !(isMigrationComplete && isLegacyConfirmedEmpty)) {
        const legacySnapshot = await getDocsFromServer(collection(firestore, `users/${uid}/library`));
        requireConfirmedServerSnapshot(legacySnapshot);
        if (!isCurrentUser()) return;
        if (legacySnapshot.empty) {
          legacyScanConfirmedEmpty = true;
        }
        legacySnapshot.forEach((legacyDoc) => {
          const legacyItem = legacyDoc.data() as LibraryItem & Tombstone;
          if (legacyItem._deleted) return;
          const tombstone = Object.values(libraryTombstones)
            .filter((candidate) =>
              candidate.id === legacyDoc.id ||
              (candidate.sourceId === legacyItem.sourceId && candidate.mangaId === legacyItem.mangaId),
            )
            .reduce<Tombstone | undefined>((newest, candidate) =>
              !newest || getSafeTimestamp(candidate.deletedAt) > getSafeTimestamp(newest.deletedAt)
                ? candidate
                : newest,
            undefined,
            );
          if (tombstone && getSafeTimestamp(tombstone.deletedAt) >= getSafeTimestamp(legacyItem.updatedAt ?? legacyItem.addedAt)) {
            return;
          }
          const alreadyImported = Boolean(remoteLibrary[legacyDoc.id]) || Object.values(remoteLibrary).some(
            (v2) => v2.sourceId === legacyItem.sourceId && v2.mangaId === legacyItem.mangaId,
          );
          if (!alreadyImported) {
            const savedTitleId = legacyItem.id ?? `${legacyItem.sourceId}::${legacyItem.mangaId}`;
            const enriched: LibraryItem = {
              ...legacyItem,
              id: savedTitleId,
              schemaVersion: 2,
              primarySourceId: legacyItem.sourceId,
              primaryMangaId: legacyItem.mangaId,
              linkedSources: legacyItem.linkedSources ?? [],
            };
            pushToBatch(doc(firestore, `users/${uid}/libraryV2`, savedTitleId), cleanRecord(enriched));
            if (!skipBulkWrites) syncedLibCount++;
            remoteLibrary[savedTitleId] = enriched;
          }
        });
      }

      // Fetch remote history.
      const remoteHistorySnapshot = await getDocsFromServer(collection(firestore, `users/${uid}/history`));
      requireConfirmedServerSnapshot(remoteHistorySnapshot);
      if (!isCurrentUser()) return;
      const remoteHistory: Record<string, HistoryItem> = {};
      const historyTombstones: Record<string, Tombstone> = {};
      remoteHistorySnapshot.forEach((remoteDoc) => {
        const item = remoteDoc.data() as HistoryItem & Tombstone;
        if (item._deleted || item._compacted) historyTombstones[remoteDoc.id] = item;
        else remoteHistory[remoteDoc.id] = item;
      });

      let mergedLibrary = useLibraryStore.getState().items;
      for (const item of Object.values(remoteLibrary)) {
        mergedLibrary = reconcileLibraryItem(mergedLibrary, item, "sync").items;
      }
      for (const [key, item] of Object.entries(mergedLibrary)) {
        const id = libraryItemKey(item);
        const tombstone = libraryTombstones[id];
        if (tombstone && (tombstone.mergedInto ||
            getSafeTimestamp(tombstone.deletedAt) >= getSafeTimestamp(item.updatedAt))) {
          if (mergedLibrary === useLibraryStore.getState().items) mergedLibrary = { ...mergedLibrary };
          delete mergedLibrary[key];
          continue;
        }
        if (skipBulkWrites || isDeviceOnlyLibraryRow(uid, item, key)) continue;
        const remote = remoteLibrary[id];
        const data = cleanRecord(item);
        if (!remote || !sameLibraryRecord(data, cleanRecord(remote))) {
          pushToBatch(doc(firestore, `users/${uid}/libraryV2`, id), data);
          syncedLibCount++;
        }
        for (const alias of item.savedTitleAliases ?? []) {
          if (alias !== id && remoteLibrary[alias] && !alias.includes("/")) {
            pushToBatch(doc(firestore, `users/${uid}/libraryV2`, alias), {
              _deleted: true, _compacted: true, mergedInto: id, deletedAt: item.updatedAt,
            });
          }
        }
      }
      useLibraryStore.setState({ items: mergedLibrary });

      const mergedHistory = { ...useHistoryStore.getState().items };
      for (const [id, marker] of Object.entries(historyTombstones)) {
        if (getSafeTimestamp(marker.deletedAt) >= getSafeTimestamp(mergedHistory[id]?.readAt)) delete mergedHistory[id];
      }
      for (const [id, remoteItem] of Object.entries(remoteHistory)) {
        const localItem = mergedHistory[id];
        if (!localItem || getSafeTimestamp(remoteItem.readAt) > getSafeTimestamp(localItem.readAt)) {
          mergedHistory[id] = { ...remoteItem, readAt: getSafeTimestamp(remoteItem.readAt) };
        }
      }
      const imported = readImportedRows(uid);
      const resolveLocalTitle = (sourceId: string, mangaId: string) =>
        useLibraryStore.getState().resolveBySourceRef(sourceId, mangaId)?.id ?? null;
      const retainedHistory = retainHistory(mergedHistory, resolveLocalTitle);
      useHistoryStore.setState({ items: retainedHistory });

      const cloudEligibleHistory: Record<string, HistoryItem> = imported ? Object.fromEntries(
        Object.entries(mergedHistory).flatMap(([id, item]) => {
          if (imported.history.has(historySyncId(item))) return [];
          const cleanSavedTitleId = item.savedTitleId && imported.library.has(item.savedTitleId)
            ? undefined : item.savedTitleId;
          return [[id, cleanSavedTitleId === item.savedTitleId ? item : { ...item, savedTitleId: cleanSavedTitleId }]];
        }),
      ) : {};
      const cloudRetainedHistory = imported ? retainHistory(cloudEligibleHistory, (sourceId, mangaId) => {
        const resolved = resolveLocalTitle(sourceId, mangaId);
        return resolved && !imported.library.has(resolved) ? resolved : null;
      }) : {};

      if (imported && !skipBulkWrites) {
        for (const [id, item] of Object.entries(cloudEligibleHistory)) {
          const retained = cloudRetainedHistory[id];
          const remote = remoteHistory[id];
          const data = retained ? cleanRecord({
            ...retained, savedTitleId: imported.library.has(retained.savedTitleId ?? "") ? undefined : retained.savedTitleId,
          }) : {
            _compacted: true, deletedAt: item.readAt,
            sourceId: item.sourceId, mangaId: item.mangaId, chapterId: item.chapterId,
            mangaTitle: item.mangaTitle, readAt: item.readAt,
          };
          const retainedRecord = retained ? data : undefined;
          const remoteRecord = remote ? cleanRecord(remote) : undefined;
          const unchanged = retainedRecord && remoteRecord &&
            Object.keys(retainedRecord).length === Object.keys(remoteRecord).length &&
            Object.entries(retainedRecord).every(([key, value]) => remoteRecord[key] === value);
          if (!unchanged) {
            pushToBatch(doc(firestore, `users/${uid}/history`, id), data);
            syncedHistCount++;
          }
        }
      }

      if (!isCurrentUser()) return;
      commitCurrentBatch();
      for (const commit of commits) {
        if (!isCurrentUser()) return;
        await commit();
      }
      if (!isCurrentUser()) return;
      let migrationPersisted = isMigrationComplete;
      if (!skipBulkWrites && !migrationPersisted) {
        try {
          localStorage.setItem(migrationKey, 'true');
          migrationPersisted = true;
        } catch { /* optional storage */ }
      }
      if (!skipBulkWrites && legacyScanConfirmedEmpty && migrationPersisted) {
        try { localStorage.setItem(legacyEmptyKey, 'true'); } catch { /* optional storage */ }
      }

      // Source preferences and custom collections remain best-effort.
      try {
        const localPrefs = useSourcePreferencesStore.getState();
        const cloudPrefs = await pullSourcePreferences(uid); cloudPrefsResult = cloudPrefs;
        const currentPrefs = useSourcePreferencesStore.getState();
        if (isCurrentUser() && cloudPrefs &&
            localPrefs.disabledSources === currentPrefs.disabledSources &&
            localPrefs.hiddenFromHomeSources === currentPrefs.hiddenFromHomeSources) {
          useSourcePreferencesStore.getState().syncWithCloud(cloudPrefs.disabledSources, cloudPrefs.hiddenFromHomeSources, cloudPrefs.policyVersion);
        }
      } catch (error) {
        console.error("Failed to pull source preferences during sync", error);
      }
      if (isCurrentUser()) await useSourcePreferencesStore.getState().flushSourcePreferences(uid);

      // Canonical source preferences are owner-scoped and independently retried.
      // Never copy an unverified guest preference into a logged-in cloud account.
      if (isCurrentUser()) {
        const api = await import("@/shared/lib/canonical-preference-cloud");
        const store = useSettingsStore.getState();
        const pending = store.pendingCanonicalOwnerUid === uid
          ? { ...store.pendingCanonicalSourcePrefs } : {};
        for (const [canonicalId, sourceId] of Object.entries(pending)) {
          if (!isCurrentUser()) return;
          await api.writeCanonicalPreferredSource(uid, canonicalId, sourceId);
          if (!isCurrentUser()) return;
          useSettingsStore.getState().acknowledgeCanonicalSourcePref(uid, canonicalId, sourceId);
        }
        if (!isCurrentUser()) return;
        const remoteSources = await api.readCanonicalPreferredSources(uid);
        if (!isCurrentUser()) return;
        applyCanonicalPreferences(uid, remoteSources);
      }

      try {
        if (!isCurrentUser()) return;
        const { readLibraryIdentityOverlay } = await import("@/shared/lib/library-identity-overlay");
        const { useLibraryIdentityStore } = await import("@/shared/store/library-identity-store");
        const remoteIdentity = await readLibraryIdentityOverlay(uid);
        if (!isCurrentUser()) return;
        useLibraryIdentityStore.getState().syncWithCloud(remoteIdentity);
      } catch (error) {
        console.error("Failed to pull library identity overlay during sync", error);
      }

      try {
        if (!isCurrentUser()) return;
        const collectionsStore = useCollectionStore.getState();
        const cloudCollections = await pullCustomCollections(uid); cloudCollectionsResult = cloudCollections;
        if (isCurrentUser() && cloudCollections) {
          if (collectionsStore === useCollectionStore.getState()) collectionsStore.syncWithCloud(
            cloudCollections.collections, cloudCollections.membershipsByManga, cloudCollections.readingStatusByManga,
          );
        }
      } catch (error) {
        console.error("Failed to pull custom collections during sync", error);
      }
      if (isCurrentUser()) await useCollectionStore.getState().flushCollections(uid);

      if (!isCurrentUser()) return;
      if (totalSynced > 0 && process.env.NODE_ENV === 'development') {
        console.log(`[Sync] Synced ${totalSynced} local items to Cloud`);
      }
      const now = new Date().toISOString();
      useSettingsStore.getState().setLastSyncedAt(now);
      useSyncDiagnosticsStore.getState().recordSuccessfulCommit({
        uid,
        domains: [
          {
            domain: "library",
            successfulWriteCount: syncedLibCount,
            verifiedReadCount: Object.keys(remoteLibrary).length,
          },
          {
            domain: "history",
            successfulWriteCount: syncedHistCount,
            verifiedReadCount: Object.keys(remoteHistory).length,
          },
          ...(cloudPrefsResult ? [{ domain: "preferences" as const, successfulWriteCount: 0, verifiedReadCount: 1 }] : []),
          ...(cloudCollectionsResult ? [{ domain: "collections" as const, successfulWriteCount: 0, verifiedReadCount: 1 }] : []),
        ],
        timestamp: now,
      });
    })().catch((err) => {
      const isCloudUnreachable = typeof window !== "undefined" && (!window.navigator.onLine || /network|unavailable|timeout|offline/i.test(err?.message || ""));
      useSyncDiagnosticsStore.getState().recordSyncFailure(err?.message || "Sync failed", isCloudUnreachable);
      throw err;
    });

    inFlightSyncs.set(operationKey, operation);
    const clearInFlight = () => {
      if (inFlightSyncs.get(operationKey) === operation) inFlightSyncs.delete(operationKey);
    };
    operation.then(clearInFlight, clearInFlight);
    trackSyncLifecycle(operation);
    return operation;
  };

  useEffect(() => {
    if (!options.autoSync) return;
    if (!userUid || isBlockedByMerge) {
      initialSyncUidRef.current = undefined;
      return;
    }
    if (initialSyncUidRef.current === userUid) return;

    initialSyncUidRef.current = userUid;
    let cancelled = false;
    let failures = 0;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const cancelRetry = () => {
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    };
    const attemptSync = () => {
      if (cancelled || currentUidRef.current !== userUid || !window.navigator.onLine) return;
      // Reconcile server reads and retry only tracked owner mutations on reconnect.
      void runSync(true).then(
        () => {
          if (cancelled) return;
          failures = 0;
          cancelRetry();
        },
        (error) => {
          if (cancelled || currentUidRef.current !== userUid) return;
          console.error("Automatic sync failed", error);
          if (!window.navigator.onLine) return;
          const delay = nextSyncRetryDelayMs(++failures);
          cancelRetry();
          retryTimer = setTimeout(attemptSync, delay);
        },
      );
    };

    // The online event can fire while the offline fallback has unmounted this hook.
    useSyncDiagnosticsStore.getState().setNetworkOnline(window.navigator.onLine);
    attemptSync();
    const handleOnline = () => {
      useSyncDiagnosticsStore.getState().setNetworkOnline(true);
      cancelRetry();
      failures = 0;
      attemptSync();
    };
    const handleOffline = () => {
      useSyncDiagnosticsStore.getState().setNetworkOnline(false);
      cancelRetry();
    };
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      cancelled = true;
      if (initialSyncUidRef.current === userUid) initialSyncUidRef.current = undefined;
      cancelRetry();
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userUid, options.autoSync, isBlockedByMerge]);

  useEffect(() => {
    if (options.listenRealtime === false || !userUid || isBlockedByMerge) return;
    let isCancelled = false;
    let unsubscribeLibrary: (() => void) | undefined;
    let unsubscribeHistory: (() => void) | undefined;
    let unsubscribePreferences: (() => void) | undefined;
    let unsubscribeCanonicalPreferences: (() => void) | undefined;

    initFirebase().then(async ({ db, auth }) => {
      if (!db || isCancelled) return;
      const uid = userUid;
      const revision = getReadingOwnerRevision();
      const isCurrentAccount = () =>
        !isCancelled && currentUidRef.current === uid && auth?.currentUser?.uid === uid &&
        getLocalDataOwnerUid() === uid && getReadingOwnerRevision() === revision && !guestMergeBlocksSync();
      const { collection, doc, onSnapshot } = await loadFirestore();
      if (!isCurrentAccount()) return;
      const listenOptions = { includeMetadataChanges: true };
      const applyLibraryChanges = confirmedReadingChanges();
      const applyHistoryChanges = confirmedReadingChanges();
      unsubscribeLibrary = onSnapshot(collection(db, `users/${uid}/libraryV2`), listenOptions, (remoteSnapshot) => {
        // A callback may already be queued while logout/UID switch is tearing
        // down old listeners. Never apply an old account's data to local state.
        if (!isCurrentAccount()) return;
        applyLibraryChanges(remoteSnapshot, (id, value, removed) => {
          const data = value as LibraryItem & Tombstone;
          const localItem = findLibraryItemLocal(id, data);
          const alias = Object.values(useLibraryStore.getState().items).some(item =>
            item.savedTitleAliases?.includes(id));
          if (data.mergedInto) {
            if (!alias) removeLibraryItemLocal(id);
            return;
          }
          if (alias && (data._deleted || removed)) return;
          if (removed) {
            removeLibraryItemLocal(id, data);
            return;
          }
          if (data._deleted || data._compacted) {
            if (!localItem || getSafeTimestamp(data.deletedAt) >= getSafeTimestamp(localItem.updatedAt)) {
              removeLibraryItemLocal(id, data);
            }
            return;
          }
          useLibraryStore.getState()._setItemLocal({ ...data, id: data.id ?? id });
        });
      }, (error) => console.error("Library sync listener error:", error));

      unsubscribeHistory = onSnapshot(collection(db, `users/${uid}/history`), listenOptions, (remoteSnapshot) => {
        if (!isCurrentAccount()) return;
        applyHistoryChanges(remoteSnapshot, (id, value, removed) => {
          const data = value as HistoryItem & Tombstone;
          const localItem = useHistoryStore.getState().items[id];
          if (removed) {
            removeHistoryItemLocal(id, data);
            return;
          }
          if (data._deleted || data._compacted) {
            if (!localItem || getSafeTimestamp(data.deletedAt) >= getSafeTimestamp(localItem.readAt)) {
              removeHistoryItemLocal(id, data);
            }
            return;
          }
          if (!localItem || getSafeTimestamp(data.readAt) > getSafeTimestamp(localItem.readAt)) {
            useHistoryStore.getState()._setItemLocal({ ...data, readAt: getSafeTimestamp(data.readAt) });
          }
        });
      }, (error) => console.error("History sync listener error:", error));

      unsubscribePreferences = onSnapshot(doc(db, `users/${uid}/preferences`, "sources"), listenOptions, (preferenceSnapshot) => {
        if (!isCurrentAccount() || !isConfirmedServerSnapshot(preferenceSnapshot)) return;
        if (!preferenceSnapshot.exists()) return;
        const data = preferenceSnapshot.data();
        if (Array.isArray(data.disabledSources) || Array.isArray(data.hiddenFromHomeSources)) {
          useSourcePreferencesStore.getState().syncWithCloud(
            Array.isArray(data.disabledSources) ? data.disabledSources : [],
            Array.isArray(data.hiddenFromHomeSources) ? data.hiddenFromHomeSources : [],
            Number.isInteger(data.policyVersion) ? data.policyVersion : 0,
          );
        }
      }, (error) => console.error("Pref sync error", error));

      unsubscribeCanonicalPreferences = onSnapshot(
        doc(db, `users/${uid}/preferences`, "canonicalSources"),
        listenOptions,
        preferenceSnapshot => {
          if (!isCurrentAccount() || !isConfirmedServerSnapshot(preferenceSnapshot)) return;
          void import("@/shared/lib/canonical-preference-cloud").then(api => {
            if (!isCurrentAccount()) return;
            applyCanonicalPreferences(uid, api.decodeCanonicalPreferenceMap(preferenceSnapshot.data()?.values));
          });
        },
        error => console.error("Canonical source preference listener error", error),
      );
    }).catch((error) => console.error("Failed to start realtime sync", error));

    return () => {
      isCancelled = true;
      unsubscribeLibrary?.();
      unsubscribeHistory?.();
      unsubscribePreferences?.();
      unsubscribeCanonicalPreferences?.();
    };
  }, [userUid, isBlockedByMerge, options.listenRealtime]);

  // The callback can outlive an auth transition or the beginning of a
  // guest merge review. Check live auth and merge state at the write boundary.
  const syncSingleItem = async (domain: "libraryV2" | "history", id: string, item: LibraryItem | HistoryItem) => {
    const uid = userUid;
    if (!uid || guestMergeBlocksSync()) return;
    const revision = getReadingOwnerRevision();
    const { db: firestore, auth } = await initFirebase();
    const allowed = () => currentUidRef.current === uid &&
      auth?.currentUser?.uid === uid && getLocalDataOwnerUid() === uid && getReadingOwnerRevision() === revision && !guestMergeBlocksSync();
    if (!firestore || !allowed()) return;
    const { doc, setDoc } = await loadFirestore();
    if (!allowed()) return;
    const imported = readImportedRows(uid);
    if (!imported || (domain === "libraryV2" ? isDeviceOnlyLibraryRow(uid, item as LibraryItem, id) : imported.history.has(id))) return;
    const data = cleanRecord(item);
    if (domain === "history" && imported.library.has(String(data.savedTitleId))) delete data.savedTitleId;
    await setDoc(doc(firestore, `users/${uid}/${domain}`, id), data);
  };

  const syncLibraryItem = (item: LibraryItem) =>
    syncSingleItem("libraryV2", item.id ?? `${item.sourceId}::${item.mangaId}`, item);

  const syncHistoryItem = (item: HistoryItem) =>
    syncSingleItem("history", `${item.sourceId}::${item.mangaId}::${item.chapterId}`, item);

  return { runFullSync: () => runSync(false), isSyncing, syncLibraryItem, syncHistoryItem };
}

function cleanRecord(item: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(item).filter(([, value]) => value !== undefined));
}
