import { canonicalSourceKey, type CanonicalSourceIdentity } from "./canonical-identity";

export interface CanonicalResumePosition extends CanonicalSourceIdentity {
  chapterId: string;
  readAt: number;
}

export type CanonicalResumeDecision =
  | { action: "resume"; source: CanonicalSourceIdentity; chapterId?: string; reason: "preferred" | "last-read" | "only-source" }
  | { action: "pick-source"; reason: "preferred-unavailable" | "multiple-sources" | "no-eligible-source" }
  | { action: "unavailable"; reason: "last-read-unavailable" }
  | { action: "offline"; reason: "no-cached-preferred" | "no-cached-source" };

/**
 * Pure routing policy: no implicit preference writes, no cross-source chapter
 * translation, and no false source-outage decisions from a device going offline.
 */
export function resolveCanonicalResume(options: {
  bindings: readonly CanonicalSourceIdentity[];
  preferredSourceId?: string | null;
  lastRead?: readonly CanonicalResumePosition[];
  disabledSourceIds?: readonly string[];
  unavailableSourceIds?: readonly string[];
  deviceOffline?: boolean;
  cachedSourceRefs?: readonly (CanonicalSourceIdentity & { chapterId?: string })[];
}): CanonicalResumeDecision {
  const {
    bindings, preferredSourceId, lastRead = [], disabledSourceIds = [],
    unavailableSourceIds = [], deviceOffline = false, cachedSourceRefs = [],
  } = options;
  const disabled = new Set(disabledSourceIds);
  const unavailable = new Set(unavailableSourceIds);
  // Provider health is not proof of unavailability while the device is
  // offline. Keep eligible cached bindings; explicit user disables still win.
  const available = bindings.filter(binding =>
    !disabled.has(binding.sourceId) &&
    (deviceOffline || !unavailable.has(binding.sourceId))
  );
  const cached = new Set(cachedSourceRefs.map(ref => canonicalSourceKey(ref.sourceId, ref.mangaId)));
  const eligible = deviceOffline
    ? available.filter(ref => cached.has(canonicalSourceKey(ref.sourceId, ref.mangaId)))
    : available;

  // Select the actual cursor before checking availability. An older healthy
  // source is never a substitute for the chapter that was just read.
  const key = (item: CanonicalResumePosition) => JSON.stringify([item.sourceId, item.mangaId, item.chapterId]);
  const latest = lastRead.filter(item => item.chapterId).sort((a, b) =>
    b.readAt - a.readAt || key(a).localeCompare(key(b), "en"))[0];
  if (latest) {
    const source = available.find(ref => ref.sourceId === latest.sourceId && ref.mangaId === latest.mangaId);
    if (!source) return { action: "unavailable", reason: "last-read-unavailable" };
    if (deviceOffline && !cachedSourceRefs.some(ref => ref.sourceId === latest.sourceId &&
      ref.mangaId === latest.mangaId && ref.chapterId === latest.chapterId)) {
      return { action: "offline", reason: "no-cached-source" };
    }
    return { action: "resume", source, chapterId: latest.chapterId, reason: "last-read" };
  }

  if (preferredSourceId) {
    const preferredBindings = bindings.filter(binding => binding.sourceId === preferredSourceId);
    const preferredAvailable = available.filter(binding => binding.sourceId === preferredSourceId);
    if (preferredBindings.length !== 1 || preferredAvailable.length !== 1) {
      return { action: "pick-source", reason: "preferred-unavailable" };
    }
    const chosen = preferredAvailable[0];
    if (deviceOffline && !cached.has(canonicalSourceKey(chosen.sourceId, chosen.mangaId))) {
      return { action: "offline", reason: "no-cached-preferred" };
    }
    return { action: "resume", source: chosen, reason: "preferred" };
  }

  if (deviceOffline && eligible.length === 0) return { action: "offline", reason: "no-cached-source" };
  if (eligible.length === 1) return { action: "resume", source: eligible[0], reason: "only-source" };
  return { action: "pick-source", reason: eligible.length ? "multiple-sources" : "no-eligible-source" };
}
