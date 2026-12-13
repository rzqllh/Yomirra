import { initFirebase } from "./firebase";
import type { LibraryItem } from "@/shared/store/library-store";
import type { HistoryItem } from "@/shared/store/history-store";
import { getLocalDataOwnerUid, getReadingOwnerRevision } from "./local-data-owner";
import {
  acknowledgeHistoryWrite, applyCollectionOps, historySyncId, isCurrentHistoryWrite, isDeviceOnlyLibraryRow, pendingHistoryWrites,
  readImportedRows, readPendingHistoryWrite, stageHistoryWrite, type PendingHistoryWrite,
} from "./reading-sync-provenance";
import { requireConfirmedServerSnapshot } from "./firestore-runtime";
import type { Collection, CollectionState, PendingCollectionOp, ReadingStatus } from "@/shared/types/collection";

export { applyCollectionOps };

export class PartialHistoryDeletionError extends Error {
  readonly committedChapterIds: string[];

  constructor(committedChapterIds: string[]) {
    super("Only some history chapters were deleted from the cloud.");
    this.name = "PartialHistoryDeletionError";
    this.committedChapterIds = committedChapterIds;
  }
}

export async function pushLibraryItem(item: LibraryItem, expectedOwnerUid = getLocalDataOwnerUid()) {
  // Guest mutations are local-only. Never replay guest writes into an account
  // that happens to sign in before a queued operation is dispatched.
  if (expectedOwnerUid === null || isDeviceOnlyLibraryRow(expectedOwnerUid, item)) return;
  const revision = getReadingOwnerRevision();
  const { auth, db } = await initFirebase();
  if (!auth || !db) {
    if (expectedOwnerUid) throw new Error("Cloud unavailable for the saved-title owner.");
    return;
  }
  const user = auth.currentUser;
  if (!user) {
    if (expectedOwnerUid) throw new Error("Saved-title owner is no longer signed in.");
    return;
  }
  if (expectedOwnerUid && user.uid !== expectedOwnerUid) {
    throw new Error("Account changed before the library write. Cross-account sync blocked.");
  }
  try {
    const { doc, setDoc, writeBatch } = await import("firebase/firestore");
    if (auth.currentUser?.uid !== expectedOwnerUid || getLocalDataOwnerUid() !== expectedOwnerUid ||
        getReadingOwnerRevision() !== revision) throw new Error("Library owner changed before write.");
    if (isDeviceOnlyLibraryRow(expectedOwnerUid, item)) return;
    const savedTitleId = item.id ?? `${item.sourceId}::${item.mangaId}`;
    const cleanItem = Object.fromEntries(Object.entries(item).filter(([, v]) => v !== undefined));
    const path = `users/${user.uid}/libraryV2`;
    const aliases = (item.savedTitleAliases ?? []).filter(id => id !== savedTitleId && !id.includes("/"));
    if (!aliases.length) {
      await setDoc(doc(db, path, savedTitleId), cleanItem);
      return;
    }
    const batch = writeBatch(db);
    batch.set(doc(db, path, savedTitleId), cleanItem);
    for (const alias of aliases) {
      batch.set(doc(db, path, alias), {
        _deleted: true, _compacted: true, deletedAt: item.updatedAt, mergedInto: savedTitleId,
      });
    }
    await batch.commit();
  } catch (e) {
    console.error("Failed to sync library item", e);
    throw e;
  }
}

export async function deleteLibraryItem(
  sourceId: string,
  mangaId: string,
  savedTitleId?: string,
  expectedOwnerUid = getLocalDataOwnerUid()
) {
  // A guest can remove locally saved titles without Firebase credentials.
  if (expectedOwnerUid === null) return;
  const v2Id = savedTitleId ?? `${sourceId}::${mangaId}`;
  const legacyId = `${sourceId}::${mangaId}`;
  const isDeviceOnly = () => {
    const rows = readImportedRows(expectedOwnerUid);
    return !rows || rows.library.has(v2Id) || rows.library.has(legacyId);
  };
  if (isDeviceOnly()) return;
  const revision = getReadingOwnerRevision();
  const { auth, db } = await initFirebase();
  if (!auth || !db) throw new Error("Firebase is unavailable for deletion.");
  const user = auth.currentUser;
  if (!user) throw new Error("No authenticated user is available for deletion.");
  if (expectedOwnerUid && user.uid !== expectedOwnerUid) {
    throw new Error("Account changed before deletion. Cross-account sync blocked.");
  }
  try {
    const { doc, writeBatch } = await import("firebase/firestore");
    if (auth.currentUser?.uid !== expectedOwnerUid || getLocalDataOwnerUid() !== expectedOwnerUid ||
        getReadingOwnerRevision() !== revision) throw new Error("Library owner changed before deletion.");
    if (isDeviceOnly()) return;
    const deletedAt = new Date().toISOString();
    const batch = writeBatch(db);
    batch.set(doc(db, `users/${user.uid}/libraryV2`, v2Id), {
      _deleted: true,
      deletedAt,
      id: v2Id,
      sourceId,
      mangaId,
    });
    // Write tombstone to legacy library so V1 clients see deletion
    batch.set(doc(db, `users/${user.uid}/library`, legacyId), { _deleted: true, deletedAt });
    await batch.commit();
  } catch (e) {
    console.error("Failed to delete library item from sync", e);
    throw e;
  }
}

export async function pushHistoryItem(item: HistoryItem, expectedOwnerUid: string | null = getLocalDataOwnerUid()) {
  if (expectedOwnerUid === null) return;
  const rows = readImportedRows(expectedOwnerUid);
  if (!rows || rows.history.has(historySyncId(item))) return;
  const staged = item.isNsfw ? null : readPendingHistoryWrite(expectedOwnerUid, historySyncId(item));
  const entry = staged?.readAt === item.readAt ? staged : stageHistoryWrite(expectedOwnerUid, item);
  await writePendingHistoryItem(expectedOwnerUid, entry, item);
}

const activeHistoryWrites = new Map<string, { token: string | null; write: Promise<void> }>();

function writePendingHistoryItem(uid: string, entry: PendingHistoryWrite, item: HistoryItem, retry = false): Promise<void> {
  const key = `${encodeURIComponent(uid)}:${entry.id}`;
  const active = activeHistoryWrites.get(key);
  if (entry.token !== null && active?.token === entry.token) return active.write;
  const revision = getReadingOwnerRevision();
  const write = (async () => {
    if (active) await active.write.catch(() => undefined);
    const { auth, db } = await initFirebase();
    if (!auth || !db) throw new Error("Cloud unavailable for history owner.");
    const { doc, setDoc, runTransaction } = await import("firebase/firestore");
    const eligible = () => {
      if (auth.currentUser?.uid !== uid || getLocalDataOwnerUid() !== uid || getReadingOwnerRevision() !== revision) {
        throw new Error("Account changed before history write.");
      }
      const rows = readImportedRows(uid);
      return rows && !rows.history.has(entry.id) && isCurrentHistoryWrite(uid, entry) ? rows : null;
    };
    const rows = eligible();
    if (!rows) return;
    const reference = doc(db, `users/${uid}/history`, entry.id);
    const cleanItem = Object.fromEntries(Object.entries(item).filter(([key, value]) =>
      value !== undefined && (key !== "savedTitleId" || !rows.library.has(String(value)))));
    if (retry) {
      await runTransaction(db, async transaction => {
        if (!eligible()) return;
        const remote = (await transaction.get(reference)).data();
        if (!eligible()) return;
        const timestamp = remote?._deleted || remote?._compacted ? remote.deletedAt : remote?.readAt;
        const remoteTime = typeof timestamp === "number" ? timestamp : Date.parse(timestamp ?? "");
        if (Number.isFinite(remoteTime) && remoteTime >= entry.readAt) return;
        transaction.set(reference, cleanItem);
      });
    } else {
      await setDoc(reference, cleanItem);
    }
    if (getLocalDataOwnerUid() === uid && getReadingOwnerRevision() === revision) acknowledgeHistoryWrite(uid, entry);
  })();
  activeHistoryWrites.set(key, { token: entry.token, write });
  const release = () => { if (activeHistoryWrites.get(key)?.write === write) activeHistoryWrites.delete(key); };
  void write.then(release, release);
  return write;
}

export async function retryPendingHistoryWrites(uid: string, currentItems: () => Record<string, HistoryItem>): Promise<void> {
  if (getLocalDataOwnerUid() !== uid) return;
  for (const entry of pendingHistoryWrites(uid)) {
    if (getLocalDataOwnerUid() !== uid) return;
    const item = currentItems()[entry.id];
    if (item && item.readAt === entry.readAt && !item.isNsfw) await writePendingHistoryItem(uid, entry, item, true);
    else acknowledgeHistoryWrite(uid, entry);
  }
}

export async function deleteHistoryItem(sourceId: string, mangaId: string, chapterId: string, expectedOwnerUid: string | null = getLocalDataOwnerUid()) {
  if (expectedOwnerUid === null) return;
  const id = `${sourceId}::${mangaId}::${chapterId}`;
  const isDeviceOnly = () => {
    const rows = readImportedRows(expectedOwnerUid);
    return !rows || rows.history.has(id);
  };
  if (isDeviceOnly()) return;
  const revision = getReadingOwnerRevision();
  const pending = readPendingHistoryWrite(expectedOwnerUid, id);
  const { auth, db } = await initFirebase();
  if (!auth || !db) throw new Error("Firebase is unavailable for deletion.");
  const user = auth.currentUser;
  if (!user || user.uid !== expectedOwnerUid) throw new Error("Account changed before history deletion.");
  try {
    const { doc, setDoc } = await import("firebase/firestore");
    if (auth.currentUser?.uid !== expectedOwnerUid || getLocalDataOwnerUid() !== expectedOwnerUid ||
        getReadingOwnerRevision() !== revision) throw new Error("Account changed before history deletion.");
    if (isDeviceOnly()) return;
    await setDoc(doc(db, `users/${user.uid}/history`, id), {
      _deleted: true,
      deletedAt: new Date().toISOString(),
      sourceId,
      mangaId,
      chapterId,
    });
    if (pending) acknowledgeHistoryWrite(expectedOwnerUid, pending);
  } catch (e) {
    console.error("Failed to delete history item from sync", e);
    throw e;
  }
}

export async function deleteMangaHistory(sourceId: string, mangaId: string, expectedOwnerUid: string | null = getLocalDataOwnerUid()) {
  if (expectedOwnerUid === null) return;
  const revision = getReadingOwnerRevision();
  const { auth, db } = await initFirebase();
  if (!auth || !db) throw new Error("Firebase is unavailable for deletion.");
  const user = auth.currentUser;
  if (!user || user.uid !== expectedOwnerUid) throw new Error("Account changed before history deletion.");
  const committedChapterIds: string[] = [];
  try {
    const { collection, query, where, getDocsFromServer, writeBatch } = await import("firebase/firestore");
    const assertOwner = () => {
      if (auth.currentUser?.uid !== expectedOwnerUid || getLocalDataOwnerUid() !== expectedOwnerUid ||
          getReadingOwnerRevision() !== revision) throw new Error("Account changed before history deletion.");
    };
    assertOwner();
    const historyRef = collection(db, `users/${user.uid}/history`);
    const q = query(
      historyRef,
      where("sourceId", "==", sourceId),
      where("mangaId", "==", mangaId)
    );
    const snapshot = await getDocsFromServer(q);
    requireConfirmedServerSnapshot(snapshot);
    assertOwner();
    
    const imported = readImportedRows(expectedOwnerUid);
    if (!imported) return;
    const pending = pendingHistoryWrites(expectedOwnerUid).filter(({ id }) => id.startsWith(`${sourceId}::${mangaId}::`));
    const liveDocs = snapshot.docs.filter(historyDoc => historyDoc.data()._deleted !== true &&
      !imported.history.has(historySyncId(historyDoc.data() as HistoryItem)));
    const deletedAt = new Date().toISOString();
    const MAX_BATCH_OPERATIONS = 450;
    for (let index = 0; index < liveDocs.length; index += MAX_BATCH_OPERATIONS) {
      assertOwner();
      const chunk = liveDocs.slice(index, index + MAX_BATCH_OPERATIONS);
      const batch = writeBatch(db);
      const chapterIds: string[] = [];
      for (const historyDoc of chunk) {
        const historyItem = historyDoc.data() as HistoryItem;
        batch.set(historyDoc.ref, {
          _deleted: true,
          deletedAt,
          sourceId: historyItem.sourceId,
          mangaId: historyItem.mangaId,
          chapterId: historyItem.chapterId,
        });
        chapterIds.push(historyItem.chapterId);
      }
      await batch.commit();
      // A later failure must not roll back chapters from an already committed batch.
      committedChapterIds.push(...chapterIds);
      for (const chapterId of chapterIds) {
        const entry = pending.find(({ id }) => id === `${sourceId}::${mangaId}::${chapterId}`);
        if (entry) acknowledgeHistoryWrite(expectedOwnerUid, entry);
      }
    }
    for (const entry of pending) acknowledgeHistoryWrite(expectedOwnerUid, entry);
  } catch (e) {
    console.error("Failed to delete manga history from sync", e);
    if (committedChapterIds.length > 0) throw new PartialHistoryDeletionError(committedChapterIds);
    throw e;
  }
}

/** Pull from canonical libraryV2 collection (Phase 1+). */
export async function pullLibraryData(): Promise<LibraryItem[]> {
  const { auth, db } = await initFirebase();
  if (!auth || !db) return [];
  const user = auth.currentUser;
  if (!user) return [];
  try {
    const { collection, getDocs } = await import("firebase/firestore");
    const querySnapshot = await getDocs(collection(db, `users/${user.uid}/libraryV2`));
    return querySnapshot.docs
      .map(d => d.data() as LibraryItem)
      .filter(item => !(item as Record<string, unknown>)._deleted && !(item as Record<string, unknown>)._compacted);
  } catch (e) {
    console.error("Failed to pull library data from libraryV2", e);
    return [];
  }
}

/** Pull from legacy 'library' collection — used once at migration time and for V1 import detection. */
export async function pullLegacyLibraryData(options: { strict?: boolean; expectedUid?: string } = {}): Promise<LibraryItem[]> {
  const { auth, db } = await initFirebase();
  if (!auth || !db) {
    if (options.strict) throw new Error("Firebase unavailable during strict legacy migration.");
    return [];
  }
  const user = auth.currentUser;
  if (!user) {
    if (options.strict) throw new Error("No authenticated account for strict legacy migration.");
    return [];
  }
  if (options.expectedUid && user.uid !== options.expectedUid) {
    throw new Error("Account changed during legacy migration. Cross-account import blocked.");
  }
  const expectedUid = options.expectedUid ?? user.uid;
  try {
    const { collection, getDocs, getDocsFromServer } = await import("firebase/firestore");
    if (auth.currentUser?.uid !== expectedUid) throw new Error("Account changed during legacy migration.");
    const querySnapshot = await (options.strict ? getDocsFromServer : getDocs)(collection(db, `users/${user.uid}/library`));
    if (options.strict) requireConfirmedServerSnapshot(querySnapshot);
    if (auth.currentUser?.uid !== expectedUid) throw new Error("Account changed during legacy migration.");
    return querySnapshot.docs
      .map(d => d.data() as LibraryItem)
      .filter(item => !(item as Record<string, unknown>)._deleted && !(item as Record<string, unknown>)._compacted);
  } catch (e) {
    console.error("Failed to pull legacy library data", e);
    if (options.strict) throw e;
    return [];
  }
}

export async function pullHistoryData(): Promise<HistoryItem[]> {
  const { auth, db } = await initFirebase();
  if (!auth || !db) return [];
  const user = auth.currentUser;
  if (!user) return [];
  try {
    const { collection, getDocs } = await import("firebase/firestore");
    const querySnapshot = await getDocs(collection(db, `users/${user.uid}/history`));
    return querySnapshot.docs
      .map(doc => doc.data() as HistoryItem)
      .filter(item => !(item as Record<string, unknown>)._deleted && !(item as Record<string, unknown>)._compacted);
  } catch (e) {
    console.error("Failed to pull history data", e);
    return [];
  }
}

export async function pushSourcePreferences(disabledSources: string[], hiddenFromHomeSources: string[] = [], expectedOwnerUid = getLocalDataOwnerUid()) {
  if (!expectedOwnerUid) return;
  const revision = getReadingOwnerRevision();
  const { auth, db } = await initFirebase();
  if (!auth || !db) throw new Error("Cloud unavailable for source preference owner.");
  const { doc, setDoc } = await import("firebase/firestore");
  if (auth.currentUser?.uid !== expectedOwnerUid || getLocalDataOwnerUid() !== expectedOwnerUid ||
      getReadingOwnerRevision() !== revision) throw new Error("Source preference owner changed before write.");
  await setDoc(doc(db, `users/${expectedOwnerUid}/preferences`, "sources"), {
    disabledSources, hiddenFromHomeSources, policyVersion: 1, updatedAt: new Date().toISOString(),
  });
}

export async function pullSourcePreferences(expectedUid = getLocalDataOwnerUid(), strict = false): Promise<{ disabledSources: string[], hiddenFromHomeSources: string[], policyVersion: number } | null> {
  const { auth, db } = await initFirebase();
  try {
    if (!db || !expectedUid || auth?.currentUser?.uid !== expectedUid) throw new Error("Source preference owner unavailable.");
    const { doc, getDocFromServer } = await import("firebase/firestore");
    if (auth.currentUser?.uid !== expectedUid) throw new Error("Source preference owner changed.");
    const snapshot = await getDocFromServer(doc(db, `users/${expectedUid}/preferences`, "sources"));
    requireConfirmedServerSnapshot(snapshot);
    if (auth.currentUser?.uid !== expectedUid) throw new Error("Source preference owner changed.");
    if (snapshot.exists()) {
      const data = snapshot.data();
      return {
        disabledSources: Array.isArray(data.disabledSources) ? data.disabledSources : [],
        hiddenFromHomeSources: Array.isArray(data.hiddenFromHomeSources) ? data.hiddenFromHomeSources : [],
        policyVersion: Number.isInteger(data.policyVersion) ? data.policyVersion : 0
      };
    }
    return null;
  } catch (e) {
    if (strict) throw e;
    console.error("Failed to pull source preferences", e);
    return null;
  }
}

export interface CustomCollectionsSyncData {
  collections: Collection[];
  membershipsByManga: Record<string, string[]>;
  readingStatusByManga?: Record<string, ReadingStatus>;
  updatedAt: string;
}

function filterCloudCollectionOps(
  ops: readonly PendingCollectionOp[],
  scope: ReturnType<typeof readImportedRows>,
): PendingCollectionOp[] {
  const allowedMangaKey = (key: string) => Boolean(scope && !scope.library.has(key));
  const filtered: PendingCollectionOp[] = [];
  for (const op of ops) {
    if (op.type === "addMembership" || op.type === "setReadingStatus") {
      if (allowedMangaKey(op.mangaKey)) filtered.push(op);
    } else if (op.type === "removeMembership" || op.type === "clearReadingStatus") {
      const mangaKeys = op.mangaKeys.filter(allowedMangaKey);
      if (mangaKeys.length > 0) filtered.push({ ...op, mangaKeys });
    } else {
      filtered.push(op);
    }
  }
  return filtered;
}

export async function pushCustomCollections(
  collections: Collection[],
  membershipsByManga: Record<string, string[]>,
  readingStatusByManga: Record<string, ReadingStatus>,
  expectedOwnerUid = getLocalDataOwnerUid(),
  pendingOps?: readonly PendingCollectionOp[],
): Promise<CollectionState | undefined> {
  if (!expectedOwnerUid) return;
  const revision = getReadingOwnerRevision();
  const { auth, db } = await initFirebase();
  if (!auth || !db) throw new Error("Cloud unavailable for collections owner.");
  const { doc, setDoc, runTransaction } = await import("firebase/firestore");
  const assertOwner = () => {
    if (auth.currentUser?.uid !== expectedOwnerUid || getLocalDataOwnerUid() !== expectedOwnerUid ||
        getReadingOwnerRevision() !== revision) throw new Error("Collections owner changed before write.");
  };
  assertOwner();
  const reference = doc(db, `users/${expectedOwnerUid}/preferences`, "collections");
  if (pendingOps && pendingOps.length > 0) {
    return await runTransaction(db, async transaction => {
      assertOwner();
      const cloudData = (await transaction.get(reference)).data();
      assertOwner();
      const base: CollectionState = {
        collections: Array.isArray(cloudData?.collections) ? cloudData.collections as Collection[] : [],
        membershipsByManga: (cloudData?.membershipsByManga as Record<string, string[]>) ?? {},
        readingStatusByManga: (cloudData?.readingStatusByManga as Record<string, ReadingStatus>) ?? {},
      };
      const scope = readImportedRows(expectedOwnerUid);
      const cloudOps = filterCloudCollectionOps(pendingOps, scope);
      if (cloudOps.length === 0) return base;
      const merged = applyCollectionOps(base, cloudOps);
      transaction.set(reference, {
        ...merged,
        updatedAt: new Date().toISOString(),
      });
      return merged;
    });
  }
  const payload = {
    collections, membershipsByManga, readingStatusByManga, updatedAt: new Date().toISOString(),
  };
  const imported = readImportedRows(expectedOwnerUid);
  if (imported?.library.size === 0) {
    await setDoc(reference, payload);
    return { collections, membershipsByManga, readingStatusByManga };
  }
  return await runTransaction(db, async transaction => {
    assertOwner();
    const cloud = (await transaction.get(reference)).data();
    assertOwner();
    const scope = readImportedRows(expectedOwnerUid);
    const preserve = <Value,>(local: Record<string, Value>, remote: Record<string, Value> = {}) => Object.fromEntries([
      ...Object.entries(local).filter(([key]) => scope && !scope.library.has(key)),
      ...Object.entries(remote).filter(([key]) => !scope || scope.library.has(key)),
    ]);
    const merged: CollectionState = {
      collections,
      membershipsByManga: preserve(membershipsByManga, cloud?.membershipsByManga),
      readingStatusByManga: preserve(readingStatusByManga, cloud?.readingStatusByManga),
    };
    transaction.set(reference, {
      ...merged,
      updatedAt: payload.updatedAt,
    });
    return merged;
  });
}

export async function pullCustomCollections(expectedUid = getLocalDataOwnerUid(), strict = false): Promise<CustomCollectionsSyncData | null> {
  const { auth, db } = await initFirebase();
  try {
    if (!db || !expectedUid || auth?.currentUser?.uid !== expectedUid) throw new Error("Collections owner unavailable.");
    const { doc, getDocFromServer } = await import("firebase/firestore");
    if (auth.currentUser?.uid !== expectedUid) throw new Error("Collections owner changed.");
    const snapshot = await getDocFromServer(doc(db, `users/${expectedUid}/preferences`, "collections"));
    requireConfirmedServerSnapshot(snapshot);
    if (auth.currentUser?.uid !== expectedUid) throw new Error("Collections owner changed.");
    if (snapshot.exists()) {
      const data = snapshot.data();
      return {
        collections: Array.isArray(data.collections) ? data.collections : [],
        membershipsByManga: data.membershipsByManga || {},
        readingStatusByManga: data.readingStatusByManga,
        updatedAt: typeof data.updatedAt === "string" ? data.updatedAt : ""
      };
    }
    return null;
  } catch (e) {
    if (strict) throw e;
    console.error("Failed to pull custom collections", e);
    return null;
  }
}
