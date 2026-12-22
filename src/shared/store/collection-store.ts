import { create } from "zustand";
import { persist } from "zustand/middleware";
import { Collection, CollectionState, MangaKey, PendingCollectionOp, ReadingStatus } from "../types/collection";
import { pushCustomCollections } from "@/shared/lib/sync-utils";
import { getLocalDataOwnerUid, getReadingOwnerRevision } from "@/shared/lib/local-data-owner";
import { applyCollectionOps, readImportedRows } from "@/shared/lib/reading-sync-provenance";
import { libraryMembershipKeys } from "@/shared/lib/library-identity";
import { useLibraryStore } from "@/shared/store/library-store";
import { isOutboxPathEnabled, enqueueCollectionsUpsert } from "@/shared/lib/outbox";

interface CollectionActions {
  createCollection: (name: string) => Collection;
  folderSeedTags: Record<string, string[]>;
  applyFolderSuggestions: (id: string, keys: string[], tags: string[]) => void;
  renameCollection: (id: string, name: string) => void;
  deleteCollection: (id: string) => void;
  reorderCollections: (ids: string[]) => void;
  applyOperations: (ops: PendingCollectionOp[]) => void;

  addMangaToCollection: (mangaKey: MangaKey, collectionId: string) => void;
  removeMangaFromCollection: (mangaKey: MangaKey, collectionId: string) => void;

  setReadingStatus: (mangaKey: MangaKey, status: ReadingStatus) => void;
  changeReadingStatuses: (keys: string[], from: ReadingStatus, to: ReadingStatus) => string[];
  clearReadingStatus: (mangaKey: MangaKey) => void;
  clearCollections: () => void;
  collectionsDirty: boolean;
  pendingCollectionOps: PendingCollectionOp[];
  flushCollections: (uid: string) => Promise<void>;
  syncWithCloud: (cloudCollections: Collection[], cloudMemberships: Record<MangaKey, string[]>, statuses?: Record<MangaKey, ReadingStatus>) => void;
  
  getMemberships: (mangaKey: MangaKey) => string[];
  getResolvedReadingStatus: (mangaKey: MangaKey) => ReadingStatus | undefined;
}

export type CollectionStore = CollectionState & CollectionActions;

function rebaseCollectionState(
  cloudBase: CollectionState,
  localState: CollectionState,
  ops: readonly PendingCollectionOp[],
  uid: string | null,
): CollectionState {
  const scope = uid ? readImportedRows(uid) : null;
  const merged = applyCollectionOps(cloudBase, ops);
  if (!scope || scope.library.size === 0) return merged;

  const liveIds = new Set(merged.collections.map(c => c.id));
  const membershipsByManga: Record<MangaKey, string[]> = { ...merged.membershipsByManga };
  for (const [key, ids] of Object.entries(localState.membershipsByManga)) {
    if (!scope.library.has(key)) continue;
    const valid = ids.filter(id => liveIds.has(id));
    if (valid.length > 0) membershipsByManga[key] = valid;
    else delete membershipsByManga[key];
  }

  const readingStatusByManga: Record<MangaKey, ReadingStatus> = { ...merged.readingStatusByManga };
  for (const [key, status] of Object.entries(localState.readingStatusByManga)) {
    if (scope.library.has(key)) readingStatusByManga[key] = status;
  }

  return { collections: merged.collections, membershipsByManga, readingStatusByManga };
}

function membershipKeys(mangaKey: MangaKey): MangaKey[] {
  const library = useLibraryStore.getState();
  const separator = mangaKey.indexOf("::");
  const item = library.getLibraryItemById(mangaKey) ?? (separator >= 0
    ? library.resolveBySourceRef(mangaKey.slice(0, separator), mangaKey.slice(separator + 2))
    : undefined);
  return item ? libraryMembershipKeys(item) : [mangaKey];
}

export const useCollectionStore = create<CollectionStore>()(
  persist(
    (set, get) => {
      const pendingWrites = new Map<string, Promise<void>>();
      const flushCollections = (uid: string) => {
        if (getLocalDataOwnerUid() !== uid || !get().collectionsDirty) return Promise.resolve();
        const revision = getReadingOwnerRevision();
        const isCurrentOwner = () => getLocalDataOwnerUid() === uid && getReadingOwnerRevision() === revision;
        const previous = pendingWrites.get(uid) ?? Promise.resolve();
        const write = previous.catch(() => undefined).then(async () => {
          if (!isCurrentOwner()) return;
          const snapshot = get();
          if (!snapshot.collectionsDirty) return;
          const { collections, membershipsByManga, readingStatusByManga, pendingCollectionOps } = snapshot;
          const opsToFlush = pendingCollectionOps;
          const merged = await pushCustomCollections(
            collections,
            membershipsByManga,
            readingStatusByManga,
            uid,
            opsToFlush.length > 0 ? opsToFlush : undefined,
          );
          const current = get();
          if (!isCurrentOwner()) return;
          if (opsToFlush.length > 0) {
            const remaining = current.pendingCollectionOps.slice(opsToFlush.length);
            if (merged) {
              const rebased = rebaseCollectionState(merged, current, remaining, uid);
              set({
                ...rebased,
                pendingCollectionOps: remaining,
                collectionsDirty: remaining.length > 0,
              });
            } else {
              set({
                pendingCollectionOps: remaining,
                collectionsDirty: remaining.length > 0,
              });
            }
            if (remaining.length > 0) {
              void flushCollections(uid).catch(console.error);
            }
            return;
          }
          if (current.collections === collections &&
              current.membershipsByManga === membershipsByManga && current.readingStatusByManga === readingStatusByManga &&
              current.pendingCollectionOps.length === 0) {
            set({ collectionsDirty: false });
          }
        });
        pendingWrites.set(uid, write);
        const release = () => { if (pendingWrites.get(uid) === write) pendingWrites.delete(uid); };
        void write.then(release, release);
        return write;
      };
      const syncCloud = (...ops: PendingCollectionOp[]) => {
        if (!ops.length) return;
        if (isOutboxPathEnabled()) {
          const state = get();
          void enqueueCollectionsUpsert({
            collections: state.collections,
            membershipsByManga: state.membershipsByManga,
            readingStatusByManga: state.readingStatusByManga,
          });
          return;
        }

        const uid = getLocalDataOwnerUid();
        if (!uid) return;
        set(state => ({
          collectionsDirty: true,
          pendingCollectionOps: [...state.pendingCollectionOps, ...ops],
        }));
        void flushCollections(uid).catch(console.error);
      };

      return {
        collections: [],
        folderSeedTags: {},
        membershipsByManga: {},
        readingStatusByManga: {},
        collectionsDirty: false,
        pendingCollectionOps: [],
        flushCollections,

        getMemberships: (mangaKey: MangaKey) => {
          const memberships = get().membershipsByManga;
          return [...new Set(membershipKeys(mangaKey).flatMap(key => memberships[key] ?? []))];
        },

        getResolvedReadingStatus: (mangaKey: MangaKey) => {
          const statuses = get().readingStatusByManga;
          return membershipKeys(mangaKey).map(key => statuses[key]).find(Boolean);
        },

        clearCollections: () => set({
          collections: [],
          folderSeedTags: {},
          membershipsByManga: {},
          readingStatusByManga: {},
          collectionsDirty: false,
          pendingCollectionOps: [],
        }),

        createCollection: (name: string) => {
          const trimmedName = name.trim();
          if (!trimmedName) throw new Error("Collection name cannot be empty");

          const state = get();
          const exists = state.collections.some(c => c.name.toLowerCase() === trimmedName.toLowerCase());
          if (exists) throw new Error("Collection name already exists");

          const newCollection: Collection = {
            id: typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2, 9),
            name: trimmedName,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            sortOrder: state.collections.length,
          };

          set({ collections: [...state.collections, newCollection] });
          syncCloud({ type: "upsertCollection", collection: newCollection });
          return newCollection;
        },

        applyFolderSuggestions: (id, keys, tags) => {
          const state = get();
          if (!state.collections.some((folder) => folder.id === id)) return;
          const membershipsByManga = { ...state.membershipsByManga };
          const ops: PendingCollectionOp[] = [];
          for (const key of new Set(keys)) {
            const item = useLibraryStore.getState().items[key];
            if (!item || item.isBookmarked === false || item.isNsfw || state.getMemberships(key).includes(id)) continue;
            membershipsByManga[key] = [...(membershipsByManga[key] ?? []), id];
            ops.push({ type: "addMembership", mangaKey: key, collectionId: id });
          }
          // Seeds belong to this device. Only memberships enter the cloud outbox.
          const folderSeedTags = { ...state.folderSeedTags };
          if (tags.length) folderSeedTags[id] = tags;
          else delete folderSeedTags[id];
          set({ membershipsByManga, folderSeedTags });
          syncCloud(...ops);
        },

        renameCollection: (id: string, name: string) => {
          const trimmedName = name.trim();
          if (!trimmedName) throw new Error("Collection name cannot be empty");

          const state = get();
          const exists = state.collections.some(c => c.id !== id && c.name.toLowerCase() === trimmedName.toLowerCase());
          if (exists) throw new Error("Collection name already exists");

          let updatedCollection: Collection | undefined;
          set({
            collections: state.collections.map(c => {
              if (c.id !== id) return c;
              updatedCollection = { ...c, name: trimmedName, updatedAt: new Date().toISOString() };
              return updatedCollection;
            })
          });
          if (updatedCollection) syncCloud({ type: "upsertCollection", collection: updatedCollection });
        },

        deleteCollection: (id: string) => {
          set((state) => {
            // Remove collection
            const newCollections = state.collections.filter(c => c.id !== id);
            const folderSeedTags = { ...state.folderSeedTags };
            delete folderSeedTags[id];

            // Remove from all memberships
            const newMemberships: Record<MangaKey, string[]> = {};
            for (const [mangaKey, collectionIds] of Object.entries(state.membershipsByManga)) {
              const filteredIds = collectionIds.filter(cId => cId !== id);
              if (filteredIds.length > 0) {
                newMemberships[mangaKey as MangaKey] = filteredIds;
              }
            }

            // Fix sort orders
            const sortedCollections = newCollections
              .sort((a, b) => a.sortOrder - b.sortOrder)
              .map((c, index) => ({ ...c, sortOrder: index }));

            return {
              collections: sortedCollections,
              membershipsByManga: newMemberships,
              folderSeedTags,
            };
          });
          syncCloud({ type: "deleteCollection", id });
        },

        applyOperations: (ops) => {
          if (!ops.length) return;
          set(applyCollectionOps(get(), ops));
          syncCloud(...ops);
        },

        reorderCollections: (ids: string[]) => {
          let didReorder = false;
          set((state) => {
            const newCollections = [...state.collections];

            // Validate we have all IDs and they match length
            if (ids.length !== newCollections.length) return state;

            for (let i = 0; i < ids.length; i++) {
              const collectionIndex = newCollections.findIndex(c => c.id === ids[i]);
              if (collectionIndex !== -1) {
                newCollections[collectionIndex] = {
                  ...newCollections[collectionIndex],
                  sortOrder: i
                };
              }
            }

            didReorder = true;
            return { collections: newCollections.sort((a, b) => a.sortOrder - b.sortOrder) };
          });
          if (didReorder) syncCloud({ type: "reorderCollections", ids });
        },

        addMangaToCollection: (mangaKey: MangaKey, collectionId: string) => {
          const [key] = membershipKeys(mangaKey);
          if (get().getMemberships(mangaKey).includes(collectionId)) return;
          set(state => ({
            membershipsByManga: {
              ...state.membershipsByManga,
              [key]: [...(state.membershipsByManga[key] ?? []), collectionId],
            },
          }));
          syncCloud({ type: "addMembership", mangaKey: key, collectionId });
        },

        removeMangaFromCollection: (mangaKey: MangaKey, collectionId: string) => {
          if (!get().getMemberships(mangaKey).includes(collectionId)) return;
          const keys = membershipKeys(mangaKey);
          set(state => {
            const membershipsByManga = { ...state.membershipsByManga };
            for (const key of keys) {
              const remaining = membershipsByManga[key]?.filter(id => id !== collectionId) ?? [];
              if (remaining.length) membershipsByManga[key] = remaining;
              else delete membershipsByManga[key];
            }
            return { membershipsByManga };
          });
          syncCloud({ type: "removeMembership", mangaKeys: keys, collectionId });
        },

        setReadingStatus: (mangaKey: MangaKey, status: ReadingStatus) => {
          const [key] = membershipKeys(mangaKey);
          set(state => ({ readingStatusByManga: { ...state.readingStatusByManga, [key]: status } }));
          syncCloud({ type: "setReadingStatus", mangaKey: key, status });
        },

        changeReadingStatuses: (keys, from, to) => {
          // Preserve the original keys so undo also restores legacy source statuses.
          const statuses = { ...get().readingStatusByManga };
          const changed = [...new Set(keys)].filter((key) => statuses[key] === from);
          if (!changed.length) return [];
          for (const key of changed) statuses[key] = to;
          set({ readingStatusByManga: statuses });
          syncCloud(...changed.map((mangaKey) => ({ type: "setReadingStatus" as const, mangaKey, status: to })));
          return changed;
        },

        clearReadingStatus: (mangaKey: MangaKey) => {
          const keys = membershipKeys(mangaKey);
          set(state => {
            const readingStatusByManga = { ...state.readingStatusByManga };
            for (const key of keys) delete readingStatusByManga[key];
            return { readingStatusByManga };
          });
          syncCloud({ type: "clearReadingStatus", mangaKeys: keys });
        },

        syncWithCloud: (collections, membershipsByManga, statuses) => set(state => {
          const sortedCollections = [...collections].sort((a, b) => a.sortOrder - b.sortOrder);
          if (state.pendingCollectionOps.length > 0) {
            const rebased = rebaseCollectionState(
              {
                collections: sortedCollections,
                membershipsByManga,
                readingStatusByManga: statuses ?? state.readingStatusByManga,
              },
              state,
              state.pendingCollectionOps,
              getLocalDataOwnerUid(),
            );
            return {
              ...rebased,
              collectionsDirty: true,
              pendingCollectionOps: state.pendingCollectionOps,
            };
          }
          if (state.collectionsDirty) return state;
          return rebaseCollectionState(
            {
              collections: sortedCollections,
              membershipsByManga,
              readingStatusByManga: statuses ?? state.readingStatusByManga,
            },
            state,
            [],
            getLocalDataOwnerUid(),
          );
        }),
      };
    },
    {
      name: "yomirra-collections",
      version: 1,
      migrate: (persistedState) => {
        const state = persistedState as Partial<CollectionStore>;
        
        return {
          collections: state?.collections || [],
          membershipsByManga: state?.membershipsByManga || {},
          readingStatusByManga: state?.readingStatusByManga || {},
          collectionsDirty: Boolean(state?.collectionsDirty),
          pendingCollectionOps: Array.isArray(state?.pendingCollectionOps) ? state.pendingCollectionOps : [],
        } as CollectionStore;
      }
    }
  )
);

export function getCollectionErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message === "Collection name cannot be empty") return "Masukkan nama koleksi.";
  if (error instanceof Error && error.message === "Collection name already exists") return "Nama koleksi sudah digunakan.";
  return error instanceof Error ? error.message : "Periksa nama koleksi, lalu coba lagi.";
}
