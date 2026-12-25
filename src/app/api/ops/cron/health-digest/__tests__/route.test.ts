import { expect, it, vi } from "vitest";
import { GET } from "../route";
import { getRuntimeSources } from "@/server/lib/sources/runtime-sources";
import { sendHealthDigest } from "@/server/lib/ops/health-digest";
import { sourceHealthStore } from "@/server/lib/sources/health/health-store";
import type { SourceHealthSnapshot } from "@/server/lib/sources/health/types";

vi.mock("@/server/config/env", () => ({ env: { OPS_CRON_SECRET: "local-test" } }));
vi.mock("@/server/lib/ops/health-digest", () => ({ sendHealthDigest: vi.fn() }));
vi.mock("@/server/lib/sources/health/health-store", () => ({ sourceHealthStore: { getAllSnapshots: vi.fn() } }));
vi.mock("@/server/lib/sources/runtime-sources", () => ({
  getRuntimeSources: vi.fn(async () => [
    { id: "active", isInstalled: true },
    { id: "expired", isInstalled: true },
    { id: "absent", isInstalled: true },
    { id: "restricted", isInstalled: true, isNsfw: true },
    { id: "disabled", isInstalled: true, isEnabled: false },
    { id: "paused", isInstalled: true, maintenance: true },
  ]),
}));

const url = "https://local.test/api/ops/cron/health-digest";

it("rejects unauthenticated watchdog calls before looking up sources", async () => {
  for (const authorization of ["", "Bearer incorrect"]) {
    const response = await GET(new Request(url, { headers: { authorization } }));
    expect(response.status).toBe(401);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
  }
  expect(getRuntimeSources).not.toHaveBeenCalled();
});

it("reports only aggregate reader evidence without probing or notifying", async () => {
  vi.useFakeTimers();
  try {
    const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
    const snapshot = (sourceId: string, probe: number, decode: number): SourceHealthSnapshot => ({
      sourceId, lastReaderProbeAt: ago(probe), lastReaderImageDecodedAt: ago(decode),
      status: "HEALTHY", latencyMs: 3, lastCheckedAt: ago(0), resolvedHost: "private.test",
      lastSuccessAt: null, lastFailureAt: null, consecutiveFailures: 0,
    });
    vi.mocked(sourceHealthStore.getAllSnapshots).mockResolvedValue({
      active: snapshot("active", 6, 12),
      expired: snapshot("expired", 12, 13),
      absent: snapshot("absent", -1, -1),
    });
    const response = await GET(new Request(url, { headers: { Authorization: "Bearer local-test" } }));
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect(sourceHealthStore.getAllSnapshots).toHaveBeenCalledWith(["active", "expired", "absent"]);
    expect(await response.json()).toEqual({ eligible: 3, late: 2, overdue: 1, unverified: 2 });
    expect(sendHealthDigest).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
