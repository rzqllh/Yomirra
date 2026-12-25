import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockRedis = {
  get: vi.fn(),
  setex: vi.fn(),
  set: vi.fn(),
  eval: vi.fn(),
};

const mockProbeAllSourcesHealth = vi.fn();

// Run scheduled post-response work in unit tests without a Next.js request context.
// Production uses the real next/server after() lifecycle hook.
vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return {
    ...actual,
    after: (task: () => void | Promise<void>) => { void task(); },
  };
});

const mockEnsureRedisReady = vi.fn().mockResolvedValue(undefined);

vi.mock("@/server/lib/cache/redis", () => ({
  isRedisConfigured: true,
  isRedisCircuitOpen: () => false,
  isRedisCommandAllowed: () => true,
  isRedisReady: () => true,
  ensureRedisReady: (...args: unknown[]) => mockEnsureRedisReady(...args),
  get redis() {
    return mockRedis;
  },
}));

vi.mock("@/server/config/logger", () => ({
  logger: {
    warn: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock("@/server/lib/sources/health/probe", () => ({
  probeAllSourcesHealth: (...args: unknown[]) => mockProbeAllSourcesHealth(...args),
}));

import { GET } from "../route";
import { sourceHealthStore } from "@/server/lib/sources/health/health-store";
import { sourceRegistry } from "@/shared/sources/source-registry";
import { setInMemoryCachedPayload } from "@/server/lib/sources/health/background-probe";

describe("GET /api/sources/health", () => {
  let clock = Date.now();

  afterEach(() => { vi.useRealTimers(); });
  beforeEach(async () => {
    vi.restoreAllMocks();
    clock += 60_000;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(clock);
    mockRedis.get.mockReset();
    mockRedis.setex.mockReset();
    mockRedis.set.mockReset();
    mockRedis.eval.mockReset();
    mockEnsureRedisReady.mockReset();
    mockEnsureRedisReady.mockResolvedValue(undefined);
    mockProbeAllSourcesHealth.mockReset();
    await sourceHealthStore.clear();
    setInMemoryCachedPayload(null);
  });

  it("serves cached payload immediately on Redis cache hit (<50ms)", async () => {
    const cachedPayload = {
      data: {
        mangadex: {
          id: "mangadex",
          status: "online",
          latency: "120ms",
          uptime: "99.0%",
          message: "Server merespons dengan baik.",
          checkedAt: "2026-11-03T00:00:00.000Z",
        },
      },
      meta: {
        cached: false,
        stale: false,
        checkedAt: "2026-11-03T00:00:00.000Z",
        probeType: "functional",
      },
    };

    mockRedis.get.mockResolvedValue(JSON.stringify(cachedPayload));

    const res = await GET();
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.meta.cached).toBe(true);
    expect(json.meta.stale).toBe(false);
    expect(json.data.mangadex.status).toBe("online");
    expect(mockProbeAllSourcesHealth).not.toHaveBeenCalled();
  });

  it("serves non-blocking snapshot response on cache miss and triggers background probe", async () => {
    mockRedis.get.mockResolvedValue(null);
    mockRedis.eval.mockResolvedValue(1);
    mockRedis.set.mockResolvedValue("OK");
    mockRedis.setex.mockResolvedValue("OK");
    mockRedis.eval.mockResolvedValue(1);

    // Pre-populate store with a known snapshot
    await sourceHealthStore.recordSnapshot({
      sourceId: "shinigami",
      status: "HEALTHY",
      latencyMs: 110,
      resolvedHost: "https://api.shngm.io",
      lastCheckedAt: "2026-11-03T01:00:00.000Z",
      lastSuccessAt: "2026-11-03T01:00:00.000Z",
      lastFailureAt: null,
      consecutiveFailures: 0,
    });

    const res = await GET();
    expect(res.status).toBe(200);
    const json = await res.json();

    expect(json.meta.cached).toBe(false);
    expect(json.meta.stale).toBe(true);
    // Verified snapshot returned immediately
    expect(json.data.shinigami).toMatchObject({
      status: "online",
      id: "shinigami",
    });
    // Sources without snapshot return honest unknown status
    expect(json.data.komikindo).toMatchObject({
      status: "unknown",
      evidence: { status: "Unknown", origin: "none", delivery: "stored-observation" },
      message: "Sumber belum diperiksa.",
      uptime: "-",
      latency: "-",
    });
  });

  it("sanitizes broken source failure messages into safe user-facing text", async () => {
    mockRedis.get.mockResolvedValue(null);
    mockRedis.eval.mockResolvedValue(1);

    await sourceHealthStore.recordSnapshot({
      sourceId: "komikindo",
      status: "BROKEN",
      stage: "search",
      latencyMs: 250,
      resolvedHost: "https://komikindo.example",
      lastCheckedAt: "2026-11-03T01:00:00.000Z",
      lastSuccessAt: null,
      lastFailureAt: "2026-11-03T01:00:00.000Z",
      consecutiveFailures: 1,
      lastFailureCode: "UPSTREAM_BLOCKED",
      errorMessage: "HTTP Error 403 with internal upstream details that must never leak",
    });

    const res = await GET();
    const json = await res.json();

    expect(json.data.komikindo.status).toBe("unavailable");
    expect(json.data.komikindo.message).toBe("Pemeriksaan gagal beberapa kali: akses ke sumber ditolak. Reader mungkin masih bisa digunakan.");
    expect(JSON.stringify(json)).not.toContain("internal upstream details");
  });

  it("coalesces a cold burst and reuses the result within the local TTL", async () => {
    mockRedis.get.mockResolvedValue(null);
    mockRedis.set.mockResolvedValue(null);
    const responses = await Promise.all(Array.from({ length: 12 }, () => GET()));
    expect(responses.every((response) => response.status === 200)).toBe(true);
    expect(mockRedis.get.mock.calls.filter(([key]) => key === "yomirra:sources:health:v8")).toHaveLength(1);
    expect(mockRedis.set).toHaveBeenCalledTimes(1);
    await GET();
    expect(mockRedis.get.mock.calls.filter(([key]) => key === "yomirra:sources:health:v8")).toHaveLength(1);
  });

  it("does not treat a cached freshness boolean as a fresh observation", async () => {
    // Advance beyond the previous test's probe retry interval.
    clock += 120_001;
    vi.setSystemTime(clock);
    mockRedis.set.mockResolvedValue(null);
    mockRedis.get.mockResolvedValue(JSON.stringify({
      data: { shinigami: {
        id: "shinigami", status: "online", latency: "50ms", uptime: "-", message: "Terukur",
        checkedAt: new Date(clock - 16 * 60_000).toISOString(),
        evidence: { status: "Operational", origin: "upstream-probe", listingFresh: true, readerFresh: true },
      } },
      meta: { cached: true, stale: false, checkedAt: new Date(clock).toISOString(), probeType: "functional" },
    }));
    const response = await GET();
    const json = await response.json();
    expect(json.data.shinigami.evidence).toMatchObject({ status: "Cache-only", listingFresh: false });
    expect(response.headers.get("Cache-Control")).not.toContain("stale-while-revalidate");
    expect(mockRedis.set).toHaveBeenCalledWith("yomirra:lock:sources:health:probe", expect.any(String), "EX", 120, "NX");
    expect(mockProbeAllSourcesHealth).not.toHaveBeenCalled(); // The lock was not acquired.
  });

  it("marks actual stale cache delivery as cache-only without inventing a source outage", async () => {
    mockRedis.get.mockResolvedValue(null);
    mockRedis.set.mockResolvedValue(null);
    setInMemoryCachedPayload({
      data: { fixture: {
        id: "fixture", status: "online", latency: "50ms", uptime: "-", message: "Terukur",
        checkedAt: new Date(clock).toISOString(),
        evidence: { status: "Operational", origin: "upstream-probe", listingFresh: true, readerFresh: true },
      } },
      meta: { cached: true, checkedAt: new Date(clock).toISOString(), probeType: "functional" },
    });
    vi.setSystemTime(clock + 16 * 60_000);
    const json = await (await GET()).json();
    expect(json.data.fixture.evidence).toMatchObject({
      status: "Cache-only", origin: "upstream-probe", delivery: "response-cache", listingFresh: false,
    });
  });

  it("includes healthCheckUrl for MangaDex in registry", () => {
    const md = sourceRegistry.find((s) => s.id === "mangadex");
    expect(md?.healthCheckUrl).toBe("https://api.mangadex.org/manga?limit=1");
  });

  it("survives Redis stream errors gracefully without failing", async () => {
    clock += 20 * 60_000;
    vi.setSystemTime(clock);
    mockRedis.get.mockRejectedValue(new Error("Stream isn't writeable and enableOfflineQueue options is false"));
    mockRedis.set.mockRejectedValue(new Error("Stream isn't writeable"));

    const res = await GET();
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data).toBeDefined();
    expect(mockEnsureRedisReady).toHaveBeenCalled();
  });
});
