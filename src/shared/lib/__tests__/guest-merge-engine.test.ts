import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  computeMergeDiff,
  resolveMergedState,
  executeGuestMerge,
  fetchCloudSnapshot,
  GuestSnapshot,
  CloudSnapshot,
} from "../guest-merge-engine";
import { useLibraryStore, LibraryItem } from "@/shared/store/library-store";
import { useHistoryStore, HistoryItem } from "@/shared/store/history-store";
import { getLocalDataOwnerUid, clearLocalDataOwnerUid } from "@/shared/lib/local-data-owner";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { useCollectionStore } from "@/shared/store/collection-store";
import { switchLocalReadingOwner } from "../local-data-cleanup";

const mocks = vi.hoisted(() => ({
  metadata: { fromCache: false, hasPendingWrites: false },
  sourcePreferences: vi.fn(),
}));
vi.mock("../firebase", () => ({ initFirebase: async () => ({ auth: { currentUser: { uid: "owner" } }, db: {} }) }));
vi.mock("firebase/firestore", () => ({
  getDocsFromServer: async () => ({ metadata: mocks.metadata, forEach: () => undefined }),
  getDocFromServer: async () => ({ metadata: mocks.metadata, exists: () => false }),
  doc: vi.fn(), collection: vi.fn(), waitForPendingWrites: async () => undefined,
}));

vi.mock("@/shared/lib/canonical-preference-cloud", () => ({
  readCanonicalPreferredSources: vi.fn(async () => ({})),
}));
vi.mock("@/shared/lib/sync-utils", async importOriginal => ({
  ...await importOriginal<typeof import("@/shared/lib/sync-utils")>(),
  pullCustomCollections: async () => null,
  pullSourcePreferences: mocks.sourcePreferences,
}));

describe("GuestMergeEngine (Q64 Engine)", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    clearLocalDataOwnerUid();
    mocks.metadata = { fromCache: false, hasPendingWrites: false };
    mocks.sourcePreferences.mockResolvedValue(null);
    useSettingsStore.setState({ perTitleSourcePreferences: {} });
    useLibraryStore.setState({ items: {} });
    useHistoryStore.setState({ items: {} });
  });

  describe("computeMergeDiff", () => {
    it("accurately detects additions, deletions, and conflicts with Q52 resolution details", () => {
      const guest: GuestSnapshot = {
        library: {
          "manga-1": {
            id: "manga-1",
            title: "Solo Leveling",
            sourceId: "mangadex",
            mangaId: "sl-1",
            highestMilestoneIndex: 120,
            highestMilestoneChapterTitle: "Ch. 120",
            lastReadChapterTitle: "Ch. 120",
            updatedAt: "2026-10-20T10:00:00Z",
          } as LibraryItem,
          "manga-guest-only": {
            id: "manga-guest-only",
            title: "Guest Exclusive Manga",
            sourceId: "mangadex",
            mangaId: "gem-1",
            updatedAt: "2026-10-21T10:00:00Z",
          } as LibraryItem,
        },
        history: {
          "manga-1::ch-10": {
            sourceId: "mangadex",
            mangaId: "sl-1",
            mangaTitle: "Solo Leveling",
            chapterId: "ch-10",
            readAt: 1000,
          } as HistoryItem,
        },
      };

      const cloud: CloudSnapshot = {
        library: {
          "manga-1": {
            id: "manga-1",
            title: "Solo Leveling",
            sourceId: "mangadex",
            mangaId: "sl-1",
            highestMilestoneIndex: 80,
            highestMilestoneChapterTitle: "Ch. 80",
            lastReadChapterTitle: "Ch. 80",
            updatedAt: "2026-10-18T10:00:00Z",
          } as LibraryItem,
          "manga-cloud-only": {
            id: "manga-cloud-only",
            title: "Cloud Exclusive Manga",
            sourceId: "mangadex",
            mangaId: "cem-1",
            updatedAt: "2026-10-19T10:00:00Z",
          } as LibraryItem,
        },
        history: {},
      };

      const diff = computeMergeDiff(guest, cloud);

      expect(diff.hasGuestData).toBe(true);
      expect(diff.hasCloudData).toBe(true);
      expect(diff.guestOnlyLibrary).toHaveLength(1);
      expect(diff.guestOnlyLibrary[0].id).toBe("manga-guest-only");
      expect(diff.cloudOnlyLibrary).toHaveLength(1);
      expect(diff.cloudOnlyLibrary[0].id).toBe("manga-cloud-only");

      expect(diff.conflictingLibrary).toHaveLength(1);
      const conflict = diff.conflictingLibrary[0];
      expect(conflict.id).toBe("manga-1");
      expect(conflict.guestMilestoneIndex).toBe(120);
      expect(conflict.cloudMilestoneIndex).toBe(80);
      expect(conflict.resolvedMilestoneChapter).toBe("Ch. 120");
      expect(conflict.resolutionReason).toContain("Q52 dipertahankan");
    });
  });

  describe("resolveMergedState (Q52 & Q63 Contracts)", () => {
    it("preserves highest verified milestone index and chapter (Q52)", () => {
      const guest: GuestSnapshot = {
        library: {
          "manga-1": {
            id: "manga-1",
            title: "One Piece",
            sourceId: "mangadex",
            mangaId: "op-1",
            highestMilestoneIndex: 1100,
            highestMilestoneChapterId: "ch-1100",
            highestMilestoneChapterTitle: "Chapter 1100",
            lastReadChapterId: "ch-1100",
            lastReadAt: "2026-10-25T10:00:00Z",
            updatedAt: "2026-10-25T10:00:00Z",
          } as LibraryItem,
        },
        history: {},
      };

      const cloud: CloudSnapshot = {
        library: {
          "manga-1": {
            id: "manga-1",
            title: "One Piece",
            sourceId: "mangadex",
            mangaId: "op-1",
            highestMilestoneIndex: 1105,
            highestMilestoneChapterId: "ch-1105",
            highestMilestoneChapterTitle: "Chapter 1105",
            lastReadChapterId: "ch-1105",
            lastReadAt: "2026-10-26T10:00:00Z",
            updatedAt: "2026-10-26T10:00:00Z",
          } as LibraryItem,
        },
        history: {},
      };

      const resolved = resolveMergedState(guest, cloud);
      const item = resolved.library["manga-1"];

      expect(item.highestMilestoneIndex).toBe(1105);
      expect(item.highestMilestoneChapterTitle).toBe("Chapter 1105");
    });

    it("preserves independent chapter cursors for Reading History (Q63)", () => {
      const guest: GuestSnapshot = {
        library: {},
        history: {
          "src::manga::ch-1": {
            sourceId: "src",
            mangaId: "manga",
            mangaTitle: "Test Manga",
            chapterId: "ch-1",
            readAt: 1000,
            progressPercent: 100,
          } as HistoryItem,
          "src::manga::ch-2": {
            sourceId: "src",
            mangaId: "manga",
            mangaTitle: "Test Manga",
            chapterId: "ch-2",
            readAt: 2000,
            progressPercent: 50,
          } as HistoryItem,
        },
      };

      const cloud: CloudSnapshot = {
        library: {},
        history: {
          "src::manga::ch-2": {
            sourceId: "src",
            mangaId: "manga",
            mangaTitle: "Test Manga",
            chapterId: "ch-2",
            readAt: 1500, // older than guest
            progressPercent: 20,
          } as HistoryItem,
          "src::manga::ch-3": {
            sourceId: "src",
            mangaId: "manga",
            mangaTitle: "Test Manga",
            chapterId: "ch-3",
            readAt: 3000,
            progressPercent: 100,
          } as HistoryItem,
        },
      };

      const resolved = resolveMergedState(guest, cloud);

      // All 3 independent chapter cursors must exist!
      expect(Object.keys(resolved.history)).toHaveLength(3);
      expect(resolved.history["src::manga::ch-1"]).toBeDefined();
      expect(resolved.history["src::manga::ch-3"]).toBeDefined();

      // For ch-2, guest was read at 2000 vs cloud 1500, so guest progress (50%) wins
      expect(resolved.history["src::manga::ch-2"].readAt).toBe(2000);
      expect(resolved.history["src::manga::ch-2"].progressPercent).toBe(50);
    });

    it("respects cloud tombstones and prevents resurrection of deleted items", () => {
      const guest: GuestSnapshot = {
        library: {
          "manga-deleted": {
            id: "manga-deleted",
            title: "Deleted Manga",
            updatedAt: "2026-10-10T00:00:00Z",
          } as LibraryItem,
        },
        history: {},
      };

      const cloud: CloudSnapshot = {
        library: {},
        history: {},
        libraryTombstones: {
          "manga-deleted": {
            deletedAt: "2026-10-15T00:00:00Z", // deleted AFTER guest updatedAt
            _deleted: true,
          },
        },
      };

      const resolved = resolveMergedState(guest, cloud);
      expect(resolved.library["manga-deleted"]).toBeUndefined();
    });
  });

  describe("authoritative recovery reads", () => {
    it.each([
      { fromCache: true, hasPendingWrites: false },
      { fromCache: false, hasPendingWrites: true },
    ])("rejects unverifiable snapshots without adopting guest data: %j", async metadata => {
      const library = { local: { id: "local", title: "Guest" } as LibraryItem };
      useLibraryStore.setState({ items: library });
      const history = useHistoryStore.getState().items;
      mocks.metadata = metadata;
      await expect(executeGuestMerge({ uid: "owner", strategy: "cloud-replace", guestSnapshot: { library, history },
        cloudSnapshot: { library: {}, history: {} },
      })).rejects.toThrow(/cached or has unconfirmed writes/);
      expect(useLibraryStore.getState().items).toBe(library);
      expect(getLocalDataOwnerUid()).toBeNull();
    });

    it("replaces incoming pending preferences and clears collections missing from a confirmed cloud account", async () => {
      switchLocalReadingOwner("owner");
      useSourcePreferencesStore.setState({ disabledSources: ["old-local"], sourcePreferencesDirty: true });
      useCollectionStore.setState({ membershipsByManga: { "source::title": ["old-local"] }, collectionsDirty: true });
      switchLocalReadingOwner(null);
      mocks.sourcePreferences.mockResolvedValue({ disabledSources: ["verified-cloud"], hiddenFromHomeSources: [], policyVersion: 1 });
      const cloudSnapshot = await fetchCloudSnapshot("owner");
      const guestSnapshot = { library: useLibraryStore.getState().items, history: useHistoryStore.getState().items };

      const result = await executeGuestMerge({ uid: "owner", strategy: "cloud-replace", guestSnapshot, cloudSnapshot });

      expect(result.stats.actualCloudWrites).toBe(0);
      expect(useSourcePreferencesStore.getState()).toMatchObject({
        disabledSources: ["verified-cloud"], sourcePreferencesDirty: false,
      });
      expect(useCollectionStore.getState()).toMatchObject({
        membershipsByManga: {}, readingStatusByManga: {}, collectionsDirty: false,
      });
    });

    it("leaves guest ownership and data unchanged if backup cannot be written", async () => {
      const library = { local: { id: "local", title: "Guest" } as LibraryItem };
      useLibraryStore.setState({ items: library });
      const history = useHistoryStore.getState().items;
      const cloudSnapshot = await fetchCloudSnapshot("owner");
      const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw new Error("quota"); });
      try {
        await expect(executeGuestMerge({ uid: "owner", strategy: "merge", guestSnapshot: { library, history }, cloudSnapshot })).rejects.toThrow("quota");
      } finally {
        write.mockRestore();
      }
      expect(useLibraryStore.getState().items).toBe(library);
      expect(getLocalDataOwnerUid()).toBeNull();
    });
  });
});
