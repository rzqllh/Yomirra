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

export function unreadCount(row?: MangaUpdateItem) {
  if (!row) return undefined;
  if (row.manualUnread && !row.seenAt) return Math.max(1, row.unreadChapters?.length ?? 0);
  return row.unreadChapters?.length;
}
