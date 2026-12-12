import type { SourceHealthSnapshot } from "./types";
import type { OperationalStatus, SourceHealthEvidence } from "@/shared/sources/health-evidence";

// The background listing cache is refreshed on demand every 15 minutes.
// The scheduled operations digest runs every six hours.
export const LISTING_FRESHNESS_MS = 15 * 60 * 1000;
const OPS_READER_FRESHNESS_MS = 2 * 6 * 60 * 60 * 1000;

export function isRecentEvidence(timestamp: string | undefined, windowMs: number, now = Date.now()): boolean {
  const age = now - Date.parse(timestamp ?? "");
  return age >= 0 && age <= windowMs;
}

export function describeHealthEvidence(
  snapshot?: SourceHealthSnapshot | null,
  now = Date.now(),
  listingWindowMs = LISTING_FRESHNESS_MS,
): SourceHealthEvidence {
  const readerAt = snapshot?.lastReaderImageDecodedAt;
  const readerFresh = isRecentEvidence(readerAt, OPS_READER_FRESHNESS_MS, now);
  const listingFresh = isRecentEvidence(snapshot?.lastCheckedAt, listingWindowMs, now);
  let status: OperationalStatus = "Unknown";
  if (snapshot?.lastFailureCode === "SOURCE_DISABLED") status = "Disabled";
  else if (snapshot?.lastFailureCode === "NOT_CONFIGURED") status = "Not configured";
  else if (snapshot && !listingFresh) status = "Stale";
  else if (snapshot?.status === "BROKEN" || snapshot?.status === "DOMAIN_CHANGED") status = "Unavailable";
  else if (snapshot?.status === "DEGRADED" || snapshot?.status === "RATE_LIMITED") status = "Degraded";
  else if (snapshot?.status === "HEALTHY" && readerFresh) status = "Operational";

  return {
    status,
    checkedAt: snapshot?.lastCheckedAt,
    readerAt,
    readerFresh,
    listingFresh,
    diagnostic: snapshot?.lastFailureCode ? {
      code: snapshot.lastFailureCode,
      httpStatus: snapshot.lastFailureHttpStatus,
      stage: snapshot.stage,
      observedAt: snapshot.lastFailureAt,
    } : undefined,
    origin: snapshot ? "upstream-probe" : "none",
  };
}
