"use client";

import { MangaCardLayout } from "./manga-card-layout";
import { getMangaDetailHref } from "@/shared/lib/routes";
import type { BaseCardProps } from "./types";
import { usePathname, useSearchParams } from "next/navigation";
import { MangaCover } from "../manga-cover";
import { useSettingsStore } from "@/shared/store/settings-store";
import { classifyContent } from "@/shared/sources/content-policy";
import { getSourceMetadata } from "@/shared/sources/source-registry";
import { mangaCardInteraction } from "./primitives";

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

  if (restricted) return null;

  return (
    <MangaCardLayout
      variant="leaderboard"
      className={rowGeometry}
      coverClassName={coverGeometry}
      title={manga.title}
      rank={manga.rank}
      score={scoreToDisplay}
      chapter={manga.latestChapter || "Chapter terbaru belum tersedia"}
      link={{ href: getMangaDetailHref(sourceId, manga.id, fullPath) }}
      cover={
        <MangaCover
          src={manga.coverUrl}
          sourceId={sourceId}
          mangaId={manga.id}
          alt={manga.title}
          iconSize={20}
          imageClassName={mangaCardInteraction.coverImage}
        />
      }
    />
  );
}
