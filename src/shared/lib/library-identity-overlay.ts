import { canonicalSourceKey, type CanonicalSourceIdentity } from "./canonical-identity";
import { initFirebase } from "./firebase";
import { requireConfirmedServerSnapshot } from "./firestore-runtime";
import { assertBoundLocalOwner } from "./local-data-owner";

export interface UserWorkCluster {
  clusterId: string;
  members: CanonicalSourceIdentity[];
  primary?: CanonicalSourceIdentity;
  updatedAt: string;
}

export interface NegativeIdentityDecision {
  pairKey: string;
  a: CanonicalSourceIdentity;
  b: CanonicalSourceIdentity;
  createdAt: string;
}

export interface LibraryIdentityOverlay {
  schemaVersion: 1;
  revision: number;
  clusters: Record<string, UserWorkCluster>;
  notSamePairs: Record<string, NegativeIdentityDecision>;
  splitPairs?: Record<string, NegativeIdentityDecision>;
  dismissedSuggestions?: Record<string, string>;
  updatedAt?: string;
}

export const EMPTY_LIBRARY_IDENTITY_OVERLAY: LibraryIdentityOverlay = {
  schemaVersion: 1,
  revision: 0,
  clusters: {},
  notSamePairs: {},
  splitPairs: {},
  dismissedSuggestions: {},
};

export function createEmptyLibraryIdentityOverlay(): LibraryIdentityOverlay {
  return {
    schemaVersion: 1,
    revision: 0,
    clusters: {},
    notSamePairs: {},
    splitPairs: {},
    dismissedSuggestions: {},
  };
}

export function normalizeSourceRef(ref: CanonicalSourceIdentity): CanonicalSourceIdentity {
  return {
    sourceId: String(ref.sourceId ?? "").trim(),
    mangaId: String(ref.mangaId ?? "").trim(),
  };
}

export function canonicalPairKey(a: CanonicalSourceIdentity, b: CanonicalSourceIdentity): string {
  const keyA = canonicalSourceKey(a.sourceId, a.mangaId);
  const keyB = canonicalSourceKey(b.sourceId, b.mangaId);
  return keyA.localeCompare(keyB) <= 0 ? `${keyA}|${keyB}` : `${keyB}|${keyA}`;
}

function dedupeRefs(refs: readonly CanonicalSourceIdentity[]): CanonicalSourceIdentity[] {
  const seen = new Map<string, CanonicalSourceIdentity>();
  for (const raw of refs) {
    const ref = normalizeSourceRef(raw);
    if (!ref.sourceId || !ref.mangaId) continue;
    seen.set(canonicalSourceKey(ref.sourceId, ref.mangaId), ref);
  }
  return Array.from(seen.values()).sort((a, b) =>
    canonicalSourceKey(a.sourceId, a.mangaId).localeCompare(canonicalSourceKey(b.sourceId, b.mangaId))
  );
}

function normalizePairMap(raw: unknown): Record<string, NegativeIdentityDecision> {
  const out: Record<string, NegativeIdentityDecision> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as Partial<NegativeIdentityDecision>;
    if (!rec.a?.sourceId || !rec.a?.mangaId || !rec.b?.sourceId || !rec.b?.mangaId) continue;
    const a = normalizeSourceRef(rec.a);
    const b = normalizeSourceRef(rec.b);
    if (canonicalSourceKey(a.sourceId, a.mangaId) === canonicalSourceKey(b.sourceId, b.mangaId)) continue;
    const pairKey = canonicalPairKey(a, b);
    out[pairKey] = {
      pairKey,
      a,
      b,
      createdAt: typeof rec.createdAt === "string" ? rec.createdAt : new Date(0).toISOString(),
    };
  }
  return out;
}

export function decodeLibraryIdentityOverlay(raw: unknown): LibraryIdentityOverlay {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return createEmptyLibraryIdentityOverlay();
  }
  const obj = raw as Partial<LibraryIdentityOverlay>;
  if (obj.schemaVersion !== undefined && obj.schemaVersion !== 1) {
    return createEmptyLibraryIdentityOverlay();
  }
  const revision = typeof obj.revision === "number" && Number.isInteger(obj.revision) && obj.revision >= 0
    ? obj.revision
    : 0;

  const clusters: Record<string, UserWorkCluster> = {};
  if (obj.clusters && typeof obj.clusters === "object" && !Array.isArray(obj.clusters)) {
    for (const [id, cluster] of Object.entries(obj.clusters)) {
      if (!cluster || typeof cluster !== "object" || !Array.isArray(cluster.members)) continue;
      const members = dedupeRefs(cluster.members);
      if (members.length < 1) continue;
      const clusterId = typeof cluster.clusterId === "string" && cluster.clusterId.trim() ? cluster.clusterId.trim() : id;
      const primary =
        cluster.primary &&
        members.some(
          (m) =>
            canonicalSourceKey(m.sourceId, m.mangaId) ===
            canonicalSourceKey(cluster.primary!.sourceId, cluster.primary!.mangaId)
        )
          ? normalizeSourceRef(cluster.primary)
          : undefined;
      clusters[clusterId] = {
        clusterId,
        members,
        ...(primary ? { primary } : {}),
        updatedAt: typeof cluster.updatedAt === "string" ? cluster.updatedAt : new Date(0).toISOString(),
      };
    }
  }

  const dismissedSuggestions: Record<string, string> = {};
  if (obj.dismissedSuggestions && typeof obj.dismissedSuggestions === "object" && !Array.isArray(obj.dismissedSuggestions)) {
    for (const [key, val] of Object.entries(obj.dismissedSuggestions)) {
      if (typeof val === "string" && key.trim()) dismissedSuggestions[key] = val;
    }
  }

  return {
    schemaVersion: 1,
    revision,
    clusters,
    notSamePairs: normalizePairMap(obj.notSamePairs),
    splitPairs: normalizePairMap(obj.splitPairs),
    dismissedSuggestions,
    ...(typeof obj.updatedAt === "string" ? { updatedAt: obj.updatedAt } : {}),
  };
}

export function isBlockedByNegativeDecision(
  refsA: readonly CanonicalSourceIdentity[],
  refsB: readonly CanonicalSourceIdentity[],
  overlay: LibraryIdentityOverlay
): boolean {
  for (const a of refsA) {
    for (const b of refsB) {
      if (canonicalSourceKey(a.sourceId, a.mangaId) === canonicalSourceKey(b.sourceId, b.mangaId)) continue;
      if (overlay.notSamePairs[canonicalPairKey(a, b)]) {
        return true;
      }
    }
  }
  return false;
}

export function mergeClustersInOverlay(
  overlay: LibraryIdentityOverlay,
  refsA: readonly CanonicalSourceIdentity[],
  refsB: readonly CanonicalSourceIdentity[],
  preferredPrimary?: CanonicalSourceIdentity,
  nowIso: string = new Date().toISOString()
): { overlay: LibraryIdentityOverlay; clusterId: string } | { blockedReason: "negative-decision" | "empty-refs" } {
  const cleanA = dedupeRefs(refsA);
  const cleanB = dedupeRefs(refsB);
  if (cleanA.length === 0 || cleanB.length === 0) {
    return { blockedReason: "empty-refs" };
  }

  const nextClusters: Record<string, UserWorkCluster> = {};
  const absorbedClusters: UserWorkCluster[] = [];
  const targetKeys = new Set(
    [...cleanA, ...cleanB].map((ref) => canonicalSourceKey(ref.sourceId, ref.mangaId))
  );

  for (const [id, cluster] of Object.entries(overlay.clusters)) {
    const overlaps = cluster.members.some((m) => targetKeys.has(canonicalSourceKey(m.sourceId, m.mangaId)));
    if (overlaps) {
      absorbedClusters.push(cluster);
    } else {
      nextClusters[id] = cluster;
    }
  }

  const expandedA = dedupeRefs([
    ...cleanA,
    ...absorbedClusters
      .filter((c) => c.members.some((m) => cleanA.some((a) => canonicalSourceKey(a.sourceId, a.mangaId) === canonicalSourceKey(m.sourceId, m.mangaId))))
      .flatMap((c) => c.members),
  ]);
  const expandedB = dedupeRefs([
    ...cleanB,
    ...absorbedClusters
      .filter((c) => c.members.some((m) => cleanB.some((b) => canonicalSourceKey(b.sourceId, b.mangaId) === canonicalSourceKey(m.sourceId, m.mangaId))))
      .flatMap((c) => c.members),
  ]);

  if (isBlockedByNegativeDecision(expandedA, expandedB, overlay)) {
    return { blockedReason: "negative-decision" };
  }

  const mergedMembers = dedupeRefs([...expandedA, ...expandedB]);
  if (isBlockedByNegativeDecision(mergedMembers, mergedMembers, overlay)) {
    return { blockedReason: "negative-decision" };
  }

  const firstRef = mergedMembers[0];
  const deterministicClusterId = `cluster:${encodeURIComponent(firstRef.sourceId)}:${encodeURIComponent(firstRef.mangaId)}`;
  const clusterId = absorbedClusters[0]?.clusterId ?? deterministicClusterId;

  const normalizedPrimary = preferredPrimary ? normalizeSourceRef(preferredPrimary) : absorbedClusters[0]?.primary;
  const primary =
    normalizedPrimary &&
    mergedMembers.some(
      (m) => canonicalSourceKey(m.sourceId, m.mangaId) === canonicalSourceKey(normalizedPrimary.sourceId, normalizedPrimary.mangaId)
    )
      ? normalizedPrimary
      : cleanA[0];

  const nextSplitPairs = { ...(overlay.splitPairs ?? {}) };
  for (const a of expandedA) {
    for (const b of expandedB) {
      delete nextSplitPairs[canonicalPairKey(a, b)];
    }
  }

  const nextDismissed = { ...(overlay.dismissedSuggestions ?? {}) };
  for (const a of expandedA) {
    for (const b of expandedB) {
      delete nextDismissed[canonicalPairKey(a, b)];
    }
  }

  nextClusters[clusterId] = {
    clusterId,
    members: mergedMembers,
    primary,
    updatedAt: nowIso,
  };

  return {
    clusterId,
    overlay: {
      ...overlay,
      schemaVersion: 1,
      revision: overlay.revision + 1,
      clusters: nextClusters,
      splitPairs: nextSplitPairs,
      dismissedSuggestions: nextDismissed,
      updatedAt: nowIso,
    },
  };
}

export function setPrimarySourceInOverlay(
  overlay: LibraryIdentityOverlay,
  groupMembers: readonly CanonicalSourceIdentity[],
  primaryRef: CanonicalSourceIdentity,
  nowIso: string = new Date().toISOString()
): LibraryIdentityOverlay {
  const members = dedupeRefs(groupMembers);
  const primary = normalizeSourceRef(primaryRef);
  if (!primary.sourceId || !primary.mangaId) return overlay;
  const memberKeys = new Set(members.map((m) => canonicalSourceKey(m.sourceId, m.mangaId)));
  if (!memberKeys.has(canonicalSourceKey(primary.sourceId, primary.mangaId))) {
    members.push(primary);
  }
  const deduped = dedupeRefs(members);

  const nextClusters: Record<string, UserWorkCluster> = {};
  let matchedClusterId: string | null = null;
  const absorbed: CanonicalSourceIdentity[] = [...deduped];
  for (const [id, cluster] of Object.entries(overlay.clusters)) {
    const overlaps = cluster.members.some((m) =>
      absorbed.some((ref) => canonicalSourceKey(ref.sourceId, ref.mangaId) === canonicalSourceKey(m.sourceId, m.mangaId))
    );
    if (overlaps) {
      matchedClusterId ??= id;
      absorbed.push(...cluster.members);
    } else {
      nextClusters[id] = cluster;
    }
  }
  const finalMembers = dedupeRefs(absorbed);
  const clusterId =
    matchedClusterId ??
    `cluster:${encodeURIComponent(finalMembers[0].sourceId)}:${encodeURIComponent(finalMembers[0].mangaId)}`;

  nextClusters[clusterId] = {
    clusterId,
    members: finalMembers,
    primary,
    updatedAt: nowIso,
  };

  return {
    ...overlay,
    schemaVersion: 1,
    revision: overlay.revision + 1,
    clusters: nextClusters,
    updatedAt: nowIso,
  };
}

export function splitMemberInOverlay(
  overlay: LibraryIdentityOverlay,
  groupMembers: readonly CanonicalSourceIdentity[],
  memberToSplit: CanonicalSourceIdentity,
  nowIso: string = new Date().toISOString()
): LibraryIdentityOverlay {
  const target = normalizeSourceRef(memberToSplit);
  const targetKey = canonicalSourceKey(target.sourceId, target.mangaId);
  const nextClusters: Record<string, UserWorkCluster> = {};

  for (const [id, cluster] of Object.entries(overlay.clusters)) {
    const containsTarget = cluster.members.some((m) => canonicalSourceKey(m.sourceId, m.mangaId) === targetKey);
    if (!containsTarget) {
      nextClusters[id] = cluster;
      continue;
    }
    const remaining = cluster.members.filter((m) => canonicalSourceKey(m.sourceId, m.mangaId) !== targetKey);
    if (remaining.length >= 2) {
      const nextPrimary =
        cluster.primary && canonicalSourceKey(cluster.primary.sourceId, cluster.primary.mangaId) !== targetKey
          ? cluster.primary
          : remaining[0];
      nextClusters[id] = {
        ...cluster,
        members: remaining,
        primary: nextPrimary,
        updatedAt: nowIso,
      };
    }
  }

  const nextSplitPairs = { ...(overlay.splitPairs ?? {}) };
  for (const other of groupMembers) {
    const otherNorm = normalizeSourceRef(other);
    const otherKey = canonicalSourceKey(otherNorm.sourceId, otherNorm.mangaId);
    if (otherKey === targetKey || !otherNorm.sourceId || !otherNorm.mangaId) continue;
    const pairKey = canonicalPairKey(target, otherNorm);
    nextSplitPairs[pairKey] = {
      pairKey,
      a: target,
      b: otherNorm,
      createdAt: nowIso,
    };
  }

  return {
    ...overlay,
    schemaVersion: 1,
    revision: overlay.revision + 1,
    clusters: nextClusters,
    splitPairs: nextSplitPairs,
    updatedAt: nowIso,
  };
}

export function markNotSameInOverlay(
  overlay: LibraryIdentityOverlay,
  refsA: readonly CanonicalSourceIdentity[],
  refsB: readonly CanonicalSourceIdentity[],
  nowIso: string = new Date().toISOString()
): LibraryIdentityOverlay {
  const cleanA = dedupeRefs(refsA);
  const cleanB = dedupeRefs(refsB);
  const nextNotSame = { ...overlay.notSamePairs };
  const nextDismissed = { ...(overlay.dismissedSuggestions ?? {}) };
  const pairKeys: string[] = [];

  for (const a of cleanA) {
    for (const b of cleanB) {
      const keyA = canonicalSourceKey(a.sourceId, a.mangaId);
      const keyB = canonicalSourceKey(b.sourceId, b.mangaId);
      if (keyA === keyB) continue;
      const pairKey = canonicalPairKey(a, b);
      pairKeys.push(pairKey);
      nextNotSame[pairKey] = { pairKey, a, b, createdAt: nowIso };
      delete nextDismissed[pairKey];
    }
  }

  if (pairKeys.length === 0) return overlay;

  const keysB = new Set(cleanB.map((b) => canonicalSourceKey(b.sourceId, b.mangaId)));
  const keysA = new Set(cleanA.map((a) => canonicalSourceKey(a.sourceId, a.mangaId)));
  const nextClusters: Record<string, UserWorkCluster> = {};

  for (const [id, cluster] of Object.entries(overlay.clusters)) {
    const hasA = cluster.members.some((m) => keysA.has(canonicalSourceKey(m.sourceId, m.mangaId)));
    const hasB = cluster.members.some((m) => keysB.has(canonicalSourceKey(m.sourceId, m.mangaId)));
    if (hasA && hasB) {
      const remaining = cluster.members.filter((m) => !keysB.has(canonicalSourceKey(m.sourceId, m.mangaId)));
      if (remaining.length >= 2) {
        const nextPrimary =
          cluster.primary && remaining.some((m) => canonicalSourceKey(m.sourceId, m.mangaId) === canonicalSourceKey(cluster.primary!.sourceId, cluster.primary!.mangaId))
            ? cluster.primary
            : remaining[0];
        nextClusters[id] = { ...cluster, members: remaining, primary: nextPrimary, updatedAt: nowIso };
      }
    } else {
      nextClusters[id] = cluster;
    }
  }

  return {
    ...overlay,
    schemaVersion: 1,
    revision: overlay.revision + 1,
    clusters: nextClusters,
    notSamePairs: nextNotSame,
    dismissedSuggestions: nextDismissed,
    updatedAt: nowIso,
  };
}

export function dismissSuggestionInOverlay(
  overlay: LibraryIdentityOverlay,
  refsA: readonly CanonicalSourceIdentity[],
  refsB: readonly CanonicalSourceIdentity[],
  nowIso: string = new Date().toISOString()
): LibraryIdentityOverlay {
  const cleanA = dedupeRefs(refsA);
  const cleanB = dedupeRefs(refsB);
  const nextDismissed = { ...(overlay.dismissedSuggestions ?? {}) };
  let changed = false;
  for (const a of cleanA) {
    for (const b of cleanB) {
      if (canonicalSourceKey(a.sourceId, a.mangaId) === canonicalSourceKey(b.sourceId, b.mangaId)) continue;
      nextDismissed[canonicalPairKey(a, b)] = nowIso;
      changed = true;
    }
  }
  if (!changed) return overlay;
  return {
    ...overlay,
    schemaVersion: 1,
    revision: overlay.revision + 1,
    dismissedSuggestions: nextDismissed,
    updatedAt: nowIso,
  };
}

async function getAuthenticatedFirestore(uid: string) {
  const { auth, db } = await initFirebase();
  if (!uid || !auth || !db || auth.currentUser?.uid !== uid) {
    throw new Error("Authenticated account changed during library identity sync");
  }
  return { auth, db };
}

/** Single-document load (1 Firestore read); strict uid isolation & server confirmation. */
export async function readLibraryIdentityOverlay(uid: string): Promise<LibraryIdentityOverlay> {
  const { auth, db } = await getAuthenticatedFirestore(uid);
  const { doc, getDocFromServer } = await import("firebase/firestore");
  if (auth.currentUser?.uid !== uid) {
    throw new Error("Account changed before library identity read");
  }
  const snap = await getDocFromServer(doc(db, "users", uid, "preferences", "libraryIdentity"));
  requireConfirmedServerSnapshot(snap);
  if (auth.currentUser?.uid !== uid) {
    throw new Error("Account changed during library identity read");
  }
  return snap.exists() ? decodeLibraryIdentityOverlay(snap.data()) : createEmptyLibraryIdentityOverlay();
}

/** Optimistic CAS write against `users/{uid}/preferences/libraryIdentity`. */
export async function commitLibraryIdentityOverlayCAS(
  uid: string,
  expectedRevision: number,
  nextOverlay: LibraryIdentityOverlay
): Promise<LibraryIdentityOverlay> {
  const { auth, db } = await getAuthenticatedFirestore(uid);
  const { doc, runTransaction, serverTimestamp } = await import("firebase/firestore");
  const ref = doc(db, "users", uid, "preferences", "libraryIdentity");
  assertBoundLocalOwner(uid);

  const committed = await runTransaction(db, async (transaction) => {
    if (auth.currentUser?.uid !== uid) {
      throw new Error("Account changed during library identity transaction");
    }
    assertBoundLocalOwner(uid);
    const snap = await transaction.get(ref);
    const current = snap.exists() ? decodeLibraryIdentityOverlay(snap.data()) : createEmptyLibraryIdentityOverlay();
    if (current.revision !== expectedRevision) {
      throw new Error("LIBRARY_IDENTITY_STALE_REVISION");
    }
    const nextRevision = current.revision + 1;
    const serialized = {
      schemaVersion: 1 as const,
      revision: nextRevision,
      clusters: nextOverlay.clusters,
      notSamePairs: nextOverlay.notSamePairs,
      splitPairs: nextOverlay.splitPairs ?? {},
      dismissedSuggestions: nextOverlay.dismissedSuggestions ?? {},
      updatedAt: new Date().toISOString(),
      serverUpdatedAt: serverTimestamp(),
    };
    transaction.set(ref, serialized);
    return decodeLibraryIdentityOverlay(serialized);
  });

  if (auth.currentUser?.uid !== uid) {
    throw new Error("Account changed after library identity transaction");
  }
  return committed;
}
