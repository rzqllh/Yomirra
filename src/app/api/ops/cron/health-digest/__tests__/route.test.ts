import { expect, it, vi } from "vitest";
import { GET, POST } from "../route";
import { getRuntimeSources } from "@/server/lib/sources/runtime-sources";
import { sendHealthDigest } from "@/server/lib/ops/health-digest";
import { sourceHealthStore } from "@/server/lib/sources/health/health-store";
import type { SourceHealthSnapshot } from "@/server/lib/sources/health/types";

vi.mock("@/env", () => ({ env: { OPS_CRON_SECRET: "local-test" } }));
vi.mock("@/server/lib/ops/health-digest", () => ({ sendHealthDigest: vi.fn() }));
vi.mock("@/server/lib/cache/redis", () => {
  const store = new Map<string, string>();
  return {
    isRedisConfigured: true,
    isRedisCommandAllowed: () => true,
    ensureRedisReady: vi.fn(async () => undefined),
    redis: {
      set: vi.fn(async (key: string, val: string, _ex: string, _ttl: number, mode?: string) => {
        if (mode === "NX" && store.has(key)) return null;
        store.set(key, val);
        return "OK";
      }),
      eval: vi.fn(async (script: string, _n: number, key: string, token: string) => {
        if (store.get(key) !== token) return 0;
        if (!script.includes("SETEX")) store.delete(key);
        return 1;
      }),
    },
  };
});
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
    expect(await response.json()).toEqual({ error: "Unauthorized" });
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

it("deduplicates duplicate POST requests with the same X-Ops-Schedule-Slot and allows manual bypass", async () => {
  vi.mocked(sendHealthDigest).mockReset().mockResolvedValue(true);

  const headers = {
    Authorization: "Bearer local-test",
    "X-Ops-Schedule-Slot": "health:2026-12-28:slot-06",
  };
  const first = await POST(new Request(url, { method: "POST", headers }));
  expect(first.status).toBe(200);
  expect(await first.json()).toMatchObject({ ok: true, success: true });
  expect(sendHealthDigest).toHaveBeenCalledTimes(1);

  const duplicate = await POST(new Request(url, { method: "POST", headers }));
  expect(duplicate.status).toBe(200);
  expect(await duplicate.json()).toEqual({
    ok: true,
    skipped: true,
    reason: "duplicate_slot",
    slot: "health:2026-12-28:slot-06",
  });
  expect(sendHealthDigest).toHaveBeenCalledTimes(1);

  const manual = await POST(
    new Request(url, {
      method: "POST",
      headers: {
        Authorization: "Bearer local-test",
        "X-Ops-Schedule-Slot": "manual:999:1",
      },
    }),
  );
  expect(manual.status).toBe(200);
  expect(await manual.json()).toMatchObject({ ok: true, success: true });
  expect(sendHealthDigest).toHaveBeenCalledTimes(2);
});
