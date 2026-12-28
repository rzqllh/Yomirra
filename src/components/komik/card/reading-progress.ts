import type { HistoryItem } from "@/shared/store/history-store";

export function readingProgress(item: HistoryItem) {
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

  const chapterProgress = item.progressPercent ??
    (item.pageIndex != null && item.pageIndex > 0 && item.totalPages && item.totalPages > 0
      ? Math.round((item.pageIndex / item.totalPages) * 100)
      : 0);

  return { percent: Math.max(0, Math.min(100, Math.round(calculatedSeriesProgress ?? chapterProgress))),
    series: calculatedSeriesProgress !== undefined };
}
