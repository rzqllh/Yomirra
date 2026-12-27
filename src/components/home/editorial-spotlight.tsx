"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowRight, Star } from "@phosphor-icons/react";
import { motion, useReducedMotion } from "motion/react";
import { useQuery, QueryClientContext } from "@tanstack/react-query";
import { apiClient } from "@/shared/api-client";
import {
  runCardDetailEnrichment,
  shouldRetryCardDetailEnrichment,
} from "@/shared/lib/card-detail-enrichment";
import { MangaCover } from "@/components/komik/manga-cover";
import { getCatalogWorkHref, getMangaDetailHref } from "@/shared/lib/routes";
import { spawnComicBurst } from "@/shared/lib/ink-fx";
import { transitions } from "@/shared/lib/motion/tokens";
import { cn } from "@/shared/utils/cn";
import { normalizeSynopsis } from "@/shared/utils/normalize";
import type { MangaItem } from "@/shared/sources/source-types";
import { useSettingsStore } from "@/shared/store/settings-store";
import { getSourceMetadata } from "@/shared/sources/source-registry";
import { isContentVisible } from "@/shared/sources/content-policy";
import { useMounted } from "@/shared/hooks/use-mounted";
import { formatDisplayFormat, formatDisplayStatus } from "@/shared/lib/comic-display-labels";

const noop = () => {};

function extractRawSynopsis(value: unknown): unknown {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  return record.description ?? record.synopsis ?? record.summary ?? record.excerpt;
}

function SpotlightMetadataFallback({ manga }: { manga: MangaItem }) {
  const statusLabel = formatDisplayStatus(manga.status);

  return (
    <div
      className="flex flex-wrap items-center gap-1.5 empty:hidden"
      data-spotlight-slot="synopsis-absent"
    >
      {statusLabel && (
        <span className="ink-caption">
          {statusLabel}
        </span>
      )}
    </div>
  );
}

function SpotlightSynopsis({
  manga,
  sourceId,
  initialSynopsis,
}: {
  manga: MangaItem;
  sourceId: string;
  initialSynopsis: string;
}) {
  const hasQueryClient = Boolean(React.useContext(QueryClientContext));

  if (initialSynopsis) {
    return (
      <p
        className="line-clamp-3 text-xs leading-snug text-text-secondary sm:text-sm sm:leading-relaxed"
        data-spotlight-slot="synopsis"
      >
        {initialSynopsis}
      </p>
    );
  }

  if (hasQueryClient && sourceId && manga.id) {
    return <SpotlightLazySynopsis manga={manga} sourceId={sourceId} />;
  }

  return <SpotlightMetadataFallback manga={manga} />;
}

function SpotlightLazySynopsis({
  manga,
  sourceId,
}: {
  manga: MangaItem;
  sourceId: string;
}) {
  const { data } = useQuery({
    queryKey: ["manga-card-synopsis", sourceId, manga.id],
    queryFn: ({ signal }) =>
      runCardDetailEnrichment(
        () => apiClient.getDetail(sourceId, manga.id, { signal }),
        { signal, cacheKey: `${sourceId}:${manga.id}` }
      ),
    enabled: Boolean(sourceId && manga.id),
    staleTime: 30 * 60 * 1000,
    retry: shouldRetryCardDetailEnrichment,
    refetchOnWindowFocus: false,
  });

  const raw = extractRawSynopsis(data);
  const synopsis = raw ? normalizeSynopsis(String(raw)).trim() : "";

  if (!synopsis) {
    return <SpotlightMetadataFallback manga={manga} />;
  }

  return (
    <p
      className="line-clamp-3 text-xs leading-snug text-text-secondary sm:text-sm sm:leading-relaxed"
      data-spotlight-slot="synopsis"
    >
      {synopsis}
    </p>
  );
}

export interface EditorialSpotlightProps {
  manga: MangaItem;
  sourceId: string;
  sourceName: string;
  direction?: 1 | -1;
  currentIndex?: number;
  totalCount?: number;
  announcement?: string;
  onSelect?: (index: number) => void;
  playback?: {paused:boolean;onToggle:()=>void};
  className?: string;
}

export function EditorialSpotlight({
  manga,
  sourceId,
  sourceName,
  direction = 1,
  currentIndex = 0,
  totalCount = 1,
  announcement = "",
  onSelect,
  playback,
  className,
}: EditorialSpotlightProps) {
  const prefersReducedMotion = useReducedMotion();
  const mounted = useMounted();
  const calmMotion = useSettingsStore((state) => state.motionMode === "calm");
  const reducedMotion = mounted ? Boolean(prefersReducedMotion || calmMotion) : false;
  const hideNsfw = useSettingsStore((state) => state.hideNsfw);
  const source = getSourceMetadata(sourceId);
  const restricted = hideNsfw && (source?.isNsfw === true || !isContentVisible(manga, true));
  const href = getCatalogWorkHref(manga.catalogWorkId) ?? getMangaDetailHref(sourceId, manga.id, "/");
  const rawDesc = extractRawSynopsis(manga);
  const cleanedDescription = rawDesc ? normalizeSynopsis(String(rawDesc)).trim() : "";
  const formatLabel = formatDisplayFormat(manga.format);
  const genres = Array.isArray(manga.genres)
    ? [...new Set(manga.genres.filter((genre) => typeof genre === "string" && genre.trim()).map((genre) => genre.trim()))]
    : [];
  const hasScore = typeof manga.score === "number" && Number.isFinite(manga.score) && manga.score>0 && manga.score<=10;
  const chapterLabel = typeof manga.latestChapter === "string" && manga.latestChapter.trim() ? (/^ch/i.test(manga.latestChapter.trim())?manga.latestChapter.trim():`Ch. ${manga.latestChapter.trim()}`):null;

  if (restricted) return null;

  return (
    <article
      aria-label={`Sorotan komik: ${manga.title}`}
      className={cn(
        "koma-panel halftone-zone relative flex min-w-0 flex-1 sm:min-h-77.5 lg:min-h-85",
        className
      )}
    >
      <div className="koma-clip relative flex w-full flex-col">
        <motion.div
          key={`${sourceId}:${manga.id}`}
          initial={
            reducedMotion || !mounted
              ? false
              : { opacity: 0.92, x: direction === 1 ? 8 : -8 }
          }
          animate={{ opacity: 1, x: 0 }}
          transition={reducedMotion ? { duration: 0 } : transitions.gentle}
          // Avoid WebKit WAAPI opacity fill stalls while keeping the single motion transition.
          onUpdate={noop}
          data-testid="editorial-spotlight-slide"
          className="editorial-spotlight-slide relative grid w-full min-w-0 items-start gap-3 p-3 sm:p-4 lg:gap-4"
        >
          <div className="mx-auto flex w-full min-w-0 max-w-44 flex-col gap-2 self-start lg:max-w-60">
            <div
              aria-hidden="true"
              data-spotlight-slot="cover"
              className="ink-cover-box aspect-2/3 w-full overflow-hidden rounded-xl bg-surface-muted"
            >
              <MangaCover
                src={manga.coverUrl}
                sourceId={sourceId}
                mangaId={manga.id}
                alt=""
                fallbackTitle={manga.title}
                className="size-full"
                imageClassName="size-full object-cover"
              />
            </div>
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-1 gap-y-0.5 text-xs font-semibold tracking-tight text-text-muted sm:text-sm" data-spotlight-slot="identity">
              <span className="min-w-0 wrap-anywhere font-bold text-accent">{sourceName}</span>
              {formatLabel && <span className="inline-flex min-w-0 items-baseline gap-1">
                <span aria-hidden="true">|</span>
                <span className="min-w-0 wrap-anywhere">{formatLabel}</span>
              </span>}
            </div>
          </div>

          <div className="spotlight-copy relative flex min-w-0 flex-col gap-2 self-start sm:gap-3">
            <Link href={href} className="group min-w-0 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
              <h2 className="line-clamp-2 wrap-anywhere font-display text-base font-bold leading-snug text-text-primary transition-colors group-hover:text-accent sm:text-xl lg:text-2xl">{manga.title}</h2>
            </Link>
            <ul className="spotlight-meta grid min-w-0 gap-2 text-xs font-semibold text-text-muted empty:hidden sm:text-sm" data-spotlight-slot="metadata">
              {(hasScore || chapterLabel) && <li className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 tabular-nums">
                {hasScore && <span className="inline-flex shrink-0 items-center gap-1 rounded-xs bg-status-warning-bg px-2 py-1 font-bold text-semantic-warning"><Star size={13} weight="fill" aria-hidden="true"/><span className="sr-only">Nilai </span>{manga.score!.toFixed(1)}</span>}
                {chapterLabel && <span className="min-w-0 wrap-anywhere font-bold text-text-primary">{chapterLabel}</span>}
              </li>}
              {genres.length > 0 && (
                <li className="spotlight-genres" data-spotlight-slot="genres" tabIndex={0} aria-label="Genre komik">
                  {genres.map((genre) => <span key={genre} className="spotlight-chip border border-ink-primary text-text-primary">{genre}</span>)}
                </li>
              )}
            </ul>
            <SpotlightSynopsis manga={manga} sourceId={sourceId} initialSynopsis={cleanedDescription}/>
            <div data-spotlight-slot="action" className="flex min-w-0 pt-1">
              <Link href={href} onClick={e=>spawnComicBurst(e)} className="ink-btn ink-btn-primary min-h-11 max-w-full rounded-xs whitespace-nowrap px-3 text-xs sm:text-sm">
                <span>Lihat komik</span><ArrowRight size={14} weight="regular" aria-hidden="true"/>
              </Link>
            </div>
          </div>
        </motion.div>
        {totalCount > 1 && onSelect && (
          <div className="spotlight-dots flex flex-nowrap items-center justify-center px-1 pb-2" role="group" aria-label="Pilih sorotan">
            {Array.from({ length: totalCount }, (_, index) => (
              <button key={index} type="button" onClick={() => onSelect(index)}
                aria-label={`Sorotan ${index + 1} dari ${totalCount}`}
                aria-current={index === currentIndex ? "true" : undefined}
                className="group flex min-h-11 w-6 shrink-0 items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-accent sm:w-8">
                <span aria-hidden="true" className={cn("h-2 rounded-full bg-text-muted transition-all motion-reduce:transition-none", index === currentIndex ? "w-5 bg-accent" : "w-2")} />
              </button>
            ))}
            {playback && <button type="button" className="sr-only focus-visible:not-sr-only focus-visible:absolute focus-visible:bottom-2 focus-visible:right-2 focus-visible:z-10 focus-visible:min-h-11 focus-visible:rounded-sm focus-visible:bg-surface focus-visible:px-3 focus-visible:text-text-primary focus-visible:outline-2 focus-visible:outline-accent" onClick={playback.onToggle}>{playback.paused?"Putar sorotan":"Jeda sorotan"}</button>}
            <span className="sr-only" aria-live="polite" aria-atomic="true">{announcement}</span>
          </div>
        )}
      </div>
    </article>
  );
}
