"use client";

import * as React from "react";
import { useReducedMotion } from "motion/react";
import { useLibraryIdentityStore } from "@/shared/store/library-identity-store";
import { useHistoryStore } from "@/shared/store/history-store";
import { useLibraryStore } from "@/shared/store/library-store";
import {
  canonicalSourceKey,
  groupVerifiedCatalogEntries,
} from "@/shared/lib/canonical-identity";
import { indexDiscoveryCatalog } from "@/shared/lib/reviewed-catalog";
import {
  filterVisibleDiscoveryItems,
  resolveContinueReadingWorks,
} from "@/shared/lib/work-resolution";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useNsfwSourceIds } from "@/shared/hooks/use-nsfw-source-ids";
import { useCollectionStore } from "@/shared/store/collection-store";
import { ContinueReadingList } from "./continue-reading-list";
import { EditorialSpotlight } from "./editorial-spotlight";
import { HomeLeaderboardPanel } from "./home-leaderboard-panel";
import { extendCatalogEvidence } from "@/shared/lib/catalog-evidence";
import { SectionStack } from "@/components/ui/section-stack";
import { HomeHero } from "./home-hero";
import {
  selectHeroCandidates,
  selectRecentlyUpdatedItems,
  selectSpotlightItems,
  type HomeFeedManga,
} from "./home-feed-selection";
import { MangaCard } from "@/components/komik/card";
import { MangaGrid } from "@/components/komik/manga-grid";
import { ViewModeToggle } from "@/components/komik/view-mode-toggle";
import { ArrowRight, BookmarkSimple, Compass } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import Link from "next/link";

export interface HomeFeedClientProps {
  unifiedPopular: HomeFeedManga[];
  unifiedLatest: HomeFeedManga[];
  catalogState?: "unavailable" | "partial" | "empty";
  loadingFallback?: boolean;
}

export const SPOTLIGHT_AUTOPLAY_MS = 8_000;
const SWIPE_THRESHOLD_PX = 40;
/** Home only teases the newest releases; the full feed lives behind "Lihat semua". */
export const HOME_RECENT_LIMIT = 6;
const EMPTY_PER_TITLE_PREFS: Record<string, string> = {};

const EMPTY_DISABLED_SOURCES: string[] = [];
const EMPTY_SOURCE_IDS: ReadonlySet<string> = new Set();

export function HomeFeedClient({
  unifiedPopular,
  unifiedLatest,
  catalogState,
  loadingFallback = false,
}: HomeFeedClientProps) {
  const [isMounted, setIsMounted] = React.useState(false);
  React.useEffect(() => setIsMounted(true), []);

  const identityOverlay = useLibraryIdentityStore(state => state.overlay);
  const storedHiddenFromHome = useSourcePreferencesStore(state => state.hiddenFromHomeSources);
  const historyItemsMap = useHistoryStore((state) => state.items);
  const historyHydrated = useHistoryStore((state) => state._hasHydrated);
  const getContinueReadingBySource = useHistoryStore((state) => state.getContinueReadingBySource);
  const savedLibraryMap = useLibraryStore((state) => state.items);
  const perTitlePrefs = useSettingsStore(
    (state) => state.perTitleSourcePreferences ?? EMPTY_PER_TITLE_PREFS,
  );

  const storedDisabledSourceIds = useSourcePreferencesStore((state) => state.disabledSources);
  const storedHideNsfw = useSettingsStore((state) => state.hideNsfw);
  const storedShowNonExplicit = useSettingsStore((state) => state.showNonExplicit);
  const storedListingViewMode = useSettingsStore((state) => state.listingViewMode);
  const { status: nsfwStatus, ids: storedNsfwSourceIds } = useNsfwSourceIds();
  const readingStatusByManga = useCollectionStore(
    (state) => state.readingStatusByManga
  );
  const prefersReducedMotion = useReducedMotion();
  const calmMotion = useSettingsStore((state) => state.motionMode === "calm");

  const hiddenFromHome = isMounted ? storedHiddenFromHome : EMPTY_DISABLED_SOURCES;
  const disabledSourceIds = isMounted ? storedDisabledSourceIds : EMPTY_DISABLED_SOURCES;
  const hideNsfw = isMounted ? storedHideNsfw : true;
  const showNonExplicit = isMounted ? storedShowNonExplicit : false;
  const listingViewMode = isMounted ? storedListingViewMode : "grid";
  const nsfwSourceIds = isMounted ? storedNsfwSourceIds : EMPTY_SOURCE_IDS;
  const reducedMotion = isMounted ? Boolean(prefersReducedMotion || calmMotion) : false;

  const historyItems = React.useMemo(() => {
    if (!isMounted || !historyItemsMap) return [];
    return resolveContinueReadingWorks({
      rawHistoryItems: getContinueReadingBySource(),
      identityOverlay,
      historyItemsMap,
      savedLibraryMap,
      perTitlePrefs,
      readingStatusByManga,
      disabledSourceIds,
      hideNsfw,
      showNonExplicit,
      nsfwStatus,
      nsfwSourceIds,
      limit: 10,
    });
  }, [
    isMounted,
    identityOverlay,
    historyItemsMap,
    getContinueReadingBySource,
    readingStatusByManga,
    disabledSourceIds,
    hideNsfw,
    showNonExplicit,
    nsfwStatus,
    nsfwSourceIds,
    savedLibraryMap,
    perTitlePrefs,
  ]);

  const discoveryDisabled = React.useMemo(() => [...disabledSourceIds, ...(hiddenFromHome ?? [])], [disabledSourceIds, hiddenFromHome]);
  const filteredPopular = React.useMemo(
    () =>
      filterVisibleDiscoveryItems(unifiedPopular, {
        disabledSourceIds: discoveryDisabled,
        hideNsfw,
        showNonExplicit,
        nsfwSourceIds,
      }),
    [unifiedPopular, discoveryDisabled, hideNsfw, showNonExplicit, nsfwSourceIds]
  );

  const filteredLatest = React.useMemo(
    () =>
      filterVisibleDiscoveryItems(unifiedLatest, {
        disabledSourceIds: discoveryDisabled,
        hideNsfw,
        showNonExplicit,
        nsfwSourceIds,
      }),
    [unifiedLatest, discoveryDisabled, hideNsfw, showNonExplicit, nsfwSourceIds]
  );

  const discoveryItems =
    filteredLatest.length > 0 ? filteredLatest : filteredPopular;

  const verifiedDiscoveryIndex = React.useMemo(
    () => extendCatalogEvidence([...filteredLatest,...filteredPopular].map(manga=>({sourceId:manga.sourceId,manga})), indexDiscoveryCatalog(groupVerifiedCatalogEntries(
      Object.values(savedLibraryMap).filter(item => item.isBookmarked !== false),
    ))),
    [savedLibraryMap,filteredLatest,filteredPopular],
  );

  const personalizedKeys = React.useMemo(() => new Set(
    historyItems.map(item => {
      const ref = canonicalSourceKey(item.sourceId, item.mangaId);
      return verifiedDiscoveryIndex.get(ref) ?? ref;
    })
  ), [historyItems, verifiedDiscoveryIndex]);

  const spotlightItems = React.useMemo(
    () => selectSpotlightItems(discoveryItems, 10, verifiedDiscoveryIndex),
    [discoveryItems, verifiedDiscoveryIndex]
  );

  const heroCandidates = React.useMemo(
    () =>
      selectHeroCandidates(discoveryItems, spotlightItems, 15, verifiedDiscoveryIndex).map((item) => ({
        coverUrl: item.coverUrl,
        title: item.title,
        sourceId: item.sourceId,
        contentRating: item.contentRating,
        isNsfw: item.isNsfw,
      })),
    [discoveryItems, spotlightItems, verifiedDiscoveryIndex]
  );

  const [spotlightIndex, setSpotlightIndex] = React.useState(0);
  const [spotlightDirection, setSpotlightDirection] = React.useState<1 | -1>(1);
  const [isHoveringSpotlight, setIsHoveringSpotlight] = React.useState(false);
  const [isFocusInsideSpotlight, setIsFocusInsideSpotlight] = React.useState(false);
  const [isTouchingSpotlight, setIsTouchingSpotlight] = React.useState(false);
  const [isDocumentHidden, setIsDocumentHidden] = React.useState(false);
  const [isSpotlightPaused, setIsSpotlightPaused] = React.useState(false);
  const [spotlightAnnouncement, setSpotlightAnnouncement] = React.useState("");
  const touchStartX = React.useRef<number | null>(null);

  const totalSpotlights = spotlightItems.length;

  React.useEffect(() => {
    if (spotlightIndex < totalSpotlights) return;
    setSpotlightIndex(totalSpotlights > 0 ? totalSpotlights - 1 : 0);
  }, [spotlightIndex, totalSpotlights]);

  React.useEffect(() => {
    const handleVisibilityChange = () => setIsDocumentHidden(document.hidden);
    handleVisibilityChange();
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () =>
      document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, []);

  const moveSpotlight = React.useCallback(
    (direction: 1 | -1) => {
      if (totalSpotlights <= 1) return;

      setSpotlightDirection(direction);
      setSpotlightIndex((current) =>
        direction === 1
          ? (current + 1) % totalSpotlights
          : (current - 1 + totalSpotlights) % totalSpotlights
      );
    },
    [totalSpotlights]
  );

  const moveSpotlightManually = React.useCallback(
    (direction: 1 | -1) => {
      if (totalSpotlights <= 1) return;
      const nextIndex = (spotlightIndex + direction + totalSpotlights) % totalSpotlights;
      const nextItem = spotlightItems[nextIndex];
      moveSpotlight(direction);
      if (nextItem) {
        setSpotlightAnnouncement(
          `Sorotan ${nextIndex + 1} dari ${totalSpotlights}: ${nextItem.title}`
        );
      }
    },
    [moveSpotlight, spotlightIndex, spotlightItems, totalSpotlights]
  );

  const isAutoplayPaused =
    isSpotlightPaused ||
    isHoveringSpotlight ||
    isFocusInsideSpotlight ||
    isTouchingSpotlight ||
    isDocumentHidden;

  React.useEffect(() => {
    if (
      reducedMotion ||
      isAutoplayPaused ||
      totalSpotlights <= 1
    ) {
      return;
    }

    const timeout = window.setTimeout(
      () => moveSpotlight(1),
      SPOTLIGHT_AUTOPLAY_MS
    );

    return () => window.clearTimeout(timeout);
  }, [
    reducedMotion,
    isAutoplayPaused,
    totalSpotlights,
    spotlightIndex,
    moveSpotlight,
  ]);

  const currentSpotlight =
    spotlightItems[spotlightIndex] ?? spotlightItems[0];

  const updateHariIni = React.useMemo(
    () => selectRecentlyUpdatedItems(filteredLatest, personalizedKeys, HOME_RECENT_LIMIT, verifiedDiscoveryIndex),
    [filteredLatest, personalizedKeys, verifiedDiscoveryIndex]
  );

  return (
    <SectionStack level="page">
      {/* Returning readers resume first; new readers see discovery immediately. */}
      {historyItems.length > 0 && (
        <section
          id="continue-reading-section"
          className="flex flex-col"
        >
          <ContinueReadingList items={historyItems} />
        </section>
      )}

      <section
        id={loadingFallback ? "hero-section-loading" : "hero-section"}
        aria-label="Pembuka Beranda"
      >
        <HomeHero
          candidates={heroCandidates}
          loadingFallback={loadingFallback}
          feedHydrated={isMounted && historyHydrated && (nsfwStatus !== "LOADING" || !Object.keys(historyItemsMap).length)}
        />
      </section>

      {/* Catalog problems surface right under the hero, never below the feed. */}
      {catalogState && <section role="status" className="koma-inset p-3">
        <h2 className="text-sm font-semibold text-text-primary">{catalogState === "unavailable" ? "Sumber bacaan belum bisa dimuat" : catalogState === "partial" ? "Sebagian sumber belum bisa dimuat" : "Belum ada hasil dari sumber aktif"}</h2>
        <p className="mt-0.5 text-xs text-text-secondary">{catalogState === "empty" ? "Sumber sudah merespons, tetapi belum ada komik yang sesuai. Kamu tetap bisa mencari judul atau memeriksa pilihan sumber." : "Ada permintaan katalog yang gagal. Pencarian cepat, Library, dan riwayat di perangkat tetap tersedia."}</p>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm font-semibold">
          <Button type="button" variant="secondary" onClick={() => window.location.reload()}>Coba lagi</Button>
          <Link href="/sources" className="ink-btn ink-btn-ghost min-h-11 text-xs">Kelola sumber</Link>
        </div>
      </section>}

      {/* Discovery & Peringkat (Immediate entry for Zero History, Secondary for Returning) */}
      {(currentSpotlight || filteredPopular.length > 0) && <section
        id="spotlight-section"
        aria-labelledby="spotlight-title"
        className="flex min-w-0 flex-col gap-3.5 sm:gap-4"
      >
        <div className="flex items-center gap-2">
          <h2
            id="spotlight-title"
            className="text-lg font-bold tracking-tight text-text-primary sm:text-xl"
          >
            Sorotan &amp; peringkat
          </h2>
        </div>

        {currentSpotlight ? (
          <div className="home-spotlight-grid">
            <div
              data-testid="spotlight-carousel"
              className="flex min-w-0 items-stretch"
              onMouseEnter={() => setIsHoveringSpotlight(true)}
              onMouseLeave={() => setIsHoveringSpotlight(false)}
              onFocusCapture={() => setIsFocusInsideSpotlight(true)}
              onBlurCapture={(event) => {
                const nextTarget = event.relatedTarget;
                if (
                  !(nextTarget instanceof Node) ||
                  !event.currentTarget.contains(nextTarget)
                ) {
                  setIsFocusInsideSpotlight(false);
                }
              }}
              onTouchStart={(event) => {
                touchStartX.current = event.touches[0]?.clientX ?? null;
                setIsTouchingSpotlight(true);
              }}
              onTouchEnd={(event) => {
                const startX = touchStartX.current;
                const endX = event.changedTouches[0]?.clientX;
                touchStartX.current = null;
                setIsTouchingSpotlight(false);

                if (startX === null || endX === undefined) return;
                const delta = startX - endX;

                if (Math.abs(delta) < SWIPE_THRESHOLD_PX) return;
                moveSpotlightManually(delta > 0 ? 1 : -1);
              }}
              onTouchCancel={() => {
                touchStartX.current = null;
                setIsTouchingSpotlight(false);
              }}
            >
              <EditorialSpotlight
                manga={currentSpotlight}
                sourceId={currentSpotlight.sourceId}
                sourceName={currentSpotlight.sourceName}
                direction={spotlightDirection}
                currentIndex={spotlightIndex}
                totalCount={totalSpotlights}
                isPaused={isSpotlightPaused}
                announcement={spotlightAnnouncement}
                onNext={() => moveSpotlightManually(1)}
                onPrev={() => moveSpotlightManually(-1)}
                onTogglePause={() => setIsSpotlightPaused((paused) => !paused)}
              />
            </div>

            <HomeLeaderboardPanel items={filteredPopular} />
          </div>
        ) : (
          <div className="grid min-w-0 grid-cols-1">
            <HomeLeaderboardPanel items={filteredPopular} />
          </div>
        )}
      </section>}

      {updateHariIni.length > 0 && (
        <section
          id="recently-updated-section"
          aria-labelledby="recently-updated-title"
          className="flex flex-col gap-3.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <h2
              id="recently-updated-title"
              className="shrink-0 whitespace-nowrap text-lg font-bold tracking-tight text-text-primary sm:text-xl"
            >
              <span>Baru diperbarui</span>
            </h2>

            <div className="ml-auto flex shrink-0 items-center gap-2.5 sm:gap-3">
              <ViewModeToggle />
              <Link
                href="/library"
                className="group inline-flex min-h-11 shrink-0 items-center gap-1 whitespace-nowrap rounded-sm px-1.5 text-xs font-bold text-accent hover:bg-accent/5 focus-visible:outline-2 focus-visible:outline-accent"
              >
                <span>Lihat semua</span>
                <ArrowRight
                  size={13}
                  weight="regular"
                  className="transition-transform group-hover:translate-x-0.5"
                  aria-hidden="true"
                />
              </Link>
            </div>
          </div>

          <MangaGrid viewMode={listingViewMode}>
            {updateHariIni.map((manga, index) => (
              <MangaCard
                key={`${manga.sourceId}-${manga.id}`}
                variant={listingViewMode === "compact" ? "list" : "grid"}
                manga={manga}
                sourceId={manga.sourceId}
                hideSynopsis={!manga.description}
                priority={index < 4}
              />
            ))}
            {listingViewMode === "grid" && (
              <div className="koma-inset col-span-full mt-4 flex flex-col items-center justify-center p-6 text-center">
                <Compass size={32} className="text-accent mb-2" weight="duotone" />
                <h3 className="font-bold text-base text-text-primary">Cari komik lain</h3>
                <p className="text-xs text-text-muted mt-1 max-w-sm">Pilih genre, status rilis, atau peringkat.</p>
                <Button asChild variant="primary" className="mt-4">
                  <Link href="/search">Cari komik</Link>
                </Button>
              </div>
            )}
          </MangaGrid>
        </section>
      )}

      {historyItems.length === 0 && (
        <aside
          aria-label="Info Library"
          className="koma-inset p-4 sm:p-5 flex items-center justify-between gap-4"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="ink-badge size-10 rounded-sm bg-accent-dim text-accent flex items-center justify-center shrink-0">
              <BookmarkSimple size={18} weight="fill" />
            </div>
            <div className="min-w-0">
              <p className="text-xs sm:text-sm font-semibold text-text-primary truncate">
                Simpan &amp; tandai komik favoritmu di Library
              </p>
              <p className="text-xs text-text-muted truncate">
                Data tersimpan otomatis di perangkatmu, tanpa perlu akun.
              </p>
            </div>
          </div>
          <Link
            href="/bookmark"
            className="ink-btn ink-btn-secondary shrink-0 text-xs"
          >
            <span>Buka Library</span>
            <ArrowRight size={14} weight="regular" aria-hidden="true" />
          </Link>
        </aside>
      )}
    </SectionStack>
  );
}

