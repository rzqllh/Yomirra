import { describe, expect, it } from "vitest";
import { isSourceHealthyForDiscovery, sourceCardObservation, type SourceHealthEvidence } from "../health-evidence";

const now = Date.parse("2026-12-21T12:00:00Z");
const minutesAgo = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const evidence: SourceHealthEvidence = {
  status: "Stale", checkedAt: minutesAgo(360), origin: "upstream-probe",
  delivery: "stored-observation", listingFresh: false, readerFresh: true, readerAt: minutesAgo(360),
};

describe("source card digest freshness", () => {
  it("shows the last scheduled check without extending discovery pruning or changing query data", () => {
    const health = { status: "unavailable", evidence };
    expect(sourceCardObservation(health, now)).toMatchObject({ isFresh: true, evidence: { status: "Unavailable", listingFresh: false } });
    expect(isSourceHealthyForDiscovery(health)).toBe(true);
    expect(evidence.status).toBe("Stale");
    expect(sourceCardObservation({ status: "degraded", evidence }, now).evidence?.status).toBe("Degraded");
  });

  it("requires independent reader proof even during the scheduling grace period", () => {
    const recent = { ...evidence, checkedAt: minutesAgo(375) };
    expect(sourceCardObservation({ status: "online", evidence: recent }, now).evidence?.status).toBe("Operational");
    expect(sourceCardObservation({ status: "online", evidence: { ...recent, readerFresh: false } }, now).evidence?.status).toBe("Unknown");
  });

  it.each([minutesAgo(376), minutesAgo(-1), "invalid", undefined])("rejects stale or invalid timestamps (%s)", checkedAt => {
    expect(sourceCardObservation({ status: "online", evidence: { ...evidence, checkedAt } }, now)).toMatchObject({
      isFresh: false, evidence: { status: "Stale" },
    });
  });

  it.each(["Cache-only", "Not configured", "Disabled"] as const)("preserves %s", status => {
    const original = { ...evidence, status };
    expect(sourceCardObservation({ status: "online", evidence: original }, now).evidence).toBe(original);
  });
});
