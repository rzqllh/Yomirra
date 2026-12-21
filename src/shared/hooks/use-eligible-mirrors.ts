import { isCanonicalBindingAvailable, isWorkContentVisible } from "@/shared/lib/work-resolution";
import type { MangaDetail } from "@/shared/sources/source-types";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { useNsfwSourceIds } from "./use-nsfw-source-ids";

export function useEligibleMirrors(sourceId: string, detail: MangaDetail) {
  const disabled = useSourcePreferencesStore(state => state.disabledSources);
  const hideNsfw = useSettingsStore(state => state.hideNsfw);
  const { status, ids } = useNsfwSourceIds(Boolean(detail?.mirrors?.length && hideNsfw));
  return detail?.mirrors?.filter(mirror => detail.canonicalId && mirror.canonicalId === detail.canonicalId &&
    mirror.sourceId !== sourceId &&
    isCanonicalBindingAvailable({ sourceId: mirror.sourceId, mangaId: mirror.sourceSlug }, disabled) &&
    isWorkContentVisible({ sourceId: mirror.sourceId, hideNsfw, nsfwStatus: status, nsfwSourceIds: ids })) ?? [];
}
