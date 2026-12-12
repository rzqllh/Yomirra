import { queryCatalogIndex } from "./catalog-index";
import { loadReviewedChapterGroups } from "./reviewed-chapter-evidence";
import { isUnifiedCatalogActive } from "./shadow-comparator";
import { chapterBindingKey, type ReviewedChapterGroup } from "@/shared/lib/canonical-chapters";

type ChapterRef = ReviewedChapterGroup["bindings"][number];

export async function getVerifiedReaderFallback(
  returnTo: string | undefined,
  current: ChapterRef,
  currentLanguage: string | undefined,
  mode?: "metadata-unavailable",
) {
  const match = returnTo && /^\/catalog\/work\/([^/?#]+)$/.exec(returnTo);
  if (!match || (mode && !isUnifiedCatalogActive())) return undefined;

  try {
    const workId = decodeURIComponent(match[1]);
    const key = chapterBindingKey(current);
    const report = loadReviewedChapterGroups().find(group =>
      group.workId === workId && group.bindings.some(binding => chapterBindingKey(binding) === key),
    );
    if (!report || (currentLanguage && currentLanguage.toLowerCase() !== report.language)) return undefined;

    const response = await queryCatalogIndex({ workIds: [workId], hideNsfw: true, onlyAvailable: true, page: 1, pageSize: 1 });
    if (!response.available) return undefined;
    const work = response.result.items.find(item => item.workId === workId && item.contentRating === "safe" && !item.isNsfw);
    const matches = (chapter: ChapterRef, requireAvailable: boolean) => work?.bindings.some(binding =>
      binding.workId === workId && binding.sourceId === chapter.sourceId && binding.sourceMangaId === chapter.mangaId &&
      binding.confidence === "CONFIRMED" && (!requireAvailable || binding.isAvailable) &&
      binding.isNsfw !== true && (!binding.contentRating || binding.contentRating === "safe") &&
      ((!mode && !binding.language) || binding.language?.toLowerCase() === report.language),
    );
    if (!matches(current, !mode)) return undefined;
    const alternatives = report.bindings.filter(binding => chapterBindingKey(binding) !== key &&
      (!mode || binding.sourceId !== current.sourceId) && matches(binding, true));
    return alternatives.length ? { workId, language: report.language, alternatives } : undefined;
  } catch {
    return undefined;
  }
}
