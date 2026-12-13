import type { HistoryItem } from "@/shared/store/history-store";
import type { LibraryItem } from "@/shared/store/library-store";
import type { Collection, CollectionState, PendingCollectionOp, ReadingStatus } from "@/shared/types/collection";
import { libraryMembershipKeys } from "./library-identity";
import { READING_LOCAL_ONLY_PREFIX, readBoundLocalOwner } from "./local-data-owner";

type ImportedRows = { library: string[]; history: string[]; preferences: string[] };

export const historySyncId = ({ sourceId, mangaId, chapterId }: HistoryItem) => `${sourceId}::${mangaId}::${chapterId}`;

function importKey(uid: string) {
  return `${READING_LOCAL_ONLY_PREFIX}${encodeURIComponent(uid)}`;
}

export function protectImportedRows(uid: string, rows: ImportedRows): void {
  const key = importKey(uid);
  const payload = JSON.stringify(rows);
  localStorage.setItem(key, payload);
  if (localStorage.getItem(key) !== payload) throw new Error("Could not verify device-only reading provenance.");
}

export function readImportedRows(uid: string): Record<keyof ImportedRows, Set<string>> | null {
  const raw = localStorage.getItem(importKey(uid));
  let value: ImportedRows;
  try {
    value = raw === null ? { library: [], history: [], preferences: [] } : JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || !Array.isArray(value.library) || !Array.isArray(value.history) || !Array.isArray(value.preferences) ||
      ![...value.library, ...value.history, ...value.preferences].every(key => typeof key === "string")) return null;
  return { library: new Set(value.library), history: new Set(value.history), preferences: new Set(value.preferences) };
}

export function importedLibraryKeys(item: LibraryItem): string[] {
  return [...libraryMembershipKeys(item), ...(item.canonicalWorkId ? [`work:${item.canonicalWorkId}`] : [])];
}

export function isDeviceOnlyLibraryRow(uid: string, item: LibraryItem, id?: string): boolean {
  const rows = readImportedRows(uid);
  return !rows || (id !== undefined && rows.library.has(id)) || importedLibraryKeys(item).some(key => rows.library.has(key));
}

function progressPrefix(uid: string) {
  return `${importKey(uid)}:pending-history:`;
}

function progressKey(uid: string, id: string) {
  return `${progressPrefix(uid)}${encodeURIComponent(id)}`;
}

export type PendingHistoryWrite = { id: string; token: string | null; readAt: number };

export function readPendingHistoryWrite(uid: string, id: string): PendingHistoryWrite | null {
  const token = localStorage.getItem(progressKey(uid, id));
  if (token === null) return null;
  const readAt = Number(token.split(":", 1)[0]);
  return Number.isFinite(readAt) ? { id, token, readAt } : null;
}

export function stageHistoryWrite(uid: string, item: HistoryItem): PendingHistoryWrite {
  if (readBoundLocalOwner() !== uid) throw new Error("Account changed before staging progress.");
  const id = historySyncId(item);
  if (item.isNsfw) return { id, token: null, readAt: item.readAt };
  const token = `${item.readAt}:${Math.random()}`;
  localStorage.setItem(progressKey(uid, id), token);
  return { id, token, readAt: item.readAt };
}

export function pendingHistoryWrites(uid: string): PendingHistoryWrite[] {
  const prefix = progressPrefix(uid);
  const pending: PendingHistoryWrite[] = [];
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index);
    if (!key?.startsWith(prefix)) continue;
    const entry = readPendingHistoryWrite(uid, decodeURIComponent(key.slice(prefix.length)));
    if (entry) pending.push(entry);
  }
  return pending;
}

export function isCurrentHistoryWrite(uid: string, { id, token }: PendingHistoryWrite): boolean {
  return token === null || localStorage.getItem(progressKey(uid, id)) === token;
}

export function acknowledgeHistoryWrite(uid: string, entry: PendingHistoryWrite): void {
  if (entry.token !== null && isCurrentHistoryWrite(uid, entry)) localStorage.removeItem(progressKey(uid, entry.id));
}

export function applyCollectionOps(
  base: CollectionState,
  ops: readonly PendingCollectionOp[],
): CollectionState {
  let collections = [...base.collections].sort((a, b) => a.sortOrder - b.sortOrder);
  let membershipsByManga: Record<string, string[]> = Object.fromEntries(
    Object.entries(base.membershipsByManga ?? {}).map(([key, ids]) => [key, [...ids]]),
  );
  const readingStatusByManga: Record<string, ReadingStatus> = { ...(base.readingStatusByManga ?? {}) };

  for (const op of ops) {
    switch (op.type) {
      case "upsertCollection": {
        const index = collections.findIndex(c => c.id === op.collection.id);
        if (index >= 0) {
          collections = collections.map((c, i) =>
            i === index ? { ...op.collection, sortOrder: c.sortOrder } : c,
          );
        } else {
          collections = [...collections, { ...op.collection, sortOrder: collections.length }];
        }
        break;
      }
      case "deleteCollection": {
        collections = collections
          .filter(c => c.id !== op.id)
          .map((c, sortOrder) => ({ ...c, sortOrder }));
        const nextMemberships: Record<string, string[]> = {};
        for (const [mangaKey, ids] of Object.entries(membershipsByManga)) {
          const remaining = ids.filter(id => id !== op.id);
          if (remaining.length > 0) nextMemberships[mangaKey] = remaining;
        }
        membershipsByManga = nextMemberships;
        break;
      }
      case "reorderCollections": {
        const byId = new Map(collections.map(c => [c.id, c]));
        const seen = new Set<string>();
        const ordered: Collection[] = [];
        for (const id of op.ids) {
          const found = byId.get(id);
          if (found && !seen.has(id)) {
            seen.add(id);
            ordered.push(found);
          }
        }
        for (const collection of collections) {
          if (!seen.has(collection.id)) ordered.push(collection);
        }
        collections = ordered.map((c, sortOrder) => ({ ...c, sortOrder }));
        break;
      }
      case "addMembership": {
        if (!collections.some(c => c.id === op.collectionId)) break;
        const current = membershipsByManga[op.mangaKey] ?? [];
        if (!current.includes(op.collectionId)) {
          membershipsByManga[op.mangaKey] = [...current, op.collectionId];
        }
        break;
      }
      case "removeMembership": {
        for (const key of op.mangaKeys) {
          const remaining = (membershipsByManga[key] ?? []).filter(id => id !== op.collectionId);
          if (remaining.length > 0) membershipsByManga[key] = remaining;
          else delete membershipsByManga[key];
        }
        break;
      }
      case "setReadingStatus": {
        readingStatusByManga[op.mangaKey] = op.status;
        break;
      }
      case "clearReadingStatus": {
        for (const key of op.mangaKeys) delete readingStatusByManga[key];
        break;
      }
    }
  }

  return { collections, membershipsByManga, readingStatusByManga };
}
