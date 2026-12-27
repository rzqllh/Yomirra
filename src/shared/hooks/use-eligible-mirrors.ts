import { useVerifiedSourceGroup } from "./use-verified-source-group";
import { useLibraryStore } from "@/shared/store/library-store";
import { useHistoryStore } from "@/shared/store/history-store";
import { collectExplicitNsfwRefs, isCanonicalBindingAvailable, isWorkContentVisible } from "@/shared/lib/work-resolution";
import type { MangaDetail } from "@/shared/sources/source-types";
import { useSettingsStore } from "@/shared/store/settings-store";
import { useSourcePreferencesStore } from "@/shared/store/source-preferences-store";
import { useNsfwSourceIds } from "./use-nsfw-source-ids";

export function useEligibleMirrors(sourceId: string, detail: MangaDetail) {
  const disabled = useSourcePreferencesStore(state => state.disabledSources);
  const hideNsfw = useSettingsStore(state => state.hideNsfw);
  const saved = useLibraryStore(state => state.items);
  const history = useHistoryStore(state => state.items);
  const showNonExplicit = useSettingsStore(state => state.showNonExplicit);
  const catalogMirrors = detail?.mirrors?.filter(mirror => detail.canonicalId && mirror.canonicalId === detail.canonicalId && mirror.sourceId !== sourceId) ?? [];
  const catalogIdentity = detail.verifiedCatalogIdentity;
  const verifiedRefs = [...catalogMirrors.map(mirror => ({ sourceId: mirror.sourceId, mangaId: mirror.sourceSlug })),
    ...(catalogIdentity?.refs.some(ref => ref.sourceId === sourceId && ref.mangaId === detail.id) ? catalogIdentity.refs : [])];
  const group = useVerifiedSourceGroup(sourceId, detail.id, verifiedRefs);
  const { status, ids } = useNsfwSourceIds(Boolean(group?.sourceBindings.length && hideNsfw));
  const explicitNsfwRefs = collectExplicitNsfwRefs([...Object.values(saved), ...Object.values(history)], showNonExplicit);
  return (group?.sourceBindings ?? []).filter(ref => ref.sourceId !== sourceId &&
    isCanonicalBindingAvailable(ref, disabled) && isWorkContentVisible({ ...ref, hideNsfw, nsfwStatus: status, nsfwSourceIds: ids, explicitNsfwRefs }))
    .map(ref => ({ sourceId: ref.sourceId, sourceSlug: ref.mangaId,
      language: catalogMirrors.find(mirror => mirror.sourceId === ref.sourceId && mirror.sourceSlug === ref.mangaId)?.language }));
}
