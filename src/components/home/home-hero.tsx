"use client";

import * as React from "react";
import Link from "next/link";
import Image from "next/image";
import { useQuery } from "@tanstack/react-query";
import { MagnifyingGlass, Fire, Compass, BookmarkSimple } from "@phosphor-icons/react";
import { usePlatformShortcut } from "@/shared/hooks/use-platform-shortcut";
import { useHistoryStore } from "@/shared/store/history-store";
import { isQuerySettled, useBootStore } from "@/shared/store/boot-store";
import { useMounted } from "@/shared/hooks/use-mounted";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { dynamicSourceRegistry } from "@/shared/sources/dynamic-source-registry";
import { sourceQueryOptions } from "@/shared/sources/source-query-options";
import { isDiscoverySourceSelected } from "@/shared/sources/discovery-source-policy";
import { isSourceContentVisible } from "@/shared/sources/content-policy";
import { getSourceMetadata } from "@/shared/sources/source-registry";
import type { MangaItem } from "@/shared/sources/source-types";
import { cn } from "@/shared/utils/cn";

export interface HeroCandidate {
  coverUrl: string;
  title: string;
  sourceId?: string;
  contentRating?: MangaItem["contentRating"];
  isNsfw?: boolean;
}

export interface HomeHeroProps {
  className?: string;
  candidates?: HeroCandidate[];
  loadingFallback?: boolean;
  feedHydrated?: boolean;
}

// v1 held raw, unclassified cover URLs. Never trust it in safe mode.
export const HERO_COLLAGE_CACHE_KEY = "yomirra_home_hero_collage_v2";

export function isVerifiedSafeHeroCandidate(candidate: HeroCandidate): boolean {
  // A missing registry entry is not proof that the provider is safe.
  const source = candidate.sourceId ? getSourceMetadata(candidate.sourceId) : undefined;
  return (
    candidate.contentRating === "safe" &&
    candidate.isNsfw !== true &&
    source !== undefined &&
    source.isNsfw !== true
  );
}

export function isEligibleSafeHeroCandidate(candidate: HeroCandidate): boolean {
  const source = candidate.sourceId ? getSourceMetadata(candidate.sourceId) : undefined;
  return (
    source !== undefined &&
    source.isNsfw !== true &&
    candidate.isNsfw !== true &&
    candidate.contentRating !== "suggestive" &&
    candidate.contentRating !== "erotica" &&
    candidate.contentRating !== "pornographic"
  );
}

function pickSessionCovers(candidates: HeroCandidate[], count = 3): HeroCandidate[] {
  const pool = candidates.slice(0, 15);
  const selected: HeroCandidate[] = [];

  while (pool.length > 0 && selected.length < count) {
    const index = Math.floor(Math.random() * pool.length);
    selected.push(pool.splice(index, 1)[0]);
  }

  return selected;
}

const EMPTY_CANDIDATES: HeroCandidate[] = [];
const EMPTY_DISABLED_SOURCES: string[] = [];

export function HomeHero({ className, candidates = EMPTY_CANDIDATES, loadingFallback = false, feedHydrated = false }: HomeHeroProps) {
  // Suspense can keep fallback and resolved Home trees mounted concurrently.
  const titleId = loadingFallback ? "home-hero-title-loading" : "home-hero-title";
  const searchId = loadingFallback ? "home-hero-search-loading" : "home-hero-search";
  const mounted = useMounted();
  const hideNsfw = useSettingsStore((state) => state.hideNsfw);
  const effectiveHideNsfw = mounted ? hideNsfw : true;
  const disabledSources =
    useSourcePreferencesStore((state) => state?.disabledSources) ?? EMPTY_DISABLED_SOURCES;
  const { data: runtimeSources, status, fetchStatus } = useQuery(sourceQueryOptions);
  React.useEffect(() => {
    // Both the skeleton and the remembered snapshot can mount a hero before the server feed.
    if (!loadingFallback && feedHydrated && isQuerySettled({ status, fetchStatus })) {
      useBootStore.getState().markHomeSettled();
    }
  }, [feedHydrated, loadingFallback, status, fetchStatus]);
  const activeSourceCount = React.useMemo(() => {
    const sourceCandidates = runtimeSources ?? dynamicSourceRegistry.getAll();
    return sourceCandidates.filter(
      (source) =>
        isDiscoverySourceSelected(source, disabledSources) &&
        isSourceContentVisible(source, effectiveHideNsfw)
    ).length;
  }, [runtimeSources, disabledSources, effectiveHideNsfw]);
  const { searchShortcut, searchAriaLabel } = usePlatformShortcut();

  const [sessionCovers, setSessionCovers] = React.useState<HeroCandidate[]>([]);
  const [failedCovers, setFailedCovers] = React.useState<Set<string>>(() => new Set());
  const chosenMode = React.useRef<"safe" | "optin" | null>(null);
  const prevCandidatesRef = React.useRef<HeroCandidate[]>(candidates);

  // DEF-02: Only readers with actual local reading history are returning readers.
  // Authenticated accounts with zero history receive the discovery flow without layout displacement.
  const hasHistory = useHistoryStore((state) =>
    state?.items ? Object.keys(state.items).length > 0 : false
  );
  const isReturning = mounted && hasHistory;

  React.useEffect(() => {
    if (!mounted) return;
    const mode = hideNsfw ? "safe" : "optin";
    if (prevCandidatesRef.current !== candidates) {
      prevCandidatesRef.current = candidates;
      chosenMode.current = null;
    }
    if (chosenMode.current === mode) return;

    // Do not reuse unclassified v1 art from an earlier opt-in session.
    // Separate modes prevent accidentally exposing opted-in covers after OFF.
    const cacheKey = `${HERO_COLLAGE_CACHE_KEY}_${mode}`;
    const allowed = hideNsfw ? candidates.filter(isEligibleSafeHeroCandidate) : candidates;
    const allowedUrls = new Set(allowed.map((item) => item.coverUrl));

    try {
      const cached = sessionStorage.getItem(cacheKey);
      if (cached) {
        const parsed: HeroCandidate[] = JSON.parse(cached);
        if (
          Array.isArray(parsed) &&
          parsed.length > 0 &&
          parsed.every(
            (item) =>
              item?.coverUrl &&
              item?.title &&
              allowedUrls.has(item.coverUrl) &&
              (!hideNsfw || isEligibleSafeHeroCandidate(item))
          )
        ) {
          chosenMode.current = mode;
          setSessionCovers(parsed.slice(0, 3));
          return;
        }
      }
    } catch {
      // Session storage is optional. Never treat invalid cache as verified.
    }

    if (allowed.length === 0) {
      setSessionCovers((prev) => (prev.length === 0 ? prev : []));
      chosenMode.current = mode;
      return;
    }

    const selected = pickSessionCovers(allowed);
    chosenMode.current = mode;
    setSessionCovers(selected);
    try {
      sessionStorage.setItem(cacheKey, JSON.stringify(selected));
    } catch {
      // Decorative artwork caching is non-critical.
    }
  }, [mounted, candidates, hideNsfw]);

  // Gate immediately during ON→OFF rerenders, before the effect updates state.
  const visibleCovers = hideNsfw
    ? sessionCovers.filter(
        (cover) =>
          isEligibleSafeHeroCandidate(cover) &&
          candidates.some(
            (current) =>
              current.coverUrl === cover.coverUrl && isEligibleSafeHeroCandidate(current)
          )
      )
    : sessionCovers;

  // Returning Reader: Minimal, compact global search with contextual quick-links
  if (isReturning) {
    return (
      <section
        aria-labelledby={titleId}
        className={cn(
          "koma-panel halftone-zone relative w-full",
          className
        )}
      >
        <div className="koma-clip relative p-4 sm:p-5">
          <div className="relative z-10 flex flex-col gap-2.5 lg:flex-row lg:items-center lg:gap-5">
            <div className="flex flex-col items-start gap-2.5">
              <span className="ink-caption ink-caption-accent">
                LANJUT LAGI DI YOMIRRA
              </span>
              <h1
                id={titleId}
                className="font-display text-lg font-extrabold tracking-tight text-text-primary sm:text-xl"
              >
                Mau baca apa hari ini?
              </h1>
            </div>

            <div
              role="search"
              aria-label="Pencarian Beranda"
              className="relative min-w-0 lg:flex-1"
            >
              <button
                type="button"
                id={searchId}
                aria-label={searchAriaLabel}
                disabled={!mounted}
                onClick={() => window.dispatchEvent(new CustomEvent("open-command-menu"))}
                className="ink-input-wrap group w-full cursor-pointer select-none px-3.5 text-left"
              >
                <MagnifyingGlass
                  size={18}
                  className="shrink-0 text-text-muted transition-colors group-hover:text-accent"
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1 select-none truncate bg-transparent text-xs font-medium text-text-muted sm:text-sm">
                  Cari judul di Jelajah…
                </span>
                <kbd className="ink-kbd hidden sm:inline-flex">
                  {searchShortcut}
                </kbd>
              </button>
            </div>

            {/* Contextual navigation pills for returning readers */}
            <div className="flex flex-wrap items-center gap-2 pt-0.5 text-xs text-text-muted">
              <span className="text-xs font-semibold text-text-muted">Navigasi cepat</span>
              <Link
                href="/popular"
                className="ink-btn ink-btn-secondary ink-btn-sm"
              >
                <Fire size={14} className="text-accent" aria-hidden="true" />
                Populer
              </Link>
              <Link
                href="/bookmark"
                className="ink-btn ink-btn-secondary ink-btn-sm"
              >
                <BookmarkSimple size={14} aria-hidden="true" />
                Library
              </Link>
            </div>
          </div>
        </div>
      </section>
    );
  }

  // Leave the full width for discovery controls on phones.
  return (
    <section
      aria-labelledby={titleId}
      className={cn(
        "koma-panel halftone-zone relative w-full min-h-44 sm:min-h-48",
        className
      )}
    >
      <div className="koma-clip relative flex min-h-44 w-full flex-row-reverse items-center sm:min-h-48">
        {visibleCovers.some((cover) => !failedCovers.has(cover.coverUrl)) && (
          <div className="relative hidden w-2/5 shrink-0 items-center justify-center gap-2 py-4 pr-5 sm:flex lg:gap-3 lg:pr-7">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 left-0 w-1/4 bg-gradient-to-r from-surface-raised to-transparent"
            />
            {visibleCovers.map((cover, index) => {
              if (failedCovers.has(cover.coverUrl)) return null;

              return (
                <div
                  key={`${cover.coverUrl}-${index}`}
                  title={cover.title}
                  className={cn(
                    "ink-cover-box relative aspect-2/3 min-w-0 overflow-hidden rounded-lg bg-surface-muted",
                    index === 1 ? "w-30" : "w-26"
                  )}
                >
                  <Image
                    fill
                    unoptimized
                    src={cover.coverUrl}
                    alt={cover.title}
                    referrerPolicy="no-referrer"
                    decoding="async"
                    loading="lazy"
                    onError={() =>
                      setFailedCovers((current) => {
                        const next = new Set(current);
                        next.add(cover.coverUrl);
                        return next;
                      })
                    }
                    className="size-full object-cover opacity-80 transition-opacity duration-300 hover:opacity-100 sm:opacity-90 lg:opacity-95 motion-reduce:transition-none"
                  />
                </div>
              );
            })}
          </div>
        )}

        <div className="relative z-10 flex min-h-44 min-w-0 flex-1 flex-col justify-center p-5 sm:min-h-48 sm:p-6 lg:px-7">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <span className="ink-caption ink-caption-accent">
              BACAANMU DIMULAI DI SINI
            </span>
            <span className="ink-caption hidden sm:inline-flex">
              {mounted && activeSourceCount > 0 ? `${activeSourceCount} Sumber Aktif` : "Sumber Aktif"}
            </span>
          </div>

          <h1
            id={titleId}
            className="mb-1 font-display text-xl font-black leading-tight tracking-tight text-text-primary sm:text-2xl"
          >
            Mau baca apa hari ini?
          </h1>

          <p className="mb-3.5 max-w-md text-xs font-medium leading-relaxed text-text-secondary sm:text-sm">
            Cari manga, manhwa, dan manhua dari berbagai sumber.
          </p>

          <div className="flex w-full flex-col items-stretch gap-2.5 lg:flex-row lg:items-center">
            <div
              role="search"
              aria-label="Pencarian Beranda"
              className="relative min-w-0 flex-1"
            >
              <button
                type="button"
                id={searchId}
                aria-label={searchAriaLabel}
                disabled={!mounted}
                onClick={() => window.dispatchEvent(new CustomEvent("open-command-menu"))}
                className="ink-input-wrap group w-full cursor-pointer select-none px-3.5 text-left"
              >
                <MagnifyingGlass
                  size={18}
                  className="shrink-0 text-text-muted transition-colors group-hover:text-accent"
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1 select-none truncate bg-transparent text-xs font-medium text-text-muted sm:text-sm">
                  Cari judul di Jelajah…
                </span>
                <kbd className="ink-kbd hidden sm:inline-flex">
                  {searchShortcut}
                </kbd>
              </button>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <Link
                href="/popular"
                className="ink-btn ink-btn-secondary"
              >
                <Fire size={14} className="text-accent" aria-hidden="true" />
                Populer
              </Link>
              <Link
                href="/library"
                className="ink-btn ink-btn-secondary"
              >
                <Compass size={14} aria-hidden="true" />
                Jelajah
              </Link>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
