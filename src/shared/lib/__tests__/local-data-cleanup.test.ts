import { beforeEach, describe, expect, it, vi } from "vitest";
import { setLocalDataOwnerUid } from "../local-data-owner";
import { useCollectionStore } from "@/shared/store/collection-store";
import { useDownloadStore } from "@/shared/store/download-store";
import { useHistoryStore } from "@/shared/store/history-store";
import { useLibraryStore } from "@/shared/store/library-store";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { DEFAULT_DISABLED_SOURCE_IDS } from "@/shared/sources/source-defaults";
import { useStatsStore } from "@/shared/store/stats-store";
import { useUpdateStore } from "@/shared/store/update-store";

const firebaseMocks = vi.hoisted(() => ({
  terminate: vi.fn(async () => undefined),
  clearIndexedDbPersistence: vi.fn(async () => undefined),
}));

vi.mock("@/shared/lib/firebase", () => ({
  initFirebase: vi.fn(async () => ({ auth: null, app: null, db: { id: "db" } })),
}));

vi.mock("firebase/firestore", () => ({
  terminate: firebaseMocks.terminate,
  clearIndexedDbPersistence: firebaseMocks.clearIndexedDbPersistence,
}));

import { clearSharedDeviceData, recoverInterruptedReadingScope, switchLocalReadingOwner } from "../local-data-cleanup";
import { READING_SCOPE_TRANSITION_KEY, releaseLocalReadingTransition } from "../local-data-owner";

describe("shared-device cleanup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();

    useHistoryStore.setState({ items: { history: {} as never } });
    useLibraryStore.setState({ items: { library: {} as never } });
    useCollectionStore.setState({
      collections: [{ id: "c1", name: "Private" } as never],
      membershipsByManga: { manga: ["c1"] },
      readingStatusByManga: { manga: "reading" as never },
    });
    useUpdateStore.setState({ items: { update: {} as never } });
    useStatsStore.setState({ totalReadingTimeMs: 12345 });
    useSourcePreferencesStore.setState({
      disabledSources: ["source-a"],
      hiddenFromHomeSources: ["source-b"],
    });
    useSettingsStore.setState({
      lastSyncedAt: "2026-10-02T00:00:00.000Z",
      mutedMangaKeys: ["manga"],
      perTitleSourcePreferences: { manga: "source-a" },
      guestBannerSnoozedUntil: 123,
      guestBannerDismissCount: 2,
    });
    useDownloadStore.setState({
      downloads: {
        download: {
          id: "download",
          sourceId: "source-a",
          mangaId: "manga",
          mangaTitle: "Manga",
          chapterId: "chapter",
          chapterTitle: "Chapter",
          status: "downloaded",
          progress: 100,
          totalPages: 1,
          downloadedPages: 1,
          pages: [],
          createdAt: 1,
          updatedAt: 1,
        },
      },
      queue: [],
      activeDownloads: [],
    });

    setLocalDataOwnerUid("uid-a");
    sessionStorage.setItem("yomirra-virtualizer-cache-source-manga-chapter", "[]");
    sessionStorage.setItem("unrelated-key", "keep");
  });

  it("clears local reading data, downloads, reader session traces, ownership, and Firestore persistence", async () => {
    localStorage.setItem("yomirra-reading-scope:guest", "private");
    localStorage.setItem("yomirra-reading-local-only:uid-a", "true");
    localStorage.setItem("yomirra_guest_backup_fixture", "private");
    localStorage.setItem("yomirra-library-v0-recovery", "legacy backup");
    localStorage.setItem("unrelated", "keep");
    useSettingsStore.getState().setDealbreakerBlacklist({ tags: ["harem"], mode: "blur" });
    await clearSharedDeviceData();

    expect(useHistoryStore.getState().items).toEqual({});
    expect(useLibraryStore.getState().items).toEqual({});
    expect(useCollectionStore.getState().collections).toEqual([]);
    expect(useUpdateStore.getState().items).toEqual({});
    expect(useStatsStore.getState().totalReadingTimeMs).toBe(0);
    expect(useSourcePreferencesStore.getState().disabledSources).toEqual([...DEFAULT_DISABLED_SOURCE_IDS]);
    expect(useDownloadStore.getState().downloads).toEqual({});

    expect(useSettingsStore.getState().lastSyncedAt).toBeNull();
    expect(useSettingsStore.getState().dealbreakerBlacklist).toEqual({ tags: [], mode: "hide" });
    expect(useSettingsStore.getState().mutedMangaKeys).toEqual([]);
    expect(useSettingsStore.getState().perTitleSourcePreferences).toEqual({});

    expect(localStorage.getItem("yomirra-local-data-owner-uid")).toBeNull();
    expect(localStorage.getItem("yomirra-reading-scope:guest")).toBeNull();
    expect(localStorage.getItem("yomirra-reading-local-only:uid-a")).toBeNull();
    expect(localStorage.getItem("yomirra_guest_backup_fixture")).toBeNull();
    expect(localStorage.getItem("yomirra-library-v0-recovery")).toBe("legacy backup");
    expect(localStorage.getItem("unrelated")).toBe("keep");
    expect(
      sessionStorage.getItem("yomirra-virtualizer-cache-source-manga-chapter")
    ).toBeNull();
    expect(sessionStorage.getItem("unrelated-key")).toBe("keep");

    expect(firebaseMocks.terminate).toHaveBeenCalledTimes(1);
    expect(firebaseMocks.clearIndexedDbPersistence).toHaveBeenCalledTimes(1);
  });

  it("does not change scope when a backup fails", () => {
    const baseline = useLibraryStore.getState().items;
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw new Error("quota"); });
    try { expect(() => switchLocalReadingOwner("uid-b")).toThrow("quota"); }
    finally { write.mockRestore(); }
    expect(localStorage.getItem("yomirra-local-data-owner-uid")).toBe("uid-a");
    expect(useLibraryStore.getState().items).toBe(baseline);
  });

  it("preserves newer localStorage state written by another tab when a stale tab switches owners", () => {
    localStorage.setItem("yomirra-library", JSON.stringify({
      state: { items: { "newer-title": { id: "newer-title", title: "Newer" } } },
      version: 1,
    }));
    localStorage.setItem("yomirra-history", JSON.stringify({
      state: { items: { "s::m::c2": { sourceId: "s", mangaId: "m", chapterId: "c2", readAt: 2000 } } },
      version: 2,
    }));
    localStorage.setItem("yomirra-collections", JSON.stringify({
      state: {
        collections: [{ id: "c2", name: "Tab 2", createdAt: "t", updatedAt: "t", sortOrder: 0 }],
        membershipsByManga: { "newer-title": ["c2"] },
        readingStatusByManga: { "newer-title": "reading" },
        collectionsDirty: true,
        pendingCollectionOps: [{ type: "setReadingStatus", mangaKey: "newer-title", status: "reading" }],
      },
      version: 1,
    }));
    localStorage.setItem("yomirra-source-preferences", JSON.stringify({
      state: { disabledSources: ["mangadex"], hiddenFromHomeSources: ["komiku"], sourcePreferencesDirty: true },
      version: 2,
    }));
    localStorage.setItem("yomirra-settings", JSON.stringify({
      state: { perTitleSourcePreferences: { "newer-title": "shinigami" } },
      version: 6,
    }));

    switchLocalReadingOwner(null);
    expect(useLibraryStore.getState().items).toEqual({});

    switchLocalReadingOwner("uid-a");
    expect(useLibraryStore.getState().items).toEqual({
      "newer-title": { id: "newer-title", title: "Newer" },
    });
    expect(useHistoryStore.getState().items["s::m::c2"]).toMatchObject({ chapterId: "c2", readAt: 2000 });
    expect(useCollectionStore.getState()).toMatchObject({
      collectionsDirty: true,
      membershipsByManga: { "newer-title": ["c2"] },
      readingStatusByManga: { "newer-title": "reading" },
      pendingCollectionOps: [{ type: "setReadingStatus", mangaKey: "newer-title", status: "reading" }],
    });
    expect(useSourcePreferencesStore.getState()).toMatchObject({
      disabledSources: ["mangadex"],
      hiddenFromHomeSources: ["komiku"],
      sourcePreferencesDirty: true,
    });
    expect(useSettingsStore.getState().perTitleSourcePreferences).toEqual({ "newer-title": "shinigami" });
  });

  it("recovers interrupted preparing and applying scope transitions safely", async () => {
    localStorage.setItem(READING_SCOPE_TRANSITION_KEY, JSON.stringify({
      previousOwner: "uid-a",
      nextOwner: null,
      token: "t-prepare",
      startedAt: Date.now() - 3000,
      phase: "preparing",
    }));
    releaseLocalReadingTransition();
    await recoverInterruptedReadingScope();
    expect(localStorage.getItem(READING_SCOPE_TRANSITION_KEY)).toBeNull();
    expect(localStorage.getItem("yomirra-local-data-owner-uid")).toBe("uid-a");

    const savedPrevious = {
      library: { saved: { id: "saved", title: "Saved" } },
      history: {},
      updates: {},
      stats: 42,
      collections: { collections: [], membershipsByManga: {}, readingStatusByManga: {}, collectionsDirty: false, pendingCollectionOps: [] },
      sourcePreferences: { disabledSources: [], hiddenFromHomeSources: [], sourcePreferencesDirty: false },
      settings: {
        lastSyncedAt: null, mutedMangaKeys: [], perTitleSourcePreferences: {},
        pendingCanonicalSourcePrefs: {}, pendingCanonicalOwnerUid: null,
        guestBannerSnoozedUntil: null, guestBannerDismissCount: 0,
      },
    };
    localStorage.setItem("yomirra-reading-scope:account:uid-a", JSON.stringify(savedPrevious));
    localStorage.removeItem("yomirra-local-data-owner-uid");
    localStorage.setItem(READING_SCOPE_TRANSITION_KEY, JSON.stringify({
      previousOwner: "uid-a",
      nextOwner: null,
      token: "t-fresh",
      startedAt: Date.now(),
      phase: "applying",
    }));
    releaseLocalReadingTransition();

    // Non-exclusive recovery rejects within the 2s grace period and leaves the transition marker intact.
    await expect(recoverInterruptedReadingScope()).rejects.toThrow(/still be changing/i);
    expect(localStorage.getItem(READING_SCOPE_TRANSITION_KEY)).not.toBeNull();

    // Once stale (>= 2s), non-exclusive recovery restores previousOwner and removes the marker.
    localStorage.setItem(READING_SCOPE_TRANSITION_KEY, JSON.stringify({
      previousOwner: "uid-a",
      nextOwner: null,
      token: "t-stale",
      startedAt: Date.now() - 2500,
      phase: "applying",
    }));
    await recoverInterruptedReadingScope();
    expect(localStorage.getItem(READING_SCOPE_TRANSITION_KEY)).toBeNull();
    expect(localStorage.getItem("yomirra-local-data-owner-uid")).toBe("uid-a");
    expect(useLibraryStore.getState().items).toEqual(savedPrevious.library);
    expect(useStatsStore.getState().totalReadingTimeMs).toBe(42);

    // Exclusive Web Lock recovery succeeds immediately regardless of startedAt.
    const originalLocks = navigator.locks;
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: { request: (_name: string, fn: () => unknown) => Promise.resolve(fn()) },
    });
    try {
      localStorage.setItem(READING_SCOPE_TRANSITION_KEY, JSON.stringify({
        previousOwner: "uid-a",
        nextOwner: null,
        token: "t-exclusive",
        startedAt: Date.now(),
        phase: "applying",
      }));
      localStorage.removeItem("yomirra-local-data-owner-uid");
      releaseLocalReadingTransition();
      await recoverInterruptedReadingScope();
      expect(localStorage.getItem(READING_SCOPE_TRANSITION_KEY)).toBeNull();
      expect(localStorage.getItem("yomirra-local-data-owner-uid")).toBe("uid-a");
    } finally {
      Object.defineProperty(navigator, "locks", { configurable: true, value: originalLocks });
    }
  });

  it("clears corrupted or unrecoverable transition markers so reader reopen is never bricked", async () => {
    localStorage.setItem("yomirra-local-data-owner-uid", "uid-a");
    localStorage.setItem(READING_SCOPE_TRANSITION_KEY, "{corrupted-json");
    releaseLocalReadingTransition();
    await recoverInterruptedReadingScope();
    expect(localStorage.getItem(READING_SCOPE_TRANSITION_KEY)).toBeNull();
    expect(localStorage.getItem("yomirra-local-data-owner-uid")).toBe("uid-a");

    localStorage.setItem("yomirra-local-data-owner-uid", "uid-b");
    localStorage.setItem(READING_SCOPE_TRANSITION_KEY, JSON.stringify({
      previousOwner: "uid-a",
      nextOwner: null,
      token: "t-mismatch",
      startedAt: Date.now() - 3000,
      phase: "preparing",
    }));
    releaseLocalReadingTransition();
    await recoverInterruptedReadingScope();
    expect(localStorage.getItem(READING_SCOPE_TRANSITION_KEY)).toBeNull();
    expect(localStorage.getItem("yomirra-local-data-owner-uid")).toBe("uid-b");

    localStorage.setItem("yomirra-local-data-owner-uid", "uid-a");
    useLibraryStore.setState({ items: { partial: { id: "partial" } as never } });
    localStorage.removeItem("yomirra-reading-scope:account:uid-a");
    localStorage.setItem(READING_SCOPE_TRANSITION_KEY, JSON.stringify({
      previousOwner: "uid-a",
      nextOwner: null,
      token: "t-missing-backup",
      startedAt: Date.now() - 3000,
      phase: "applying",
    }));
    releaseLocalReadingTransition();
    await recoverInterruptedReadingScope();
    expect(localStorage.getItem(READING_SCOPE_TRANSITION_KEY)).toBeNull();
    expect(localStorage.getItem("yomirra-local-data-owner-uid")).toBeNull();
    expect(useLibraryStore.getState().items).toEqual({});
  });
});
