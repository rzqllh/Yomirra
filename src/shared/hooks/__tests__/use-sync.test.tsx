import { useGuestMergeStore } from "@/shared/store/guest-merge-store";
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSync } from "../use-sync";
import { pullLegacyLibraryData, pullSourcePreferences } from "@/shared/lib/sync-utils";
import { useSyncDiagnosticsStore } from "@/shared/store/sync-diagnostics-store";
import { initFirebase } from "@/shared/lib/firebase";
import { useLibraryStore } from "@/shared/store/library-store";
import { useHistoryStore } from "@/shared/store/history-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";

const mocks = vi.hoisted(() => ({
  user: { uid: "user-a" } as { uid: string } | null,
  snapshots: new Map<string, unknown>(),
  listeners: new Map<string, (snapshot: { docChanges: () => Array<{ type: string; doc: { id: string; data: () => unknown } }> }) => void>(),
  writes: [] as Array<{ path: string; data: unknown }>,
  getDocs: vi.fn(),
  deleteLibraryItem: vi.fn(),
  deleteHistoryItem: vi.fn(),
  firestore: {
    collection: vi.fn((_db, path: string) => ({ path })),
    doc: vi.fn((_db, path: string, id?: string) => ({ path: id ? `${path}/${id}` : path })),
    getDocs: vi.fn(),
    onSnapshot: vi.fn((reference, onNext) => {
      mocks.listeners.set(reference.path, onNext);
      return vi.fn();
    }),
    setDoc: vi.fn(),
    writeBatch: vi.fn(() => ({
      set: (reference: { path: string }, data: unknown) => { mocks.writes.push({ path: reference.path, data }); },
      commit: vi.fn(async (): Promise<void> => undefined),
    })),
  },
}));

vi.mock("@/shared/hooks/use-auth", () => ({
  useAuth: () => ({ user: mocks.user }),
}));

vi.mock("@/shared/lib/firebase", () => ({
  initFirebase: vi.fn(async () => ({ auth: { get currentUser() { return mocks.user; } }, db: { name: "db" } })),
}));

vi.mock("@/shared/lib/sync-utils", () => ({
  pullSourcePreferences: vi.fn(async () => null),
  pullLegacyLibraryData: vi.fn(async () => []),
  pullCustomCollections: vi.fn(async () => null),
  pushLibraryItem: vi.fn(async () => undefined),
  deleteLibraryItem: mocks.deleteLibraryItem,
  pushHistoryItem: vi.fn(async () => undefined),
  deleteHistoryItem: mocks.deleteHistoryItem,
  deleteMangaHistory: vi.fn(async () => undefined),
}));

// The canonical preference cloud domain is independently unit-tested. These
// sync tests fake its read/write boundary so a real Firestore doc() never
// receives the in-memory fake db from this suite.
vi.mock("@/shared/lib/canonical-preference-cloud", () => ({
  readCanonicalPreferredSources: vi.fn(async () => ({})),
  writeCanonicalPreferredSource: vi.fn(async () => undefined),
  decodeCanonicalPreferenceMap: vi.fn(() => ({})),
}));

vi.mock("@/shared/lib/firestore-runtime", () => ({
  loadFirestore: vi.fn(async () => mocks.firestore),
}));

const snapshot = (entries: Array<[string, Record<string, unknown>]>) => ({
  empty: entries.length === 0,
  forEach: (callback: (doc: { id: string; data: () => Record<string, unknown> }) => void) => {
    entries.forEach(([id, data]) => callback({ id, data: () => data }));
  },
});

const libraryItem = (updatedAt = "2026-10-07T00:00:00.000Z") => ({
  id: "saved-title",
  sourceId: "source",
  mangaId: "manga",
  title: "Title",
  addedAt: updatedAt,
  updatedAt,
});

const historyItem = (readAt = 1000) => ({
  sourceId: "source",
  mangaId: "manga",
  chapterId: "chapter",
  mangaTitle: "Title",
  readAt,
});

describe("useSync cloud correctness", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.user = { uid: "user-a" };
    mocks.snapshots.clear();
    mocks.listeners.clear();
    mocks.writes.length = 0;
    mocks.firestore.getDocs.mockImplementation(async (reference: { path: string }) =>
      mocks.snapshots.get(reference.path) ?? snapshot([]),
    );
    vi.mocked(initFirebase).mockResolvedValue({ auth: { get currentUser() { return mocks.user; } }, db: { name: "db" } } as never);
    vi.mocked(pullLegacyLibraryData).mockReset().mockResolvedValue([]);
    vi.mocked(pullSourcePreferences).mockReset().mockResolvedValue(null);
    mocks.firestore.writeBatch.mockReset().mockImplementation(() => ({
      set: (reference: { path: string }, data: unknown) => { mocks.writes.push({ path: reference.path, data }); },
      commit: vi.fn(async (): Promise<void> => undefined),
    }));
    localStorage.removeItem("yomirra-libraryV2-migrated:user-a");
    localStorage.removeItem("yomirra-libraryV2-migrated:user-b");
    localStorage.removeItem("yomirra-library-legacy-empty:user-a");
    localStorage.removeItem("yomirra-library-legacy-empty:user-b");
    localStorage.setItem("yomirra-libraryV2-migrated", "true");
    useLibraryStore.setState({ items: {} });
    useHistoryStore.setState({ items: {} });
    useGuestMergeStore.getState().cancelMergeReview();
  });

  it("retries a failed automatic full sync after a bounded delay", async () => {
    let attempts = 0;
    mocks.firestore.getDocs.mockImplementation(async (reference: { path: string }) => {
      if (reference.path === "users/user-a/libraryV2") {
        attempts++;
        if (attempts === 1) throw new Error("network unavailable");
      }
      return snapshot([]);
    });
    const random = vi.spyOn(Math, "random").mockReturnValue(0.5);
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const { unmount } = renderHook(() => useSync({ autoSync: true }));
      await waitFor(() => expect(attempts).toBe(2), { timeout: 4_000 });
      unmount();
    } finally {
      random.mockRestore();
      log.mockRestore();
    }
  });

  it("subscribes to canonical libraryV2 and applies remote tombstone and removed changes locally", async () => {
    const { result } = renderHook(() => useSync({ autoSync: true }));

    await waitFor(() => expect(mocks.listeners.has("users/user-a/libraryV2")).toBe(true));
    expect(mocks.listeners.has("users/user-a/library")).toBe(false);

    act(() => {
      useLibraryStore.setState({ items: { "saved-title": libraryItem() } });
      mocks.listeners.get("users/user-a/libraryV2")?.({
        docChanges: () => [{
          type: "modified",
          doc: { id: "saved-title", data: () => ({ ...libraryItem(), _deleted: true, deletedAt: "2026-10-08T00:00:00.000Z" }) },
        }],
      });
    });

    expect(useLibraryStore.getState().items).toEqual({});
    expect(mocks.deleteLibraryItem).not.toHaveBeenCalled();
    expect(result.current.isSyncing).toBe(false);

    act(() => {
      useLibraryStore.setState({ items: { "saved-title": libraryItem() } });
      mocks.listeners.get("users/user-a/libraryV2")?.({
        docChanges: () => [{ type: "removed", doc: { id: "saved-title", data: () => ({}) } }],
      });
    });
    expect(useLibraryStore.getState().items).toEqual({});
  });

  it("applies history tombstone and removed changes locally without deleting back to cloud", async () => {
    renderHook(() => useSync({ autoSync: true }));
    await waitFor(() => expect(mocks.listeners.has("users/user-a/history")).toBe(true));

    act(() => {
      useHistoryStore.setState({ items: { "source::manga::chapter": historyItem() } });
      mocks.listeners.get("users/user-a/history")?.({
        docChanges: () => [{
          type: "added",
          doc: { id: "source::manga::chapter", data: () => ({ ...historyItem(), _deleted: true, deletedAt: "2026-10-08T00:00:00.000Z" }) },
        }],
      });
    });
    expect(useHistoryStore.getState().items).toEqual({});
    expect(mocks.deleteHistoryItem).not.toHaveBeenCalled();

    act(() => {
      useHistoryStore.setState({ items: { "source::manga::chapter": historyItem() } });
      mocks.listeners.get("users/user-a/history")?.({
        docChanges: () => [{ type: "removed", doc: { id: "source::manga::chapter", data: () => ({}) } }],
      });
    });
    expect(useHistoryStore.getState().items).toEqual({});
  });

  it("does not create duplicate realtime listeners for manual account sync", async () => {
    renderHook(() => useSync({ autoSync: false }));
    await waitFor(() => expect(mocks.listeners.has("users/user-a/libraryV2")).toBe(true));
    const listenerCount = mocks.firestore.onSnapshot.mock.calls.length;
    renderHook(() => useSync({ autoSync: false, listenRealtime: false }));
    await act(async () => { await Promise.resolve(); });
    expect(mocks.firestore.onSnapshot.mock.calls.length).toBe(listenerCount);
  });

  it("does not write a direct item from a stale callback after account switch", async () => {
    const { result } = renderHook(() => useSync({ autoSync: false }));
    await waitFor(() => expect(mocks.listeners.has("users/user-a/libraryV2")).toBe(true));
    const { syncLibraryItem, syncHistoryItem } = result.current;
    mocks.user = { uid: "user-b" };
    await syncLibraryItem(libraryItem());
    await syncHistoryItem(historyItem());
    expect(mocks.firestore.setDoc).not.toHaveBeenCalled();
  });

  it("does not write a direct item while a guest merge review is active", async () => {
    const { result } = renderHook(() => useSync({ autoSync: false }));
    await waitFor(() => expect(mocks.listeners.has("users/user-a/libraryV2")).toBe(true));
    const { syncLibraryItem, syncHistoryItem } = result.current;
    act(() => useGuestMergeStore.getState().setMergeError({ user: { uid: "user-a" }, errorMessage: "fixture" }));
    await syncLibraryItem(libraryItem());
    await syncHistoryItem(historyItem());
    expect(mocks.firestore.setDoc).not.toHaveBeenCalled();
  });

  it("writes direct items only to the current authenticated account", async () => {
    const { result } = renderHook(() => useSync({ autoSync: false }));
    await waitFor(() => expect(mocks.listeners.has("users/user-a/libraryV2")).toBe(true));
    await result.current.syncLibraryItem(libraryItem());
    await result.current.syncHistoryItem(historyItem());
    expect(mocks.firestore.setDoc).toHaveBeenCalledTimes(2);
    expect(mocks.firestore.setDoc).toHaveBeenCalledWith({path:"users/user-a/libraryV2/saved-title"}, expect.objectContaining({title:"Title"}));
    expect(mocks.firestore.setDoc).toHaveBeenCalledWith({path:"users/user-a/history/source::manga::chapter"}, expect.objectContaining({readAt:1000}));
  });

  it("preserves an explicit source opt-in from a current-policy realtime snapshot", async () => {
    const previous = useSourcePreferencesStore.getState();
    try {
      renderHook(() => useSync({ autoSync: false }));
      await waitFor(() => expect(mocks.listeners.has("users/user-a/preferences/sources")).toBe(true));
      act(() => {
        mocks.listeners.get("users/user-a/preferences/sources")?.({
          exists: () => true,
          data: () => ({ disabledSources: ["komiku"], hiddenFromHomeSources: [], policyVersion: 1 }),
        } as never);
      });
      expect(useSourcePreferencesStore.getState().disabledSources).toEqual(["komiku"]);
    } finally {
      useSourcePreferencesStore.setState(previous);
    }
  });

  it("keeps a local source preference change made while the cloud pull is pending", async () => {
    let resolveCloudPreferences!: (preferences: {
      disabledSources: string[];
      hiddenFromHomeSources: string[];
      policyVersion: number;
    }) => void;
    vi.mocked(pullSourcePreferences).mockImplementation(() => new Promise((resolve) => {
      resolveCloudPreferences = resolve;
    }));
    useSourcePreferencesStore.setState({
      disabledSources: ["komiku"],
      hiddenFromHomeSources: [],
    });

    renderHook(() => useSync({ autoSync: true }));
    await waitFor(() => expect(pullSourcePreferences).toHaveBeenCalledOnce());

    act(() => {
      useSourcePreferencesStore.setState({
        disabledSources: ["komiku", "source-local-change"],
      });
    });
    resolveCloudPreferences({
      disabledSources: ["cloud-choice"],
      hiddenFromHomeSources: ["cloud-hidden"],
      policyVersion: 1,
    });

    await waitFor(() => expect(useSourcePreferencesStore.getState().disabledSources)
      .toEqual(["komiku", "source-local-change"]));
    expect(useSourcePreferencesStore.getState().hiddenFromHomeSources).toEqual([]);
  });

  it("ignores queued realtime changes from the old account before React can rerender", async () => {
    renderHook(() => useSync({ autoSync: false }));
    await waitFor(() => {
      expect(mocks.listeners.has("users/user-a/libraryV2")).toBe(true);
      expect(mocks.listeners.has("users/user-a/history")).toBe(true);
      expect(mocks.listeners.has("users/user-a/preferences/sources")).toBe(true);
    });

    // Firebase changes account immediately; the old hook closure/listeners
    // have not yet been cleaned up by React.
    mocks.user = { uid: "user-b" };
    act(() => {
      mocks.listeners.get("users/user-a/libraryV2")?.({
        docChanges: () => [{ type: "added", doc: {
          id: "saved-title", data: () => libraryItem(),
        } }],
      });
      mocks.listeners.get("users/user-a/history")?.({
        docChanges: () => [{ type: "added", doc: {
          id: "source::manga::chapter", data: () => historyItem(),
        } }],
      });
      mocks.listeners.get("users/user-a/preferences/sources")?.({
        exists: () => true,
        data: () => ({ disabledSources: ["source"], hiddenFromHomeSources: [] }),
      } as never);
    });

    expect(useLibraryStore.getState().items).toEqual({});
    expect(useHistoryStore.getState().items).toEqual({});
  });

  it("keeps a newer local library item when an older realtime tombstone arrives", async () => {
    renderHook(() => useSync({ autoSync: false }));
    await waitFor(() => expect(mocks.listeners.has("users/user-a/libraryV2")).toBe(true));
    const newerItem = libraryItem("2026-10-08T00:00:00.000Z");

    act(() => {
      useLibraryStore.setState({ items: { "saved-title": newerItem } });
      mocks.listeners.get("users/user-a/libraryV2")?.({
        docChanges: () => [{
          type: "modified",
          doc: { id: "saved-title", data: () => ({
            _deleted: true,
            deletedAt: "2026-10-07T00:00:00.000Z",
            id: "saved-title",
            sourceId: "source",
            mangaId: "manga",
          }) },
        }],
      });
    });

    expect(useLibraryStore.getState().items["saved-title"]).toEqual(newerItem);
  });

  it("keeps a newer re-add with a different saved title ID when a stale tombstone arrives", async () => {
    renderHook(() => useSync({ autoSync: false }));
    await waitFor(() => expect(mocks.listeners.has("users/user-a/libraryV2")).toBe(true));
    const readdedItem = { ...libraryItem("2026-10-08T00:00:00.000Z"), id: "new-saved-title" };

    act(() => {
      useLibraryStore.setState({ items: { "new-saved-title": readdedItem } });
      mocks.listeners.get("users/user-a/libraryV2")?.({
        docChanges: () => [{
          type: "modified",
          doc: { id: "old-saved-title", data: () => ({
            _deleted: true,
            deletedAt: "2026-10-07T00:00:00.000Z",
            id: "old-saved-title",
            sourceId: "source",
            mangaId: "manga",
          }) },
        }],
      });
    });

    expect(useLibraryStore.getState().items["new-saved-title"]).toEqual(readdedItem);
  });

  it("keeps newer local history progress when an older realtime tombstone arrives", async () => {
    renderHook(() => useSync({ autoSync: false }));
    await waitFor(() => expect(mocks.listeners.has("users/user-a/history")).toBe(true));
    const newerItem = historyItem(2000);

    act(() => {
      useHistoryStore.setState({ items: { "source::manga::chapter": newerItem } });
      mocks.listeners.get("users/user-a/history")?.({
        docChanges: () => [{
          type: "modified",
          doc: { id: "source::manga::chapter", data: () => ({
            _deleted: true,
            deletedAt: 1000,
            sourceId: "source",
            mangaId: "manga",
            chapterId: "chapter",
          }) },
        }],
      });
    });

    expect(useHistoryStore.getState().items["source::manga::chapter"]).toEqual(newerItem);
  });

  it("lets a newer or equal remote tombstone remove stale local data instead of re-uploading it", async () => {
    mocks.snapshots.set("users/user-a/libraryV2", snapshot([[
      "saved-title", { ...libraryItem("2026-10-01T00:00:00.000Z"), _deleted: true, deletedAt: "2026-10-07T00:00:00.000Z" },
    ]]));
    useLibraryStore.setState({ items: { "saved-title": libraryItem("2026-10-07T00:00:00.000Z") } });
    const { result } = renderHook(() => useSync({ autoSync: false }));

    await act(async () => { await result.current.runFullSync(); });

    expect(useLibraryStore.getState().items).toEqual({});
    expect(mocks.writes).not.toContainEqual(expect.objectContaining({ path: "users/user-a/libraryV2/saved-title" }));
  });

  it("allows a newer local re-add and an offline-created item to overwrite or create canonical documents", async () => {
    mocks.snapshots.set("users/user-a/libraryV2", snapshot([[
      "saved-title", { ...libraryItem("2026-10-01T00:00:00.000Z"), _deleted: true, deletedAt: "2026-10-02T00:00:00.000Z" },
    ]]));
    useLibraryStore.setState({
      items: {
        "saved-title": libraryItem("2026-10-03T00:00:00.000Z"),
        "offline-title": { ...libraryItem("2026-10-03T00:00:00.000Z"), id: "offline-title", mangaId: "offline" },
      },
    });
    const { result } = renderHook(() => useSync({ autoSync: false }));

    await act(async () => { await result.current.runFullSync(); });

    expect(mocks.writes).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "users/user-a/libraryV2/saved-title", data: expect.objectContaining({ id: "saved-title" }) }),
      expect.objectContaining({ path: "users/user-a/libraryV2/offline-title" }),
    ]));
  });

  it("does not re-import stale legacy live records over a canonical tombstone by either ID or source identity", async () => {
    mocks.snapshots.set("users/user-a/libraryV2", snapshot([[
      "deleted-title", {
        _deleted: true,
        deletedAt: "2026-10-08T00:00:00.000Z",
        id: "deleted-title",
        sourceId: "source",
        mangaId: "manga",
      },
    ]]));
    mocks.snapshots.set("users/user-a/library", snapshot([
      ["deleted-title", { ...libraryItem("2026-10-07T00:00:00.000Z"), id: "deleted-title" }],
      ["legacy-alias", { ...libraryItem("2026-10-07T00:00:00.000Z"), id: "legacy-alias" }],
    ]));
    const { result } = renderHook(() => useSync({ autoSync: false }));

    await act(async () => { await result.current.runFullSync(); });

    expect(mocks.writes).not.toContainEqual(expect.objectContaining({ path: "users/user-a/libraryV2/deleted-title" }));
    expect(mocks.writes).not.toContainEqual(expect.objectContaining({ path: "users/user-a/libraryV2/legacy-alias" }));
  });

  it("uses the newest matching canonical tombstone when importing legacy records", async () => {
    mocks.snapshots.set("users/user-a/libraryV2", snapshot([
      ["old-tombstone", {
        _deleted: true,
        deletedAt: "2026-10-01T00:00:00.000Z",
        id: "old-tombstone",
        sourceId: "source",
        mangaId: "manga",
      }],
      ["new-tombstone", {
        _deleted: true,
        deletedAt: "2026-10-09T00:00:00.000Z",
        id: "new-tombstone",
        sourceId: "source",
        mangaId: "manga",
      }],
    ]));
    mocks.snapshots.set("users/user-a/library", snapshot([[
      "legacy-alias", { ...libraryItem("2026-10-08T00:00:00.000Z"), id: "legacy-alias" },
    ]]));
    const { result } = renderHook(() => useSync({ autoSync: false }));

    await act(async () => { await result.current.runFullSync(); });

    expect(mocks.writes).not.toContainEqual(expect.objectContaining({ path: "users/user-a/libraryV2/legacy-alias" }));
  });

  it("removes stale local history when a newer history tombstone is found during full sync", async () => {
    mocks.snapshots.set("users/user-a/history", snapshot([[
      "source::manga::chapter", {
        _deleted: true,
        deletedAt: 2000,
        sourceId: "source",
        mangaId: "manga",
        chapterId: "chapter",
      },
    ]]));
    useHistoryStore.setState({ items: { "source::manga::chapter": historyItem(1000) } });
    const { result } = renderHook(() => useSync({ autoSync: false }));

    await act(async () => { await result.current.runFullSync(); });

    expect(useHistoryStore.getState().items).toEqual({});
    expect(mocks.writes).not.toContainEqual(expect.objectContaining({ path: "users/user-a/history/source::manga::chapter" }));
  });

  it("writes newer local history progress over an older history tombstone during full sync", async () => {
    mocks.snapshots.set("users/user-a/history", snapshot([[
      "source::manga::chapter", {
        _deleted: true,
        deletedAt: 1000,
        sourceId: "source",
        mangaId: "manga",
        chapterId: "chapter",
      },
    ]]));
    useHistoryStore.setState({ items: { "source::manga::chapter": historyItem(2000) } });
    const { result } = renderHook(() => useSync({ autoSync: false }));

    await act(async () => { await result.current.runFullSync(); });

    expect(mocks.writes).toContainEqual(expect.objectContaining({
      path: "users/user-a/history/source::manga::chapter",
      data: expect.objectContaining({ readAt: 2000 }),
    }));
  });

  it("coalesces overlapping work, retries after failure, and uses state current at invocation time", async () => {
    let rejectFirst: ((error: Error) => void) | undefined;
    mocks.firestore.getDocs.mockImplementationOnce(() => new Promise((_, reject) => { rejectFirst = reject; }));
    const { result } = renderHook(() => useSync({ autoSync: false }));
    useLibraryStore.setState({ items: { "saved-title": libraryItem() } });

    let first: Promise<void>;
    let second: Promise<void>;
    act(() => {
      first = result.current.runFullSync();
      second = result.current.runFullSync();
    });
    expect(first!).toBe(second!);
    await waitFor(() => expect(rejectFirst).toBeTypeOf("function"));
    await act(async () => {
      rejectFirst!(new Error("offline"));
      await expect(first!).rejects.toThrow("offline");
    });

    await act(async () => { await result.current.runFullSync(); });
    expect(mocks.writes).toContainEqual(expect.objectContaining({ path: "users/user-a/libraryV2/saved-title" }));
  });

  it("keeps every hook caller in the syncing state while sharing one UID operation", async () => {
    let resolveLibrary: ((value: ReturnType<typeof snapshot>) => void) | undefined;
    mocks.firestore.getDocs.mockImplementation((reference: { path: string }) => {
      if (reference.path === "users/user-a/libraryV2") {
        return new Promise((resolve) => { resolveLibrary = resolve; });
      }
      return Promise.resolve(snapshot([]));
    });
    const first = renderHook(() => useSync({ autoSync: false }));
    const second = renderHook(() => useSync({ autoSync: false }));

    let firstOperation: Promise<void>;
    let secondOperation: Promise<void>;
    act(() => {
      firstOperation = first.result.current.runFullSync();
      secondOperation = second.result.current.runFullSync();
    });

    const sharedOperation = firstOperation! === secondOperation!;
    const firstWasSyncing = first.result.current.isSyncing;
    const secondWasSyncing = second.result.current.isSyncing;

    await waitFor(() => expect(resolveLibrary).toBeTypeOf("function"));
    await act(async () => { resolveLibrary!(snapshot([])); await firstOperation!; });
    expect(sharedOperation).toBe(true);
    expect(firstWasSyncing).toBe(true);
    expect(secondWasSyncing).toBe(true);
    expect(first.result.current.isSyncing).toBe(false);
    expect(second.result.current.isSyncing).toBe(false);
  });

  it("reads the current store state for an online retry", async () => {
    const { result } = renderHook(() => useSync({ autoSync: true }));
    await waitFor(() => expect(mocks.firestore.getDocs).toHaveBeenCalledWith(
      expect.objectContaining({ path: "users/user-a/libraryV2" }),
    ));
    await waitFor(() => expect(result.current.isSyncing).toBe(false));
    mocks.writes.length = 0;
    useLibraryStore.setState({ items: { "saved-title": libraryItem() } });

    act(() => { window.dispatchEvent(new Event("online")); });

    await waitFor(() => expect(mocks.writes).toContainEqual(expect.objectContaining({
      path: "users/user-a/libraryV2/saved-title",
    })));
  });

  it("starts an initial sync for a directly changed UID without applying the prior user's result", async () => {
    let resolveFirstLibrary: ((value: ReturnType<typeof snapshot>) => void) | undefined;
    mocks.firestore.getDocs.mockImplementation((reference: { path: string }) => {
      if (reference.path === "users/user-a/libraryV2") {
        return new Promise((resolve) => { resolveFirstLibrary = resolve; });
      }
      return Promise.resolve(snapshot([]));
    });
    const { rerender } = renderHook(() => useSync({ autoSync: true }));
    await waitFor(() => expect(resolveFirstLibrary).toBeTypeOf("function"));

    mocks.user = { uid: "user-b" };
    rerender();
    await waitFor(() => expect(mocks.firestore.getDocs).toHaveBeenCalledWith(expect.objectContaining({ path: "users/user-b/libraryV2" })));
    act(() => resolveFirstLibrary!(snapshot([["saved-title", libraryItem("2026-10-08T00:00:00.000Z")]])));

    await waitFor(() => expect(useLibraryStore.getState().items).toEqual({}));
  });

  it("does not clear a new UID's syncing state when the prior UID operation finishes", async () => {
    let resolveUserA: ((value: ReturnType<typeof snapshot>) => void) | undefined;
    let resolveUserB: ((value: ReturnType<typeof snapshot>) => void) | undefined;
    mocks.firestore.getDocs.mockImplementation((reference: { path: string }) => {
      if (reference.path === "users/user-a/libraryV2") {
        return new Promise((resolve) => { resolveUserA = resolve; });
      }
      if (reference.path === "users/user-b/libraryV2") {
        return new Promise((resolve) => { resolveUserB = resolve; });
      }
      return Promise.resolve(snapshot([]));
    });
    const { result, rerender } = renderHook(() => useSync({ autoSync: true }));
    await waitFor(() => expect(resolveUserA).toBeTypeOf("function"));

    mocks.user = { uid: "user-b" };
    rerender();
    await waitFor(() => expect(resolveUserB).toBeTypeOf("function"));
    expect(result.current.isSyncing).toBe(true);

    await act(async () => { resolveUserA!(snapshot([])); });
    expect(result.current.isSyncing).toBe(true);

    await act(async () => { resolveUserB!(snapshot([])); });
    await waitFor(() => expect(result.current.isSyncing).toBe(false));
  });

  it("rejects manual sync when its Firestore batch commit fails", async () => {
    mocks.firestore.writeBatch.mockImplementationOnce(() => ({
      set: (reference: { path: string }, data: unknown) => { mocks.writes.push({ path: reference.path, data }); },
      commit: vi.fn(async () => { throw new Error("write failed"); }),
    }));
    useLibraryStore.setState({ items: { "saved-title": libraryItem() } });
    const { result } = renderHook(() => useSync({ autoSync: false }));

    await act(async () => {
      await expect(result.current.runFullSync()).rejects.toThrow("write failed");
    });
  });

  it("rejects manual sync when Firebase is unavailable", async () => {
    vi.mocked(initFirebase).mockResolvedValue({ db: null } as never);
    const { result } = renderHook(() => useSync({ autoSync: false }));

    await act(async () => {
      await expect(result.current.runFullSync()).rejects.toThrow(/Firebase/i);
    });
  });
  it("rejects unauthenticated manual sync before starting diagnostics", async () => {
    mocks.user = null;
    const started = vi.spyOn(useSyncDiagnosticsStore.getState(), "recordSyncStart");
    const { result } = renderHook(() => useSync({ autoSync: false }));
    await expect(result.current.runFullSync()).rejects.toThrow(/authenticated/);
    expect(started).not.toHaveBeenCalled();
    started.mockRestore();
  });

  it("rejects full sync without Firebase auth", async () => {
    vi.mocked(initFirebase).mockResolvedValue({ auth: null, db: {} } as never);
    const { result } = renderHook(() => useSync({ autoSync: false }));
    await expect(result.current.runFullSync()).rejects.toThrow(/authenticated/);
  });

  it("ignores the old global marker and marks only the initiating account after migration", async () => {
    mocks.user = { uid: "user-b" };
    localStorage.setItem("yomirra-libraryV2-migrated:user-a", "true");
    vi.mocked(pullLegacyLibraryData).mockResolvedValue([{ ...libraryItem(), id: "legacy" }]);
    const { result } = renderHook(() => useSync({ autoSync: false }));
    await act(async () => { await result.current.runFullSync(); });
    expect(pullLegacyLibraryData).toHaveBeenCalledWith({ strict: true, expectedUid: "user-b" });
    expect(mocks.writes).toContainEqual(expect.objectContaining({ path: "users/user-b/libraryV2/legacy" }));
    expect(localStorage.getItem("yomirra-libraryV2-migrated:user-b")).toBe("true");
  });

  it("reconciles legacy-only titles alongside canonical data while retaining deduplication and tombstones", async () => {
    mocks.snapshots.set("users/user-a/libraryV2", snapshot([
      ["canonical", { ...libraryItem(), id: "canonical" }],
      ["dead", { ...libraryItem(), id: "dead", mangaId: "dead", _deleted: true, deletedAt: "2026-10-08" }],
    ]));
    mocks.snapshots.set("users/user-a/library", snapshot([
      ["alias", { ...libraryItem(), id: "alias" }],
      ["fresh", { ...libraryItem(), id: "fresh", mangaId: "fresh" }],
      ["dead", { ...libraryItem(), id: "dead", mangaId: "dead" }],
    ]));
    const { result } = renderHook(() => useSync({ autoSync: false }));
    await act(async () => { await result.current.runFullSync(); });
    expect(mocks.writes.map(write => write.path)).toEqual(["users/user-a/libraryV2/fresh"]);
    expect(localStorage.getItem("yomirra-libraryV2-migrated:user-a")).toBe("true");
  });

  it("folds alternate cloud bookmarks and keeps retired aliases from resurrecting a deleted work", async () => {
    const canonicalWorkId = 'tracker:["anilist","123","manga"]';
    const anchor = { ...libraryItem(), id: "anchor", canonicalWorkId };
    const alternate = { ...libraryItem("2026-10-08"), id: "retired", sourceId: "other", canonicalWorkId };
    const path = "users/user-a/libraryV2";
    mocks.snapshots.set(path, snapshot([[anchor.id, anchor], [alternate.id, alternate]]));
    const { result } = renderHook(() => useSync({ autoSync: false }));

    await act(async () => { await result.current.runFullSync(); });
    expect(Object.keys(useLibraryStore.getState().items)).toEqual(["anchor"]);
    expect(useLibraryStore.getState().getLibraryItemById("retired")?.id).toBe("anchor");
    expect(mocks.writes).toContainEqual({
      path: `${path}/retired`,
      data: expect.objectContaining({ _compacted: true, mergedInto: "anchor" }),
    });

    useLibraryStore.setState({ items: { [alternate.id]: alternate } });
    mocks.writes.length = 0;
    mocks.snapshots.set(path, snapshot([
      ["anchor", { _deleted: true, deletedAt: "2026-10-10" }],
      ["retired", { _deleted: true, _compacted: true, mergedInto: "anchor", deletedAt: "2026-10-08" }],
    ]));
    await act(async () => { await result.current.runFullSync(); });
    expect(useLibraryStore.getState().items).toEqual({});
    expect(mocks.writes).toEqual([]);
  });

  it("does not import pending legacy results after an account switch", async () => {
    let release!: (items: ReturnType<typeof libraryItem>[]) => void;
    vi.mocked(pullLegacyLibraryData).mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const { result, rerender } = renderHook(() => useSync({ autoSync: false }));
    const pending = result.current.runFullSync();
    await waitFor(() => expect(release).toBeTypeOf("function"));
    mocks.user = { uid: "user-b" };
    rerender();
    await act(async () => { release([libraryItem()]); await pending; });
    expect(useLibraryStore.getState().items).toEqual({});
    expect(mocks.writes).toEqual([]);
    expect(localStorage.getItem("yomirra-libraryV2-migrated:user-a")).toBeNull();
  });

  const manyLibraryItems = () => Object.fromEntries(Array.from({ length: 901 }, (_, index) => [
    `title-${index}`, { ...libraryItem(), id: `title-${index}`, mangaId: `manga-${index}` },
  ]));
  const stagedBatches = (commit: (index: number) => Promise<void>) => {
    const batches: Array<{ writes: unknown[]; commit: ReturnType<typeof vi.fn> }> = [];
    mocks.firestore.writeBatch.mockImplementation(() => {
      const index = batches.length;
      const batch = { writes: [] as unknown[], set: (_reference: unknown, data: unknown) => { batch.writes.push(data); }, commit: vi.fn(() => commit(index)) };
      batches.push(batch);
      return batch;
    });
    return batches;
  };

  it("waits for sequential 450/450/1 commits before writing migration completion", async () => {
    const releases: Array<() => void> = [];
    const batches = stagedBatches(() => new Promise(resolve => { releases.push(resolve); }));
    useLibraryStore.setState({ items: manyLibraryItems() });
    const { result } = renderHook(() => useSync({ autoSync: false }));
    const pending = result.current.runFullSync();
    await waitFor(() => expect(releases).toHaveLength(1));
    expect(batches.filter(batch => batch.commit.mock.calls.length).map(batch => batch.writes.length)).toEqual([450]);
    expect(localStorage.getItem("yomirra-libraryV2-migrated:user-a")).toBeNull();
    releases[0]();
    await waitFor(() => expect(releases).toHaveLength(2));
    expect(batches[2].commit).not.toHaveBeenCalled();
    releases[1]();
    await waitFor(() => expect(releases).toHaveLength(3));
    expect(localStorage.getItem("yomirra-libraryV2-migrated:user-a")).toBeNull();
    await act(async () => { releases[2](); await pending; });
    expect(batches.filter(batch => batch.commit.mock.calls.length).map(batch => batch.writes.length)).toEqual([450, 450, 1]);
    expect(localStorage.getItem("yomirra-libraryV2-migrated:user-a")).toBe("true");
  });

  it.each([0, 1])("stops later commits after batch %i fails and retries with a fresh operation", async (failAt) => {
    let fail = true;
    const batches = stagedBatches(async index => { if (fail && index === failAt) throw new Error("quota"); });
    useLibraryStore.setState({ items: manyLibraryItems() });
    const { result } = renderHook(() => useSync({ autoSync: false }));
    const failed = result.current.runFullSync();
    expect(result.current.runFullSync()).toBe(failed);
    await act(async () => { await expect(failed).rejects.toThrow("quota"); });
    expect(batches.reduce((count, batch) => count + batch.commit.mock.calls.length, 0)).toBe(failAt + 1);
    expect(localStorage.getItem("yomirra-libraryV2-migrated:user-a")).toBeNull();
    fail = false;
    const retry = result.current.runFullSync();
    expect(retry).not.toBe(failed);
    await act(async () => { await retry; });
    expect(localStorage.getItem("yomirra-libraryV2-migrated:user-a")).toBe("true");
  });

  it("does not start staged writes when a later required history read fails", async () => {
    const batches = stagedBatches(async () => undefined);
    mocks.firestore.getDocs.mockImplementation(async (reference: { path: string }) => {
      if (reference.path.endsWith("/history")) throw new Error("history unavailable");
      return snapshot([]);
    });
    vi.mocked(pullLegacyLibraryData).mockResolvedValue(Object.values(manyLibraryItems()));
    const { result } = renderHook(() => useSync({ autoSync: false }));
    await act(async () => { await expect(result.current.runFullSync()).rejects.toThrow("history unavailable"); });
    expect(batches.every(batch => batch.commit.mock.calls.length === 0)).toBe(true);
    expect(localStorage.getItem("yomirra-libraryV2-migrated:user-a")).toBeNull();
  });

  it("preserves newer local progress when a pending cloud commit fails", async () => {
    let reject!: (error: Error) => void;
    stagedBatches(() => new Promise((_resolve, rejectCommit) => { reject = rejectCommit; }));
    useHistoryStore.setState({ items: { "source::manga::chapter": historyItem(1000) } });
    const { result } = renderHook(() => useSync({ autoSync: false }));
    const pending = result.current.runFullSync();
    const rejected = expect(pending).rejects.toThrow("offline");
    await waitFor(() => expect(reject).toBeTypeOf("function"));
    act(() => { useHistoryStore.setState({ items: { "source::manga::chapter": { ...historyItem(2000), pageIndex: 9 } } }); });
    await act(async () => { reject(new Error("offline")); await rejected; });
    expect(useHistoryStore.getState().items["source::manga::chapter"]).toEqual(expect.objectContaining({ readAt: 2000, pageIndex: 9 }));
  });

  it("does not mark completion after the final commit changes auth before React rerenders", async () => {
    stagedBatches(async () => { mocks.user = { uid: "user-b" }; });
    useLibraryStore.setState({ items: { "saved-title": libraryItem() } });
    const committed = vi.spyOn(useSyncDiagnosticsStore.getState(), "recordSuccessfulCommit");
    const { result } = renderHook(() => useSync({ autoSync: false }));
    await act(async () => { await result.current.runFullSync(); });
    expect(localStorage.getItem("yomirra-libraryV2-migrated:user-a")).toBeNull();
    expect(committed).not.toHaveBeenCalled();
    committed.mockRestore();
  });

  it.each([false, true])("stops later commits on an account switch while the first is pending (rerender=%s)", async (shouldRerender) => {
    let release!: () => void;
    const batches = stagedBatches(index => index === 0 ? new Promise(resolve => { release = resolve; }) : Promise.resolve());
    useLibraryStore.setState({ items: manyLibraryItems() });
    const committed = vi.spyOn(useSyncDiagnosticsStore.getState(), "recordSuccessfulCommit");
    const { result, rerender } = renderHook(() => useSync({ autoSync: false }));
    const pending = result.current.runFullSync();
    await waitFor(() => expect(release).toBeTypeOf("function"));
    mocks.user = { uid: "user-b" };
    if (shouldRerender) rerender();
    await act(async () => { release(); await pending; });
    expect(batches.reduce((count, batch) => count + batch.commit.mock.calls.length, 0)).toBe(1);
    expect(localStorage.getItem("yomirra-libraryV2-migrated:user-a")).toBeNull();
    expect(committed).not.toHaveBeenCalled();
    committed.mockRestore();
  });

  it("blocks manual sync, auto-sync, and realtime listeners when guest merge is pending or errored", async () => {
    useGuestMergeStore.getState().startMergeReview({
      user: { uid: "user-a" },
      guestSnapshot: { library: {}, history: {} },
      cloudSnapshot: { library: {}, history: {} },
      diff: {
        hasGuestData: false,
        hasCloudData: false,
        guestOnlyLibrary: [],
        cloudOnlyLibrary: [],
        conflictingLibrary: [],
        guestOnlyHistoryCount: 0,
        cloudOnlyHistoryCount: 0,
        conflictingHistoryCount: 0,
        totalMergedLibraryCount: 0,
        totalMergedHistoryCount: 0,
      },
    });

    const { result, rerender } = renderHook(() => useSync({ autoSync: true }));

    // Manual sync must reject!
    await act(async () => {
      await expect(result.current.runFullSync()).rejects.toThrow(/blocked while guest merge review is active/i);
    });

    // Realtime listeners must NOT have been attached for user-a!
    expect(mocks.listeners.has("users/user-a/libraryV2")).toBe(false);
    expect(mocks.listeners.has("users/user-a/history")).toBe(false);

    // Cancel merge review -> sync is unblocked
    act(() => {
      useGuestMergeStore.getState().cancelMergeReview();
    });
    rerender();

    await waitFor(() => {
      expect(mocks.listeners.has("users/user-a/libraryV2")).toBe(true);
    });
  });
  it("compacts cloud overflow while retaining the latest visit without inventing a verified milestone", async () => {
    const entries: Array<[string, Record<string, unknown>]> = Array.from({ length: 600 }, (_, index) => [
      `source::manga::ch-${index}`, { ...historyItem(index + 1), chapterId: `ch-${index}`, chapterNumber: index },
    ]);
    mocks.snapshots.set("users/user-a/history", snapshot(entries));
    const { result } = renderHook(() => useSync({ autoSync: false }));
    await act(async () => { await result.current.runFullSync(); });
    const retained = Object.values(useHistoryStore.getState().items);
    expect(retained.filter(item => !item.isCompact)).toHaveLength(512);
    // The imported records contain chapter numbers but no measured page progress
    // or pinned Library milestone: chapter 599 is a visit, not verified reading.
    expect(useHistoryStore.getState().getLatestForManga("source", "manga")?.chapterNumber).toBe(599);
    expect(useHistoryStore.getState().getContinueReading()[0]?.chapterNumber).toBe(599);
    expect(useHistoryStore.getState().getHighestMilestoneForManga("source", "manga")).toBeUndefined();
    const markers = mocks.writes.filter(write => (write.data as Record<string, unknown>)._compacted);
    expect(markers).toHaveLength(88);
    expect(markers.every(write => !(write.data as Record<string, unknown>)._deleted)).toBe(true);
  });

  it("does not resurrect compacted history but permits an explicit newer read", async () => {
    mocks.snapshots.set("users/user-a/history", snapshot([["source::manga::chapter", {
      _compacted: true, deletedAt: 2000, sourceId: "source", mangaId: "manga", chapterId: "chapter",
    }]]));
    useHistoryStore.setState({ items: { "source::manga::chapter": historyItem(1000) } });
    const { result } = renderHook(() => useSync({ autoSync: false }));
    await act(async () => { await result.current.runFullSync(); });
    expect(useHistoryStore.getState().items).toEqual({});
    useHistoryStore.setState({ items: { "source::manga::chapter": historyItem(3000) } });
    await act(async () => { await result.current.runFullSync(); });
    expect(mocks.writes).toContainEqual(expect.objectContaining({ data: expect.objectContaining({ readAt: 3000 }) }));
  });

  it("does not rewrite unchanged cloud history when field order differs", async () => {
    mocks.snapshots.set("users/user-a/history", snapshot([["source::manga::chapter", {
      readAt: 1000, mangaTitle: "Title", chapterId: "chapter", mangaId: "manga", sourceId: "source",
    }]]));
    const { result } = renderHook(() => useSync({ autoSync: false }));
    await act(async () => { await result.current.runFullSync(); });
    expect(mocks.writes.filter(write => write.path.includes("/history/"))).toHaveLength(0);
  });

  it("skips legacy library scan on subsequent syncs once migration and empty legacy scan are confirmed", async () => {
    mocks.snapshots.set("users/user-a/libraryV2", snapshot([
      ["saved-title", libraryItem()],
    ]));
    mocks.snapshots.set("users/user-a/library", snapshot([]));
    const { result } = renderHook(() => useSync({ autoSync: false }));

    await act(async () => { await result.current.runFullSync(); });
    expect(mocks.firestore.getDocs).toHaveBeenCalledWith(
      expect.objectContaining({ path: "users/user-a/library" }),
    );
    expect(localStorage.getItem("yomirra-libraryV2-migrated:user-a")).toBe("true");
    expect(localStorage.getItem("yomirra-library-legacy-empty:user-a")).toBe("true");

    mocks.firestore.getDocs.mockClear();
    await act(async () => { await result.current.runFullSync(); });
    expect(mocks.firestore.getDocs).toHaveBeenCalledWith(
      expect.objectContaining({ path: "users/user-a/libraryV2" }),
    );
    expect(mocks.firestore.getDocs).not.toHaveBeenCalledWith(
      expect.objectContaining({ path: "users/user-a/library" }),
    );
  });

  it("still scans legacy library when migration is unconfirmed or legacy collection is non-empty", async () => {
    mocks.snapshots.set("users/user-a/libraryV2", snapshot([
      ["canonical", { ...libraryItem(), id: "canonical" }],
    ]));
    mocks.snapshots.set("users/user-a/library", snapshot([
      ["fresh", { ...libraryItem(), id: "fresh", mangaId: "fresh" }],
    ]));
    // Even if empty marker was stale, unmigrated account must still scan legacy
    localStorage.setItem("yomirra-library-legacy-empty:user-a", "true");
    const { result } = renderHook(() => useSync({ autoSync: false }));

    await act(async () => { await result.current.runFullSync(); });
    expect(mocks.firestore.getDocs).toHaveBeenCalledWith(
      expect.objectContaining({ path: "users/user-a/library" }),
    );
    expect(localStorage.getItem("yomirra-libraryV2-migrated:user-a")).toBe("true");
    expect(mocks.writes).toContainEqual(expect.objectContaining({ path: "users/user-a/libraryV2/fresh" }));

    // Non-empty legacy scan must NOT persist empty marker
    localStorage.removeItem("yomirra-library-legacy-empty:user-a");
    mocks.writes.length = 0;
    mocks.firestore.getDocs.mockClear();
    await act(async () => { await result.current.runFullSync(); });
    expect(mocks.firestore.getDocs).toHaveBeenCalledWith(
      expect.objectContaining({ path: "users/user-a/library" }),
    );
    expect(localStorage.getItem("yomirra-library-legacy-empty:user-a")).toBeNull();
  });

});
