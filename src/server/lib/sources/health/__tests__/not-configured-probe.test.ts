import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const telegramCalls = vi.hoisted(() => [] as { message: string; severity?: string }[]);

vi.mock("@/server/lib/cache/redis", () => ({
  isRedisConfigured: false,
  isRedisCommandAllowed: () => false,
  isRedisReady: () => false,
  ensureRedisReady: vi.fn(async () => false),
  redis: {
    get: vi.fn(async () => null),
    set: vi.fn(async () => "OK"),
    del: vi.fn(async () => 0),
    incr: vi.fn(async () => 1),
    expire: vi.fn(async () => 1),
  },
}));

vi.mock("@/server/lib/ops/telegram-notifier", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/lib/ops/telegram-notifier")>();
  return {
    ...actual,
    sendTelegramMessage: vi.fn(async (message: string, opts?: { severity?: string }) => {
      telegramCalls.push({ message, severity: opts?.severity });
      return true;
    }),
  };
});

import { probeSourceHealth } from "../probe";
import { toPublicSourceHealth } from "../public-health";
import { sourceHealthStore } from "../health-store";
import { notifySourceHealthTransition } from "@/server/lib/ops/health-digest";
import { DoujinDesuSource } from "@/server/lib/sources/adapters/doujindesu";

describe("NOT_CONFIGURED neutral health probing for DoujinDesu", () => {
  const previousSecret = process.env.RESTRICTED_SOURCE_APP_SECRET;

  beforeEach(() => {
    telegramCalls.length = 0;
    delete process.env.RESTRICTED_SOURCE_APP_SECRET;
  });

  afterEach(() => {
    if (previousSecret === undefined) {
      delete process.env.RESTRICTED_SOURCE_APP_SECRET;
    } else {
      process.env.RESTRICTED_SOURCE_APP_SECRET = previousSecret;
    }
    vi.restoreAllMocks();
  });

  it("keeps DoujinDesu fail-closed while probing neutrally as NOT_CONFIGURED with zero failures across 3 runs", async () => {
    const adapter = new DoujinDesuSource();
    await expect(adapter.getPopular(1)).rejects.toThrow(/not configured/i);

    const unsubscribe = sourceHealthStore.onTransition((transition) => {
      void notifySourceHealthTransition(transition);
    });

    try {
      const snap1 = await probeSourceHealth("doujindesu");
      const snap2 = await probeSourceHealth("doujindesu");
      const snap3 = await probeSourceHealth("doujindesu");

      for (const snap of [snap1, snap2, snap3]) {
        expect(snap.status).toBe("UNKNOWN");
        expect(snap.lastFailureCode).toBe("NOT_CONFIGURED");
        expect(snap.consecutiveFailures).toBe(0);
      }

      expect(telegramCalls).toEqual([]);

      const publicView = toPublicSourceHealth(snap3);
      expect(publicView.status).toBe("unknown");
      expect(publicView.errorCode).toBe("NOT_CONFIGURED");
      expect(publicView.message).toBe("Kredensial sumber belum dikonfigurasi.");
    } finally {
      unsubscribe();
    }
  });
});
