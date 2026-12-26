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
  const genres = Array.isArray(manga.genres) ? manga.genres.slice(0, 3) : [];

  return (
    <div
      className="mt-3 flex flex-wrap items-center gap-2 empty:hidden"
      data-spotlight-slot="synopsis-absent"
    >
      {statusLabel && (
        <span className="ink-caption">
          {statusLabel}
        </span>
      )}
      {genres.map((g) => (
        <span key={g} className="ink-caption">
          {g}
        </span>
      ))}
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
        className="mt-2 line-clamp-3 text-xs leading-relaxed text-text-secondary sm:line-clamp-5 sm:text-sm"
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
      className="mt-2 line-clamp-3 text-xs leading-relaxed text-text-secondary sm:line-clamp-5 sm:text-sm"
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
          className="relative grid w-full min-w-0 grid-cols-[minmax(0,0.72fr)_minmax(0,1.28fr)] items-start gap-3 p-3 sm:items-center sm:p-4 lg:gap-4"
        >
          <div
            aria-hidden="true"
            className="flex min-w-0 justify-center"
          >
            <div className="ink-cover-box aspect-2/3 w-full max-w-44 overflow-hidden rounded-xl bg-surface-muted sm:max-w-44 lg:max-w-60">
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
          </div>

          <div className="relative flex min-w-0 flex-col gap-3 sm:gap-4">
            <div className="flex min-w-0 flex-col">
              <Link
                href={href}
                className="group rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                <h2 className="line-clamp-2 wrap-anywhere font-display text-base font-semibold leading-snug text-text-primary transition-colors group-hover:text-accent sm:text-xl lg:text-2xl">
                  {manga.title}
                </h2>
              </Link>

              <SpotlightSynopsis
                manga={manga}
                sourceId={sourceId}
                initialSynopsis={cleanedDescription}
              />

              <ul
                className="spotlight-meta mt-2 grid grid-cols-1 gap-1 text-xs font-bold text-text-muted"
                data-spotlight-slot="metadata"
              >
                {(Number(manga.score) > 0 || manga.latestChapter) && (
                  <li className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono tabular-nums">
                    {Number(manga.score) > 0 && <span className="inline-flex items-center gap-1 text-semantic-warning"><Star size={13} weight="fill" aria-hidden="true" /><span className="sr-only">Nilai </span>{Number(manga.score).toFixed(1)}</span>}
                    {manga.latestChapter && <span className="text-text-primary">{manga.latestChapter.startsWith("Ch") ? manga.latestChapter : `Ch. ${manga.latestChapter}`}</span>}
                  </li>
                )}
                <li className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="text-accent">{sourceName}</span>
                  {formatLabel && <span className="border-s border-ink-hairline ps-2">{formatLabel}</span>}
                </li>
              </ul>
            </div>

            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-t border-ink-hairline pt-3">
              <Link
                href={href}
                onClick={(e) => spawnComicBurst(e)}
                className="ink-btn ink-btn-primary whitespace-nowrap px-3 text-xs"
              >
                <span>Lihat komik</span>
                <ArrowRight size={14} weight="regular" aria-hidden="true" />
              </Link>
            </div>
          </div>
        </motion.div>
        {totalCount > 1 && onSelect && (
          <div className="flex flex-wrap items-center justify-center px-2" role="group" aria-label="Pilih sorotan">
            {Array.from({ length: totalCount }, (_, index) => (
              <button key={index} type="button" onClick={() => onSelect(index)}
                aria-label={`Sorotan ${index + 1} dari ${totalCount}`}
                aria-current={index === currentIndex ? "true" : undefined}
                className="group flex min-h-11 min-w-11 items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-accent">
                <span aria-hidden="true" className={cn("h-2 rounded-full bg-text-muted transition-all motion-reduce:transition-none", index === currentIndex ? "w-5 bg-accent" : "w-2")} />
              </button>
            ))}
            <span className="sr-only" aria-live="polite" aria-atomic="true">{announcement}</span>
          </div>
        )}
      </div>
    </article>
  );
}
