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

function SpotlightMetadataFallback({ manga }: { manga: MangaItem }) {
  const statusLabel = formatDisplayStatus(manga.status);
  const genres = Array.isArray(manga.genres) ? manga.genres.slice(0, 3) : [];

  return (
    <div
      className="mt-2.5 flex flex-wrap items-center gap-1.5 empty:hidden"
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

  const raw =
    data?.description ||
    (data as any)?.synopsis ||
    (data as any)?.summary ||
    (data as any)?.excerpt;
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
        "koma-panel halftone-zone relative flex min-h-67 min-w-0 flex-1 sm:min-h-77.5 lg:min-h-85",
        className
      )}
    >
      <div className="koma-clip relative flex w-full">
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
            "relative flex w-full min-w-0",
            mounted && !reducedMotion && (direction === 1 ? "koma-wipe-next" : "koma-wipe-prev")
          )}
        >
          <Link
            href={href}
            className="group flex w-1/3 shrink-0 items-center justify-center p-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent sm:p-3 lg:w-2/5 lg:p-4"
            aria-label={`Lihat komik ${manga.title}`}
          >
            <div className="ink-cover-box aspect-2/3 w-full max-w-28 overflow-hidden rounded-xl bg-surface-muted sm:max-w-44 lg:max-w-60">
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

          <div className="relative flex min-w-0 flex-1 flex-col justify-center gap-4 p-3 sm:p-4 lg:p-5 lg:pl-1">
            <div className="flex min-w-0 flex-col">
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

            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-t border-ink-hairline pt-3">
              <Link
                href={href}
                onClick={(e) => spawnComicBurst(e)}
                className="ink-btn ink-btn-primary whitespace-nowrap px-3 text-xs"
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
