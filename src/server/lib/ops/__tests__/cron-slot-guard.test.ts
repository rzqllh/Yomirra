import { beforeEach, describe, expect, it, vi } from "vitest";

const redisState = vi.hoisted(() => ({
  configured: true,
  allowed: true,
  store: new Map<string, { value: string; ttl: number }>(),
  failSet: false,
}));

vi.mock("@/server/lib/cache/redis", () => ({
  isRedisConfigured: true,
  isRedisCommandAllowed: () => redisState.configured && redisState.allowed,
  ensureRedisReady: vi.fn(async () => undefined),
  redis: {
    set: vi.fn(async (key: string, value: string, _ex: string, ttl: number, mode?: string) => {
      if (redisState.failSet) throw new Error("Redis unavailable");
      if (mode === "NX" && redisState.store.has(key)) return null;
      redisState.store.set(key, { value, ttl });
      return "OK";
    }),
    eval: vi.fn(async (script: string, _numKeys: number, key: string, token: string, ttl?: number) => {
      const entry = redisState.store.get(key);
      if (!entry || entry.value !== token) return 0;
      if (script.includes("SETEX") && typeof ttl === "number") {
        redisState.store.set(key, { value: token, ttl });
        return 1;
      }
      redisState.store.delete(key);
      return 1;
    }),
  },
}));

vi.mock("@/shared/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import { logger } from "@/shared/logger";
import {
  normalizeScheduleSlot,
  runWithCronSlot,
  SLOT_DONE_TTL_SECONDS,
  SLOT_INFLIGHT_TTL_SECONDS,
} from "../cron-slot-guard";

describe("cron-slot-guard X-Ops-Schedule-Slot idempotency", () => {
  beforeEach(() => {
    redisState.configured = true;
    redisState.allowed = true;
    redisState.failSet = false;
    redisState.store.clear();
    vi.clearAllMocks();
  });

  it("runs a new scheduled slot and extends lock TTL after success", async () => {
    const work = vi.fn(async () => true);
    const outcome = await runWithCronSlot("health-digest", "health:2026-12-28:slot-06", work);

    expect(outcome).toEqual({
      skipped: false,
      ok: true,
      slot: "health:2026-12-28:slot-06",
    });
    expect(work).toHaveBeenCalledOnce();
    const stored = redisState.store.get("yomirra:ops:cron-slot:health-digest:health:2026-12-28:slot-06");
    expect(stored?.ttl).toBe(SLOT_DONE_TTL_SECONDS);
    expect(SLOT_DONE_TTL_SECONDS).toBeGreaterThan(SLOT_INFLIGHT_TTL_SECONDS);
  });

  it("skips duplicate requests for the same X-Ops-Schedule-Slot without calling work", async () => {
    const work = vi.fn(async () => true);
    const first = await runWithCronSlot("daily-digest", "daily:2026-12-28", work);
    const second = await runWithCronSlot("daily-digest", "daily:2026-12-28", work);

    expect(first.skipped).toBe(false);
    expect(second).toEqual({
      skipped: true,
      ok: true,
      reason: "duplicate_slot",
      slot: "daily:2026-12-28",
    });
    expect(work).toHaveBeenCalledOnce();
  });

  it("releases the slot lock on failure so a legitimate retry can run", async () => {
    const failing = vi.fn(async () => false);
    const first = await runWithCronSlot("health-digest", "health:2026-12-28:slot-12", failing);
    expect(first).toEqual({ skipped: false, ok: false, slot: "health:2026-12-28:slot-12" });
    expect(redisState.store.has("yomirra:ops:cron-slot:health-digest:health:2026-12-28:slot-12")).toBe(false);

    const retry = vi.fn(async () => true);
    const second = await runWithCronSlot("health-digest", "health:2026-12-28:slot-12", retry);
    expect(second.skipped).toBe(false);
    expect(second.ok).toBe(true);
    expect(retry).toHaveBeenCalledOnce();
  });

  it("releases the slot lock when work throws", async () => {
    await expect(
      runWithCronSlot("daily-digest", "daily:2026-12-28", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(redisState.store.size).toBe(0);
  });

  it("never blocks manual workflow_dispatch runs", async () => {
    const work = vi.fn(async () => true);
    const a = await runWithCronSlot("health-digest", "manual:123:1", work);
    const b = await runWithCronSlot("health-digest", "manual:123:1", work);

    expect(a.skipped).toBe(false);
    expect(b.skipped).toBe(false);
    expect(work).toHaveBeenCalledTimes(2);
    expect(redisState.store.size).toBe(0);
  });

  it("fails open with warning when Redis is unavailable or circuit is open", async () => {
    redisState.allowed = false;
    const work = vi.fn(async () => true);
    const res1 = await runWithCronSlot("health-digest", "health:2026-12-28:slot-18", work);
    expect(res1.skipped).toBe(false);
    expect(res1.ok).toBe(true);

    redisState.allowed = true;
    redisState.failSet = true;
    const res2 = await runWithCronSlot("health-digest", "health:2026-12-28:slot-18", work);
    expect(res2.skipped).toBe(false);
    expect(res2.ok).toBe(true);
    expect(work).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalled();
  });

  it("rejects unsafe slot headers cleanly", () => {
    expect(normalizeScheduleSlot(null)).toBeNull();
    expect(normalizeScheduleSlot("   ")).toBeNull();
    expect(normalizeScheduleSlot("health:2026-12-28:slot-00")).toBe("health:2026-12-28:slot-00");
    expect(normalizeScheduleSlot("bad slot with spaces/and;chars")).toBeNull();
  });
});
