"use client";

import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { MagnifyingGlass, Fire, Compass, BookmarkSimple } from "@phosphor-icons/react";
import { usePlatformShortcut } from "@/shared/hooks/use-platform-shortcut";
import { useHistoryStore } from "@/shared/store/history-store";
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

// Stagger the upright covers without tilting their frames.
const coverCardStyles = [
  "right-1/4 sm:right-3/8 lg:right-1/3 top-2 sm:top-5 w-16 sm:w-21 lg:w-24 z-10",
  "right-1/8 sm:right-1/5 lg:right-1/5 top-0 sm:top-2 w-17 sm:w-24 lg:w-26 z-20",
  "hidden sm:block right-2 lg:right-3 top-6 sm:top-7 w-19 sm:w-22 lg:w-24 z-10",
] as const;

const EMPTY_CANDIDATES: HeroCandidate[] = [];
const EMPTY_DISABLED_SOURCES: string[] = [];

export function HomeHero({ className, candidates = EMPTY_CANDIDATES, loadingFallback = false }: HomeHeroProps) {
  // Suspense can keep fallback and resolved Home trees mounted concurrently.
  const titleId = loadingFallback ? "home-hero-title-loading" : "home-hero-title";
  const searchId = loadingFallback ? "home-hero-search-loading" : "home-hero-search";
  const mounted = useMounted();
  const hideNsfw = useSettingsStore((state) => state.hideNsfw);
  const effectiveHideNsfw = mounted ? hideNsfw : true;
  const disabledSources =
    useSourcePreferencesStore((state) => state?.disabledSources) ?? EMPTY_DISABLED_SOURCES;
  const { data: runtimeSources } = useQuery(sourceQueryOptions);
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
          <div className="relative z-10 flex max-w-2xl flex-col gap-2.5">
            <div>
              <span className="ink-caption ink-caption-accent">
                LANJUT LAGI DI YOMIRRA
              </span>
            </div>

            <h1
              id={titleId}
              className="font-display text-lg font-extrabold tracking-tight text-text-primary sm:text-xl"
            >
              Mau baca apa hari ini?
            </h1>

            <div
              role="search"
              aria-label="Pencarian Beranda"
              className="relative mt-0.5 w-full max-w-xl"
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
                  Cari judul atau kreator…
                </span>
                <kbd className="ink-kbd hidden sm:inline-flex">
                  {searchShortcut}
                </kbd>
              </button>
            </div>

            {/* Contextual navigation pills for returning readers */}
            <div className="flex flex-wrap items-center gap-2 pt-0.5 text-xs text-text-muted">
              <span className="text-2xs font-bold uppercase tracking-wider text-text-muted">Pintas:</span>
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
      <div className="koma-clip relative min-h-44 w-full sm:min-h-48">
        {visibleCovers.length > 0 && (
          <div className="absolute inset-y-0 right-0 z-10 hidden w-1/2 overflow-hidden sm:block lg:w-5/12">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 left-0 z-30 w-2/5 bg-gradient-to-r from-surface-raised via-surface-raised/65 to-transparent"
            />
            {visibleCovers.map((cover, index) => {
              if (failedCovers.has(cover.coverUrl)) return null;

              return (
                <div
                  key={`${cover.coverUrl}-${index}`}
                  title={cover.title}
                  className={cn(
                    "ink-cover-box absolute aspect-2/3 overflow-hidden rounded-lg bg-surface-muted",
                    coverCardStyles[index] ?? coverCardStyles[2]
                  )}
                >
                  <img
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

        <div className="relative z-10 flex min-h-44 flex-col justify-center p-5 sm:min-h-48 sm:max-w-3/5 sm:p-6 lg:max-w-7/12 lg:px-7">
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

          <div className="flex w-full max-w-lg flex-col items-stretch gap-2.5 lg:flex-row lg:items-center">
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
                  Cari judul atau kreator…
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
