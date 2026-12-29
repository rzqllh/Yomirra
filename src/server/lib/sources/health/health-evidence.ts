import type { SourceHealthSnapshot } from "./types";
import type { OperationalStatus, SourceHealthEvidence } from "@/shared/sources/health-evidence";

// The background listing cache is refreshed on demand every 15 minutes.
// Scheduled ops digests run every six hours; keep reporting windows distinct from cache TTL.
export const LISTING_FRESHNESS_MS = 15 * 60 * 1000;
export const OPS_CRON_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const OPS_FRESHNESS_WINDOW_MS = OPS_CRON_INTERVAL_MS + 2 * 60 * 60 * 1000; // 6h cadence + 2h drift buffer
export const OPS_DAILY_FRESHNESS_MS = 2 * OPS_CRON_INTERVAL_MS; // 12h for daily digest
const READER_INTERVAL_MS = OPS_CRON_INTERVAL_MS;
const OPS_READER_FRESHNESS_MS = OPS_DAILY_FRESHNESS_MS;

export function isRecentEvidence(timestamp: string | undefined, windowMs: number, now = Date.now()): boolean {
  const age = now - Date.parse(timestamp ?? "");
  return age >= 0 && age <= windowMs;
}

// A recent attempt can still have failed to decode an image. Count them separately.
export function readerCoverage(ids: string[], snapshots: Record<string, SourceHealthSnapshot>, now = Date.now()) {
  let late = 0;
  let overdue = 0;
  let unverified = 0;
  for (const id of ids) {
    const snapshot = snapshots[id]?.sourceId === id ? snapshots[id] : undefined;
    if (!isRecentEvidence(snapshot?.lastReaderProbeAt, READER_INTERVAL_MS, now)) late++;
    if (!isRecentEvidence(snapshot?.lastReaderProbeAt, OPS_READER_FRESHNESS_MS, now)) overdue++;
    if (!isRecentEvidence(snapshot?.lastReaderImageDecodedAt, OPS_READER_FRESHNESS_MS, now)) unverified++;
  }
  return { eligible: ids.length, late, overdue, unverified };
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
