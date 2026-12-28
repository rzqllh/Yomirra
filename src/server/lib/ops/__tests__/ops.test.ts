import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  formatHealthDigest,
  formatCriticalAlert,
  formatRecoveryAlert,
  sendTelegramMessage,
} from "../telegram-notifier";
import { AlertSeverity } from "../severity";
import { getAlertState, saveAlertState, clearAlertState } from "../alert-state";
import type { SourceHealthSnapshot } from "@/server/lib/sources/health/types";

// In-memory mock for redis
const memoryStore = new Map<string, string>();
vi.mock("@/server/lib/cache/redis", () => ({
  isRedisConfigured: true,
  isRedisReady: () => true,
  ensureRedisReady: async () => undefined,
  isRedisCommandAllowed: () => true,
  redis: {
    get: vi.fn(async (key: string) => memoryStore.get(key) || null),
    set: vi.fn(async (key: string, val: string) => {
      memoryStore.set(key, val);
      return "OK";
    }),
    del: vi.fn(async (key: string) => {
      memoryStore.delete(key);
      return 1;
    }),
    incr: vi.fn(async (key: string) => {
      const cur = parseInt(memoryStore.get(key) || "0", 10) + 1;
      memoryStore.set(key, cur.toString());
      return cur;
    }),
    expire: vi.fn(async () => 1),
    ping: vi.fn(async () => "PONG"),
  },
}));

vi.mock("@/shared/logger", () => ({
  logger: {
    warn: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock("@/server/lib/sources/health/probe", () => ({
  probeSourceHealth: vi.fn(async (sourceId: string) => ({
    sourceId,
    status: "HEALTHY",
    latencyMs: 150,
    resolvedHost: "test.domain",
    lastCheckedAt: new Date().toISOString(),
    lastSuccessAt: new Date().toISOString(),
    lastFailureAt: null,
    consecutiveFailures: 0,
  })),
  probeAllSourcesHealth: vi.fn(async () => ({})),
}));

// Mock env
vi.mock("@/env", () => ({
  env: {
    TELEGRAM_BOT_TOKEN: "mock-bot-token",
    TELEGRAM_CHAT_ID: "123456",
    TELEGRAM_ALLOWED_CHAT_IDS: "123456,654321",
    TELEGRAM_WEBHOOK_SECRET: "mock-webhook-secret",
    OPS_CRON_SECRET: "mock-cron-secret",
    NODE_ENV: "test",
    NEXT_PUBLIC_APP_URL: "https://www.yomirra.web.id",
  },
}));

import { POST as handleWebhook } from "@/app/api/ops/telegram/webhook/route";
import { POST as handleHealthDigestCron } from "@/app/api/ops/cron/health-digest/route";
import { POST as handleDailyDigestCron } from "@/app/api/ops/cron/daily-digest/route";
import { POST as handleObservabilityAlert } from "@/app/api/observability/alert/route";
import { POST as handleDeployNotify } from "@/app/api/ops/notify/deploy/route";
import { formatUserReport } from "../message-format";

describe("Phase 4 — Telegram Ops Runtime V1 Unit Tests", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    memoryStore.clear();
    // Exercise the real durable config path with the existing in-memory Redis fixture.
    memoryStore.set("yomirra:site:config", JSON.stringify({ features: { telegramAlertsEnabled: true } }));
  });

  describe("Message Formatters & Privacy Boundary", () => {
    it("formatHealthDigest produces compact format with latency and status", () => {
      const snapshots: Record<string, SourceHealthSnapshot> = {
        shinigami: {
          sourceId: "shinigami",
          status: "HEALTHY",
          latencyMs: 402,
          resolvedHost: "shngm.io",
          lastCheckedAt: "2026-09-19T10:00:00Z",
          lastSuccessAt: "2026-09-19T10:00:00Z",
          lastFailureAt: null,
          consecutiveFailures: 0,
        },
        komikindo: {
          sourceId: "komikindo",
          status: "BROKEN",
          stage: "search",
          latencyMs: 911,
          resolvedHost: "komikindo.ch",
          lastCheckedAt: "2026-09-19T10:00:00Z",
          lastSuccessAt: "2026-09-19T09:00:00Z",
          lastFailureAt: "2026-09-19T10:00:00Z",
          consecutiveFailures: 3,
          lastFailureCode: "ROUTE_CHANGED",
        },
      };

      const text = formatHealthDigest(snapshots, new Date("2026-09-19T05:17:00Z"));

      expect(text).toContain("Yomirra · Health");
      expect(text).toContain("2 source diperiksa");
      expect(text).toContain("1 normal · 1 perlu perhatian");
      expect(text).toContain("<code>ROUTE_CHANGED</code>");
      expect(text).toContain("Cek route adapter pada stage search.");

      // Privacy check: no user queries or user emails
      expect(text).not.toContain("query");
      expect(text).not.toContain("user");
      expect(text).not.toContain("email");
    });

    it("formatCriticalAlert produces structured diagnostic output without user data", () => {
      const snap: SourceHealthSnapshot = {
        sourceId: "komikindo",
        status: "BROKEN",
        stage: "search",
        latencyMs: 911,
        resolvedHost: "komikindo.ch",
        lastCheckedAt: "2026-09-19T10:00:00Z",
        lastSuccessAt: "2026-09-19T09:00:00Z",
        lastFailureAt: "2026-09-19T10:00:00Z",
        consecutiveFailures: 3,
        lastFailureCode: "ROUTE_CHANGED",
        errorMessage: "Search route returned 404",
      };

      const text = formatCriticalAlert(snap);

      expect(text).toContain("bermasalah");
      expect(text).toContain("*Dampak*");
      expect(text).toContain("Pencarian dari sumber ini bisa gagal.");
      expect(text).toContain("*Kemungkinan penyebab*");
      expect(text).toContain("*Tindakan*");
      expect(text).toContain("`ROUTE_CHANGED`");
      expect(text).toContain("3 kegagalan berturut-turut");
      expect(text).toContain("/recheck komikindo");
    });

    it("formatRecoveryAlert formats clean recovery notice", () => {
      const snap: SourceHealthSnapshot = {
        sourceId: "komikindo",
        status: "HEALTHY",
        latencyMs: 340,
        resolvedHost: "komikindo.ch",
        lastCheckedAt: "2026-09-19T10:15:00Z",
        lastSuccessAt: "2026-09-19T10:15:00Z",
        lastFailureAt: "2026-09-19T10:00:00Z",
        consecutiveFailures: 0,
      };

      const text = formatRecoveryAlert(snap, "15m");

      expect(text).toContain("pulih");
      expect(text).toContain("Gangguan berlangsung 15m.");
      expect(text).toContain("Latency sekarang 340ms.");
      expect(text).toContain("Tidak ada tindakan lanjutan.");
    });
  });

  it("formats user reports with context first and raw IDs last", () => {
    const text = formatUserReport({
      type: "image_broken",
      category: "Gambar tidak muncul",
      sourceId: "shinigami",
      mangaId: "raw-manga-id",
      mangaTitle: "Nano Machine",
      chapterId: "raw-chapter-id",
      chapterTitle: "Chapter 263",
      pageIndex: 7,
      detail: "blank putih terus",
    });

    expect(text).toContain("*Masalah*\nGambar tidak tampil");
    expect(text).toContain("Komik: Nano Machine");
    expect(text).toContain("Chapter 263");
    expect(text).toContain("Halaman 8");
    expect(text).toContain('"blank putih terus"');
    expect(text).toContain("Tinjau di Reader:");
    expect(text).toContain("/manga/shinigami/raw-manga-id/read/raw-chapter-id");
    expect(text).toContain("*Langkah*\n/recheck shinigami");
    expect(text.indexOf("Manga ID:")).toBeGreaterThan(text.indexOf("*Langkah*"));
  });

  describe("Outbound Sender & Deduplication Thresholds", () => {
    it("keeps authorized manual replies available when automatic alerts are disabled", async () => {
      memoryStore.set("yomirra:site:config", JSON.stringify({ features: { telegramAlertsEnabled: false } }));
      const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValueOnce(new Response(JSON.stringify({ ok: true })));
      expect(await sendTelegramMessage("automatic", { severity: AlertSeverity.INFO })).toBe(false);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(await sendTelegramMessage("manual", { severity: AlertSeverity.INFO, isManualTest: true })).toBe(true);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it("sendTelegramMessage calls Telegram API with Markdown parse_mode", async () => {
      const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), { status: 200 })
      );

      const result = await sendTelegramMessage("Test Message", {
        severity: AlertSeverity.INFO,
      });

      expect(result).toBe(true);
      expect(fetchSpy).toHaveBeenCalledWith(
        "https://api.telegram.org/botmock-bot-token/sendMessage",
        expect.objectContaining({
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: expect.stringContaining("Test Message"),
        })
      );
    });

    it("missing Telegram config returns false safely without throwing (no-op)", async () => {
      const { env } = await import("@/env");
      const origToken = env.TELEGRAM_BOT_TOKEN;
      (env as any).TELEGRAM_BOT_TOKEN = undefined;

      const result = await sendTelegramMessage("Unconfigured test", {
        severity: AlertSeverity.WARNING,
      });

      expect(result).toBe(false);
      (env as any).TELEGRAM_BOT_TOKEN = origToken;
    });

    it("consecutive failure threshold: 1st and 2nd transient failures are suppressed, 3rd alerts", async () => {
      const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(
        new Response(JSON.stringify({ ok: true }), { status: 200 })
      );

      const fingerprint = "test:source:transient-down";

      // 1st failure -> suppressed
      const res1 = await sendTelegramMessage("Timeout 1", {
        severity: AlertSeverity.WARNING,
        fingerprint,
        event: "UPSTREAM_TIMEOUT",
      });
      expect(res1).toBe(false);
      expect(fetchSpy).not.toHaveBeenCalled();

      // 2nd failure -> suppressed
      const res2 = await sendTelegramMessage("Timeout 2", {
        severity: AlertSeverity.WARNING,
        fingerprint,
        event: "UPSTREAM_TIMEOUT",
      });
      expect(res2).toBe(false);
      expect(fetchSpy).not.toHaveBeenCalled();

      // 3rd failure -> alerts
      const res3 = await sendTelegramMessage("Timeout 3", {
        severity: AlertSeverity.WARNING,
        fingerprint,
        event: "UPSTREAM_TIMEOUT",
      });
      expect(res3).toBe(true);
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // 4th failure within cooldown -> suppressed
      const res4 = await sendTelegramMessage("Timeout 4", {
        severity: AlertSeverity.WARNING,
        fingerprint,
        event: "UPSTREAM_TIMEOUT",
      });
      expect(res4).toBe(false);
      expect(fetchSpy).toHaveBeenCalledTimes(1); // No new call
    });

    it("fast-path escalation: deterministic errors (ROUTE_CHANGED, PARSER_BROKEN) alert on 1st occurrence", async () => {
      const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(
        new Response(JSON.stringify({ ok: true }), { status: 200 })
      );

      const fingerprint = "test:source:route-changed";

      const res = await sendTelegramMessage("Route changed detected", {
        severity: AlertSeverity.CRITICAL,
        fingerprint,
        event: "ROUTE_CHANGED",
      });

      // Escalated immediately without waiting for 3 failures
      expect(res).toBe(true);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it("recovery alert emits once if source previously alerted, and does not emit if never alerted", async () => {
      const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(
        new Response(JSON.stringify({ ok: true }), { status: 200 })
      );

      const unalertedFingerprint = "test:source:never-alerted";

      // Recovery on a source that never alerted -> suppressed
      const rec1 = await sendTelegramMessage("Recovered", {
        severity: AlertSeverity.RECOVERY,
        fingerprint: unalertedFingerprint,
      });
      expect(rec1).toBe(false);
      expect(fetchSpy).not.toHaveBeenCalled();

      // Now simulate a source that alerted
      const alertedFingerprint = "test:source:alerted";
      await sendTelegramMessage("Parser broken", {
        severity: AlertSeverity.CRITICAL,
        fingerprint: alertedFingerprint,
        event: "PARSER_BROKEN",
      });
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // Recovery 1st time -> emits
      const rec2 = await sendTelegramMessage("Recovered", {
        severity: AlertSeverity.RECOVERY,
        fingerprint: alertedFingerprint,
      });
      expect(rec2).toBe(true);
      expect(fetchSpy).toHaveBeenCalledTimes(2);

      // Recovery 2nd time -> suppressed (emits once only)
      const rec3 = await sendTelegramMessage("Recovered again", {
        severity: AlertSeverity.RECOVERY,
        fingerprint: alertedFingerprint,
      });
      expect(rec3).toBe(false);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });

    it("falls back to plain-text message if Telegram returns 400 with entity parse error", async () => {
      const fetchSpy = vi.spyOn(global, "fetch")
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ ok: false, error_code: 400, description: "Bad Request: can't parse entities" }),
            { status: 400 }
          )
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ ok: true }), { status: 200 })
        );

      const result = await sendTelegramMessage("Unescaped text _with_ issues", {
        severity: AlertSeverity.INFO,
      });

      expect(result).toBe(true);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      // Second call does NOT have parse_mode: "Markdown"
      expect(fetchSpy).toHaveBeenLastCalledWith(
        expect.stringContaining("sendMessage"),
        expect.objectContaining({
          body: expect.not.stringContaining('"parse_mode":"Markdown"'),
        })
      );
    });

    it.each([500, 429])("does NOT trigger plain-text fallback on HTTP %s even if body mentions entity error", async (status) => {
      const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: false, description: "can't parse entities" }), { status }),
      );

      const ok = await sendTelegramMessage("<b>Test</b>", {
        severity: AlertSeverity.INFO,
        parseMode: "HTML",
      });

      expect(ok).toBe(false);
      expect(fetchSpy).toHaveBeenCalledOnce();
    });

    it("falls back to plain text on HTTP 400 entity parse error only for the failing chunk without resending chunk 1", async () => {
      const sections = Array.from({ length: 10 }, (_, i) => `<b>Section ${i}</b>\n${"x".repeat(500)}`);
      const longHtml = sections.join("\n\n");
      const fetchSpy = vi
        .spyOn(global, "fetch")
        .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ ok: false, description: "Bad Request: can't parse entities" }), { status: 400 }),
        )
        .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));

      const ok = await sendTelegramMessage(longHtml, {
        severity: AlertSeverity.INFO,
        parseMode: "HTML",
      });

      expect(ok).toBe(true);
      expect(fetchSpy).toHaveBeenCalledTimes(3);
      const thirdBody = JSON.parse(String((fetchSpy.mock.calls[2][1] as RequestInit).body));
      expect(thirdBody.parse_mode).toBeUndefined();
      expect(thirdBody.text).not.toContain("<b>");
      expect(thirdBody.text).not.toContain("Section 0");
    });
  });

  describe("Telegram Webhook Route (/api/ops/telegram/webhook)", () => {
    it("rejects unauthorized webhook secret with 401", async () => {
      const req = new Request("http://localhost/api/ops/telegram/webhook", {
        method: "POST",
        headers: {
          "x-telegram-bot-api-secret-token": "wrong-secret",
        },
        body: JSON.stringify({ message: { chat: { id: 123456 }, text: "/status" } }),
      });

      const res = await handleWebhook(req);
      expect(res.status).toBe(401);
    });

    it("rejects unauthorized chat ID silently (returns 200 so Telegram does not retry)", async () => {
      const req = new Request("http://localhost/api/ops/telegram/webhook", {
        method: "POST",
        headers: {
          "x-telegram-bot-api-secret-token": "mock-webhook-secret",
        },
        body: JSON.stringify({ message: { chat: { id: 999999 }, text: "/status" } }),
      });

      const res = await handleWebhook(req);
      expect(res.status).toBe(200);
    });

    it("routes /version command and responds with version info", async () => {
      const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(
        new Response(JSON.stringify({ ok: true }), { status: 200 })
      );

      const req = new Request("http://localhost/api/ops/telegram/webhook", {
        method: "POST",
        headers: {
          "x-telegram-bot-api-secret-token": "mock-webhook-secret",
        },
        body: JSON.stringify({ message: { chat: { id: 123456 }, text: "/version" } }),
      });

      const res = await handleWebhook(req);
      expect(res.status).toBe(200);
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining("sendMessage"),
        expect.objectContaining({
          body: expect.stringContaining("Yomirra · Ops"),
        })
      );
    });

    it("routes /help command and responds with complete command guidance", async () => {
      const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(
        new Response(JSON.stringify({ ok: true }), { status: 200 })
      );

      const req = new Request("http://localhost/api/ops/telegram/webhook", {
        method: "POST",
        headers: {
          "x-telegram-bot-api-secret-token": "mock-webhook-secret",
        },
        body: JSON.stringify({ message: { chat: { id: 123456 }, text: "/help" } }),
      });

      const res = await handleWebhook(req);
      expect(res.status).toBe(200);
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining("sendMessage"),
        expect.objectContaining({
          body: expect.stringContaining("Perintah Operasional"),
        })
      );
    });

    it("routes /source <unknown> and reports not found", async () => {
      const fetchSpy = vi.spyOn(global, "fetch").mockResolvedValue(
        new Response(JSON.stringify({ ok: true }), { status: 200 })
      );

      const req = new Request("http://localhost/api/ops/telegram/webhook", {
        method: "POST",
        headers: {
          "x-telegram-bot-api-secret-token": "mock-webhook-secret",
        },
        body: JSON.stringify({ message: { chat: { id: 123456 }, text: "/source non_existent_source" } }),
      });

      const res = await handleWebhook(req);
      expect(res.status).toBe(200);
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining("sendMessage"),
        expect.objectContaining({
          body: expect.stringContaining("tidak ditemukan"),
        })
      );
    });

    it("rejects oversized webhook payloads with 413 after secret check", async () => {
      const req = new Request("http://localhost/api/ops/telegram/webhook", {
        method: "POST",
        headers: {
          "x-telegram-bot-api-secret-token": "mock-webhook-secret",
        },
        body: JSON.stringify({ message: { chat: { id: 123456 }, text: "x".repeat(65_536) } }),
      });

      const res = await handleWebhook(req);
      expect(res.status).toBe(413);
    });
  });

  describe("Scheduled Ops Endpoints Authentication", () => {
    it("rejects unauthenticated client alerts", async () => {
      const res = await handleObservabilityAlert(new Request("http://localhost/api/observability/alert", {
        method: "POST", body: JSON.stringify({ sourceId: "shinigami", newStatus: "down" }),
      }));
      expect(res.status).toBe(401);
    });

    it("rejects oversized observability alert payloads cleanly with 413", async () => {
      const res = await handleObservabilityAlert(new Request("http://localhost/api/observability/alert", {
        method: "POST",
        headers: { authorization: "Bearer mock-cron-secret", "content-type": "application/json" },
        body: JSON.stringify({ sourceId: "shinigami", newStatus: "down", message: "x".repeat(20_000) }),
      }));
      expect(res.status).toBe(413);
    });

    it("rejects deploy notifications when no deployment secret is configured", async () => {
      const res = await handleDeployNotify(new Request("http://localhost/api/ops/notify/deploy", {
        method: "POST", body: "{}",
      }));
      expect(res.status).toBe(401);
    });

    it("rejects health-digest cron call without valid Bearer secret", async () => {
      const req = new Request("http://localhost/api/ops/cron/health-digest", {
        method: "POST",
        headers: {
          authorization: "Bearer wrong-secret",
        },
      });

      const res = await handleHealthDigestCron(req);
      expect(res.status).toBe(401);
    });

    it("rejects daily-digest cron call without valid Bearer secret", async () => {
      const req = new Request("http://localhost/api/ops/cron/daily-digest", {
        method: "POST",
        headers: {
          authorization: "Bearer wrong-secret",
        },
      });

      const res = await handleDailyDigestCron(req);
      expect(res.status).toBe(401);
    });
  });

  describe("Operations Overview Formatting", () => {
    it("groups stale issues honestly, excludes Not configured from denominator, and cuts inactive AI noise", async () => {
      const { sourceHealthStore } = await import("@/server/lib/sources/health/health-store");
      const now = new Date("2026-12-14T06:49:00.000Z");
      const threeHoursAgo = new Date(now.getTime() - (2 * 60 + 54) * 60_000).toISOString();
      await sourceHealthStore.clear();
      await sourceHealthStore.recordSnapshot({
        sourceId: "shinigami",
        status: "HEALTHY",
        stage: "pages",
        latencyMs: 120,
        resolvedHost: "https://api.shngm.io",
        lastCheckedAt: now.toISOString(),
        lastSuccessAt: now.toISOString(),
        lastFailureAt: null,
        consecutiveFailures: 0,
      });
      await sourceHealthStore.recordSnapshot({
        sourceId: "westmanga",
        status: "BROKEN",
        stage: "search",
        latencyMs: 250,
        resolvedHost: "https://v1.westmanga.my",
        lastCheckedAt: threeHoursAgo,
        lastSuccessAt: null,
        lastFailureAt: threeHoursAgo,
        consecutiveFailures: 3,
        lastFailureCode: "UPSTREAM_BLOCKED",
        lastFailureHttpStatus: 403,
      });
      await sourceHealthStore.recordSnapshot({
        sourceId: "komikindo",
        status: "BROKEN",
        stage: "search",
        latencyMs: 300,
        resolvedHost: "https://komikindo.ch",
        lastCheckedAt: threeHoursAgo,
        lastSuccessAt: null,
        lastFailureAt: threeHoursAgo,
        consecutiveFailures: 3,
        lastFailureCode: "SOURCE_DOWN",
        lastFailureHttpStatus: 525,
      });
      await sourceHealthStore.recordSnapshot({
        sourceId: "komiku",
        status: "HEALTHY",
        stage: "search",
        latencyMs: 150,
        resolvedHost: "https://komiku.org",
        lastCheckedAt: threeHoursAgo,
        lastSuccessAt: threeHoursAgo,
        lastFailureAt: null,
        consecutiveFailures: 0,
      });
      await sourceHealthStore.recordSnapshot({
        sourceId: "doujindesu",
        status: "UNKNOWN",
        latencyMs: 0,
        resolvedHost: "https://doujin.desu.xxx",
        lastCheckedAt: threeHoursAgo,
        lastSuccessAt: null,
        lastFailureAt: null,
        consecutiveFailures: 0,
        lastFailureCode: "NOT_CONFIGURED",
      });

      const { buildOperationsOverview } = await import("@/server/lib/ops/operations-overview");
      const overview = await buildOperationsOverview(now);

      expect(overview.hasStale).toBe(true);
      expect(overview.text).toContain("Freshness: <b>4/9</b> segar · 5 unknown");
      expect(overview.text).toContain("Katalog: <b>2/9</b> tersedia");
      expect(overview.text).toContain("Reader: <b>0/9</b> terverifikasi");
      expect(overview.text).toContain("<b>Normal (2)</b>");
      expect(overview.text).toContain("🟢 Shinigami · katalog saja");
      expect(overview.text).toContain("🟢 Komiku · katalog saja");
      expect(overview.text).toContain("<b>Akses Terbatas (1)</b>");
      expect(overview.text).toContain("🟠 WestManga · <code>search</code> · Diblokir upstream (HTTP 403) · 2j 54m lalu");
      expect(overview.text).toContain("<b>Perlu Perhatian (1)</b>");
      expect(overview.text).toContain("🔴 Komikindo · <code>search</code> · Outage upstream (HTTP 525) · 2j 54m lalu");
      expect(overview.text).toContain("<b>Belum Dikonfigurasi (1)</b>\n⚪ Doujindesu · Belum dikonfigurasi");
      expect(overview.text).not.toContain("0 masalah aktif");
      expect(overview.text).not.toContain("UPSTREAM_BLOCKED");
      expect(overview.text).not.toContain("Meter billing");
      await sourceHealthStore.clear();
    });
  });
});
