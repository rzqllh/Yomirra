import { useMemo } from "react";
import { useUpdateStore } from "@/shared/store/update-store";
import type { HistoryItem } from "@/shared/store/history-store";
import type { Chapter, MangaDetail } from "@/shared/sources/source-types";
import { chapterBindingKey } from "@/shared/lib/canonical-chapters";
import { validateChapter } from "@/shared/lib/sources/chapter-validator";

export function useShortChapters() {
  const items = useUpdateStore(state => state.items);
  return useMemo(() => new Set(Object.values(items).flatMap(item => item.shortChapterKeys ?? [])), [items]);
}

export function useValidatedChapters(
  sourceId: string, mangaId: string, chapters: Chapter[], detail: MangaDetail,
  history?: Record<string, HistoryItem>, currentId?: string, currentPages?: number,
) {
  const short = useShortChapters();
  return useMemo(() => chapters?.map(chapter => {
    const key = chapterBindingKey({ sourceId, mangaId, chapterId: chapter.id });
    const count = (chapter.id === currentId && currentPages) || chapter.pageCount ||
      history?.[`${sourceId}::${mangaId}::${chapter.id}`]?.totalPages;
    return validateChapter(count && count !== chapter.pageCount ? { ...chapter, pageCount: count } : chapter,
      detail, short.has(key));
  }), [sourceId, mangaId, chapters, detail, history, currentId, currentPages, short]);
}
