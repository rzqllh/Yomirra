import type { ChapterPosition, MangaUpdateItem } from "@/shared/types/update";
import type { HistoryItem } from "@/shared/store/history-store";
import type { LibraryItem } from "@/shared/store/library-store";
import { isNoticeChapter } from "./sources/chapter-validator";
import { readChapterNumberEvidence } from "./alternate-chapter-mapping";
import type { CanonicalSourceIdentity } from "./canonical-identity";

function compare(a: ChapterPosition, b: ChapterPosition) {
  return (a[0] ?? 0) - (b[0] ?? 0) || a[1] - b[1];
}

export function completedPosition(row: HistoryItem, series?: LibraryItem, suppressNotices = true): ChapterPosition | undefined {
  if (row.progressPercent !== 100) return;
  return historyPosition(row, series, suppressNotices);
}

function historyPosition(row: HistoryItem, series?: LibraryItem, suppressNotices = true): ChapterPosition | undefined {
  if (suppressNotices && isNoticeChapter({ title: row.chapterTitle ?? "", pageCount: row.totalPages },
    { ...series, genres: row.genres })) return;
  const evidence = readChapterNumberEvidence(row.chapterTitle);
  const number = evidence?.number ?? row.chapterNumber;
  if (number !== undefined && Number.isFinite(number) && number >= 0) return [evidence?.volume ?? null, number];
}

export function chapterBacklog(
  releases: ChapterPosition[], refs: readonly CanonicalSourceIdentity[],
  history: HistoryItem[], previous?: MangaUpdateItem,
  series?: LibraryItem, suppressNotices = true,
) {
  if (!releases.length) return { unreadChapters: [], readThrough: previous?.readThrough };
  const volumeMode = releases[0][0] !== null;
  let readThrough = previous?.readThrough;
  if (readThrough && (readThrough[0] !== null) !== volumeMode) readThrough = undefined;
  for (const entry of history) {
    if (!refs.some(ref => ref.sourceId === entry.sourceId && ref.mangaId === entry.mangaId)) continue;
    const position = completedPosition(entry, series, suppressNotices);
    if (position && (position[0] !== null) === volumeMode && (!readThrough || compare(position, readThrough) > 0)) {
      readThrough = position;
    }
  }
  const unreadChapters = releases.sort(compare).filter((position, index, sorted) =>
    (!readThrough || compare(position, readThrough) > 0) && (!index || compare(position, sorted[index - 1]) !== 0));
  return { unreadChapters, readThrough };
}

export function afterCompletion(row: MangaUpdateItem, position: ChapterPosition): MangaUpdateItem {
  if (!row.unreadChapters || (row.latestChapterVolume === undefined) !== (position[0] === null)) return row;
  if (row.readThrough && compare(row.readThrough, position) >= 0) return row;
  const unreadChapters = row.unreadChapters.filter(ch => compare(ch, position) > 0);
  return { ...row, unreadChapters, readThrough: position, manualUnread: undefined,
    seenAt: unreadChapters.length ? row.seenAt : row.seenAt ?? new Date().toISOString() };
}

type History = Record<string, HistoryItem>;
const positionIndex = new WeakMap<History, Map<string, ChapterPosition>>();
const positionKey = (ref: CanonicalSourceIdentity, volumeMode: boolean) =>
  JSON.stringify([ref.sourceId, ref.mangaId, volumeMode]);

// All cards share one index per immutable history snapshot. A reread must not
// move the badge backwards, or mix volume-local numbers with global ones.
function reachedPositions(history: History) {
  const cached = positionIndex.get(history);
  if (cached) return cached;
  const positions = new Map<string, ChapterPosition>();
  for (const entry of Object.values(history)) {
    const hasSeriesPosition = (entry.seriesProgressPercent ?? 0) > 0 ||
      ((entry.totalChapters ?? 0) > 0 && (entry.chapterIndex ?? entry.chapterNumber ?? 0) > 0);
    if (!hasSeriesPosition && (entry.progressPercent ?? 0) <= 0 && (entry.pageIndex ?? 0) <= 0) continue;
    const position = historyPosition(entry);
    if (!position) continue;
    const key = positionKey(entry, position[0] !== null);
    const previous = positions.get(key);
    if (!previous || compare(position, previous) > 0) positions.set(key, position);
  }
  positionIndex.set(history, positions);
  return positions;
}

// Badges show releases beyond the chapter reached. The persisted completion
// cursor and notification state still advance only through their own actions.
export function unreadCount(row?: MangaUpdateItem, history?: History, refs?: readonly CanonicalSourceIdentity[]) {
  if (!row) return undefined;
  const volumeMode = row.unreadChapters?.length ? row.unreadChapters[0][0] !== null : row.latestChapterVolume !== undefined;
  let through = row.readThrough;
  if (through && (through[0] !== null) !== volumeMode) through = undefined;
  if (history) {
    const positions = reachedPositions(history);
    for (const ref of refs?.length ? refs : [row]) {
      const position = positions.get(positionKey(ref, volumeMode));
      if (position && (!through || compare(position, through) > 0)) through = position;
    }
  }
  let count = row.unreadChapters?.length;
  if (through && row.unreadChapters) {
    count = 0;
    for (const chapter of row.unreadChapters) {
      if (compare(chapter, through) > 0) count++;
    }
  } else if (through && row.latestChapterNumber !== undefined &&
    compare([row.latestChapterVolume ?? null, row.latestChapterNumber], through) <= 0) {
    count = 0;
  }
  return row.manualUnread && !row.seenAt ? Math.max(1, count ?? 0) : count;
}
