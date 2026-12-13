import { describe, it, expect, beforeEach, vi } from "vitest";
import { useCollectionStore } from "../collection-store";
import { clearLocalDataOwnerUid, setLocalDataOwnerUid } from "@/shared/lib/local-data-owner";
import { protectImportedRows } from "@/shared/lib/reading-sync-provenance";

describe("CollectionStore (Slice 2.1)", () => {
  beforeEach(() => {
    useCollectionStore.setState({
      collections: [],
      membershipsByManga: {},
      readingStatusByManga: {},
    });
  });

  describe("Collections Data", () => {
    it("creates a collection with trimmed name and sets sortOrder", () => {
      useCollectionStore.getState().createCollection("  Favorites  ");
      const state = useCollectionStore.getState();
      
      expect(state.collections.length).toBe(1);
      expect(state.collections[0].name).toBe("Favorites");
      expect(state.collections[0].sortOrder).toBe(0);
      expect(state.collections[0].id).toBeDefined();
    });

    it("rejects empty names", () => {
      expect(() => {
        useCollectionStore.getState().createCollection("   ");
      }).toThrow("Collection name cannot be empty");
    });

    it("rejects duplicate names case-insensitively", () => {
      useCollectionStore.getState().createCollection("Favorites");
      
      expect(() => {
        useCollectionStore.getState().createCollection("favorites");
      }).toThrow("Collection name already exists");
    });

    it("renames a collection successfully and updates updatedAt", () => {
      useCollectionStore.getState().createCollection("Old Name");
      const collection = useCollectionStore.getState().collections[0];
      const initialUpdatedAt = collection.updatedAt;

      // Small delay to ensure updatedAt differs
      vi.useFakeTimers();
      try {
        vi.advanceTimersByTime(100);

        useCollectionStore.getState().renameCollection(collection.id, "New Name");
        const updatedCollection = useCollectionStore.getState().collections[0];

        expect(updatedCollection.name).toBe("New Name");
        expect(new Date(updatedCollection.updatedAt).getTime()).toBeGreaterThanOrEqual(new Date(initialUpdatedAt).getTime());
      } finally {
        vi.useRealTimers();
      }
    });

    it("reorders collections correctly", () => {
      useCollectionStore.getState().createCollection("A");
      useCollectionStore.getState().createCollection("B");
      useCollectionStore.getState().createCollection("C");
      
      const ids = useCollectionStore.getState().collections.map(c => c.id);
      
      // Reverse order: C, B, A
      useCollectionStore.getState().reorderCollections([ids[2], ids[1], ids[0]]);
      
      const newOrder = useCollectionStore.getState().collections;
      expect(newOrder[0].id).toBe(ids[2]);
      expect(newOrder[1].id).toBe(ids[1]);
      expect(newOrder[2].id).toBe(ids[0]);
    });
  });

  describe("Memberships", () => {
    it("adds manga to collection and does not duplicate", () => {
      useCollectionStore.getState().createCollection("Favs");
      const cId = useCollectionStore.getState().collections[0].id;

      useCollectionStore.getState().addMangaToCollection("src::manga1", cId);
      expect(useCollectionStore.getState().membershipsByManga["src::manga1"]).toEqual([cId]);

      // Add again
      useCollectionStore.getState().addMangaToCollection("src::manga1", cId);
      expect(useCollectionStore.getState().membershipsByManga["src::manga1"]).toEqual([cId]);
    });

    it("allows a manga to be in multiple collections", () => {
      useCollectionStore.getState().createCollection("A");
      useCollectionStore.getState().createCollection("B");
      const cIdA = useCollectionStore.getState().collections[0].id;
      const cIdB = useCollectionStore.getState().collections[1].id;

      useCollectionStore.getState().addMangaToCollection("src::manga1", cIdA);
      useCollectionStore.getState().addMangaToCollection("src::manga1", cIdB);

      expect(useCollectionStore.getState().membershipsByManga["src::manga1"]).toEqual([cIdA, cIdB]);
    });

    it("removes manga from collection completely", () => {
      useCollectionStore.getState().createCollection("A");
      const cId = useCollectionStore.getState().collections[0].id;
      
      useCollectionStore.getState().addMangaToCollection("src::manga1", cId);
      useCollectionStore.getState().removeMangaFromCollection("src::manga1", cId);

      expect(useCollectionStore.getState().membershipsByManga["src::manga1"]).toBeUndefined();
    });

    it("deleting a collection cleans up all memberships", () => {
      useCollectionStore.getState().createCollection("A");
      useCollectionStore.getState().createCollection("B");
      const cIdA = useCollectionStore.getState().collections[0].id;
      const cIdB = useCollectionStore.getState().collections[1].id;

      useCollectionStore.getState().addMangaToCollection("src::manga1", cIdA);
      useCollectionStore.getState().addMangaToCollection("src::manga1", cIdB);
      useCollectionStore.getState().addMangaToCollection("src::manga2", cIdA);

      useCollectionStore.getState().deleteCollection(cIdA);

      const memberships = useCollectionStore.getState().membershipsByManga;
      expect(memberships["src::manga1"]).toEqual([cIdB]);
      expect(memberships["src::manga2"]).toBeUndefined();
    });
  });

  describe("Reading Status", () => {
    it("sets and clears reading status", () => {
      useCollectionStore.getState().setReadingStatus("src::manga1", "reading");
      expect(useCollectionStore.getState().readingStatusByManga["src::manga1"]).toBe("reading");

      // Replace status
      useCollectionStore.getState().setReadingStatus("src::manga1", "completed");
      expect(useCollectionStore.getState().readingStatusByManga["src::manga1"]).toBe("completed");

      // Clear
      useCollectionStore.getState().clearReadingStatus("src::manga1");
      expect(useCollectionStore.getState().readingStatusByManga["src::manga1"]).toBeUndefined();
    });

    it("preserves device-only imported manga memberships and reading status across clean syncWithCloud pulls", () => {
      const uid = "uid-imported-sync";
      localStorage.clear();
      setLocalDataOwnerUid(uid);
      try {
        protectImportedRows(uid, { library: ["guest-comic"], history: [], preferences: [] });
        useCollectionStore.setState({
          collections: [{ id: "c1", name: "Keep", createdAt: "t", updatedAt: "t", sortOrder: 0 }],
          membershipsByManga: { "guest-comic": ["c1", "deleted-col"], "cloud-old": ["c1"] },
          readingStatusByManga: { "guest-comic": "reading", "cloud-old": "dropped" },
          collectionsDirty: false,
          pendingCollectionOps: [],
        });

        useCollectionStore.getState().syncWithCloud(
          [
            { id: "c1", name: "Keep", createdAt: "t", updatedAt: "t", sortOrder: 0 },
            { id: "c2", name: "Cloud New", createdAt: "t2", updatedAt: "t2", sortOrder: 1 },
          ],
          { "cloud-new": ["c2"] },
          { "cloud-new": "completed" },
        );

        const state = useCollectionStore.getState();
        expect(state.collections.map(c => c.id)).toEqual(["c1", "c2"]);
        expect(state.membershipsByManga).toEqual({
          "guest-comic": ["c1"],
          "cloud-new": ["c2"],
        });
        expect(state.readingStatusByManga).toEqual({
          "guest-comic": "reading",
          "cloud-new": "completed",
        });
      } finally {
        clearLocalDataOwnerUid();
        localStorage.clear();
      }
    });
  });
});
