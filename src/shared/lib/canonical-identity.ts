/**
 * Read-only canonical grouping. A title or author match is not proof of identity.
 * Source records are never rewritten or removed by this module.
 */
import { areSameSourceMangaIds } from "./source-identity";

export type CanonicalSourceIdentity = Readonly<{ sourceId: string; mangaId: string }>;

export interface IdentityOverlayClusterView {
  readonly clusterId: string;
  readonly members: readonly CanonicalSourceIdentity[];
  readonly primary?: CanonicalSourceIdentity;
}

export interface IdentityOverlayPairView {
  readonly pairKey: string;
  readonly a: CanonicalSourceIdentity;
  readonly b: CanonicalSourceIdentity;
}

export interface LibraryIdentityOverlayView {
  readonly clusters?: Readonly<Record<string, IdentityOverlayClusterView>>;
  readonly notSamePairs?: Readonly<Record<string, IdentityOverlayPairView>>;
  readonly splitPairs?: Readonly<Record<string, IdentityOverlayPairView>>;
}

export interface GroupVerifiedCatalogOptions<T extends CanonicalEvidenceEntry = CanonicalEvidenceEntry> {
  readonly historyEntries?: readonly T[];
  readonly overlay?: LibraryIdentityOverlayView;
}

export type ConfirmedSourceIdentity = CanonicalSourceIdentity & Readonly<{
  matchConfidence: "CONFIRMED" | "HIGH_CONFIDENCE" | "AMBIGUOUS" | "NO_MATCH";
}>;

export interface CanonicalEvidenceEntry {
  id?: string;
  canonicalWorkId?: string;
  savedTitleAliases?: readonly string[];
  sourceId: string;
  mangaId: string;
  primarySourceId?: string;
  primaryMangaId?: string;
  linkedSources?: readonly ConfirmedSourceIdentity[];
}

export interface VerifiedCatalogGroup<T extends CanonicalEvidenceEntry> {
  /** Presentation identity only. Do not persist this as the canonical database ID. */
  displayKey: string;
  representative: T;
  members: readonly T[];
  sourceBindings: readonly CanonicalSourceIdentity[];
  preferredPrimary?: CanonicalSourceIdentity;
  clusterId?: string;
}

export function canonicalSourceKey(sourceId: string, mangaId: string): string {
  return JSON.stringify([sourceId, mangaId]);
}

export function provenReferences(item: CanonicalEvidenceEntry): CanonicalSourceIdentity[] {
  const refs: CanonicalSourceIdentity[] = [
    { sourceId: item.sourceId, mangaId: item.mangaId },
  ];
  if (item.primarySourceId && item.primaryMangaId) {
    refs.push({ sourceId: item.primarySourceId, mangaId: item.primaryMangaId });
  }
  for (const ref of item.linkedSources ?? []) {
    if (ref.matchConfidence === "CONFIRMED") refs.push(ref);
  }
  return refs.filter(ref => Boolean(ref.sourceId && ref.mangaId));
}

/**
 * Only a shared exact provider identity or an explicitly CONFIRMED linked source
 * may connect two saved entries. HIGH_CONFIDENCE title matching is never enough.
 * The result is a display projection; callers must preserve original records.
 */
export function groupVerifiedCatalogEntries<T extends CanonicalEvidenceEntry>(
  entries: readonly T[],
  options?: GroupVerifiedCatalogOptions<T>,
): VerifiedCatalogGroup<T>[] {
  const overlay = options?.overlay;
  const notSamePairs = overlay?.notSamePairs ?? {};
  const splitPairs = overlay?.splitPairs ?? {};

  const pairLookupKey = (a: CanonicalSourceIdentity, b: CanonicalSourceIdentity) => {
    const ka = canonicalSourceKey(a.sourceId, a.mangaId);
    const kb = canonicalSourceKey(b.sourceId, b.mangaId);
    return ka.localeCompare(kb) <= 0 ? `${ka}|${kb}` : `${kb}|${ka}`;
  };

  // Deduplicate history-only entries that are already present in saved entries.
  const combined: T[] = [...entries];
  if (options?.historyEntries?.length) {
    const savedKeys = new Set<string>();
    const savedKomikuIds: string[] = [];
    for (const entry of entries) {
      for (const ref of provenReferences(entry)) {
        savedKeys.add(canonicalSourceKey(ref.sourceId, ref.mangaId));
        if (ref.sourceId === "komiku-ii") savedKomikuIds.push(ref.mangaId);
      }
    }
    for (const histEntry of options.historyEntries) {
      const refs = provenReferences(histEntry);
      const alreadySaved = refs.some((ref) => {
        if (savedKeys.has(canonicalSourceKey(ref.sourceId, ref.mangaId))) return true;
        if (ref.sourceId === "komiku-ii") {
          return savedKomikuIds.some((id) =>
            areSameSourceMangaIds("komiku-ii", id, ref.mangaId, savedKomikuIds)
          );
        }
        return false;
      });
      if (!alreadySaved) {
        combined.push(histEntry);
      }
    }
  }

  const allKomikuIds: string[] = [];
  for (const entry of combined) {
    for (const ref of provenReferences(entry)) {
      if (ref.sourceId === "komiku-ii" && ref.mangaId) allKomikuIds.push(ref.mangaId);
    }
  }

  const parents = combined.map((_, index) => index);
  const workIds = combined.map(entry => entry.canonicalWorkId);
  const componentRefs: Map<string, CanonicalSourceIdentity>[] = combined.map((entry) => {
    const map = new Map<string, CanonicalSourceIdentity>();
    for (const ref of provenReferences(entry)) {
      map.set(canonicalSourceKey(ref.sourceId, ref.mangaId), ref);
    }
    return map;
  });

  const find = (index: number): number => {
    let current = index;
    while (parents[current] !== current) current = parents[current];
    while (parents[index] !== index) {
      const next = parents[index];
      parents[index] = current;
      index = next;
    }
    return current;
  };

  const hasConflictPair = (
    aRefs: Map<string, CanonicalSourceIdentity>,
    bRefs: Map<string, CanonicalSourceIdentity>,
    pairMap: Readonly<Record<string, IdentityOverlayPairView>>
  ): boolean => {
    for (const refA of aRefs.values()) {
      for (const refB of bRefs.values()) {
        if (canonicalSourceKey(refA.sourceId, refA.mangaId) === canonicalSourceKey(refB.sourceId, refB.mangaId)) {
          continue;
        }
        if (pairMap[pairLookupKey(refA, refB)]) return true;
      }
    }
    return false;
  };

  const union = (left: number, right: number, respectSplits = true) => {
    const a = find(left);
    const b = find(right);
    if (a === b || (workIds[a] && workIds[b] && workIds[a] !== workIds[b])) return;
    if (hasConflictPair(componentRefs[a], componentRefs[b], notSamePairs)) return;
    if (respectSplits && hasConflictPair(componentRefs[a], componentRefs[b], splitPairs)) return;
    parents[b] = a;
    workIds[a] ??= workIds[b];
    for (const [k, v] of componentRefs[b]) {
      componentRefs[a].set(k, v);
    }
  };

  const firstByRef = new Map<string, number>();
  const indexByKomikuId: Array<{ index: number; mangaId: string }> = [];
  combined.forEach((entry, index) => {
    for (const ref of provenReferences(entry)) {
      const key = canonicalSourceKey(ref.sourceId, ref.mangaId);
      const first = firstByRef.get(key);
      if (first === undefined) firstByRef.set(key, index);
      else union(index, first);

      if (ref.sourceId === "komiku-ii") {
        for (const prev of indexByKomikuId) {
          if (areSameSourceMangaIds("komiku-ii", prev.mangaId, ref.mangaId, allKomikuIds)) {
            union(index, prev.index);
          }
        }
        indexByKomikuId.push({ index, mangaId: ref.mangaId });
      }
    }
  });

  // Apply persisted user overlay clusters (non-destructive, conflict-checked).
  const clusters = Object.values(overlay?.clusters ?? {});
  for (const cluster of clusters) {
    const clusterMemberIndices: number[] = [];
    for (const memberRef of cluster.members) {
      const key = canonicalSourceKey(memberRef.sourceId, memberRef.mangaId);
      const exactIdx = firstByRef.get(key);
      if (exactIdx !== undefined) {
        clusterMemberIndices.push(exactIdx);
      } else if (memberRef.sourceId === "komiku-ii") {
        const equiv = indexByKomikuId.find((item) =>
          areSameSourceMangaIds("komiku-ii", item.mangaId, memberRef.mangaId, allKomikuIds)
        );
        if (equiv) clusterMemberIndices.push(equiv.index);
      }
    }
    for (let i = 1; i < clusterMemberIndices.length; i++) {
      // Explicit user merge cluster overrides historical splitPairs, while still respecting notSamePairs & canonicalWorkId.
      union(clusterMemberIndices[0], clusterMemberIndices[i], false);
    }
  }

  const buckets = new Map<number, T[]>();
  combined.forEach((entry, index) => {
    const root = find(index);
    const bucket = buckets.get(root) ?? [];
    bucket.push(entry);
    buckets.set(root, bucket);
  });

  return Array.from(buckets.values()).map(members => {
    const refs = new Map<string, CanonicalSourceIdentity>();
    for (const member of members) {
      const primaryRef: CanonicalSourceIdentity = {
        sourceId: member.primarySourceId ?? member.sourceId,
        mangaId: member.primaryMangaId ?? member.mangaId,
      };
      for (const ref of provenReferences(member)) {
        const key = canonicalSourceKey(ref.sourceId, ref.mangaId);
        const primaryKey = canonicalSourceKey(primaryRef.sourceId, primaryRef.mangaId);
        if (
          key !== primaryKey &&
          (notSamePairs[pairLookupKey(primaryRef, ref)] || splitPairs[pairLookupKey(primaryRef, ref)])
        ) {
          continue;
        }
        refs.set(key, ref);
      }
    }

    const refKeys = new Set(refs.keys());
    const matchingCluster = clusters.find((cluster) =>
      cluster.members.some((m) => refKeys.has(canonicalSourceKey(m.sourceId, m.mangaId)))
    );
    const preferredPrimary =
      matchingCluster?.primary &&
      refKeys.has(canonicalSourceKey(matchingCluster.primary.sourceId, matchingCluster.primary.mangaId))
        ? matchingCluster.primary
        : undefined;

    const keys = Array.from(refs.keys()).sort();
    const sortedMembers = [...members].sort((a, b) => {
      if (preferredPrimary) {
        const aMatchesPrimary =
          provenReferences(a).some(
            (r) =>
              canonicalSourceKey(r.sourceId, r.mangaId) ===
              canonicalSourceKey(preferredPrimary.sourceId, preferredPrimary.mangaId)
          );
        const bMatchesPrimary =
          provenReferences(b).some(
            (r) =>
              canonicalSourceKey(r.sourceId, r.mangaId) ===
              canonicalSourceKey(preferredPrimary.sourceId, preferredPrimary.mangaId)
          );
        if (aMatchesPrimary !== bMatchesPrimary) return aMatchesPrimary ? -1 : 1;
      }
      return (a.id ?? canonicalSourceKey(a.sourceId, a.mangaId)).localeCompare(
        b.id ?? canonicalSourceKey(b.sourceId, b.mangaId)
      );
    });

    return {
      // Stable for a given set of confirmed bindings. Not a persistent ID.
      displayKey: `verified-display:${keys[0] ?? "unknown"}`,
      representative: sortedMembers[0],
      members,
      sourceBindings: Array.from(refs.values()),
      ...(preferredPrimary ? { preferredPrimary } : {}),
      ...(matchingCluster ? { clusterId: matchingCluster.clusterId } : {}),
    };
  });
}

/** Match an existing source-specific reading record to verified saved identity. */
export function indexVerifiedGroups<T extends CanonicalEvidenceEntry>(
  groups: readonly VerifiedCatalogGroup<T>[],
): ReadonlyMap<string, string> {
  const result = new Map<string, string>();
  groups.forEach(group => {
    group.sourceBindings.forEach(ref => {
      result.set(canonicalSourceKey(ref.sourceId, ref.mangaId), group.displayKey);
    });
  });
  return result;
}

/**
 * A deterministic preference anchor for a user's verified group. Unlike a title
 * slug, this uses saved identity/provenance; existing per-source IDs remain
 * readable through canonicalGroupPreferenceAliases during migration.
 *
 * If the membership changes, legacy aliases are still checked before the
 * preference is overwritten. Never use this display-derived ID as a global ID.
 */
export function canonicalGroupPreferenceKey<T extends CanonicalEvidenceEntry>(
  group: VerifiedCatalogGroup<T>,
): string {
  const ids = group.members.map(member => member.id).filter((id): id is string => Boolean(id));
  if (ids.length > 0) return [...ids].sort()[0];
  const refs = group.sourceBindings.map(ref => canonicalSourceKey(ref.sourceId, ref.mangaId)).sort();
  return `source:${refs[0] ?? "none"}`;
}

export function canonicalGroupPreferenceAliases<T extends CanonicalEvidenceEntry>(
  group: VerifiedCatalogGroup<T>,
): string[] {
  return Array.from(new Set([
    canonicalGroupPreferenceKey(group),
    ...group.members.flatMap(member => [
      member.id,
      ...(member.savedTitleAliases ?? []),
      `${member.sourceId}::${member.mangaId}`,
    ]).filter((id): id is string => Boolean(id)),
    ...group.sourceBindings.map(ref => `${ref.sourceId}::${ref.mangaId}`),
  ]));
}

export function resolveCanonicalGroupPreference<T extends CanonicalEvidenceEntry>(
  group: VerifiedCatalogGroup<T>,
  preferences?: Readonly<Record<string, string>>,
) {
  const resolvedPrefs = preferences ?? {};
  const key = canonicalGroupPreferenceKey(group);
  const explicit = resolvedPrefs[key];
  if (explicit) return { key, sourceId: explicit, conflict: false };

  const choices = new Set(
    canonicalGroupPreferenceAliases(group)
      .map((alias) => resolvedPrefs[alias])
      .filter(Boolean),
  );
  return { key, sourceId: choices.size === 1 ? choices.values().next().value : undefined, conflict: choices.size > 1 };
}
