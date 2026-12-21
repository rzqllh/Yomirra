import type { Chapter } from "@/shared/sources/source-types";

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
