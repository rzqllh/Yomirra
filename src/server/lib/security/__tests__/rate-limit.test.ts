import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let mockIsRedisConfigured = true;

vi.mock("@/server/lib/cache/redis", () => ({
  ensureRedisReady: vi.fn(),
  get isRedisConfigured() {
    return mockIsRedisConfigured;
  },
  redis: {
    eval: vi.fn(),
  },
}));

import { ensureRedisReady, redis } from "@/server/lib/cache/redis";
import {
  checkRateLimitPolicy,
  createRateLimitRejection,
  getRateLimitIdentity,
} from "@/server/lib/security/rate-limit";

describe("route rate-limit policies", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    mockIsRedisConfigured = true;
    vi.stubEnv("NODE_ENV", "production");
    delete process.env.TRUSTED_PROXY_PROVIDER;
    delete process.env.TRUSTED_PROXY_SECRET;
    delete process.env.VERCEL;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("fails closed for admin mutations when Redis is unavailable", async () => {
    vi.mocked(redis.eval).mockRejectedValueOnce(new Error("redis unavailable"));

    const result = await checkRateLimitPolicy(
      new Request("https://yomirra.example/api/admin/site/config"),
      "adminMutation",
      "site-config"
    );

    expect(result.success).toBe(false);
    expect(result.unavailable).toBe(true);

    const response = createRateLimitRejection(result);
    expect(response.status).toBe(503);
    expect(response.headers.get("X-RateLimit-Limit")).toBe("30");
    expect(response.headers.get("Retry-After")).toBe("60");
  });

  it("fails closed before Redis commands when readiness fails", async () => {
    vi.mocked(ensureRedisReady).mockRejectedValueOnce(
      new Error("redis connection failed")
    );

    const result = await checkRateLimitPolicy(
      new Request("https://yomirra.example/api/search/intelligence"),
      "searchIntelligence"
    );

    expect(result).toMatchObject({
      success: false,
      unavailable: true,
    });
    expect(redis.eval).not.toHaveBeenCalled();
  });

  it("returns 429 with remaining/reset headers when a namespace is exhausted", async () => {
    vi.mocked(redis.eval).mockResolvedValueOnce([31, 42]);

    const result = await checkRateLimitPolicy(
      new Request("https://yomirra.example/api/admin/reports"),
      "adminMutation",
      "report-status"
    );
    const response = createRateLimitRejection(result);

    expect(result.success).toBe(false);
    expect(response.status).toBe(429);
    expect(response.headers.get("X-RateLimit-Limit")).toBe("30");
    expect(response.headers.get("X-RateLimit-Remaining")).toBe("0");
    expect(response.headers.get("X-RateLimit-Reset")).toBe("42");
    expect(response.headers.get("Retry-After")).toBe("42");
    expect(redis.eval).toHaveBeenCalledTimes(1);
    expect(redis.eval).toHaveBeenCalledWith(
      expect.stringContaining('redis.call("EXPIRE"'),
      1,
      "rate-limit:admin-mutation:report-status:unknown",
      60
    );
  });

  it("bypasses Redis commands and fails closed with 503 for security policy when Redis is not configured", async () => {
    mockIsRedisConfigured = false;

    const result = await checkRateLimitPolicy(
      new Request("https://yomirra.example/api/admin/site/config"),
      "adminMutation",
      "site-config"
    );

    expect(result).toMatchObject({
      success: false,
      unavailable: true,
    });
    const response = createRateLimitRejection(result);
    expect(response.status).toBe(503);
    expect(ensureRedisReady).not.toHaveBeenCalled();
    expect(redis.eval).not.toHaveBeenCalled();
  });

  it("blocks and fails closed for admin mutations when Redis is not ready and times out", async () => {
    vi.mocked(ensureRedisReady).mockRejectedValueOnce(
      new Error("Redis connection timed out waiting for ready state")
    );

    const result = await checkRateLimitPolicy(
      new Request("https://yomirra.example/api/admin/site/config"),
      "adminMutation",
      "site-config"
    );

    expect(result).toMatchObject({
      success: false,
      unavailable: true,
    });
    expect(ensureRedisReady).toHaveBeenCalledTimes(1);
    expect(redis.eval).not.toHaveBeenCalled();

    const response = createRateLimitRejection(result);
    expect(response.status).toBe(503);
  });

  it("bounds public requests without Redis and preserves independent client counters", async () => {
    mockIsRedisConfigured = false;
    const request = new Request("https://yomirra.example/api/sources/search", {
      headers: { "x-forwarded-for": "198.51.100.10, 203.0.113.9" },
    });
    const results = await Promise.all(Array.from({ length: 120 }, () =>
      checkRateLimitPolicy(request, "publicSearch")
    ));
    expect(results.every((result) => result.success)).toBe(true);
    expect(results.at(-1)?.headers["X-RateLimit-Remaining"]).toBe("0");

    const sameClient = new Request(request.url, {
      headers: { "x-forwarded-for": "198.51.100.20, 203.0.113.9" },
    });
    const rejected = await checkRateLimitPolicy(sameClient, "publicSearch");
    expect(createRateLimitRejection(rejected).status).toBe(429);
    const otherClient = new Request(request.url, {
      headers: { "x-forwarded-for": "203.0.113.10" },
    });
    expect((await checkRateLimitPolicy(otherClient, "publicSearch")).success).toBe(true);
    expect(ensureRedisReady).not.toHaveBeenCalled();
    expect(redis.eval).not.toHaveBeenCalled();
  });

  it("keeps paid AI admission fail-closed during a Redis outage", async () => {
    mockIsRedisConfigured = false;
    const result = await checkRateLimitPolicy(new Request("https://yomirra.example/api/ai/ocr"), "publicAi");
    expect(createRateLimitRejection(result).status).toBe(503);
    expect(ensureRedisReady).not.toHaveBeenCalled();
  });

  it("enforces fail-closed adultSession policy with limit 10/60s", async () => {
    vi.mocked(redis.eval).mockResolvedValueOnce([1, 60]);
    const ok = await checkRateLimitPolicy(new Request("https://yomirra.example/api/auth/adult-session"), "adultSession");
    expect(ok.success).toBe(true);
    expect(redis.eval).toHaveBeenCalledWith(
      expect.any(String),
      1,
      "rate-limit:adult-session:unknown",
      60
    );

    mockIsRedisConfigured = false;
    const outage = await checkRateLimitPolicy(new Request("https://yomirra.example/api/auth/adult-session"), "adultSession");
    expect(outage.success).toBe(false);
    expect(outage.unavailable).toBe(true);
    expect(createRateLimitRejection(outage).status).toBe(503);
  });

  it("extracts trusted proxy IP according to TRUSTED_PROXY_PROVIDER and VERCEL", () => {
    const req = new Request("https://yomirra.example/api/sources", {
      headers: {
        "cf-connecting-ip": "198.51.100.5",
        "x-vercel-forwarded-for": "192.0.2.10, 198.51.100.77",
        "x-real-ip": "203.0.113.8",
        "x-forwarded-for": "1.2.3.4, 203.0.113.99",
      },
    });

    expect(getRateLimitIdentity(req)).toBe("203.0.113.99");

    vi.stubEnv("TRUSTED_PROXY_PROVIDER", "cloudflare");
    expect(getRateLimitIdentity(req)).toBe("198.51.100.5");

    vi.stubEnv("TRUSTED_PROXY_PROVIDER", "vercel");
    expect(getRateLimitIdentity(req)).toBe("198.51.100.77");

    delete process.env.TRUSTED_PROXY_PROVIDER;
    vi.stubEnv("VERCEL", "1");
    expect(getRateLimitIdentity(req)).toBe("198.51.100.77");

    const fallbackReq = new Request("https://yomirra.example/api/sources", {
      headers: { "x-real-ip": "203.0.113.8" },
    });
    expect(getRateLimitIdentity(fallbackReq)).toBe("203.0.113.8");
    expect(getRateLimitIdentity(new Request("https://yomirra.example/api/sources"))).toBe("unknown");
  });

  it("extracts trusted proxy IP and enforces proxy secret for caddy and nginx", () => {
    const spoofedReq = new Request("https://yomirra.example/api/catalog/query", {
      headers: {
        "x-forwarded-for": "198.51.100.1, 203.0.113.44",
        "x-real-ip": "192.0.2.55",
      },
    });

    vi.stubEnv("TRUSTED_PROXY_PROVIDER", "caddy");
    expect(getRateLimitIdentity(spoofedReq)).toBe("192.0.2.55");

    vi.stubEnv("TRUSTED_PROXY_PROVIDER", "nginx");
    expect(getRateLimitIdentity(spoofedReq)).toBe("192.0.2.55");

    vi.stubEnv("TRUSTED_PROXY_SECRET", "staging-proxy-secret-v1");
    expect(getRateLimitIdentity(spoofedReq)).toBe("untrusted-proxy");

    const badSecretReq = new Request("https://yomirra.example/api/catalog/query", {
      headers: {
        "x-real-ip": "192.0.2.55",
        "x-yomirra-proxy-secret": "wrong-secret",
      },
    });
    expect(getRateLimitIdentity(badSecretReq)).toBe("untrusted-proxy");

    const validIpv4PortReq = new Request("https://yomirra.example/api/catalog/query", {
      headers: {
        "x-real-ip": "192.0.2.55:8443",
        "x-forwarded-for": "198.51.100.1",
        "x-yomirra-proxy-secret": "staging-proxy-secret-v1",
      },
    });
    expect(getRateLimitIdentity(validIpv4PortReq)).toBe("192.0.2.55");

    const validIpv6BracketReq = new Request("https://yomirra.example/api/catalog/query", {
      headers: {
        "x-real-ip": "[2001:db8::1]:443",
        "x-yomirra-proxy-secret": "staging-proxy-secret-v1",
      },
    });
    expect(getRateLimitIdentity(validIpv6BracketReq)).toBe("2001:db8::1");

    vi.stubEnv("TRUSTED_PROXY_PROVIDER", "caddy");
    const validIpv6RawReq = new Request("https://yomirra.example/api/catalog/query", {
      headers: {
        "x-real-ip": "2001:db8::42",
        "x-yomirra-proxy-secret": "staging-proxy-secret-v1",
      },
    });
    expect(getRateLimitIdentity(validIpv6RawReq)).toBe("2001:db8::42");

    const invalidInjectionReq = new Request("https://yomirra.example/api/catalog/query", {
      headers: {
        "x-real-ip": "not-an-ip-injection;drop",
        "x-forwarded-for": "evil.header.value",
        "x-yomirra-proxy-secret": "staging-proxy-secret-v1",
      },
    });
    expect(getRateLimitIdentity(invalidInjectionReq)).toBe("unknown");
  });

  it("sweeps expired localCounters and evicts LRU entries at MAX_LOCAL_COUNTERS without DoS", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));

    // Populate 4096 distinct identities under publicSearch (limit 120 / 60s).
    for (let i = 0; i < 4096; i++) {
      const res = await checkRateLimitPolicy(
        new Request("https://yomirra.example/api/sources/search", {
          headers: { "x-forwarded-for": `203.0.113.${i % 250}, 198.51.${Math.floor(i / 256)}.${i % 256}` },
        }),
        "publicSearch",
        "lru-test"
      );
      expect(res.success).toBe(true);
    }

    // Refresh key-0 so key-1 becomes the least recently used entry.
    const key0Req = new Request("https://yomirra.example/api/sources/search", {
      headers: { "x-forwarded-for": "198.51.0.0" },
    });
    const key0Hit2 = await checkRateLimitPolicy(key0Req, "publicSearch", "lru-test");
    expect(key0Hit2.headers["X-RateLimit-Remaining"]).toBe("118");

    // 4097th unique client MUST succeed (no capacity DoS) and evict key-1 (LRU), preserving key-0.
    const newClient = new Request("https://yomirra.example/api/sources/search", {
      headers: { "x-forwarded-for": "203.0.113.250" },
    });
    const newClientRes = await checkRateLimitPolicy(newClient, "publicSearch", "lru-test");
    expect(newClientRes.success).toBe(true);
    expect(newClientRes.headers["X-RateLimit-Remaining"]).toBe("119");

    // key-0 was refreshed so its counter remains 3 (remaining 117), not reset.
    const key0Hit3 = await checkRateLimitPolicy(key0Req, "publicSearch", "lru-test");
    expect(key0Hit3.headers["X-RateLimit-Remaining"]).toBe("117");

    // key-1 was evicted as LRU, so hitting it starts fresh (remaining 119).
    const key1Req = new Request("https://yomirra.example/api/sources/search", {
      headers: { "x-forwarded-for": "198.51.0.1" },
    });
    const key1Reset = await checkRateLimitPolicy(key1Req, "publicSearch", "lru-test");
    expect(key1Reset.headers["X-RateLimit-Remaining"]).toBe("119");
  });

  it("sweeps expired localCounters before evicting live entries", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T01:00:00Z"));

    for (let i = 0; i < 4095; i++) {
      await checkRateLimitPolicy(
        new Request("https://yomirra.example/api/sources/search", {
          headers: { "x-forwarded-for": `198.18.${Math.floor(i / 256)}.${i % 256}` },
        }),
        "publicSearch",
        "sweep-test"
      );
    }

    vi.advanceTimersByTime(30_000);
    const liveReq = new Request("https://yomirra.example/api/sources/search", {
      headers: { "x-forwarded-for": "203.0.113.200" },
    });
    await checkRateLimitPolicy(liveReq, "publicSearch", "sweep-test");
    const liveHit2 = await checkRateLimitPolicy(liveReq, "publicSearch", "sweep-test");
    expect(liveHit2.headers["X-RateLimit-Remaining"]).toBe("118");

    vi.advanceTimersByTime(31_000);
    const freshReq = new Request("https://yomirra.example/api/sources/search", {
      headers: { "x-forwarded-for": "203.0.113.201" },
    });
    const freshRes = await checkRateLimitPolicy(freshReq, "publicSearch", "sweep-test");
    expect(freshRes.success).toBe(true);

    const liveHit3 = await checkRateLimitPolicy(liveReq, "publicSearch", "sweep-test");
    expect(liveHit3.headers["X-RateLimit-Remaining"]).toBe("117");
  });
});
