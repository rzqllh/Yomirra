import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fixtureTursoJwt } from "../../../../../scripts/__tests__/turso-jwt-fixture.mjs";
import type { SourceHealthSnapshot } from "@/server/lib/sources/health/types";

const mockWebhookEnv = vi.hoisted(() => ({
  TELEGRAM_BOT_TOKEN: "test-bot-token",
  TELEGRAM_CHAT_ID: "123456789",
  TELEGRAM_WEBHOOK_SECRET: "secret-webhook-token",
  TELEGRAM_ALLOWED_CHAT_IDS: "123456789",
  NEXT_PUBLIC_APP_URL: "https://www.yomirra.web.id",
}));

const mockSnapshots = vi.hoisted(() => new Map<string, SourceHealthSnapshot>());
const sentMessages = vi.hoisted(() => [] as { message: string; severity?: string }[]);
const mockProbeResult = vi.hoisted(() => ({
  current: null as SourceHealthSnapshot | null,
}));

vi.mock("@/env", () => ({
  env: mockWebhookEnv,
}));

vi.mock("@/server/lib/cache/redis", () => {
  const store = new Map<string, string>();
  return {
    isRedisConfigured: true,
    isRedisCommandAllowed: () => true,
    isRedisReady: () => true,
    ensureRedisReady: vi.fn(async () => true),
    redis: {
      get: vi.fn(async (key: string) => store.get(key) ?? null),
      set: vi.fn(async (key: string, val: string) => {
        store.set(key, val);
        return "OK";
      }),
      del: vi.fn(async () => 1),
      incr: vi.fn(async () => 1),
      expire: vi.fn(async () => 1),
      ping: vi.fn(async () => "PONG"),
      smembers: vi.fn(async () => []),
      hgetall: vi.fn(async () => ({})),
    },
  };
});

vi.mock("@/server/lib/sources/health/health-store", () => ({
  sourceHealthStore: {
    getSnapshot: vi.fn(async (sourceId: string) => mockSnapshots.get(sourceId) ?? null),
    getAllSnapshots: vi.fn(async (ids: string[]) =>
      Object.fromEntries(ids.map((id) => [id, mockSnapshots.get(id) ?? null])),
    ),
    getRollingStats: vi.fn(async () => ({
      totalSamples: 10,
      successRate: "100%",
      p95Latency: "420ms",
      hasSufficientData: true,
    })),
    recordResult: vi.fn(async () => {}),
    clearSnapshot: vi.fn(async () => {}),
    onTransition: vi.fn(() => () => {}),
  },
}));

vi.mock("@/server/lib/sources/health/probe", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/lib/sources/health/probe")>();
  return {
    ...actual,
    probeSourceHealth: vi.fn(async (sourceId: string) => {
      if (mockProbeResult.current) return mockProbeResult.current;
      return actual.probeSourceHealth(sourceId);
    }),
    probeAllSourcesHealth: vi.fn(async () => Object.fromEntries(mockSnapshots.entries())),
  };
});

vi.mock("@/server/lib/ops/telegram-notifier", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/lib/ops/telegram-notifier")>();
  return {
    ...actual,
    sendTelegramMessage: vi.fn(async (message: string, opts?: { severity?: string }) => {
      sentMessages.push({ message, severity: opts?.severity });
      return true;
    }),
  };
});

import { formatHealthDigest } from "../telegram-notifier";
import { sendHealthDigest } from "../health-digest";
import { formatDailyDigest, sendDailyDigest } from "../daily-digest";
import { sourceHealthStore } from "@/server/lib/sources/health/health-store";
import { probeAllSourcesHealth, probeSourceHealth } from "@/server/lib/sources/health/probe";
import { getRuntimeSources } from "@/server/lib/sources/runtime-sources";
import { POST } from "@/app/api/ops/telegram/webhook/route";

function makeSnapshot(
  sourceId: string,
  overrides: Partial<SourceHealthSnapshot> = {},
): SourceHealthSnapshot {
  return {
    sourceId,
    status: "HEALTHY",
    latencyMs: 320,
    resolvedHost: `${sourceId}.example.invalid`,
    lastCheckedAt: new Date().toISOString(),
    lastSuccessAt: null,
    lastFailureAt: null,
    consecutiveFailures: 0,
    ...overrides,
  };
}

function makeWebhookRequest(text: string): Request {
  return new Request("https://www.yomirra.web.id/api/ops/telegram/webhook", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-telegram-bot-api-secret-token": "secret-webhook-token",
    },
    body: JSON.stringify({
      message: {
        chat: { id: 123456789 },
        text,
      },
    }),
  });
}

describe("Telegram ops stack synchronization", () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    sentMessages.length = 0;
    mockSnapshots.clear();
    mockProbeResult.current = null;
    vi.mocked(probeAllSourcesHealth).mockClear();
    process.env.YOMIRRA_UNIFIED_CATALOG_MODE = "shadow";
    process.env.YOMIRRA_MANGABAKA_METADATA = "permitted";
    process.env.YOMIRRA_TURSO_FREE_CONFIRMED = "yes";
    process.env.YOMIRRA_TURSO_POINTER_ENABLED = "yes";
    process.env.YOMIRRA_TURSO_URL = "libsql://test-a.turso.io";
    process.env.YOMIRRA_TURSO_READ_TOKEN = fixtureTursoJwt({ a: "ro", id: "primary" });
    process.env.YOMIRRA_TURSO_SNAPSHOT = "a".repeat(64);
    process.env.YOMIRRA_TURSO_STANDBY_URL = "libsql://test-b.turso.io";
    process.env.YOMIRRA_TURSO_STANDBY_READ_TOKEN = fixtureTursoJwt({ a: "ro", id: "standby" });
    process.env.YOMIRRA_TURSO_STANDBY_SNAPSHOT = "b".repeat(64);
    process.env.YOMIRRA_SEMANTIC_MODEL_ENABLED = "yes";
    process.env.YOMIRRA_SEMANTIC_PROVIDER = "workers-ai";
    delete process.env.RESTRICTED_SOURCE_APP_SECRET;
  });

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it("renders the owner operations commands from shared evidence without exposing read tokens", async () => {
    mockSnapshots.set("shinigami", makeSnapshot("shinigami", {
      lastReaderImageDecodedAt: new Date().toISOString(),
    }));
    for (const command of ["/status", "/catalog", "/infra", "/quota", "/issues"]) {
      expect((await POST(makeWebhookRequest(command))).status).toBe(200);
    }
    expect(sentMessages.map(({ message }) => message).join("\n")).not.toContain(fixtureTursoJwt().split(".")[0]);
    const [status, catalog, infra, quota, issues] = sentMessages;
    expect(status.message).toContain("<b>Yomirra · Status</b>");
    expect(status.message).toContain("<b>Normal (1)</b>");
    expect(status.message).toContain("🟢 Shinigami · gambar terdekode");
    expect(status.message).toContain("<b>Belum Terverifikasi (9)</b>");
    expect(catalog.message).toContain("Mode: `shadow`");
    expect(infra.message).toContain("Yomirra · Stack & Kuota");
    expect(quota.message).toContain("Meter billing");
    expect(issues.message).toContain("Tidak ada error aktif");
  });

  it("reports incomplete and stale reader coverage in /issues and /errors", async () => {
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    for (const source of await getRuntimeSources()) {
      mockSnapshots.set(source.id, makeSnapshot(source.id, { lastCheckedAt: twoHoursAgo }));
    }
    mockSnapshots.set("shinigami", makeSnapshot("shinigami"));
    mockSnapshots.set("komiku", makeSnapshot("komiku", {
      lastCheckedAt: twoHoursAgo,
    }));

    for (const command of ["/status", "/issues", "/errors"]) {
      expect((await POST(makeWebhookRequest(command))).status).toBe(200);
    }

    const [status, issues, errors] = sentMessages;
    expect(status.message).toContain("🟢 Shinigami");
    expect(status.message).toContain("🟢 Komiku · katalog saja");
    expect(issues.message).toContain("Tidak ada error aktif pada bukti probe yang masih berlaku");
    expect(issues.message).toMatch(/Bukti operasional belum lengkap [^\n]*Shinigami/);
    expect(issues.message).toMatch(/Bukti operasional belum lengkap [^\n]*Komiku/);
    expect(issues.message).not.toContain("Bukti probe kedaluwarsa");
    expect(issues.message).not.toContain("berjalan normal");
    expect(errors).toEqual(issues);

    await POST(makeWebhookRequest("/sources"));
    expect(sentMessages.at(-1)?.message).toMatch(/Komiku[\s\S]*HEALTHY/);
    await POST(makeWebhookRequest("/source komiku"));
    expect(sentMessages.at(-1)?.message).toContain("Status: 🟢 HEALTHY");
    expect(sentMessages.at(-1)?.message).not.toContain("(kedaluwarsa)");
    expect(probeAllSourcesHealth).not.toHaveBeenCalled();

    mockSnapshots.set("shinigami", makeSnapshot("shinigami", {
      status: "BROKEN",
      stage: "chapters",
      lastFailureCode: "UPSTREAM_TIMEOUT",
    }));
    expect((await POST(makeWebhookRequest("/issues"))).status).toBe(200);
    const activeIssueMsg = sentMessages.at(-1)!.message;
    expect(activeIssueMsg).toContain("Error aktif · 1");
    expect(activeIssueMsg).toContain("/recheck shinigami");
    expect(activeIssueMsg).not.toContain("Bukti probe kedaluwarsa");
  });

  it("formats health digest separating SFW vs NSFW, isolating NOT_CONFIGURED, and replacing 0/9 reader text on shallow probes", () => {
    const metadataById = new Map([
      ["custom-nsfw", { isNsfw: true }],
      ["doujindesu", { isNsfw: true }],
    ]);
    const snapshots: Record<string, SourceHealthSnapshot> = {
      "custom-nsfw": makeSnapshot("custom-nsfw", {
        status: "DEGRADED",
        stage: "search",
        lastFailureCode: "UPSTREAM_TIMEOUT",
        latencyMs: 2410,
      }),
      doujindesu: makeSnapshot("doujindesu", {
        status: "UNKNOWN",
        latencyMs: 1,
        stage: "search",
        lastFailureCode: "NOT_CONFIGURED",
      }),
      shinigami: makeSnapshot("shinigami", {
        status: "DEGRADED",
        stage: "search",
        lastFailureCode: "UPSTREAM_TIMEOUT",
        latencyMs: 2250,
      }),
      komikindo: makeSnapshot("komikindo", { status: "HEALTHY", latencyMs: 210 }),
      komiknesia: makeSnapshot("komiknesia", { status: "HEALTHY", latencyMs: 320 }),
    };

    const digest = formatHealthDigest(
      snapshots,
      new Date("2026-12-07T06:00:00.000Z"),
      5,
      metadataById,
    );
    expect(digest.indexOf("Shinigami")).toBeLessThan(digest.indexOf("<b>custom-nsfw</b> [NSFW]"));
    expect(digest).toContain("<b>custom-nsfw</b> [NSFW]");
    expect(digest).not.toContain("<b>Komikindo</b> [NSFW]");
    expect(digest).not.toContain("<b>KomikNesia</b> [NSFW]");
    expect(digest).toContain("Belum dikonfigurasi (non-alert): Doujindesu [NSFW]");
    expect(digest).not.toContain("0/5 source");
    expect(digest).toContain("Probe katalog (ringan): 2/3 SFW · 0/1 NSFW normal");
  });

  it("sendHealthDigest and sendDailyDigest include live stack/quota without legacy optional noise", async () => {
    mockSnapshots.set("shinigami", makeSnapshot("shinigami"));
    mockSnapshots.set(
      "doujindesu",
      makeSnapshot("doujindesu", {
        status: "UNKNOWN",
        latencyMs: 1,
        stage: "search",
        lastFailureCode: "NOT_CONFIGURED",
      }),
    );

    await sendHealthDigest();
    expect(sentMessages).toHaveLength(1);
    const healthMsg = sentMessages[0]!.message;
    expect(healthMsg).toContain("<blockquote expandable>");
    expect(healthMsg).toContain("<b>Stack:</b> Catalog <code>shadow</code>");
    expect(healthMsg).toContain("<b>AI:</b> nonaktif");
    expect(healthMsg).not.toContain("*Stack:*");
    expect(healthMsg).not.toContain("*AI:*");
    expect(healthMsg).not.toContain("`");
    expect(healthMsg).not.toContain(fixtureTursoJwt().split(".")[0]);

    sentMessages.length = 0;
    await sendDailyDigest();
    expect(sentMessages).toHaveLength(1);
    const daily = sentMessages[0]!.message;
    expect(daily).toContain("<b>Stack &amp; Kuota Lokal</b>");
    expect(daily).toContain("Unified Catalog: <code>shadow</code>");
    expect(daily).toContain("Cloudflare AI");
    expect(daily).toContain("Non-alert: Doujindesu [NSFW]");
    expect(daily).not.toContain("MangaBaka API");
    expect(daily).not.toContain("Gemini");
    expect(daily).not.toContain("MangaUpdates API");
    expect(daily).not.toContain("SQS cache bersama");
  });

  it("formatDailyDigest keeps unmeasured UNKNOWN separate from NOT_CONFIGURED", () => {
    const checkedAt = "2026-12-07T05:50:00.000Z";
    const out = formatDailyDigest(
      ["shinigami", "mangadex", "doujindesu"],
      {
        shinigami: makeSnapshot("shinigami", { lastCheckedAt: checkedAt }),
        mangadex: makeSnapshot("mangadex", { status: "UNKNOWN", latencyMs: 0, lastCheckedAt: checkedAt }),
        doujindesu: makeSnapshot("doujindesu", {
          status: "UNKNOWN",
          latencyMs: 1,
          lastFailureCode: "NOT_CONFIGURED",
          lastCheckedAt: checkedAt,
        }),
      },
      new Date("2026-12-07T06:00:00.000Z"),
    );

    expect(out).toContain("Katalog: <b>1/2</b> tersedia (1 belum dikonfigurasi)");
    expect(out).toContain("<b>Belum Terverifikasi (1)</b>");
    expect(out).toContain("Non-alert: Doujindesu [NSFW]");
  });

  it("reports fresh page references, stale observations, and absent image decode without triggering a probe", async () => {
    mockSnapshots.set("shinigami", makeSnapshot("shinigami", {
      stage: "pages",
      metadata: { probeType: "deep", sampleChapterId: "chapter-1" },
    }));
    mockSnapshots.set("komikindo", makeSnapshot("komikindo", {
      status: "BROKEN",
      lastCheckedAt: new Date(Date.now() - 13 * 60 * 60 * 1000).toISOString(),
      lastFailureCode: "UPSTREAM_TIMEOUT",
    }));
    mockSnapshots.set("westmanga", makeSnapshot("westmanga", { stage: "search" }));
    vi.mocked(sourceHealthStore.getAllSnapshots).mockClear();
    vi.mocked(probeAllSourcesHealth).mockClear();
    vi.mocked(probeSourceHealth).mockClear();

    await POST(makeWebhookRequest("/status"));
    expect(sentMessages.at(-1)?.message).toContain("🟢 Shinigami · referensi halaman");
    expect(sentMessages.at(-1)?.message).toContain("🟡 Komikindo · kedaluwarsa (Waktu habis)");
    expect(sentMessages.at(-1)?.message).toContain("Reader: <b>0/10</b> terverifikasi · 1 ref halaman");

    await POST(makeWebhookRequest("/issues"));
    const issues = sentMessages.at(-1);
    expect(issues?.message).toContain("Tidak ada error aktif pada bukti probe yang masih berlaku");
    expect(issues?.message).not.toContain("UPSTREAM_TIMEOUT");
    await POST(makeWebhookRequest("/errors"));
    expect(sentMessages.at(-1)).toEqual(issues);
    expect(vi.mocked(sourceHealthStore.getAllSnapshots).mock.calls.flat(2)).toContain("kiryuu");
    expect(probeAllSourcesHealth).not.toHaveBeenCalled();
    expect(probeSourceHealth).not.toHaveBeenCalled();
  });

  it("exposes catalog, infrastructure and local quota reports through existing stack formatters", async () => {
    await POST(makeWebhookRequest("/catalog"));
    expect(sentMessages.at(-1)?.message).toContain("Mode: `shadow`");
    expect(sentMessages.at(-1)?.message).toContain("Pointer: ");
    expect(sentMessages.at(-1)?.message).not.toContain("SECRET_RO_TOKEN");

    await POST(makeWebhookRequest("/infra"));
    expect(sentMessages.at(-1)?.message).toContain("Yomirra · Stack & Kuota");

    await POST(makeWebhookRequest("/quota"));
    expect(sentMessages.at(-1)?.message).toContain("Kuota Workers AI:");
    expect(sentMessages.at(-1)?.message).toContain("Meter billing");
  });

  it("handles /health, /ops, /stack, /sources, /errors, /recheck NOT_CONFIGURED, and /version in webhook", async () => {
    mockSnapshots.set("shinigami", makeSnapshot("shinigami"));
    mockSnapshots.set(
      "komiknesia",
      makeSnapshot("komiknesia", {
        status: "DEGRADED",
        stage: "search",
        lastFailureCode: "UPSTREAM_TIMEOUT",
        latencyMs: 3100,
      }),
    );
    mockSnapshots.set(
      "doujindesu",
      makeSnapshot("doujindesu", {
        status: "UNKNOWN",
        stage: "search",
        lastFailureCode: "NOT_CONFIGURED",
        latencyMs: 1,
      }),
    );

    await POST(makeWebhookRequest("/health"));
    const healthReply = sentMessages.at(-1)!.message;
    expect(healthReply).toContain("Yomirra · Health");
    expect(healthReply).toContain("<b>Stack:</b> Catalog <code>shadow</code>");
    expect(healthReply).toContain("<b>AI:</b> nonaktif");
    expect(healthReply).not.toContain("*Stack:*");
    expect(healthReply).not.toContain("`");

    await POST(makeWebhookRequest("/ops"));
    expect(sentMessages.at(-1)?.message).toContain("Yomirra · Stack & Kuota");
    expect(sentMessages.at(-1)?.message).toContain("Unified Catalog: `shadow`");
    expect(sentMessages.at(-1)?.message).toContain("AI Discovery: nonaktif");

    await POST(makeWebhookRequest("/stack"));
    expect(sentMessages.at(-1)?.message).toContain("Kuota Workers AI:");

    await POST(makeWebhookRequest("/sources"));
    const sourcesMsg = sentMessages.at(-1)!.message;
    expect(sourcesMsg).toContain("*SFW (9)*");
    expect(sourcesMsg).toContain("*Kiryuu*");
    expect(sourcesMsg).toContain("*NSFW (1)*");
    expect(sourcesMsg).toContain("UNKNOWN · NOT_CONFIGURED");

    await POST(makeWebhookRequest("/status"));
    expect(sentMessages.at(-1)?.message).toContain("<b>Yomirra · Status</b>");
    expect(sentMessages.at(-1)?.message).toContain("⚪ Kiryuu · Belum diperiksa");
    expect(sentMessages.at(-1)?.message).toContain("<b>Belum Dikonfigurasi (1)</b>");

    await POST(makeWebhookRequest("/errors"));
    const errorsMsg = sentMessages.at(-1)!.message;
    expect(errorsMsg).toContain("*KomikNesia* (`komiknesia`)");
    expect(errorsMsg).not.toContain("*KomikNesia [NSFW]*");
    expect(errorsMsg).toContain("Belum dikonfigurasi (1): Doujindesu [NSFW]");

    mockProbeResult.current = makeSnapshot("doujindesu", {
      status: "UNKNOWN",
      stage: "search",
      lastFailureCode: "NOT_CONFIGURED",
      latencyMs: 1,
    });
    await POST(makeWebhookRequest("/recheck doujindesu"));
    expect(sentMessages.at(-1)?.message).toContain("Doujindesu belum dikonfigurasi");
    expect(sentMessages.at(-1)?.severity).toBe("INFO");

    await POST(makeWebhookRequest("/version"));
    expect(sentMessages.at(-1)?.message).toContain("Unified Catalog: `shadow`");
  });
});
