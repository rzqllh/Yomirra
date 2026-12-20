import { useCollectionStore } from "@/shared/store/collection-store";
import { useDownloadStore } from "@/shared/store/download-store";
import { useHistoryStore } from "@/shared/store/history-store";
import { useLibraryStore } from "@/shared/store/library-store";
import { useLibraryIdentityStore } from "@/shared/store/library-identity-store";
import { createEmptyLibraryIdentityOverlay, decodeLibraryIdentityOverlay } from "./library-identity-overlay";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { useStatsStore } from "@/shared/store/stats-store";
import { useUpdateStore } from "@/shared/store/update-store";
import {
  beginReadingScopeTransition, bindLocalReadingOwner, claimInterruptedReadingScope, clearLocalDataOwnerUid,
  finishReadingScopeTransition, markReadingScopeApplying, readBoundLocalOwner, releaseLocalReadingTransition,
  rotateLocalDataOwnerEpoch, withReadingScopeLock, LOCAL_DATA_OWNER_KEY, READING_LOCAL_ONLY_PREFIX,
  READING_SCOPE_TRANSITION_KEY,
} from "./local-data-owner";
import { DEFAULT_DISABLED_SOURCE_IDS } from "@/shared/sources/source-defaults";
import type { PendingCollectionOp } from "@/shared/types/collection";
import { initFirebase } from "./firebase";
import { clearAutomaticCache } from "./reading-buffer";
import type { PersistStorage } from "zustand/middleware";

const READER_SESSION_PREFIX = "yomirra-virtualizer-cache-";
const READING_SCOPE_PREFIX = "yomirra-reading-scope:";

let readingPersistenceGuarded = false;

function guardStorage<State>(persist?: {
  getOptions: () => { storage?: PersistStorage<State> };
  setOptions: (options: { storage: PersistStorage<State> }) => void;
}): void {
  const storage = persist?.getOptions().storage;
  if (!persist || !storage) return;
  const allowed = () => {
    try { readBoundLocalOwner(); return true; } catch { return false; }
  };
  persist.setOptions({ storage: {
    getItem: key => allowed() ? storage.getItem(key) : null,
    setItem: (key, value) => { if (allowed()) return storage.setItem(key, value); },
    removeItem: key => { if (allowed()) return storage.removeItem(key); },
  } });
}

export function bindReadingPersistence(): void {
  if (readingPersistenceGuarded) return;
  readingPersistenceGuarded = true;
  guardStorage(useLibraryStore.persist);
  guardStorage(useHistoryStore.persist);
  guardStorage(useCollectionStore.persist);
  guardStorage(useSourcePreferencesStore.persist);
  guardStorage(useUpdateStore.persist);
  guardStorage(useStatsStore.persist);
  guardStorage(useSettingsStore.persist);
  guardStorage(useLibraryIdentityStore.persist);
}

type CapturedReadingState = ReturnType<typeof readLiveReadingState>;

function readLiveReadingState() {
  const { collections, membershipsByManga, readingStatusByManga, collectionsDirty, pendingCollectionOps, folderSeedTags } = useCollectionStore.getState();
  const { disabledSources, hiddenFromHomeSources, sourcePreferencesDirty } = useSourcePreferencesStore.getState();
  const { lastSyncedAt, mutedMangaKeys, perTitleSourcePreferences, pendingCanonicalSourcePrefs,
    pendingCanonicalOwnerUid, guestBannerSnoozedUntil, guestBannerDismissCount } = useSettingsStore.getState();
  return {
    library: useLibraryStore.getState().items,
    history: useHistoryStore.getState().items,
    updates: useUpdateStore.getState().items,
    stats: useStatsStore.getState().totalReadingTimeMs,
    collections: { collections, membershipsByManga, readingStatusByManga, collectionsDirty, pendingCollectionOps, folderSeedTags },
    sourcePreferences: { disabledSources, hiddenFromHomeSources, sourcePreferencesDirty },
    settings: { lastSyncedAt, mutedMangaKeys, perTitleSourcePreferences, pendingCanonicalSourcePrefs,
      pendingCanonicalOwnerUid, guestBannerSnoozedUntil, guestBannerDismissCount },
    libraryIdentity: useLibraryIdentityStore.getState().overlay,
  };
}

function readPersistedStore<T>(key: string): Partial<T> | null {
  if (typeof localStorage === "undefined") return null;
  const raw = localStorage.getItem(key);
  if (raw === null) return null;
  const parsed = JSON.parse(raw) as { state?: unknown } | null;
  if (!parsed || typeof parsed !== "object" || !parsed.state || typeof parsed.state !== "object" || Array.isArray(parsed.state)) {
    throw new Error(`Persisted store "${key}" is invalid.`);
  }
  return parsed.state as Partial<T>;
}

function pickUserSettings(source: Partial<ReturnType<typeof useSettingsStore.getState>>) {
  return {
    lastSyncedAt: source.lastSyncedAt ?? null,
    mutedMangaKeys: Array.isArray(source.mutedMangaKeys) ? source.mutedMangaKeys : [],
    perTitleSourcePreferences: source.perTitleSourcePreferences && typeof source.perTitleSourcePreferences === "object"
      ? source.perTitleSourcePreferences : {},
    pendingCanonicalSourcePrefs: source.pendingCanonicalSourcePrefs && typeof source.pendingCanonicalSourcePrefs === "object"
      ? source.pendingCanonicalSourcePrefs : {},
    pendingCanonicalOwnerUid: source.pendingCanonicalOwnerUid ?? null,
    guestBannerSnoozedUntil: source.guestBannerSnoozedUntil ?? null,
    guestBannerDismissCount: typeof source.guestBannerDismissCount === "number" ? source.guestBannerDismissCount : 0,
  };
}

export function refreshUserSettingsFromStorage(): void {
  if (typeof localStorage === "undefined") return;
  try {
    readBoundLocalOwner();
  } catch {
    return;
  }
  try {
    const saved = readPersistedStore<ReturnType<typeof useSettingsStore.getState>>("yomirra-settings");
    if (!saved) return;
    useSettingsStore.setState(pickUserSettings(saved));
  } catch {
    // Keep current settings if persisted storage cannot be parsed.
  }
}

function captureReadingState(): CapturedReadingState {
  const live = readLiveReadingState();
  const savedLibrary = readPersistedStore<ReturnType<typeof useLibraryStore.getState>>("yomirra-library");
  const savedHistory = readPersistedStore<ReturnType<typeof useHistoryStore.getState>>("yomirra-history");
  const savedUpdates = readPersistedStore<ReturnType<typeof useUpdateStore.getState>>("yomirra-updates");
  const savedStats = readPersistedStore<ReturnType<typeof useStatsStore.getState>>("yomirra-stats");
  const savedCollections = readPersistedStore<ReturnType<typeof useCollectionStore.getState>>("yomirra-collections");
  const savedSourcePrefs = readPersistedStore<ReturnType<typeof useSourcePreferencesStore.getState>>("yomirra-source-preferences");
  const savedSettings = readPersistedStore<ReturnType<typeof useSettingsStore.getState>>("yomirra-settings");
  const savedLibraryIdentity = readPersistedStore<ReturnType<typeof useLibraryIdentityStore.getState>>("yomirra-library-identity");

  return {
    library: savedLibrary ? (savedLibrary.items ?? {}) : live.library,
    history: savedHistory ? (savedHistory.items ?? {}) : live.history,
    updates: savedUpdates ? (savedUpdates.items ?? {}) : live.updates,
    stats: savedStats ? (typeof savedStats.totalReadingTimeMs === "number" ? savedStats.totalReadingTimeMs : 0) : live.stats,
    collections: savedCollections ? {
      folderSeedTags: savedCollections.folderSeedTags ?? {},
      collections: Array.isArray(savedCollections.collections) ? savedCollections.collections : [],
      membershipsByManga: savedCollections.membershipsByManga && typeof savedCollections.membershipsByManga === "object"
        ? savedCollections.membershipsByManga : {},
      readingStatusByManga: savedCollections.readingStatusByManga && typeof savedCollections.readingStatusByManga === "object"
        ? savedCollections.readingStatusByManga : {},
      collectionsDirty: Boolean(savedCollections.collectionsDirty),
      pendingCollectionOps: Array.isArray(savedCollections.pendingCollectionOps)
        ? savedCollections.pendingCollectionOps as PendingCollectionOp[] : [],
    } : live.collections,
    sourcePreferences: savedSourcePrefs ? {
      disabledSources: Array.isArray(savedSourcePrefs.disabledSources)
        ? savedSourcePrefs.disabledSources : [...DEFAULT_DISABLED_SOURCE_IDS],
      hiddenFromHomeSources: Array.isArray(savedSourcePrefs.hiddenFromHomeSources)
        ? savedSourcePrefs.hiddenFromHomeSources : [],
      sourcePreferencesDirty: Boolean(savedSourcePrefs.sourcePreferencesDirty),
    } : live.sourcePreferences,
    settings: savedSettings ? pickUserSettings(savedSettings) : live.settings,
    libraryIdentity: savedLibraryIdentity?.overlay
      ? decodeLibraryIdentityOverlay(savedLibraryIdentity.overlay)
      : live.libraryIdentity,
  };
}

const readingScopeKey = (uid: string | null) => `${READING_SCOPE_PREFIX}${uid === null ? "guest" : `account:${encodeURIComponent(uid)}`}`;

export function hasSavedReadingScope(uid: string): boolean {
  return localStorage.getItem(readingScopeKey(uid)) !== null;
}

function parseReadingScope(raw: string | null): CapturedReadingState | null {
  if (raw === null) return null;
  const next = JSON.parse(raw) as CapturedReadingState | null;
  if (!next || typeof next !== "object" || !next.library || !next.history || !next.updates ||
      typeof next.stats !== "number" || !next.collections || !Array.isArray(next.collections.collections) ||
      !next.collections.membershipsByManga || !next.collections.readingStatusByManga ||
      (next.collections.pendingCollectionOps !== undefined && !Array.isArray(next.collections.pendingCollectionOps)) ||
      !next.sourcePreferences || !Array.isArray(next.sourcePreferences.disabledSources) ||
      !Array.isArray(next.sourcePreferences.hiddenFromHomeSources) || !next.settings) {
    throw new Error("The saved reading scope is invalid; local data was not switched.");
  }
  return next;
}

function writeReadingOwner(owner: string | null): void {
  if (owner === null) localStorage.removeItem(LOCAL_DATA_OWNER_KEY);
  else localStorage.setItem(LOCAL_DATA_OWNER_KEY, owner);
  if (localStorage.getItem(LOCAL_DATA_OWNER_KEY) !== owner) throw new Error("Could not verify reading scope owner.");
  rotateLocalDataOwnerEpoch();
  bindLocalReadingOwner(owner);
}

export function switchLocalReadingOwner(uid: string | null, apply?: () => void): void {
  const previousOwner = readBoundLocalOwner();
  bindLocalReadingOwner(previousOwner);
  bindReadingPersistence();
  if (previousOwner === uid) return;

  beginReadingScopeTransition(uid);
  let applying = false;
  let previous: CapturedReadingState | undefined;
  try {
    const next = parseReadingScope(localStorage.getItem(readingScopeKey(uid)));
    const key = readingScopeKey(previousOwner);
    previous = captureReadingState();
    const backup = JSON.stringify(previous);
    localStorage.setItem(key, backup);
    if (localStorage.getItem(key) !== backup) throw new Error("Could not verify the previous reading scope backup.");

    markReadingScopeApplying();
    applying = true;
    clearReaderSessionState();
    writeReadingOwner(uid);
    clearUserScopedReadingState();
    if (next) restoreReadingState(next);
    apply?.();
    readBoundLocalOwner();
    finishReadingScopeTransition();
  } catch (error) {
    if (!applying) {
      try {
        finishReadingScopeTransition();
      } catch {
        releaseLocalReadingTransition();
      }
      throw error;
    }
    const currentOwner = localStorage.getItem(LOCAL_DATA_OWNER_KEY);
    if (currentOwner !== uid && currentOwner !== previousOwner) {
      releaseLocalReadingTransition();
      throw error;
    }
    try {
      writeReadingOwner(previousOwner);
      readBoundLocalOwner();
      clearUserScopedReadingState();
      if (previous) restoreReadingState(previous);
      finishReadingScopeTransition();
    } catch {
      releaseLocalReadingTransition();
    }
    throw error;
  }
}

export function switchLocalReadingOwnerLocked(uid: string | null, apply?: () => void): Promise<void> {
  return withReadingScopeLock(() => {
    switchLocalReadingOwner(uid, apply);
  });
}

export function recoverInterruptedReadingScope(): Promise<void> {
  return withReadingScopeLock((exclusive) => {
    let transition: ReturnType<typeof claimInterruptedReadingScope>;
    try {
      transition = claimInterruptedReadingScope(exclusive);
    } catch (error) {
      if (error instanceof Error && /still be changing/i.test(error.message)) {
        releaseLocalReadingTransition();
        throw error;
      }
      // Corrupted or unparseable transition marker: clear it so the reader/app
      // does not stay permanently locked out across reloads.
      localStorage.removeItem(READING_SCOPE_TRANSITION_KEY);
      releaseLocalReadingTransition();
      bindLocalReadingOwner(localStorage.getItem(LOCAL_DATA_OWNER_KEY));
      bindReadingPersistence();
      return;
    }
    if (!transition) return;
    try {
      if (transition.phase === "preparing") {
        bindLocalReadingOwner(localStorage.getItem(LOCAL_DATA_OWNER_KEY));
        bindReadingPersistence();
        finishReadingScopeTransition();
        return;
      }
      let savedPrevious: CapturedReadingState | null = null;
      try {
        savedPrevious = parseReadingScope(localStorage.getItem(readingScopeKey(transition.previousOwner)));
      } catch {
        savedPrevious = null;
      }
      if (!savedPrevious) {
        // Backup missing or corrupted during applying: fail closed to guest scope
        // and clear the transition marker so the reader can reopen cleanly.
        writeReadingOwner(null);
        bindReadingPersistence();
        clearUserScopedReadingState();
        finishReadingScopeTransition();
        return;
      }
      writeReadingOwner(transition.previousOwner);
      bindReadingPersistence();
      clearUserScopedReadingState();
      restoreReadingState(savedPrevious);
      finishReadingScopeTransition();
    } catch (error) {
      releaseLocalReadingTransition();
      throw error;
    }
  });
}

function restoreReadingState(next: CapturedReadingState): void {
  useLibraryStore.setState({ items: next.library });
  useHistoryStore.setState({ items: next.history });
  useUpdateStore.setState({ items: next.updates });
  useStatsStore.setState({ totalReadingTimeMs: next.stats });
  useCollectionStore.setState({
    ...next.collections,
    folderSeedTags: next.collections.folderSeedTags ?? {},
    pendingCollectionOps: next.collections.pendingCollectionOps ?? [],
  });
  useSourcePreferencesStore.setState({ sourcePreferencesDirty: false });
  useSourcePreferencesStore.getState().syncWithCloud(
    next.sourcePreferences.disabledSources, next.sourcePreferences.hiddenFromHomeSources, 1,
  );
  useSourcePreferencesStore.setState({ sourcePreferencesDirty: next.sourcePreferences.sourcePreferencesDirty ?? false });
  useSettingsStore.setState(next.settings);
  useLibraryIdentityStore.setState({
    overlay: next.libraryIdentity
      ? decodeLibraryIdentityOverlay(next.libraryIdentity)
      : createEmptyLibraryIdentityOverlay(),
    lastUndo: null,
  });
}

export function clearUserScopedReadingState(): void {
  useHistoryStore.getState().clearHistory();
  useLibraryStore.getState().clearLibrary();
  useLibraryIdentityStore.getState().clearOverlay();
  useCollectionStore.getState().clearCollections();
  useUpdateStore.getState().clearUpdates();
  useStatsStore.getState().clearStats();
  useSourcePreferencesStore.getState().clearPreferences();

  useSettingsStore.setState({
    lastSyncedAt: null,
    mutedMangaKeys: [],
    perTitleSourcePreferences: {},
    pendingCanonicalSourcePrefs: {},
    pendingCanonicalOwnerUid: null,
    guestBannerSnoozedUntil: null,
    guestBannerDismissCount: 0,
  });
}

function clearReaderSessionState(): void {
  if (typeof sessionStorage === "undefined") return;

  for (let index = sessionStorage.length - 1; index >= 0; index -= 1) {
    const key = sessionStorage.key(index);
    if (key?.startsWith(READER_SESSION_PREFIX)) {
      sessionStorage.removeItem(key);
    }
  }
}

async function clearFirebasePersistentCache(): Promise<void> {
  const { db } = await initFirebase();
  if (!db) return;

  const { clearIndexedDbPersistence, terminate } = await import("firebase/firestore");
  await terminate(db);
  await clearIndexedDbPersistence(db);
}

export async function clearSharedDeviceData(): Promise<void> {
  clearUserScopedReadingState();
  useSettingsStore.getState().setDealbreakerBlacklist({ tags: [], mode: "hide" });
  await useDownloadStore.getState().clearDownloads();
  await clearAutomaticCache();
  clearReaderSessionState();
  for (let index = localStorage.length - 1; index >= 0; index -= 1) {
    const key = localStorage.key(index);
    if (key && (key.startsWith(READING_SCOPE_PREFIX) || key.startsWith(READING_LOCAL_ONLY_PREFIX) || key === READING_SCOPE_TRANSITION_KEY ||
        key.startsWith("yomirra_guest_backup_") || key === "yomirra_last_guest_backup_key")) localStorage.removeItem(key);
  }
  clearLocalDataOwnerUid();
  await clearFirebasePersistentCache();
}
