import { useCallback, useMemo } from "react";
import { collectExplicitNsfwRefs, isWorkContentVisible } from "@/shared/lib/work-resolution";
import { useHistoryStore } from "@/shared/store/history-store";
import { useLibraryStore } from "@/shared/store/library-store";
import { useSettingsStore } from "@/shared/store/settings-store";
import type { MangaUpdateItem } from "@/shared/types/update";
import { useNsfwSourceIds } from "./use-nsfw-source-ids";

type UpdateRef = Pick<MangaUpdateItem, "sourceId" | "mangaId" | "detectedSourceId" | "detectedMangaId">;

// An update can outlive its saved title and may point at a different source.
export function useUpdateVisibility(enabled = true) {
  const hideNsfw = useSettingsStore(state => state.hideNsfw);
  const showNonExplicit = useSettingsStore(state => state.showNonExplicit);
  const library = useLibraryStore(state => state.items);
  const history = useHistoryStore(state => state.items);
  const { status: nsfwStatus, ids: nsfwSourceIds } = useNsfwSourceIds(enabled && hideNsfw);
  const explicitNsfwRefs = useMemo(
    () => enabled && hideNsfw
      ? collectExplicitNsfwRefs([...Object.values(library), ...Object.values(history)], showNonExplicit)
      : undefined,
    [enabled, hideNsfw, library, history, showNonExplicit]
  );
  return useCallback(({ sourceId, mangaId, detectedSourceId, detectedMangaId }: UpdateRef) => {
    const policy = { hideNsfw, showNonExplicit, nsfwStatus, nsfwSourceIds, explicitNsfwRefs };
    return isWorkContentVisible({ ...policy, sourceId, mangaId }) &&
      (!detectedSourceId || isWorkContentVisible({ ...policy, sourceId: detectedSourceId, mangaId: detectedMangaId }));
  }, [hideNsfw, showNonExplicit, nsfwStatus, nsfwSourceIds, explicitNsfwRefs]);
}
