import * as React from "react";
import { useLibraryStore } from "@/shared/store/library-store";
import { useHistoryStore } from "@/shared/store/history-store";
import { useLibraryIdentityStore } from "@/shared/store/library-identity-store";
import { canonicalSourceKey, groupVerifiedCatalogEntries, type CanonicalEvidenceEntry, type CanonicalSourceIdentity } from "@/shared/lib/canonical-identity";
import { canonicalPairKey } from "@/shared/lib/library-identity-overlay";
import { areSameSourceMangaIds } from "@/shared/lib/source-identity";

export function useVerifiedSourceGroup(sourceId: string, mangaId: string, verifiedSources?: readonly CanonicalSourceIdentity[]) {
  const savedItems = useLibraryStore(state => state.items);
  const history = useHistoryStore(state => state.items);
  const overlay = useLibraryIdentityStore(state => state.overlay);
  return React.useMemo(() => {
    const anchor = { sourceId, mangaId };
    const entries: CanonicalEvidenceEntry[] = [...Object.values(savedItems), anchor];
    for (const member of Object.values(history)) entries.push({ sourceId: member.sourceId, mangaId: member.mangaId });
    const same = (a: CanonicalSourceIdentity, b: CanonicalSourceIdentity, context: readonly CanonicalSourceIdentity[]) =>
      a.sourceId === b.sourceId && areSameSourceMangaIds(a.sourceId, a.mangaId, b.mangaId,
        context.filter(ref => ref.sourceId === a.sourceId).map(ref => ref.mangaId));
    const findAnchor = (groups: ReturnType<typeof groupVerifiedCatalogEntries>) => groups.find(group =>
      group.sourceBindings.some(ref => same(ref, anchor, group.sourceBindings)));
    const baseline = groupVerifiedCatalogEntries(entries, { overlay });
    const current = findAnchor(baseline);
    if (!verifiedSources?.length) return current;
    const discovered = [anchor, ...verifiedSources];
    const related = baseline.filter(group => group.sourceBindings.some(ref => discovered.some(candidate =>
      same(ref, candidate, [...group.sourceBindings, ...discovered]))));
    const refs = [...new Map([...discovered, ...related.flatMap(group => group.sourceBindings)]
      .map(ref => [canonicalSourceKey(ref.sourceId, ref.mangaId), { sourceId: ref.sourceId, mangaId: ref.mangaId }])).values()];
    const workIds = new Set(related.flatMap(group => group.members.flatMap(member => member.canonicalWorkId ? [member.canonicalWorkId] : [])));
    const conflict = workIds.size > 1 || refs.some((ref, i) => refs.slice(i + 1).some(other =>
      (ref.sourceId === other.sourceId && !same(ref, other, refs)) ||
      overlay.notSamePairs[canonicalPairKey(ref, other)] || overlay.splitPairs?.[canonicalPairKey(ref, other)]));
    // A contradictory discovery is not an identity bridge. Keep existing verified local groups intact.
    if (conflict) return current;
    const bridge: CanonicalEvidenceEntry = { ...anchor, linkedSources: refs.filter(ref => !same(ref, anchor, refs))
      .map(ref => ({ ...ref, matchConfidence: "CONFIRMED" })) };
    return findAnchor(groupVerifiedCatalogEntries([...entries, bridge], { overlay }));
  }, [savedItems, history, overlay, sourceId, mangaId, verifiedSources]);
}
