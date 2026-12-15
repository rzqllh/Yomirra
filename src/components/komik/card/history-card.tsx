"use client";

import * as React from "react";
import { MangaCard } from "./manga-card";
import type { HistoryItem } from "@/shared/store/history-store";
import type { SourceBinding } from "@/shared/lib/canonical-search";
import type { WorkIdentityMenuActions } from "./types";

export interface HistoryCardProps {
  item: HistoryItem;
  className?: string;
  canonicalDetailHref?: string;
  resumeHref?: string;
  sourceBindings?: SourceBinding[];
  clarifyProgress?: boolean;
  onDeleteOverride?: (sourceId: string, mangaId: string, title: string) => void;
  workIdentityActions?: WorkIdentityMenuActions;
}

export function HistoryCard({
  item,
  className,
  canonicalDetailHref,
  resumeHref,
  sourceBindings,
  clarifyProgress = false,
  onDeleteOverride,
  workIdentityActions,
}: HistoryCardProps) {
  const knownSeriesPosition = item.chapterIndex ?? item.chapterNumber;
  const calculatedSeriesProgress =
    item.seriesProgressPercent ??
    (item.totalChapters &&
    item.totalChapters > 0 &&
    knownSeriesPosition != null &&
    knownSeriesPosition > 0
      ? Math.min(
          100,
          Math.max(1, Math.round((knownSeriesPosition / item.totalChapters) * 100))
        )
      : undefined);

  const chapterLabel = item.chapterTitle?.trim()
    ? item.chapterTitle.trim()
    : item.chapterNumber != null && Number.isFinite(item.chapterNumber)
      ? `Chapter ${item.chapterNumber}`
      : undefined;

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
      chapterTitle={chapterLabel}
      chapterId={item.chapterId}
      sourceBindings={sourceBindings}
      canonicalDetailHref={canonicalDetailHref}
      resumeHref={resumeHref}
      className={className}
      onDeleteOverride={onDeleteOverride}
      workIdentityActions={workIdentityActions}
    />
  );
}
