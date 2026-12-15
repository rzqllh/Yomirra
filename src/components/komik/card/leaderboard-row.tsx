"use client";

import Link from "next/link";
import { Star } from "@phosphor-icons/react";
import { getMangaDetailHref } from "@/shared/lib/routes";
import type { BaseCardProps } from "./types";
import { usePathname, useSearchParams } from "next/navigation";
import { MangaCover } from "../manga-cover";
import { cn } from "@/shared/utils/cn";
import { useSettingsStore } from "@/shared/store/settings-store";
import { classifyContent } from "@/shared/sources/content-policy";
import { getSourceMetadata } from "@/shared/sources/source-registry";
import {
  MangaCardCoverFrame,
  MangaCardMeta,
  MangaCardTitle,
  mangaCardInteraction,
  mangaCardSurface,
} from "./primitives";

export interface LeaderboardRowProps extends BaseCardProps {
  variant?: string;
  density?: "default" | "home";
  emphasized?: boolean;
}

export function LeaderboardRow({
  manga,
  sourceId,
  displayScore,
  density = "default",
  emphasized = false,
}: LeaderboardRowProps) {
  const hideNsfw = useSettingsStore((state) => state.hideNsfw);
  const classification = classifyContent(manga);
  const sourceIsAdultOnly = getSourceMetadata(sourceId)?.isNsfw === true;
  const restricted = hideNsfw && (sourceIsAdultOnly || classification === "NSFW");
  const scoreToDisplay = displayScore ?? manga.score;
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const fullPath =
    pathname + (searchParams.toString() ? `?${searchParams.toString()}` : "");
  const rankStr = manga.rank ? manga.rank.toString().padStart(2, "0") : "00";
  const isHomeDensity = density === "home";

  const rowGeometry = isHomeDensity
    ? emphasized
      ? "min-h-19 py-1.5"
      : "min-h-11 py-0.5"
    : "min-h-16 py-1.5 sm:py-2";

  const coverGeometry = isHomeDensity
    ? emphasized
      ? "h-16 w-12"
      : "h-11 w-7"
    : "h-15 w-10";

  // The leaderboard bypasses MangaCard. Guard cached provider rows here too:
  // never mount a confirmed restricted title or an unverified image in safe mode.
  if (restricted) {
    return (
      <div role="status" className={cn("flex min-h-11 items-center rounded-lg border border-border-subtle px-3 text-xs text-text-secondary", rowGeometry)}>
        Konten disembunyikan oleh pengaturan NSFW
      </div>
    );
  }

  return (
    <Link
      href={getMangaDetailHref(sourceId, manga.id, fullPath)}
      prefetch={false}
      className={cn(
        mangaCardSurface({ kind: "row" }),
        mangaCardInteraction.link,
        "group relative flex flex-1 items-center gap-3 px-1",
        rowGeometry
      )}
    >
      {manga.rank !== undefined && (
        <div className="flex w-8 shrink-0 items-center justify-center">
          <span
            className={cn(
              "font-black leading-none tracking-tight text-accent tabular-nums",
              emphasized
                ? "text-3xl"
                : isHomeDensity
                  ? "text-xl"
                  : "text-2xl"
            )}
          >
            {rankStr}
          </span>
        </div>
      )}

      <MangaCardCoverFrame className={coverGeometry}>
        <MangaCover
          src={manga.coverUrl}
          sourceId={sourceId}
          mangaId={manga.id}
          alt={manga.title}
          fallbackTitle={manga.title}
          iconSize={20}
          imageClassName={mangaCardInteraction.coverImage}
        />
      </MangaCardCoverFrame>

      <div className="flex min-w-0 flex-1 flex-col justify-center gap-0.5 py-0.5">
        <MangaCardTitle
          as="h4"
          density="compact"
          className={cn(
            mangaCardInteraction.title,
            emphasized && "font-extrabold"
          )}
        >
          {manga.title}
        </MangaCardTitle>
        <div className="flex items-center gap-2 text-2xs font-semibold text-text-secondary sm:text-xs">
          {Number(scoreToDisplay) > 0 ? (
            <div className="flex items-center gap-1">
              <Star
                weight="fill"
                size={12}
                className="text-semantic-warning"
                aria-hidden="true"
              />
              <span suppressHydrationWarning>
                {Number(scoreToDisplay).toFixed(1)}
              </span>
            </div>
          ) : null}
          <MangaCardMeta className="max-w-28 truncate text-2xs text-text-muted sm:max-w-36 sm:text-xs">
            {manga.latestChapter || "Bab terbaru belum tersedia"}
          </MangaCardMeta>
        </div>
      </div>
    </Link>
  );
}
