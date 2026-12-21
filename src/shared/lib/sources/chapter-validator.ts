import type { Chapter } from "@/shared/sources/source-types";
import { mirrorNumber } from "@/shared/lib/reader/mirror-switcher";

const noticeTitle = /\b(notice|pengumuman|hiatus|promo|info|iklan)\b/i;
const shortForm = /\b(?:4[\s-]?koma|yonkoma|one[\s-]?shot)\b/i;

interface SeriesMetadata {
  format?: string;
  genres?: string[];
  vibeTags?: string[];
}

export function isShortForm(chapterTitle: string, series?: SeriesMetadata) {
  return shortForm.test(chapterTitle) || shortForm.test(series?.format ?? "") ||
    !!series?.genres?.some(tag => shortForm.test(tag)) || !!series?.vibeTags?.some(tag => shortForm.test(tag));
}

export function isNoticeChapter(
  chapter: Pick<Chapter, "title" | "pageCount" | "isNotice">,
  series?: SeriesMetadata,
  knownShort = false,
) {
  if (chapter.isNotice || noticeTitle.test(chapter.title)) return true;
  const count = chapter.pageCount;
  // Empty or failed manifests are inconclusive. An explicit count supersedes cached evidence.
  const short = count === 1 || count === 2 || (knownShort && !count);
  return short && !isShortForm(chapter.title, series);
}

export function validateChapter(chapter: Chapter, series?: SeriesMetadata, knownShort = false): Chapter {
  return !chapter.isNotice && isNoticeChapter(chapter, series, knownShort)
    ? { ...chapter, isNotice: true } : chapter;
}

export interface ChapterGap {
  first: number;
  last: number;
  volume?: number;
}

export interface ChapterIssue {
  number: number;
  duplicate: boolean;
  gap?: ChapterGap;
}

function sequenceNumber(chapter: Chapter, mangaId: string, series?: SeriesMetadata) {
  if (chapter?.mangaId !== mangaId || typeof chapter.id !== "string" || !chapter.id.trim() ||
      typeof chapter.title !== "string" || isNoticeChapter(chapter, series)) return null;
  // A corrected upload is a second edition of the same number.
  const title = chapter.title.replace(/\s+(?:[-–:]\s*)?(?:fixed|\(fixed\)|\[fixed\])\s*(?=\[(?:EN|ID)\]$|$)/i, " ").trim();
  const value = mirrorNumber(title === chapter.title ? chapter : { ...chapter, title });
  return value && value.number <= Number.MAX_SAFE_INTEGER ? value : null;
}

/** Analyze the unfiltered source list without changing the provider's reading order. */
export function chapterIssues(mangaId: string, chapters: readonly Chapter[], series?: SeriesMetadata) {
  const volumes = new Map<number | undefined, Map<number, Set<string>>>();
  const issues = new Map<string, ChapterIssue>();
  for (const chapter of chapters) {
    const value = sequenceNumber(chapter, mangaId, series);
    if (!value) continue;
    const numbers = volumes.get(value.volume) ?? new Map<number, Set<string>>();
    volumes.set(value.volume, numbers);
    const ids = numbers.get(value.number) ?? new Set<string>();
    ids.add(chapter.id);
    numbers.set(value.number, ids);
  }
  for (const [volume, numbers] of volumes) {
    const sorted = [...numbers.keys()].sort((a, b) => a - b);
    sorted.forEach((number, index) => {
      const ids = numbers.get(number)!;
      const first = Math.floor(number) + 1;
      const next = sorted[index + 1];
      const last = next === undefined ? number : Math.ceil(next) - 1;
      const gap = first <= last ? { first, last, volume } : undefined;
      if (!gap && ids.size === 1) return;
      for (const id of ids) issues.set(id, { number, duplicate: ids.size > 1, gap });
    });
  }
  return issues;
}

/** Never substitute a nearby chapter or guess between competing releases. */
export function findGapRescue(gap: ChapterGap, mangaId: string, chapters: readonly Chapter[], series?: SeriesMetadata) {
  const matches = new Map<number, Chapter | null>();
  for (const chapter of chapters) {
    const value = sequenceNumber(chapter, mangaId, series);
    if (!value || value.volume !== gap.volume || !Number.isSafeInteger(value.number) ||
        value.number < gap.first || value.number > gap.last) continue;
    matches.set(value.number, matches.has(value.number) || chapter.isLocked !== false ? null : chapter);
  }
  let best: { chapter: Chapter; number: number } | undefined;
  for (const [number, chapter] of matches) {
    if (chapter && (!best || number < best.number)) best = { chapter, number };
  }
  return best;
}
