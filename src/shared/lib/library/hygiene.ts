import type { LibraryItem } from "@/shared/store/library-store";
import type { SourceHealth } from "@/shared/store/source-health-store";
import { canonicalSourceKey, provenReferences, type CanonicalSourceIdentity as Ref } from "../canonical-identity";
import { canonicalPairKey, type LibraryIdentityOverlay } from "../library-identity-overlay";
import { getLibrarySourceProgress, libraryItemKey, libraryMembershipKeys, librarySourceProgress, reconcileLibraryItem } from "../library-identity";
import { readChapterNumberEvidence } from "../alternate-chapter-mapping";
import { getObservedHealthRank } from "../work-resolution";

export type LibraryMapping = Ref & { canonicalId: string };
export type HygieneAction = {
  canonicalId: string;
  entries: LibraryItem[];
  target: Ref;
  lastReadChapter?: number;
};

const key = (ref: Ref) => canonicalSourceKey(ref.sourceId, ref.mangaId);
const primary = (item: LibraryItem) => ({
  sourceId: item.primarySourceId ?? item.sourceId, mangaId: item.primaryMangaId ?? item.mangaId,
});

export function combinedFolders(items: readonly LibraryItem[], memberships: Record<string, string[]>) {
  return [...new Set(items.flatMap((item) => libraryMembershipKeys(item).flatMap((id) => memberships[id] ?? [])))];
}

// Keep source-specific IDs intact. Only global chapter numbers can be compared across mirrors.
export function furthestChapter(items: readonly LibraryItem[]) {
  let max: number | undefined;
  for (const item of items) {
    if (typeof item.lastReadChapter === "number" && Number.isFinite(item.lastReadChapter) && item.lastReadChapter >= 0) {
      max = Math.max(max ?? 0, item.lastReadChapter);
    }
    for (const cursor of [item, ...Object.values(item.progressBySource ?? {})]) {
      for (const title of [cursor.lastReadChapterTitle, cursor.highestMilestoneChapterTitle]) {
        const chapter = readChapterNumberEvidence(title);
        if (chapter && chapter.volume === undefined) max = Math.max(max ?? 0, chapter.number);
      }
    }
  }
  return max;
}

export function scanLibrary(
  items: LibraryItem[], mappings: LibraryMapping[], health: Record<string, SourceHealth>,
  overlay: LibraryIdentityOverlay, available: (ref: Ref) => boolean, now: number,
): HygieneAction[] {
  const known = new Map<string, string>();
  const bySeries = new Map<string, Ref[]>();
  for (const row of mappings) {
    const previous = known.get(key(row));
    known.set(key(row), previous !== undefined && previous !== row.canonicalId ? "" : row.canonicalId);
    const group = bySeries.get(row.canonicalId) ?? [];
    group.push({ sourceId: row.sourceId, mangaId: row.mangaId });
    bySeries.set(row.canonicalId, group);
  }
  const groups = new Map<string, LibraryItem[]>();
  const conflicts = new Set<string>();
  const occupied = new Map<string, LibraryItem>();
  for (const item of items) {
    const refs = provenReferences(item);
    for (const ref of refs) occupied.set(key(ref), item);
    if (item.isBookmarked === false || item.isNsfw) continue;
    const ids = new Set(refs.flatMap((ref) => known.get(key(ref)) ?? []));
    if (item.canonicalId) ids.add(item.canonicalId);
    const [id] = ids;
    if (ids.size !== 1 || !id) {
      for (const value of ids) conflicts.add(value);
      continue;
    }
    const group = groups.get(id) ?? [];
    group.push(item);
    groups.set(id, group);
  }

  const rank = (ref: Ref) => getObservedHealthRank(health[ref.sourceId], now);
  const blocked = (a: Ref, b: Ref) => {
    const pair = canonicalPairKey(a, b);
    return Boolean(overlay.notSamePairs[pair] || overlay.splitPairs?.[pair]);
  };
  const actions: HygieneAction[] = [];
  const manuallyGrouped = new Set(Object.values(overlay.clusters).flatMap((cluster) => cluster.members.map(key)));
  for (const [canonicalId, entries] of groups) {
    if (conflicts.has(canonicalId)) continue;
    const refs = entries.flatMap(provenReferences);
    // Manual clusters already project a single card and may pin a different primary.
    if (refs.some((ref) => manuallyGrouped.has(key(ref)))) continue;
    const distinct = [...new Map(refs.map((ref) => [key(ref), ref])).values()];
    if (new Set(entries.map((item) => item.canonicalWorkId).filter(Boolean)).size > 1 ||
        new Set(distinct.map((ref) => ref.sourceId)).size !== distinct.length ||
        distinct.some((a) => distinct.some((b) => blocked(a, b)))) continue;
    const merge = entries.length > 1;
    if (merge && new Set(entries.map((item) => item.sourceId)).size < 2) continue;
    const current = primary(entries[0]);
    if (!merge && rank(current) !== 4) continue;
    const candidates = [...new Map([...distinct, ...(bySeries.get(canonicalId) ?? [])]
      .map((ref) => [key(ref), ref])).values()];
    const targets = candidates.filter((ref) => {
      const other = occupied.get(key(ref));
      return (!other || entries.includes(other)) && !manuallyGrouped.has(key(ref)) &&
        (known.get(key(ref)) ?? canonicalId) === canonicalId && available(ref) &&
        candidates.every((alt) => alt.sourceId !== ref.sourceId || alt.mangaId === ref.mangaId) &&
        !distinct.some((old) => blocked(old, ref)) && (merge || rank(ref) <= 1);
    });
    targets.sort((a, b) => rank(a) - rank(b) || (rank(a) === 3 ? 0 :
      (health[a.sourceId]?.latencyMs ?? Infinity) - (health[b.sourceId]?.latencyMs ?? Infinity)));
    const [target] = targets;
    if (!target) continue;
    actions.push({ canonicalId, entries, target, lastReadChapter: furthestChapter(entries) });
  }
  return actions;
}

export function mergeLibraryEntries(items: Record<string, LibraryItem>, action: HygieneAction, now: number) {
  const { canonicalId, entries, target } = action;
  if (!entries.length || entries.some((item) => items[libraryItemKey(item)] !== item ||
      item.isBookmarked === false || item.isNsfw || (item.canonicalId && item.canonicalId !== canonicalId))) return null;
  const survivor = entries.find((item) => key(primary(item)) === key(target)) ?? entries[0];
  const refs = [...entries.flatMap(provenReferences), target];
  const saved = reconcileLibraryItem(items, {
    ...survivor,
    // Read the target's own cursor. Reconciliation archives each old primary under its original reference.
    ...librarySourceProgress(getLibrarySourceProgress(survivor, target.sourceId, target.mangaId)),
    lastReadChapter: furthestChapter(entries),
    primarySourceId: target.sourceId, primaryMangaId: target.mangaId, canonicalId,
    linkedSources: [...(survivor.linkedSources ?? []), ...refs.map(({ sourceId, mangaId }) => ({
      sourceId, mangaId, addedAt: now, matchConfidence: "CONFIRMED" as const,
    }))],
    updatedAt: new Date(now).toISOString(),
  }, "attach");
  // Never compact a title outside the exact set the user approved.
  if (Object.values(items).some((item) => !entries.includes(item) && saved.items[libraryItemKey(item)] !== item) ||
      entries.some((item) => item !== survivor && saved.items[libraryItemKey(item)])) return null;
  return saved;
}
