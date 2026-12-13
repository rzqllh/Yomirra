import { hasAdultSessionHint, hasPendingAdultSession, setAdultSessionAccount, closeAdultSession, openAdultSession } from "@/shared/lib/adult-session-client";
import { useState, useEffect } from "react";
import type { User } from "firebase/auth";
import { initFirebase } from "@/shared/lib/firebase";
import {
  readBoundLocalOwner,
  bindLocalReadingOwner,
  invalidateLocalReadingOwner,
  isLocalReadingOwnerInvalidated,
  releaseLocalReadingTransition,
  LOCAL_DATA_OWNER_KEY,
  LOCAL_DATA_OWNER_EPOCH_KEY,
  READING_SCOPE_TRANSITION_KEY,
  shouldResetLocalDataForAccount,
} from "@/shared/lib/local-data-owner";
import {
  bindReadingPersistence,
  clearUserScopedReadingState,
  hasSavedReadingScope,
  recoverInterruptedReadingScope,
  refreshUserSettingsFromStorage,
  switchLocalReadingOwnerLocked,
} from "@/shared/lib/local-data-cleanup";
import { useLibraryStore } from "@/shared/store/library-store";
import { useHistoryStore } from "@/shared/store/history-store";
import { useSettingsStore } from "@/shared/store/settings-store";
import {
  shouldPromptGuestMerge,
  fetchCloudSnapshot,
  computeMergeDiff,
} from "@/shared/lib/guest-merge-engine";
import { useGuestMergeStore } from "@/shared/store/guest-merge-store";
import { useSyncDiagnosticsStore } from "@/shared/store/sync-diagnostics-store";

// Module-level singleton state to prevent competing listeners and race conditions
let globalUser: User | null = null;
let globalLoading = true;
let globalUnsubscribe: (() => void) | null = null;
let isSettingUpAuth = false;
let currentProcessingUid: string | null = null;
let authTransitionSeq = 0;
let stopOwnerWatch: (() => void) | undefined;

export { hasAdultSessionHint, setAdultSessionHint } from "@/shared/lib/adult-session-client";

const subscribers = new Set<(user: User | null, loading: boolean, invalidated: boolean) => void>();

function notifySubscribers() {
  const invalidated = isLocalReadingOwnerInvalidated();
  for (const sub of subscribers) {
    sub(globalUser, globalLoading, invalidated);
  }
}

function hideUnboundReadingState(): void {
  invalidateLocalReadingOwner();
  authTransitionSeq++;
  bindReadingPersistence();
  clearUserScopedReadingState();
  setAdultSessionAccount(null);
  useSettingsStore.getState().setNonExplicitPreference(null);
  useGuestMergeStore.getState().cancelMergeReview();
  useSyncDiagnosticsStore.getState().handleUserSwitch(null);
  globalUser = null;
  globalLoading = false;
  notifySubscribers();
}

function watchReadingOwner() {
  if (stopOwnerWatch || typeof window === "undefined") return;
  const onStorage = (event: StorageEvent) => {
    if (event.storageArea !== window.localStorage || (event.key !== null && event.key !== LOCAL_DATA_OWNER_KEY &&
        event.key !== LOCAL_DATA_OWNER_EPOCH_KEY && event.key !== READING_SCOPE_TRANSITION_KEY)) return;
    try { readBoundLocalOwner(); } catch { hideUnboundReadingState(); }
  };
  window.addEventListener("storage", onStorage);
  stopOwnerWatch = () => window.removeEventListener("storage", onStorage);
}

async function recoverInterruptedReadingScopeWithRetry(seq: number): Promise<void> {
  const deadline = Date.now() + 2200;
  while (true) {
    try {
      await recoverInterruptedReadingScope();
      return;
    } catch (error) {
      if (seq !== authTransitionSeq || isLocalReadingOwnerInvalidated()) return;
      const mayStillBeChanging = error instanceof Error && /still be changing/i.test(error.message);
      if (!mayStillBeChanging || Date.now() >= deadline) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
      if (seq !== authTransitionSeq || isLocalReadingOwnerInvalidated()) return;
    }
  }
}

async function handleAuthStateTransition(currentUser: User | null) {
  if (isLocalReadingOwnerInvalidated()) {
    hideUnboundReadingState();
    return;
  }
  const newUid = currentUser?.uid || null;

  if (newUid === currentProcessingUid && (globalUser?.uid ?? null) === newUid && !globalLoading) {
    return;
  }
  const seq = ++authTransitionSeq;
  useGuestMergeStore.getState().cancelMergeReview();
  const shouldClearAdultCookie = Boolean(
    globalUser ||
      currentProcessingUid ||
      !useSettingsStore.getState().hideNsfw ||
      hasAdultSessionHint() || hasPendingAdultSession(),
  );
  const switchingFromProcessed = Boolean(currentProcessingUid && currentProcessingUid !== newUid);
  setAdultSessionAccount(newUid);
  currentProcessingUid = newUid;
  if (switchingFromProcessed || !newUid) {
    refreshUserSettingsFromStorage();
    useSettingsStore.getState().setNonExplicitPreference(null);
    void closeAdultSession(shouldClearAdultCookie);
  }

  await recoverInterruptedReadingScopeWithRetry(seq);
  if (seq !== authTransitionSeq || isLocalReadingOwnerInvalidated()) return;

  const currentOwnerUid = readBoundLocalOwner();
  bindLocalReadingOwner(currentOwnerUid);
  bindReadingPersistence();
  watchReadingOwner();
  if (!switchingFromProcessed && newUid && shouldResetLocalDataForAccount(currentOwnerUid, newUid)) {
    refreshUserSettingsFromStorage();
    useSettingsStore.getState().setNonExplicitPreference(null);
    void closeAdultSession(shouldClearAdultCookie);
  }

  if (!newUid) {
    await switchLocalReadingOwnerLocked(null);
    if (seq !== authTransitionSeq || isLocalReadingOwnerInvalidated()) return;
    globalUser = null;
    globalLoading = false;
    useGuestMergeStore.getState().cancelMergeReview();
    useSyncDiagnosticsStore.getState().handleUserSwitch(null);
    notifySubscribers();
    return;
  }

  if (currentOwnerUid !== null || hasSavedReadingScope(newUid)) {
    await switchLocalReadingOwnerLocked(newUid);
    if (seq !== authTransitionSeq || isLocalReadingOwnerInvalidated()) return;
    useSyncDiagnosticsStore.getState().handleUserSwitch(newUid);
  } else if (currentOwnerUid === null) {
    // Guest transition!
    const guestLib = useLibraryStore.getState().items || {};
    const guestHist = useHistoryStore.getState().items || {};
    const guestSnapshot = {
      library: guestLib,
      history: guestHist,
      preferredSources: { ...useSettingsStore.getState().perTitleSourcePreferences },
    };

    if (shouldPromptGuestMerge(guestSnapshot)) {
      try {
        const cloudSnapshot = await fetchCloudSnapshot(newUid);
        if (seq !== authTransitionSeq || isLocalReadingOwnerInvalidated()) return;
        const diff = computeMergeDiff(guestSnapshot, cloudSnapshot);

        useGuestMergeStore.getState().startMergeReview({
            user: {
              uid: newUid,
              displayName: currentUser?.displayName ?? null,
              email: currentUser?.email ?? null,
              photoURL: currentUser?.photoURL ?? null,
            },
            guestSnapshot,
            cloudSnapshot,
            diff,
        });
        globalUser = currentUser;
        globalLoading = false;
        notifySubscribers();
        return;
      } catch (e: unknown) {
        if (seq !== authTransitionSeq || isLocalReadingOwnerInvalidated()) return;
        console.error("Failed to read cloud snapshot for guest merge", e);
        // FAIL-CLOSED: Do NOT setLocalDataOwnerUid!
        useGuestMergeStore.getState().setMergeError({
          user: {
            uid: newUid,
            displayName: currentUser?.displayName ?? null,
            email: currentUser?.email ?? null,
            photoURL: currentUser?.photoURL ?? null,
          },
          errorMessage: e instanceof Error ? e.message : "Gagal membaca data dari cloud. Periksa sambungan internet.",
        });
        globalUser = currentUser;
        globalLoading = false;
        notifySubscribers();
        return;
      }
    } else {
      await switchLocalReadingOwnerLocked(newUid);
      if (seq !== authTransitionSeq || isLocalReadingOwnerInvalidated()) return;
      useSyncDiagnosticsStore.getState().handleUserSwitch(newUid);
    }
  }

  let boundOwnerUid: string | null = null;
  try {
    boundOwnerUid = readBoundLocalOwner();
  } catch {
    hideUnboundReadingState();
    return;
  }

  // Restore the ordinary preference independently of the server authorization.
  const preference = useSettingsStore.getState();
  if (currentUser && boundOwnerUid === newUid && preference.nonExplicitOptInUid === newUid) {
    preference.setNonExplicitPreference(newUid);
  }

  // Restore a previously saved opt-in only for the same account. A persisted
  // preference is not authorization: the existing server session must succeed.
  if (currentUser && boundOwnerUid === newUid &&
      (preference.adultOptInUid === newUid || preference.nonExplicitOptInUid === newUid) &&
      typeof currentUser.getIdToken === "function") {
    await openAdultSession(currentUser);
    if (seq !== authTransitionSeq || isLocalReadingOwnerInvalidated()) return;
  }

  globalUser = currentUser;
  globalLoading = false;
  notifySubscribers();
}

function ensureAuthCoordinator() {
  if (globalUnsubscribe || isSettingUpAuth) return;
  isSettingUpAuth = true;
  watchReadingOwner();

  const finishUnavailableAuth = async () => {
    isSettingUpAuth = false;
    try {
      await recoverInterruptedReadingScopeWithRetry(authTransitionSeq);
      if (readBoundLocalOwner() !== null) {
        hideUnboundReadingState();
        return;
      }
    } catch {
      hideUnboundReadingState();
      return;
    }
    globalLoading = false;
    notifySubscribers();
  };

  initFirebase().then(({ auth }) => {
    if (!auth) {
      void finishUnavailableAuth();
      return;
    }

    import("firebase/auth").then(({ onAuthStateChanged }) => {
      globalUnsubscribe = onAuthStateChanged(auth, async (currentUser) => {
        try {
          await handleAuthStateTransition(currentUser);
        } catch (error) {
          console.error("Could not switch local reading owner", error);
          hideUnboundReadingState();
        }
      });
      isSettingUpAuth = false;
    }).catch((e) => {
      console.error("Failed to attach auth state listener", e);
      void finishUnavailableAuth();
    });
  }).catch((e) => {
    console.error("Failed to init Firebase for auth coordinator", e);
    void finishUnavailableAuth();
  });
}

export function _resetGlobalAuthForTesting() {
  if (globalUnsubscribe) {
    globalUnsubscribe();
    globalUnsubscribe = null;
  }
  globalUser = null;
  globalLoading = true;
  isSettingUpAuth = false;
  currentProcessingUid = null;
  stopOwnerWatch?.();
  stopOwnerWatch = undefined;
  releaseLocalReadingTransition();
  bindLocalReadingOwner(undefined);
  setAdultSessionAccount(null);
  authTransitionSeq++;
  subscribers.clear();
}

export function useAuth() {
  const [user, setUser] = useState<User | null>(globalUser);
  const [loading, setLoading] = useState(globalLoading);
  const [readingScopeInvalidated, setReadingScopeInvalidated] = useState(isLocalReadingOwnerInvalidated());

  useEffect(() => {
    const subscriber = (nextUser: User | null, nextLoading: boolean, nextInvalidated: boolean) => {
      setUser(nextUser);
      setLoading(nextLoading);
      setReadingScopeInvalidated(nextInvalidated);
    };

    subscribers.add(subscriber);
    ensureAuthCoordinator();

    // Sync immediate initial state
    setUser(globalUser);
    setLoading(globalLoading);
    setReadingScopeInvalidated(isLocalReadingOwnerInvalidated());

    return () => {
      subscribers.delete(subscriber);
    };
  }, []);

  const loginWithGoogle = async () => {
    const { auth } = await initFirebase();
    if (!auth) throw new Error("Auth is not initialized");
    const { signInWithPopup, GoogleAuthProvider } = await import("firebase/auth");
    const provider = new GoogleAuthProvider();
    try {
      await signInWithPopup(auth, provider);
    } catch (error) {
      console.error("Error signing in with Google", error);
      throw error;
    }
  };

  const logout = async () => {
    if (isLocalReadingOwnerInvalidated()) return;
    const { auth } = await initFirebase();
    if (!auth) return;
    const { signOut } = await import("firebase/auth");
    try {
      refreshUserSettingsFromStorage();
      const shouldClearAdultCookie = Boolean(
        globalUser || !useSettingsStore.getState().hideNsfw || hasAdultSessionHint() || hasPendingAdultSession(),
      );
      ++authTransitionSeq;
      setAdultSessionAccount(null);
      useSettingsStore.getState().setNonExplicitPreference(null);
      void closeAdultSession(shouldClearAdultCookie);
      await switchLocalReadingOwnerLocked(null);
      await signOut(auth);
      useGuestMergeStore.getState().cancelMergeReview();
      useSyncDiagnosticsStore.getState().handleUserSwitch(null);
      if (!isLocalReadingOwnerInvalidated()) {
        currentProcessingUid = null;
        globalUser = null;
        globalLoading = false;
        notifySubscribers();
      }
    } catch (error) {
      try {
        readBoundLocalOwner();
      } catch {
        hideUnboundReadingState();
      }
      console.error("Error signing out", error);
      throw error;
    }
  };

  return { user, loading, readingScopeInvalidated, loginWithGoogle, logout };
}
