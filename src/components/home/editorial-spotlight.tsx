"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowRight, CaretLeft, CaretRight, Star } from "@phosphor-icons/react";
import { motion, useReducedMotion } from "motion/react";
import { useQuery, QueryClientContext } from "@tanstack/react-query";
import { apiClient } from "@/shared/api-client";
import {
  runCardDetailEnrichment,
  shouldRetryCardDetailEnrichment,
} from "@/shared/lib/card-detail-enrichment";
import { MangaCover } from "@/components/komik/manga-cover";
import { getCatalogWorkHref, getMangaDetailHref } from "@/shared/lib/routes";
import { spawnComicBurst, spawnHankoPress } from "@/shared/lib/ink-fx";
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

function SpotlightMetadataFallback({
  manga,
  sourceName,
}: {
  manga: MangaItem;
  sourceName: string;
}) {
  const statusLabel = formatDisplayStatus(manga.status);
  const formatLabel = formatDisplayFormat(manga.format);
  const hasChapter = Boolean(manga.latestChapter);
  const hasScore = Number(manga.score) > 0;
  const genres = Array.isArray((manga as any).genres) ? (manga as any).genres.slice(0, 3) : [];

  return (
    <div
      className="mt-2.5 flex flex-wrap items-center gap-1.5"
      data-spotlight-slot="synopsis-absent"
    >
      {statusLabel && (
        <span className="inline-flex items-center rounded-md bg-accent/10 px-2 py-0.5 text-2xs sm:text-xs font-bold uppercase text-accent border border-accent/20">
          {statusLabel}
        </span>
      )}
      {formatLabel && (
        <span className="inline-flex items-center rounded-md bg-surface-base px-2 py-0.5 text-2xs sm:text-xs font-bold uppercase text-text-secondary border border-border-subtle">
          {formatLabel}
        </span>
      )}
      {hasChapter && (
        <span className="inline-flex items-center rounded-md bg-surface-base px-2 py-0.5 text-2xs sm:text-xs font-semibold text-text-primary border border-border-subtle">
          {manga.latestChapter!.startsWith("Ch") ? manga.latestChapter : `Ch. ${manga.latestChapter}`}
        </span>
      )}
      {hasScore && (
        <span className="inline-flex items-center gap-1 rounded-md bg-status-warning-bg px-2 py-0.5 text-2xs sm:text-xs font-bold text-status-warning-fg border border-semantic-warning/30">
          <Star size={11} weight="fill" />
          <span>{Number(manga.score).toFixed(1)}</span>
        </span>
      )}
      {genres.map((g: string) => (
        <span
          key={g}
          className="inline-flex items-center rounded-md bg-surface-base/80 px-2 py-0.5 text-2xs sm:text-xs font-medium text-text-muted border border-border-subtle/60"
        >
          {g}
        </span>
      ))}
      <span className="inline-flex items-center rounded-md bg-surface-muted px-2 py-0.5 text-2xs sm:text-xs font-bold text-text-muted border border-border-subtle">
        {sourceName}
      </span>
    </div>
  );
}

function SpotlightSynopsis({
  manga,
  sourceId,
  sourceName,
  initialSynopsis,
}: {
  manga: MangaItem;
  sourceId: string;
  sourceName: string;
  initialSynopsis: string;
}) {
  const hasQueryClient = Boolean(React.useContext(QueryClientContext));

  if (initialSynopsis) {
    return (
      <p
        className="mt-2 line-clamp-2 text-xs leading-relaxed text-text-secondary sm:line-clamp-3 sm:text-sm"
        data-spotlight-slot="synopsis"
      >
        {initialSynopsis}
      </p>
    );
  }

  if (hasQueryClient && sourceId && manga.id) {
    return <SpotlightLazySynopsis manga={manga} sourceId={sourceId} sourceName={sourceName} />;
  }

  return <SpotlightMetadataFallback manga={manga} sourceName={sourceName} />;
}

function SpotlightLazySynopsis({
  manga,
  sourceId,
  sourceName,
}: {
  manga: MangaItem;
  sourceId: string;
  sourceName: string;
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

  const raw =
    data?.description ||
    (data as any)?.synopsis ||
    (data as any)?.summary ||
    (data as any)?.excerpt;
  const synopsis = raw ? normalizeSynopsis(String(raw)).trim() : "";

  if (!synopsis) {
    return <SpotlightMetadataFallback manga={manga} sourceName={sourceName} />;
  }

  return (
    <p
      className="mt-2 line-clamp-2 text-xs leading-relaxed text-text-secondary sm:line-clamp-3 sm:text-sm"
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
  onNext?: () => void;
  onPrev?: () => void;
  className?: string;
}

export function EditorialSpotlight({
  manga,
  sourceId,
  sourceName,
  direction = 1,
  currentIndex = 0,
  totalCount = 1,
  onNext,
  onPrev,
  className,
}: EditorialSpotlightProps) {
  const reducedMotion = useReducedMotion();
  const mounted = useMounted();
  const hideNsfw = useSettingsStore((state) => state.hideNsfw);
  const source = getSourceMetadata(sourceId);
  const restricted = hideNsfw && (source?.isNsfw === true || !isContentVisible(manga, true));
  const href = getCatalogWorkHref(manga.catalogWorkId) ?? getMangaDetailHref(sourceId, manga.id, "/");
  const rawDesc = manga.description || (manga as any)?.synopsis || (manga as any)?.summary || (manga as any)?.excerpt;
  const cleanedDescription = rawDesc ? normalizeSynopsis(String(rawDesc)).trim() : "";
  const formatLabel = formatDisplayFormat(manga.format);

  if (restricted) {
    return (
      <article role="status" className={cn("koma-panel flex min-h-64 items-center justify-center p-6 text-sm text-text-secondary", className)}>
        Konten disembunyikan oleh pengaturan NSFW
      </article>
    );
  }

  return (
    <article
      aria-label={`Sorotan komik: ${manga.title}`}
      className={cn(
        "koma-panel halftone-zone relative h-67 min-w-0 sm:h-77.5 lg:h-85",
        className
      )}
    >
      <div className="koma-clip relative h-full w-full">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-br from-accent/5 via-transparent to-transparent opacity-60"
        />

        <motion.div
          key={`${sourceId}:${manga.id}`}
          initial={
            reducedMotion || !mounted
              ? false
              : { opacity: 0.92, x: direction === 1 ? 8 : -8 }
          }
          animate={{ opacity: 1, x: 0 }}
          transition={reducedMotion ? { duration: 0 } : transitions.gentle}
          onUpdate={noop}
          data-testid="editorial-spotlight-slide"
          className={cn(
            "absolute inset-0 grid min-w-0 grid-cols-[116px_minmax(0,1fr)] sm:grid-cols-[150px_minmax(0,1fr)] lg:grid-cols-[210px_minmax(0,1fr)]",
            mounted && !reducedMotion && (direction === 1 ? "koma-wipe-next" : "koma-wipe-prev")
          )}
        >
          <Link
            href={href}
            className="group flex min-w-0 items-center justify-center p-2 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent sm:p-3 lg:p-4"
            aria-label={`Lihat komik ${manga.title}`}
          >
            <div className="ink-cover-box aspect-2/3 w-full max-w-25 overflow-hidden rounded-xl bg-surface-muted sm:max-w-32 lg:max-w-44">
              <MangaCover
                src={manga.coverUrl}
                sourceId={sourceId}
                mangaId={manga.id}
                alt={manga.title}
                fallbackTitle={manga.title}
                className="size-full"
                imageClassName="size-full object-cover"
              />
            </div>
          </Link>

          <div className="relative flex min-w-0 flex-col p-3 sm:p-4 lg:p-5">
            <div className="flex min-h-0 flex-1 flex-col">
              <p className="mb-1.5">
                <span className="ink-caption ink-caption-accent">
                  SOROTAN TERBARU
                </span>
              </p>

              <Link
                href={href}
                className="group rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                <h2 className="line-clamp-2 pb-0.5 font-display text-base font-extrabold leading-tight tracking-tight text-text-primary transition-colors group-hover:text-accent sm:text-xl lg:text-2xl">
                  {manga.title}
                </h2>
              </Link>

              <SpotlightSynopsis
                manga={manga}
                sourceId={sourceId}
                sourceName={sourceName}
                initialSynopsis={cleanedDescription}
              />

              <div
                className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-2xs font-bold text-text-muted sm:text-xs"
                data-spotlight-slot="metadata"
              >
                {Number(manga.score) > 0 && (
                  <>
                    <span className="inline-flex items-center gap-1 font-bold text-semantic-warning">
                      <Star size={13} weight="fill" aria-hidden="true" />
                      <span>{Number(manga.score).toFixed(1)}</span>
                    </span>
                    <span aria-hidden="true" className="text-border-default/80">&bull;</span>
                  </>
                )}
                {manga.latestChapter && (
                  <>
                    <span className="text-text-primary">
                      {manga.latestChapter.startsWith("Ch") ? manga.latestChapter : `Ch. ${manga.latestChapter}`}
                    </span>
                    <span aria-hidden="true" className="text-border-default/80">&bull;</span>
                  </>
                )}
                <span className="font-bold text-accent">{sourceName}</span>
                {formatLabel && (
                  <>
                    <span aria-hidden="true" className="text-border-default/80">&bull;</span>
                    <span className="text-2xs uppercase tracking-wider text-text-muted">{formatLabel}</span>
                  </>
                )}
              </div>
            </div>

            <div className="mt-auto flex min-w-0 items-end justify-between gap-2 border-t border-ink-hairline pt-2.5">
              <Link
                href={href}
                onClick={(e) => spawnComicBurst(e)}
                className="ink-btn ink-btn-primary ink-btn-sm"
              >
                <span>Lihat komik</span>
                <ArrowRight size={14} weight="regular" aria-hidden="true" />
              </Link>

              {totalCount > 1 && (
                <div
                  className="hidden shrink-0 items-center gap-1.5 sm:flex"
                  role="region"
                  aria-label="Kontrol sorotan"
                >
                  <span
                    className="hidden font-mono text-2xs font-bold tabular-nums text-text-muted sm:inline"
                    aria-live="polite"
                  >
                    {String(currentIndex + 1).padStart(2, "0")} /{" "}
                    {String(totalCount).padStart(2, "0")}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      spawnHankoPress(e);
                      onPrev?.();
                    }}
                    aria-label="Komik sebelumnya"
                    className="ink-btn ink-btn-icon size-11"
                  >
                    <CaretLeft size={16} weight="regular" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      spawnHankoPress(e);
                      onNext?.();
                    }}
                    aria-label="Komik berikutnya"
                    className="ink-btn ink-btn-icon size-11"
                  >
                    <CaretRight size={16} weight="regular" aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>
          </div>
        </motion.div>
      </div>
    </article>
  );
}
