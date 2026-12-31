"use client";

import { useRouter } from "next/navigation";
import * as React from "react";
import { useReducedMotion } from "motion/react";
import { useLibraryIdentityStore } from "@/shared/store/library-identity-store";
import { useDeviceOffline } from "@/shared/hooks/use-device-offline";
import { useDownloadStore } from "@/shared/store/download-store";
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
import { MangaCover } from "@/components/komik/manga-cover";
import { MangaGrid } from "@/components/komik/manga-grid";
import { ViewModeToggle } from "@/components/komik/view-mode-toggle";
import { ArrowRight, BookmarkSimple, Compass, CalendarBlank, Trophy, SquaresFour } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import Link from "next/link";

export interface HomeFeedClientProps {
  unifiedPopular: HomeFeedManga[];
  unifiedLatest: HomeFeedManga[];
  catalogState?: "unavailable" | "partial" | "empty";
  loadingFallback?: boolean;
}

const SWIPE_THRESHOLD_PX = 40;
const SPOTLIGHT_DWELL_MS = 5_000;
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
  const router = useRouter();
  const [pending, retry] = React.useTransition();
  const [isMounted, setIsMounted] = React.useState(false);
  React.useEffect(() => setIsMounted(true), []);

  const downloads = useDownloadStore(state => state.downloads);
  const deviceOffline = useDeviceOffline();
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

  const hiddenFromHome = isMounted ? storedHiddenFromHome : EMPTY_DISABLED_SOURCES;
  const disabledSourceIds = isMounted ? storedDisabledSourceIds : EMPTY_DISABLED_SOURCES;
  const hideNsfw = isMounted ? storedHideNsfw : true;
  const showNonExplicit = isMounted ? storedShowNonExplicit : false;
  const listingViewMode = isMounted ? storedListingViewMode : "grid";
  const nsfwSourceIds = isMounted ? storedNsfwSourceIds : EMPTY_SOURCE_IDS;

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
      deviceOffline,
      cachedSourceRefs: Object.values(downloads).filter(item => item.status === "downloaded"),
    });
  }, [
    isMounted,
    deviceOffline,
    downloads,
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
  const [spotlightAnnouncement, setSpotlightAnnouncement] = React.useState("");
  const touchStart = React.useRef<{ x: number; y: number } | null>(null);
  const carouselRef = React.useRef<HTMLDivElement>(null);
  const prefersReducedMotion = useReducedMotion();
  const calmMotion = useSettingsStore(state => state.motionMode === "calm");
  const [userPaused,setUserPaused] = React.useState(false);
  const [hovered,setHovered] = React.useState(false);
  const [focusWithin,setFocusWithin] = React.useState(false);
  const [touching,setTouching] = React.useState(false);
  const [pageVisible,setPageVisible] = React.useState(true);
  const [carouselVisible,setCarouselVisible] = React.useState(true);


  const totalSpotlights = spotlightItems.length;
  const hasSpotlight=totalSpotlights>0;

  React.useEffect(() => {
    if (spotlightIndex < totalSpotlights) return;
    setSpotlightIndex(totalSpotlights > 0 ? totalSpotlights - 1 : 0);
  }, [spotlightIndex, totalSpotlights]);

  React.useEffect(() => {
    const onVisibility = () => setPageVisible(!document.hidden);
    onVisibility();
    document.addEventListener("visibilitychange",onVisibility);
    return () => document.removeEventListener("visibilitychange",onVisibility);
  }, []);

  React.useEffect(() => {
    const element=carouselRef.current;
    if(!element || typeof IntersectionObserver === "undefined") return;
    const observer=new IntersectionObserver(entries => {
      if(entries[0]) setCarouselVisible(entries[0].isIntersecting);
    },{threshold:0.15});
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasSpotlight]);

  const canAutoplay=isMounted && totalSpotlights>1 && !prefersReducedMotion && !calmMotion;
  React.useEffect(() => {
    if(!canAutoplay || userPaused || hovered || focusWithin || touching || !pageVisible || !carouselVisible) return;
    const timer=window.setTimeout(() => {
      setSpotlightDirection(1);
      setSpotlightIndex(index=>(index+1)%totalSpotlights);
    },SPOTLIGHT_DWELL_MS);
    return () => window.clearTimeout(timer);
  },[canAutoplay,userPaused,hovered,focusWithin,touching,pageVisible,carouselVisible,spotlightIndex,totalSpotlights]);

  const selectSpotlight = (index: number) => {
    if (totalSpotlights <= 1 || index === spotlightIndex) return;
    const nextItem = spotlightItems[index];
    if (!nextItem) return;
    setSpotlightDirection(index === (spotlightIndex + 1) % totalSpotlights ? 1 : -1);
    setSpotlightIndex(index);
    setSpotlightAnnouncement(`Sorotan ${index + 1} dari ${totalSpotlights}: ${nextItem.title}`);
  };

  const moveSpotlightManually = (direction: 1 | -1) => {
    selectSpotlight((spotlightIndex + direction + totalSpotlights) % totalSpotlights);
  };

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
        <p className="mt-0.5 text-xs text-text-secondary">{catalogState === "empty" ? "Sumber sudah merespons, tetapi belum ada komik yang sesuai. Kamu tetap bisa mencari judul atau memeriksa pilihan sumber." : "Kamu masih bisa mencari komik dan membuka Library."}</p>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm font-semibold">
          <Button type="button" variant="secondary" disabled={pending} onClick={() => retry(() => router.refresh())}>{pending ? "Memuat…" : "Coba lagi"}</Button>
          <Link href="/sources" className="ink-btn ink-btn-ghost min-h-11 text-xs">Kelola sumber</Link>
        </div>
      </section>}

      {/* Discovery & Peringkat (Immediate entry for Zero History, Secondary for Returning) */}
      {(currentSpotlight || filteredPopular.length > 0) && <section
        id="spotlight-section"
        aria-labelledby="spotlight-title"
        className="flex min-w-0 flex-col gap-3.5 sm:gap-4"
      >
        <div className="flex min-w-0 items-center justify-between gap-2">
          <h2 id="spotlight-title" className="min-w-0 text-base font-bold tracking-tight text-text-primary sm:text-xl">
            Sorotan &amp; peringkat
          </h2>
          <Link href="/popular" aria-label="Lihat semua komik populer" className="group inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-md text-xs font-semibold text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:text-sm">
            <span>Lihat semua</span><ArrowRight size={15} weight="regular" aria-hidden="true" className="transition-transform group-hover:translate-x-0.5"/>
          </Link>
        </div>

        {currentSpotlight ? (
          <div className="home-spotlight-grid">
            <div
              data-testid="spotlight-carousel"
              className="flex min-w-0 items-stretch"
              ref={carouselRef}
              onPointerEnter={event=>{if(event.pointerType==="mouse")setHovered(true);}}
              onPointerLeave={event=>{if(event.pointerType==="mouse")setHovered(false);}}
              onClick={event=>{
                if (!(event.target instanceof Element) || event.target.closest('a, button, [data-spotlight-slot="genres"]')) return;
                event.currentTarget.focus({ preventScroll:true });
              }}
              onFocusCapture={()=>setFocusWithin(true)}
              onBlurCapture={event=>{if(!event.currentTarget.contains(event.relatedTarget)) setFocusWithin(false);}}
              role="region"
              aria-label="Sorotan komik; gunakan tombol panah untuk berpindah"
              tabIndex={totalSpotlights > 1 ? 0 : undefined}
              onKeyDown={(event) => {
                if (event.target !== event.currentTarget) return;
                if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
                  event.preventDefault();
                  moveSpotlightManually(event.key === "ArrowRight" ? 1 : -1);
                }
              }}
              onTouchStart={(event) => {
                setTouching(true);
                const touch = event.touches[0];
                const inGenres = event.target instanceof Element && event.target.closest('[data-spotlight-slot="genres"]');
                touchStart.current = touch && !inGenres ? { x: touch.clientX, y: touch.clientY } : null;
              }}
              onTouchEnd={(event) => {
                setTouching(false);
                const start = touchStart.current;
                const end = event.changedTouches[0];
                touchStart.current = null;
                if (!start || !end) return;
                const delta = start.x - end.clientX;
                if (Math.abs(delta) < SWIPE_THRESHOLD_PX || Math.abs(delta) <= Math.abs(start.y - end.clientY)) return;
                moveSpotlightManually(delta > 0 ? 1 : -1);
              }}
              onTouchCancel={() => { touchStart.current = null; setTouching(false); }}
            >
              <EditorialSpotlight
                manga={currentSpotlight}
                sourceId={currentSpotlight.sourceId}
                sourceName={currentSpotlight.sourceName}
                direction={spotlightDirection}
                currentIndex={spotlightIndex}
                totalCount={totalSpotlights}
                announcement={spotlightAnnouncement}
                onSelect={selectSpotlight}
                playback={canAutoplay?{paused:userPaused,onToggle:()=>setUserPaused(paused=>!paused)}:undefined}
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
          <div className="flex flex-nowrap items-center gap-1 sm:gap-3">
            <h2
              id="recently-updated-title"
              className="min-w-0 flex-1 whitespace-nowrap text-sm font-bold tracking-tight text-text-primary min-[375px]:text-base sm:text-xl"
            >
              <span>Baru diperbarui</span>
            </h2>

            <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-3">
              <ViewModeToggle />
              <Link
                href="/library?sort=latest"
                aria-label="Lihat semua"
                className="group inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-sm px-1 text-xs font-bold text-accent hover:bg-accent/5 focus-visible:outline-2 focus-visible:outline-accent min-[375px]:px-1.5"
              >
                <span className="min-[375px]:hidden" aria-hidden="true">Semua</span>
                <span className="hidden min-[375px]:inline" aria-hidden="true">Lihat semua</span>
                <ArrowRight
                  size={13}
                  weight="regular"
                  className="hidden transition-transform group-hover:translate-x-0.5 min-[400px]:inline"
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
          </MangaGrid>
        </section>
      )}

      {!loadingFallback && (
        <section aria-labelledby="discovery-title" className="koma-inset overflow-hidden p-4 sm:p-5">
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0 flex-1">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-accent">
                <Compass size={16} aria-hidden="true" /> Jelajahi
              </span>
              <h2 id="discovery-title" className="mt-2 font-display text-lg font-extrabold tracking-tight sm:text-xl">
                Temukan bacaan berikutnya
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-text-secondary sm:text-sm">
                Pilih genre, status rilis, atau peringkat.
              </p>
            </div>
            {discoveryItems.length > 0 && (
              <div aria-hidden="true" className="relative flex shrink-0 items-center justify-end pl-2">
                {discoveryItems.slice(0, 2).map((manga, index) => (
                  <div key={`${manga.sourceId}:${manga.id}`} className={index === 0
                    ? "relative aspect-manga w-11 -rotate-6 overflow-hidden rounded-sm border border-border-default sm:w-14"
                    : "relative aspect-manga -ml-3 w-12 rotate-6 overflow-hidden rounded-sm border border-border-default sm:w-16"}>
                    <MangaCover src={manga.coverUrl} sourceId={manga.sourceId} alt="" />
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="mt-4 grid grid-cols-3 gap-2">
            {[
              { label: "Genre", href: "/library?discover=genre", Icon: SquaresFour },
              { label: "Status rilis", href: "/library?discover=status", Icon: CalendarBlank },
              { label: "Peringkat", href: "/popular", Icon: Trophy },
            ].map(({ label, href, Icon }) => (
              <Link key={href} href={href} className="flex min-h-14 min-w-0 flex-col items-center justify-center gap-1 rounded-sm border border-border-subtle bg-surface-raised px-1 py-2 text-center text-xs font-semibold text-text-primary hover:border-accent hover:text-accent focus-visible:outline-2 focus-visible:outline-accent">
                <Icon size={20} className="text-accent" aria-hidden="true" />
                <span>{label}</span>
              </Link>
            ))}
          </div>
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

