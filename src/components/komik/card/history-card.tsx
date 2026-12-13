"use client";

import * as React from "react";
import { MangaCard } from "./manga-card";
import type { HistoryItem } from "@/shared/store/history-store";

export interface HistoryCardProps {
  item: HistoryItem;
  className?: string;
  canonicalDetailHref?: string;
  resumeHref?: string;
  clarifyProgress?: boolean;
  onDeleteOverride?: (sourceId: string, mangaId: string, title: string) => void;
}

export function HistoryCard({ item, className, canonicalDetailHref, resumeHref, clarifyProgress = false, onDeleteOverride }: HistoryCardProps) {
  const calculatedSeriesProgress =
    item.seriesProgressPercent ??
    (item.totalChapters && item.totalChapters > 0
      ? Math.min(
          100,
          Math.max(
            1,
            Math.round(
              ((item.chapterIndex ?? item.chapterNumber ?? 0) /
                item.totalChapters) *
                100
            )
          )
        )
      : undefined);

  return (
    <MangaCard
      variant="progress"
      sourceId={item.sourceId}
      manga={{
        id: item.mangaId,
        title: item.mangaTitle,
        coverUrl: item.coverUrl || "",
        contentRating: item.contentRating,
        isNsfw: item.isNsfw,
        genres: item.genres,
      }}
      historyItem={item}
      progressPercent={calculatedSeriesProgress ?? item.progressPercent ?? 0}
      progressKind={clarifyProgress ? (calculatedSeriesProgress !== undefined ? "series" : "chapter") : undefined}
      chapterTitle={item.chapterTitle || `Ch. ${item.chapterId}`}
      chapterId={item.chapterId}
      canonicalDetailHref={canonicalDetailHref}
      resumeHref={resumeHref}
      className={className}
      onDeleteOverride={onDeleteOverride}
    />
  );
}
