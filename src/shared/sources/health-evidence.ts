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

/** Only a current, decisive outage should prune an automatic listing request. */
export function isSourceHealthyForDiscovery(health?: {
  status: string;
  evidence?: SourceHealthEvidence;
}): boolean {
  if (health?.status !== "unavailable" || health.evidence?.listingFresh === false) return true;
  const code = health.evidence?.diagnostic?.code;
  return Boolean(code && code !== "UPSTREAM_BLOCKED" && code !== "SOURCE_DOWN");
}
