import type { Chapter } from "@/shared/sources/source-types";
import { chapterNavigationLabel, readChapterNumberEvidence } from "@/shared/lib/alternate-chapter-mapping";

export function mirrorNumber(chapter: Chapter | undefined) {
  if (!chapter) return null;
  // A source may provide a numeric field and a localized, non-numeric title.
  // Never derive the number from an ID, a list position or a partial title.
  const label = chapterNavigationLabel(chapter);
  const evidence = readChapterNumberEvidence(label);
  if (evidence) return chapter.number == null || chapter.number === evidence.number ? evidence : null;
  if (chapter.chapterNumber !== undefined || readChapterNumberEvidence(chapter.title) ||
      chapter.number == null || !Number.isFinite(chapter.number) || chapter.number < 0) return null;
  return readChapterNumberEvidence(chapterNavigationLabel({ ...chapter, chapterNumber: String(chapter.number) }));
}

export interface MirrorMatch {
  chapter: Chapter;
  number: number;
  approximate: boolean;
}

/** Manual navigation only. Prefer the closest equivalent, then the last earlier release. */
export function matchMirrorChapter(
  current: Chapter, targetMangaId: string, candidates: readonly Chapter[],
): MirrorMatch | null {
  const from = mirrorNumber(current);
  if (!from || current.isLocked || !targetMangaId) return null;
  let best: MirrorMatch | null = null;
  let distance = Infinity;
  let ambiguous = false;
  for (const chapter of candidates) {
    if (chapter.mangaId !== targetMangaId || !chapter.id?.trim()) continue;
    const target = mirrorNumber(chapter);
    if (!target || target.volume !== from.volume) continue;
    const delta = Math.abs(target.number - from.number);
    // Keep an exact hundredth outside the tolerance despite floating-point subtraction.
    const approximate = delta >= 0.01 - Number.EPSILON * Math.max(1, from.number);
    if (approximate && target.number > from.number) continue;
    if (delta === distance) ambiguous = true;
    if (delta >= distance) continue;
    best = { chapter, number: target.number, approximate };
    distance = delta;
    ambiguous = false;
  }
  return !ambiguous && best?.chapter.isLocked === false ? best : null;
}
