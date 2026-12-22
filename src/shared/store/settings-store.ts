import { cleanupPeriod } from "@/shared/lib/library/reading-queue";
import {
  libraryFilters,
  splitLegacyLibrarySort,
  type LibraryFilter,
  type LibrarySort,
} from "@/shared/lib/library/sorting";
import { create } from "zustand";
import {
  normalizeAccent,
  normalizeMotionMode,
  type AccentPalette,
  type MotionMode,
} from "@/shared/config/appearance";
import { persist } from "zustand/middleware";
import { getLocalDataOwnerUid } from "@/shared/lib/local-data-owner";
import { normalizeBlacklist, type DealbreakerBlacklist } from "@/shared/lib/dealbreakers";
import { CONTENT_PREFERENCE_COOKIE, NON_EXPLICIT_PREFERENCE_COOKIE, DATA_SAVER_COOKIE, LANGUAGE_PREFERENCE_COOKIE, shouldHideNsfw } from "@/shared/sources/content-policy";
import { clearAutomaticAppCaches } from "@/shared/lib/pwa-cache-policy";

function expireAutomaticCachesAfterNsfwOptOut(): void {
  if (typeof caches === "undefined") return;
  // Clear automatic metadata, images and pages from opt-in sessions.
  // Explicit offline downloads and personal records remain untouched.
  void clearAutomaticAppCaches(caches).catch(() => {
    // Storage can be unavailable; UI content boundaries still apply.
  });
}

function syncReadPreferenceCookie(hideNsfw: boolean): void {
  if (typeof document !== "undefined") {
    document.cookie = hideNsfw
      ? `${CONTENT_PREFERENCE_COOKIE}=; path=/; max-age=0; SameSite=Lax`
      : `${CONTENT_PREFERENCE_COOKIE}=false; path=/; max-age=31536000; SameSite=Lax`;
  }
}

function syncNonExplicitCookie(enabled: boolean): void {
  if (typeof document !== "undefined") {
    document.cookie = enabled
      ? `${NON_EXPLICIT_PREFERENCE_COOKIE}=true; path=/; max-age=31536000; SameSite=Lax`
      : `${NON_EXPLICIT_PREFERENCE_COOKIE}=; path=/; max-age=0; SameSite=Lax`;
  }
}

function readPreferenceCookie(name: string): string | null {
  if (typeof document === "undefined") return null;
  const value = document.cookie.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
  return value ? value.slice(name.length + 1) : null;
}

function syncOtherReadCookies(state: Pick<SettingsState, "dataSaver" | "preferredLanguages">): void {
  if (typeof document === "undefined") return;
  document.cookie = `${DATA_SAVER_COOKIE}=${state.dataSaver === true}; path=/; max-age=31536000; SameSite=Lax`;
  document.cookie = `${LANGUAGE_PREFERENCE_COOKIE}=${encodeURIComponent((state.preferredLanguages ?? DEFAULT_PREFERRED_LANGUAGES).join(","))}; path=/; max-age=31536000; SameSite=Lax`;
}

export type SourceRoutingMode = "MANUAL" | "PREFERRED" | "AUTO_SAFE";

export const DEFAULT_GLOBAL_SOURCE_ORDER: string[] = [
  "mangadex",
  "komiku",
  "komiknesia",
  "komikindo",
  "komiku-ii",
  "asurascans",
  "shinigami",
];

export const DEFAULT_PREFERRED_LANGUAGES: string[] = ["id", "en"];

export type SearchDockPosition = "right" | "left";

interface SettingsState {
  dealbreakerBlacklist: DealbreakerBlacklist;
  setDealbreakerBlacklist: (value: DealbreakerBlacklist) => void;
  accentPalette: AccentPalette;
  setAccentPalette: (accent: AccentPalette) => void;
  motionMode: MotionMode;
  setMotionMode: (mode: MotionMode) => void;
  searchDockPosition: SearchDockPosition;
  setSearchDockPosition: (position: SearchDockPosition) => void;
  dataSaver: boolean;
  setDataSaver: (enabled: boolean) => void;
  hideNsfw: boolean;
  setHideNsfw: (enabled: boolean) => void;
  showNonExplicit: boolean;
  setNonExplicitPreference: (enabled: boolean) => void;
  lastSyncedAt: string | null;
  setLastSyncedAt: (date: string | null) => void;
  keepScreenAwake: boolean;
  setKeepScreenAwake: (enabled: boolean) => void;

  // Notification Preferences
  checkOnAppStart: boolean;
  readingCleanupDays: number;
  bookmarkSort: LibrarySort;
  setBookmarkSort: (value: LibrarySort) => void;
  bookmarkFilters: LibraryFilter[];
  setBookmarkFilters: (value: readonly LibraryFilter[]) => void;
  setReadingCleanupDays: (days: number) => void;
  setCheckOnAppStart: (enabled: boolean) => void;
  minimumCheckIntervalMinutes: number;
  setMinimumCheckIntervalMinutes: (minutes: number) => void;
  notifyForAllLibraryItems: boolean;
  setNotifyForAllLibraryItems: (enabled: boolean) => void;
  suppressNoticeUpdates: boolean;
  setSuppressNoticeUpdates: (enabled: boolean) => void;
  mutedMangaKeys: string[];
  muteManga: (key: string) => void;
  unmuteManga: (key: string) => void;

  routingMode: SourceRoutingMode;
  setRoutingMode: (mode: SourceRoutingMode) => void;
  globalSourceOrder: string[];
  setGlobalSourceOrder: (order: string[]) => void;
  preferredLanguages: string[];
  setPreferredLanguages: (langs: string[]) => void;
  perTitleSourcePreferences: Record<string, string>;
  setPerTitleSourcePreference: (titleKey: string, sourceId: string) => void;
  clearPerTitleSourcePreference: (titleKey: string) => void;
  pendingCanonicalSourcePrefs: Record<string, string | null>;
  pendingCanonicalOwnerUid: string | null;
  acknowledgeCanonicalSourcePref: (uid: string, titleKey: string, value: string | null) => void;
  applyCloudCanonicalSourcePrefs: (uid: string, sourcePrefs: Record<string, string>) => void;
  markCanonicalSourcePrefsPending: (uid: string) => void;

  listingViewMode: "grid" | "compact";
  setListingViewMode: (mode: "grid" | "compact") => void;

  // Guest Sync Reminder Banner
  guestBannerSnoozedUntil: number | null;
  guestBannerDismissCount: number;
  dismissGuestBanner: (totalItems: number) => void;
  resetGuestBanner: () => void;
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set, get) => ({
      dealbreakerBlacklist: normalizeBlacklist(),
      setDealbreakerBlacklist: (value) => set({ dealbreakerBlacklist: normalizeBlacklist(value) }),
      accentPalette: "aka-shu",
      setAccentPalette: (accentPalette) => set({ accentPalette }),
      motionMode: "active",
      setMotionMode: (motionMode) => set({ motionMode: normalizeMotionMode(motionMode) }),
      searchDockPosition: "right",
      setSearchDockPosition: (searchDockPosition) => set({ searchDockPosition }),
      dataSaver: false,
      setDataSaver: (enabled) => { set({ dataSaver: enabled }); syncOtherReadCookies(get()); },
      hideNsfw: true, // Default to true for safety
      showNonExplicit: false,
      setNonExplicitPreference: (enabled) => {
        const wasEnabled = get().showNonExplicit;
        syncNonExplicitCookie(enabled);
        set({ showNonExplicit: enabled });
        if (wasEnabled && !enabled) expireAutomaticCachesAfterNsfwOptOut();
      },
      setHideNsfw: (enabled) => {
        const wasHidden = get().hideNsfw;
        syncReadPreferenceCookie(enabled);
        set({ hideNsfw: enabled });
        if (enabled && !wasHidden) expireAutomaticCachesAfterNsfwOptOut();
      },
      lastSyncedAt: null,
      setLastSyncedAt: (date) => set({ lastSyncedAt: date }),
      keepScreenAwake: true,
      setKeepScreenAwake: (enabled) => set({ keepScreenAwake: enabled }),

      // Notification Preferences Defaults (SET-02: 6 Jam default)
      checkOnAppStart: true,
      readingCleanupDays: 60,
      bookmarkSort: "updatedAt",
      // A legacy filter value ("unread" | "completed" | "offline") keeps its meaning as a filter.
      setBookmarkSort: (value) => set((state) => {
        const legacy = splitLegacyLibrarySort(value);
        return {
          bookmarkSort: legacy.sort,
          bookmarkFilters: libraryFilters([...state.bookmarkFilters, ...legacy.filters]),
        };
      }),
      bookmarkFilters: [],
      setBookmarkFilters: (value) => set({ bookmarkFilters: libraryFilters(value) }),
      setReadingCleanupDays: (days) => set({ readingCleanupDays: cleanupPeriod(days) }),
      setCheckOnAppStart: (enabled) => set({ checkOnAppStart: enabled }),
      minimumCheckIntervalMinutes: 360,
      setMinimumCheckIntervalMinutes: (minutes) => set({ minimumCheckIntervalMinutes: minutes }),
      notifyForAllLibraryItems: true,
      setNotifyForAllLibraryItems: (enabled) => set({ notifyForAllLibraryItems: enabled }),
      suppressNoticeUpdates: true,
      setSuppressNoticeUpdates: (enabled) => set({ suppressNoticeUpdates: enabled }),
      mutedMangaKeys: [],
      muteManga: (key) => set((state) => ({
        mutedMangaKeys: state.mutedMangaKeys.includes(key)
          ? state.mutedMangaKeys
          : [...state.mutedMangaKeys, key]
      })),
      unmuteManga: (key) => set((state) => ({
        mutedMangaKeys: state.mutedMangaKeys.filter(k => k !== key)
      })),

      routingMode: "PREFERRED",
      setRoutingMode: (mode) => set({ routingMode: mode }),
      globalSourceOrder: DEFAULT_GLOBAL_SOURCE_ORDER,
      setGlobalSourceOrder: (order) => set({ globalSourceOrder: order }),
      preferredLanguages: DEFAULT_PREFERRED_LANGUAGES,
      setPreferredLanguages: (langs) => { set({ preferredLanguages: langs }); syncOtherReadCookies(get()); },
      perTitleSourcePreferences: {},
      pendingCanonicalSourcePrefs: {},
      pendingCanonicalOwnerUid: null,
      acknowledgeCanonicalSourcePref: (uid, titleKey, value) => set(state => {
        if (state.pendingCanonicalOwnerUid !== uid ||
            !Object.hasOwn(state.pendingCanonicalSourcePrefs, titleKey) ||
            state.pendingCanonicalSourcePrefs[titleKey] !== value) return state;
        const pending = { ...state.pendingCanonicalSourcePrefs };
        delete pending[titleKey];
        return { pendingCanonicalSourcePrefs: pending };
      }),
      applyCloudCanonicalSourcePrefs: (uid, sourcePrefs) => set(state => {
        if (getLocalDataOwnerUid() !== uid) return state;
        const next = { ...sourcePrefs };
        const pending = state.pendingCanonicalOwnerUid === uid
          ? state.pendingCanonicalSourcePrefs : {};
        for (const [key, sourceId] of Object.entries(pending)) {
          if (sourceId === null) delete next[key];
          else next[key] = sourceId;
        }
        return { perTitleSourcePreferences: next };
      }),
      markCanonicalSourcePrefsPending: (uid) => set(state => ({
        pendingCanonicalOwnerUid: uid,
        pendingCanonicalSourcePrefs: Object.fromEntries(
          Object.entries(state.perTitleSourcePreferences).map(([key, value]) => [key, value]),
        ),
      })),
      setPerTitleSourcePreference: (titleKey, sourceId) => {
        const uid = getLocalDataOwnerUid();
        set(state => ({
          perTitleSourcePreferences: { ...state.perTitleSourcePreferences, [titleKey]: sourceId },
          ...(uid ? {
            pendingCanonicalOwnerUid: uid,
            pendingCanonicalSourcePrefs: { ...state.pendingCanonicalSourcePrefs, [titleKey]: sourceId },
          } : {}),
        }));
        if (uid) {
          void import("@/shared/lib/canonical-preference-cloud")
            .then(api => api.writeCanonicalPreferredSource(uid, titleKey, sourceId))
            .then(() => get().acknowledgeCanonicalSourcePref(uid, titleKey, sourceId))
            .catch(error => console.warn("Canonical source choice saved locally; cloud sync pending", error));
        }
      },
      clearPerTitleSourcePreference: (titleKey) => {
        const uid = getLocalDataOwnerUid();
        set(state => {
          const prefs = { ...state.perTitleSourcePreferences };
          delete prefs[titleKey];
          return {
            perTitleSourcePreferences: prefs,
            ...(uid ? {
              pendingCanonicalOwnerUid: uid,
              pendingCanonicalSourcePrefs: { ...state.pendingCanonicalSourcePrefs, [titleKey]: null },
            } : {}),
          };
        });
        if (uid) {
          void import("@/shared/lib/canonical-preference-cloud")
            .then(api => api.writeCanonicalPreferredSource(uid, titleKey, null))
            .then(() => get().acknowledgeCanonicalSourcePref(uid, titleKey, null))
            .catch(error => console.warn("Canonical source reset saved locally; cloud sync pending", error));
        }
      },

      listingViewMode: "grid",
      setListingViewMode: (mode) => set({ listingViewMode: mode }),

      // Guest Sync Reminder Banner Defaults
      guestBannerSnoozedUntil: null,
      guestBannerDismissCount: 0,
      dismissGuestBanner: (totalItems: number) => set((state) => {
        const isEscalated = totalItems >= 15 && state.guestBannerDismissCount > 0;
        const days = isEscalated ? 3 : 7;
        const durationMs = days * 24 * 60 * 60 * 1000;
        return {
          guestBannerSnoozedUntil: Date.now() + durationMs,
          guestBannerDismissCount: state.guestBannerDismissCount + 1,
        };
      }),
      resetGuestBanner: () => set({
        guestBannerSnoozedUntil: null,
        guestBannerDismissCount: 0,
      }),
    }),
    {
      name: "yomirra-settings",
      onRehydrateStorage: () => (state) => {
        const cookieHideNsfw = readPreferenceCookie(CONTENT_PREFERENCE_COOKIE);
        const cookieShowNonExplicit = readPreferenceCookie(NON_EXPLICIT_PREFERENCE_COOKIE);
        if (state && (cookieHideNsfw !== null || cookieShowNonExplicit !== null)) {
          useSettingsStore.setState({
            ...(cookieHideNsfw !== null ? { hideNsfw: shouldHideNsfw(cookieHideNsfw) } : {}),
            ...(cookieShowNonExplicit !== null ? { showNonExplicit: cookieShowNonExplicit === "true" } : {}),
          });
        }
        syncReadPreferenceCookie(cookieHideNsfw !== null ? shouldHideNsfw(cookieHideNsfw) : state?.hideNsfw !== false);
        syncNonExplicitCookie(cookieShowNonExplicit !== null ? cookieShowNonExplicit === "true" : state?.showNonExplicit === true);
        if (state) syncOtherReadCookies(state);
      },
      version: 7,
      merge: (saved, current) => {
        const state = saved as Partial<SettingsState> | undefined;
        const legacySort = splitLegacyLibrarySort(state?.bookmarkSort);
        return {
          ...current,
          ...state,
          dealbreakerBlacklist: normalizeBlacklist(state?.dealbreakerBlacklist),
          readingCleanupDays: cleanupPeriod(state?.readingCleanupDays),
          bookmarkSort: legacySort.sort,
          bookmarkFilters: libraryFilters([...libraryFilters(state?.bookmarkFilters), ...legacySort.filters]),
          suppressNoticeUpdates: state?.suppressNoticeUpdates !== false,
          accentPalette: normalizeAccent(state?.accentPalette),
          motionMode: normalizeMotionMode(state?.motionMode),
          searchDockPosition: state?.searchDockPosition === "left" ? "left" : "right",
        };
      },
      migrate: (saved, version: number) => {
        const persistedState = (saved ?? {}) as Partial<SettingsState> & {
          adultOptInUid?: string;
          nonExplicitOptInUid?: string;
        };
        if (version === 0) {
          persistedState.checkOnAppStart = true;
          persistedState.minimumCheckIntervalMinutes = 360;
          persistedState.notifyForAllLibraryItems = true;
          persistedState.mutedMangaKeys = [];
        }
        if (version < 2) {
          persistedState.routingMode = persistedState.routingMode || "PREFERRED";
          persistedState.globalSourceOrder = persistedState.globalSourceOrder || DEFAULT_GLOBAL_SOURCE_ORDER;
          persistedState.preferredLanguages = persistedState.preferredLanguages || DEFAULT_PREFERRED_LANGUAGES;
          persistedState.perTitleSourcePreferences = persistedState.perTitleSourcePreferences || {};
        }
        if (version < 3) {
          if (!persistedState.minimumCheckIntervalMinutes || persistedState.minimumCheckIntervalMinutes < 60) {
            persistedState.minimumCheckIntervalMinutes = 360;
          }
        }
        if (version < 4) {
          // An older local preference is not proof of age; require a fresh opt-in.
          persistedState.hideNsfw = true;
        }
        if (version < 5) delete persistedState.adultOptInUid;
        if (version < 6) delete persistedState.nonExplicitOptInUid;
        delete persistedState.adultOptInUid;
        delete persistedState.nonExplicitOptInUid;
        return persistedState as SettingsState;
      },
      partialize: (state) => ({ ...state }),
    }
  )
);

/**
 * Precedence: explicit user setting > site default > hardcoded fallback
 */
export function resolveEffectiveDataSaver(
  userExplicitSetting?: boolean | null,
  siteDefault?: boolean | null,
  hardcodedFallback: boolean = false
): boolean {
  if (typeof userExplicitSetting === "boolean") {
    return userExplicitSetting;
  }
  if (typeof siteDefault === "boolean") {
    return siteDefault;
  }
  return hardcodedFallback;
}
