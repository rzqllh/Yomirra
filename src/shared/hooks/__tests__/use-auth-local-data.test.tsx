import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLibraryStore, type LibraryItem } from "@/shared/store/library-store";
import {
  getLocalDataOwnerUid,
  setLocalDataOwnerUid,
  clearLocalDataOwnerUid,
} from "@/shared/lib/local-data-owner";

let authStateCallback: ((user: { uid: string } | null) => void) | null = null;

const authMocks = vi.hoisted(() => ({
  currentUser: { uid: "uid-a" } as { uid: string } | null,
  signOut: vi.fn(async () => undefined),
}));

vi.mock("@/shared/lib/firebase", () => ({
  initFirebase: vi.fn(async () => ({ auth: { id: "mock-auth" }, app: null, db: null })),
}));

vi.mock("firebase/auth", () => ({
  onAuthStateChanged: vi.fn(
    (_auth: unknown, callback: (user: { uid: string } | null) => void) => {
      authStateCallback = callback;
      queueMicrotask(() => callback(authMocks.currentUser));
      return vi.fn();
    }
  ),
  signOut: authMocks.signOut,
  signInWithPopup: vi.fn(async () => undefined),
  GoogleAuthProvider: class GoogleAuthProvider {},
}));

vi.mock("@/shared/lib/guest-merge-engine", () => ({
  shouldPromptGuestMerge: vi.fn(() => true),
  fetchCloudSnapshot: vi.fn(async () => {
    await new Promise((r) => setTimeout(r, 60));
    return { library: { "cloud-item": { id: "cloud-item" } }, history: {} };
  }),
  computeMergeDiff: vi.fn(() => ({
    hasCloudData: true,
    conflictingLibrary: [],
  })),
}));

import { useSettingsStore } from "@/shared/store/settings-store";
import {
  useAuth,
  _resetGlobalAuthForTesting,
  hasAdultSessionHint,
  setAdultSessionHint,
} from "../use-auth";

describe("useAuth local data contract", () => {
  beforeEach(() => {
    _resetGlobalAuthForTesting();
    vi.clearAllMocks();
    localStorage.clear();
    useLibraryStore.setState({ items: {} });
    useSettingsStore.getState().setHideNsfw(true);
    useSettingsStore.getState().setNonExplicitPreference(null);
    authMocks.currentUser = { uid: "uid-a" };
    authStateCallback = null;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("restores an ordinary preference for the same account without an age-session request", async () => {
    setLocalDataOwnerUid("uid-a");
    useSettingsStore.setState({ showNonExplicit: false, nonExplicitOptInUid: "uid-a" });
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(useSettingsStore.getState().showNonExplicit).toBe(true);
    expect(useSettingsStore.getState().hideNsfw).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("reconciles a saved reading preference against the server after reload", async () => {
    setLocalDataOwnerUid("uid-a");
    useSettingsStore.setState({ showNonExplicit: false, nonExplicitOptInUid: "uid-a" });
    authMocks.currentUser = { uid: "uid-a", getIdToken: vi.fn(async () => "test-token") } as { uid: string };
    const fetchSpy = vi.fn(async () => new Response(null, { status: 403 }));
    vi.stubGlobal("fetch", fetchSpy);
    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(fetchSpy).toHaveBeenCalledWith("/api/auth/adult-session", {
      method: "POST", headers: { Authorization: "Bearer test-token" },
    });
    expect(useSettingsStore.getState().showNonExplicit).toBe(true);
    expect(useSettingsStore.getState().hideNsfw).toBe(true);
  });

  it("restores saved opt-in only after a new server session for the same account", async () => {
    setLocalDataOwnerUid("uid-a");
    useSettingsStore.getState().setAdultOptInUid("uid-a");
    authMocks.currentUser = { uid: "uid-a", getIdToken: vi.fn(async () => "test-token") } as { uid: string };
    const fetchSpy = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(fetchSpy).toHaveBeenCalledWith("/api/auth/adult-session", {
      method: "POST", headers: { Authorization: "Bearer test-token" },
    });
    expect(useSettingsStore.getState().hideNsfw).toBe(false);
    expect(hasAdultSessionHint()).toBe(true);
  });

  it("does not let a late opt-in from account A reopen access after switching to B", async () => {
    const { openAdultSession } = await import("@/shared/lib/adult-session-client");
    setLocalDataOwnerUid("uid-a");
    authMocks.currentUser = { uid: "uid-a" };
    let resolvePost!: (response: Response) => void;
    const fetchSpy = vi.fn((_url: string, options: RequestInit) => options.method === "POST"
      ? new Promise<Response>(resolve => { resolvePost = resolve; })
      : Promise.resolve(new Response(null, { status: 200 })));
    vi.stubGlobal("fetch", fetchSpy);
    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(result.current.loading).toBe(false));
    const opening = openAdultSession({ uid: "uid-a", getIdToken: async () => "token-a" });
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith("/api/auth/adult-session", {
      method: "POST", headers: { Authorization: "Bearer token-a" },
    }));
    await act(async () => {
      authStateCallback?.({ uid: "uid-b" });
      resolvePost(new Response(null, { status: 200 }));
      expect(await opening).toBe(false);
    });
    await waitFor(() => expect(result.current.user?.uid).toBe("uid-b"));
    expect(fetchSpy.mock.calls.map(call => call[1].method)).toEqual(["POST", "DELETE"]);
    expect(useSettingsStore.getState().hideNsfw).toBe(true);
    expect(useSettingsStore.getState().adultOptInUid).toBeNull();
    expect(hasAdultSessionHint()).toBe(false);
  });

  it("hides a cached access scope when a second tab invalidates it", async () => {
    const { listenForAdultSessionInvalidation, ADULT_ACCESS_INVALIDATED_KEY } = await import("@/shared/lib/adult-session-client");
    useSettingsStore.getState().setAdultOptInUid("uid-a");
    useSettingsStore.getState().setHideNsfw(false);
    setAdultSessionHint(true);
    const stop = listenForAdultSessionInvalidation();
    try {
      window.dispatchEvent(new StorageEvent("storage", {
        key: ADULT_ACCESS_INVALIDATED_KEY, oldValue: "before", newValue: "after",
      }));
      expect(useSettingsStore.getState().hideNsfw).toBe(true);
      expect(useSettingsStore.getState().adultOptInUid).toBeNull();
      expect(hasAdultSessionHint()).toBe(false);
    } finally { stop(); }
  });

  it("does not delete device-local reading data on ordinary logout", async () => {
    setLocalDataOwnerUid("uid-a");
    const items = { retained: { id: "retained" } as LibraryItem };
    useLibraryStore.setState({ items });
    useSettingsStore.getState().setHideNsfw(false);

    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await result.current.logout();
      authStateCallback?.(null);
    });

    expect(authMocks.signOut).toHaveBeenCalledTimes(1);
    expect(getLocalDataOwnerUid()).toBeNull();
    expect(useLibraryStore.getState().items).toEqual({});
    await act(async () => { authStateCallback?.({ uid: "uid-a" }); });
    await waitFor(() => expect(result.current.user?.uid).toBe("uid-a"));
    expect(useLibraryStore.getState().items).toEqual(items);
    expect(useSettingsStore.getState().hideNsfw).toBe(true);
    expect(document.cookie).toContain("yomirra-hide-nsfw=true");
  });

  it("switches to guest scope while session deletion is still pending", async () => {
    setLocalDataOwnerUid("uid-a");
    useLibraryStore.setState({ items: { retained: { id: "retained" } as LibraryItem } });
    const pendingDeletion = Promise.withResolvers<Response>();
    const fetchSpy = vi.fn(() => pendingDeletion.promise);
    vi.stubGlobal("fetch", fetchSpy);
    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(result.current.user?.uid).toBe("uid-a"));
    try {
      await act(async () => {
        await result.current.logout();
        authStateCallback?.(null);
      });
      expect(fetchSpy).toHaveBeenCalledWith("/api/auth/adult-session", { method: "DELETE" });
      expect(getLocalDataOwnerUid()).toBeNull();
      expect(useLibraryStore.getState().items).toEqual({});
      expect(result.current.user).toBeNull();
    } finally {
      pendingDeletion.resolve(new Response(null, { status: 200 }));
    }
  });

  it("clears user-scoped local reading data before a different account becomes owner", async () => {
    setLocalDataOwnerUid("uid-a");
    useSettingsStore.getState().setHideNsfw(false);
    authMocks.currentUser = { uid: "uid-b" };

    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(useLibraryStore.getState().items).toEqual({});
    expect(getLocalDataOwnerUid()).toBe("uid-b");
    expect(result.current.user?.uid).toBe("uid-b");
    expect(useSettingsStore.getState().hideNsfw).toBe(true);
  });

  it("hides stale reading state and prevents stale persistence when another tab changes owner", async () => {
    setLocalDataOwnerUid("uid-a");
    useLibraryStore.setState({ items: { private: { id: "private" } as LibraryItem } });
    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(result.current.user?.uid).toBe("uid-a"));
    localStorage.setItem("yomirra-local-data-owner-uid", "uid-b");
    const newOwnerLibrary = JSON.stringify({ state: { items: { other: { id: "other" } } } });
    localStorage.setItem("yomirra-library", newOwnerLibrary);
    await act(async () => {
      window.dispatchEvent(new StorageEvent("storage", { key: "yomirra-local-data-owner-uid", storageArea: localStorage }));
    });
    expect(result.current.user).toBeNull();
    expect(result.current.readingScopeInvalidated).toBe(true);
    expect(getLocalDataOwnerUid()).toBeNull();
    expect(useLibraryStore.getState().items).toEqual({});
    useLibraryStore.setState({ items: { stale: { id: "stale" } as LibraryItem } });
    expect(localStorage.getItem("yomirra-library")).toBe(newOwnerLibrary);

    await act(async () => {
      authStateCallback?.({ uid: "uid-b" });
    });
    expect(result.current.readingScopeInvalidated).toBe(true);
    expect(result.current.user).toBeNull();
  });

  it("recovers an interrupted scope transition on fresh mount without locking out reading state", async () => {
    const { READING_SCOPE_TRANSITION_KEY } = await import("@/shared/lib/local-data-owner");
    localStorage.setItem("yomirra-local-data-owner-uid", "uid-a");
    localStorage.setItem(READING_SCOPE_TRANSITION_KEY, JSON.stringify({
      previousOwner: "uid-a",
      nextOwner: null,
      token: "t-prepare",
      startedAt: Date.now() - 3000,
      phase: "preparing",
    }));
    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.readingScopeInvalidated).toBe(false);
    expect(result.current.user?.uid).toBe("uid-a");
    expect(localStorage.getItem(READING_SCOPE_TRANSITION_KEY)).toBeNull();
  });

  it("drops stale in-flight cloud snapshot when auth state transitions before fetch completes", async () => {
    const { useGuestMergeStore } = await import("@/shared/store/guest-merge-store");
    clearLocalDataOwnerUid();
    useGuestMergeStore.getState().cancelMergeReview();

    authMocks.currentUser = null;
    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(result.current.loading).toBe(false));

    // Simulate transition 1: user logs in -> triggers in-flight fetchCloudSnapshot (60ms)
    await act(async () => {
      if (authStateCallback) {
        authStateCallback({ uid: "uid-in-flight" });
      }
    });

    // Simulate transition 2 (race condition): user switches or logs out before 60ms completes
    await act(async () => {
      if (authStateCallback) {
        authStateCallback(null);
      }
    });

    // Wait past the in-flight delay
    await new Promise((r) => setTimeout(r, 80));

    // Stale merge review for uid-in-flight must NOT have opened!
    expect(useGuestMergeStore.getState().isMergePending).toBe(false);
    expect(getLocalDataOwnerUid()).toBeNull();
    expect(result.current.user).toBeNull();
  });

  it("emits ZERO /api/auth/adult-session requests on clean guest mount", async () => {
    const fetchSpy = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchSpy);
    clearLocalDataOwnerUid();
    authMocks.currentUser = null;

    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.user).toBeNull();
    expect(useSettingsStore.getState().hideNsfw).toBe(true);
    expect(hasAdultSessionHint()).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("sends DELETE /api/auth/adult-session and clears hint when transitioning from logged-in or unlocked 18+ state to null", async () => {
    const fetchSpy = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchSpy);
    setLocalDataOwnerUid("uid-a");
    setAdultSessionHint(true);
    useSettingsStore.getState().setHideNsfw(false);
    authMocks.currentUser = { uid: "uid-a" };

    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(fetchSpy).not.toHaveBeenCalled();

    // Transition from logged-in user to null -> sends DELETE and clears hint
    await act(async () => {
      authStateCallback?.(null);
    });

    expect(fetchSpy).toHaveBeenCalledWith("/api/auth/adult-session", { method: "DELETE" });
    expect(hasAdultSessionHint()).toBe(false);
    expect(useSettingsStore.getState().hideNsfw).toBe(true);

    // Transition when unlocked 18+ hint or hideNsfw=false is present even without active uid -> sends DELETE and clears hint
    fetchSpy.mockClear();
    _resetGlobalAuthForTesting();
    setAdultSessionHint(true);
    useSettingsStore.getState().setHideNsfw(false);
    authMocks.currentUser = null;

    const { result: unlockedGuest } = renderHook(() => useAuth());
    await waitFor(() => expect(unlockedGuest.current.loading).toBe(false));

    expect(fetchSpy).toHaveBeenCalledWith("/api/auth/adult-session", { method: "DELETE" });
    expect(hasAdultSessionHint()).toBe(false);
    expect(useSettingsStore.getState().hideNsfw).toBe(true);
  });

  it("prevents a second tab from overwriting newer same-account data after logout and re-login", async () => {
    const { LOCAL_DATA_OWNER_EPOCH_KEY, rotateLocalDataOwnerEpoch } = await import("@/shared/lib/local-data-owner");
    setLocalDataOwnerUid("uid-a");
    useLibraryStore.setState({ items: { stale: { id: "stale" } as LibraryItem } });
    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(result.current.user?.uid).toBe("uid-a"));

    // Simulate another tab logging out and logging back in as the same uid-a with newer data.
    const newerLibrary = JSON.stringify({ state: { items: { newer: { id: "newer" } } } });
    localStorage.setItem("yomirra-library", newerLibrary);
    rotateLocalDataOwnerEpoch();

    // Even before a storage event arrives, stale tab writes and logout are blocked.
    useLibraryStore.setState({ items: { staleOverwrite: { id: "staleOverwrite" } as LibraryItem } });
    expect(localStorage.getItem("yomirra-library")).toBe(newerLibrary);
    expect(getLocalDataOwnerUid()).toBeNull();

    // Storage event on the epoch key invalidates the stale tab immediately.
    await act(async () => {
      window.dispatchEvent(new StorageEvent("storage", { key: LOCAL_DATA_OWNER_EPOCH_KEY, storageArea: localStorage }));
    });
    expect(result.current.readingScopeInvalidated).toBe(true);
    expect(result.current.user).toBeNull();
  });

  it("switches local reading owner before async signOut resolves so another tab cannot capture stale state", async () => {
    setLocalDataOwnerUid("uid-a");
    useLibraryStore.setState({ items: { latest: { id: "latest" } as LibraryItem } });
    const pendingSignOut = Promise.withResolvers<undefined>();
    authMocks.signOut.mockImplementationOnce(() => pendingSignOut.promise);

    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(result.current.user?.uid).toBe("uid-a"));

    let logoutPromise!: Promise<void>;
    await act(async () => {
      logoutPromise = result.current.logout();
      await Promise.resolve();
    });

    await waitFor(() => expect(localStorage.getItem("yomirra-local-data-owner-uid")).toBeNull());
    expect(localStorage.getItem("yomirra-reading-scope:account:uid-a")).toContain("latest");

    await act(async () => {
      pendingSignOut.resolve(undefined);
      await logoutPromise;
    });
    expect(result.current.user).toBeNull();
  });

  it("recovers a fresh interrupted transition on mount/reopen after grace period without locking out reading state", async () => {
    const { READING_SCOPE_TRANSITION_KEY } = await import("@/shared/lib/local-data-owner");
    const savedPrevious = {
      library: { saved: { id: "saved", title: "Saved" } },
      history: {},
      updates: {},
      stats: 0,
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
      token: "t-fresh-reopen",
      startedAt: Date.now() - 1800,
      phase: "applying",
    }));

    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(result.current.loading).toBe(false), { timeout: 3000 });
    expect(result.current.readingScopeInvalidated).toBe(false);
    expect(result.current.user?.uid).toBe("uid-a");
    expect(localStorage.getItem(READING_SCOPE_TRANSITION_KEY)).toBeNull();
    expect(useLibraryStore.getState().items).toEqual(savedPrevious.library);
  });

  it("reconciles adult session on re-login when local owner was null prior to scope switch", async () => {
    const { shouldPromptGuestMerge } = await import("@/shared/lib/guest-merge-engine");
    vi.mocked(shouldPromptGuestMerge).mockReturnValueOnce(false);
    clearLocalDataOwnerUid();
    useLibraryStore.setState({ items: {} });
    useSettingsStore.setState({ adultOptInUid: "uid-a", nonExplicitOptInUid: "uid-a", hideNsfw: true, showNonExplicit: false });
    authMocks.currentUser = { uid: "uid-a", getIdToken: vi.fn(async () => "relogin-token") } as { uid: string };
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ data: { verified: true } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);

    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(getLocalDataOwnerUid()).toBe("uid-a");
    expect(fetchSpy).toHaveBeenCalledWith("/api/auth/adult-session", {
      method: "POST",
      headers: { Authorization: "Bearer relogin-token" },
    });
    expect(useSettingsStore.getState().hideNsfw).toBe(false);
    expect(hasAdultSessionHint()).toBe(true);
  });

  it("keeps restricted access locked when server rejects session on reload", async () => {
    setLocalDataOwnerUid("uid-a");
    useSettingsStore.setState({ adultOptInUid: "uid-a", hideNsfw: true });
    authMocks.currentUser = { uid: "uid-a", getIdToken: vi.fn(async () => "denied-token") } as { uid: string };
    const fetchSpy = vi.fn(async () => new Response(null, { status: 403 }));
    vi.stubGlobal("fetch", fetchSpy);

    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(fetchSpy).toHaveBeenCalledWith("/api/auth/adult-session", {
      method: "POST",
      headers: { Authorization: "Bearer denied-token" },
    });
    expect(useSettingsStore.getState().hideNsfw).toBe(true);
    expect(useSettingsStore.getState().adultOptInUid).toBeNull();
    expect(hasAdultSessionHint()).toBe(false);
  });
});
