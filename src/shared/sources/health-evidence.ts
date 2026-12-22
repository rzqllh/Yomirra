import type { SourceErrorCode, SourceHealthStage } from "./source-types";

export type OperationalStatus = "Operational" | "Degraded" | "Unavailable" | "Cache-only" | "Stale" | "Unknown" | "Not configured" | "Disabled";

export interface SourceHealthEvidence {
  status: OperationalStatus;
  checkedAt?: string;
  readerAt?: string;
  readerFresh: boolean;
  listingFresh: boolean;
  diagnostic?: {
    code: SourceErrorCode;
    httpStatus?: number;
    stage?: SourceHealthStage;
    observedAt?: string | null;
  };
  origin: "upstream-probe" | "none";
  delivery?: "stored-observation" | "response-cache";
}

// The Sources page reports the last six-hour digest, allowing one probe interval
// for scheduling delays. Keep the stricter listingFresh flag for request routing.
const SOURCE_CARD_WINDOW_MS = (6 * 60 + 15) * 60_000;

export function sourceCardObservation(health: {
  status: string;
  checkedAt?: string;
  evidence?: SourceHealthEvidence;
}, now = Date.now()) {
  const evidence = health.evidence;
  const current = { evidence, isFresh: evidence?.listingFresh ?? false };
  if (evidence?.status !== "Stale" || evidence.origin !== "upstream-probe" ||
      evidence.delivery === "response-cache") return current;
  const age = now - Date.parse(evidence.checkedAt ?? health.checkedAt ?? "");
  if (!(age >= 0 && age <= SOURCE_CARD_WINDOW_MS)) return current;

  let status: OperationalStatus = "Unknown";
  if (health.status === "unavailable") status = "Unavailable";
  else if (health.status === "degraded") status = "Degraded";
  else if (health.status === "online" && evidence.readerFresh) status = "Operational";
  return { evidence: { ...evidence, status }, isFresh: true };
}

/** Only a current, decisive outage should prune an automatic listing request. */
export function isSourceHealthyForDiscovery(health?: {
  status: string;
  evidence?: SourceHealthEvidence;
}): boolean {
  if (health?.status !== "unavailable" || health.evidence?.listingFresh === false) return true;
  const code = health.evidence?.diagnostic?.code;
  return Boolean(code && code !== "UPSTREAM_BLOCKED" && code !== "SOURCE_DOWN");
}
