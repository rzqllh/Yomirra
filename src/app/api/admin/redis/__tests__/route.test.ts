import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const state = vi.hoisted(() => ({
  scanRedisKeys: vi.fn(),
  getRedisKeyDetail: vi.fn(),
  deleteRedisKey: vi.fn(),
  rateLimit: vi.fn(),
  rateLimited: false,
}));

vi.mock("@/server/lib/auth/admin-auth", () => ({
  requireAdminAuth: async () => ({ authorized: true, admin: { uid: "admin-1", email: "admin@yomirra.test" } }),
}));

vi.mock("@/server/lib/security/rate-limit", () => ({
  checkRateLimitPolicy: async (...args: unknown[]) => {
    state.rateLimit(...args);
    return state.rateLimited
      ? { success: false, headers: {} }
      : { success: true, headers: { "X-RateLimit-Limit": "10" } };
  },
  applyRateLimitHeaders: (response: Response, rateLimit: { headers?: Record<string, string> }) => {
    for (const [key, value] of Object.entries(rateLimit.headers ?? {})) response.headers.set(key, value);
    return response;
  },
  createRateLimitRejection: () => new Response(null, { status: 429 }),
}));

vi.mock("@/server/lib/cache/admin-redis-service", () => ({
  scanRedisKeys: state.scanRedisKeys,
  getRedisKeyDetail: state.getRedisKeyDetail,
  deleteRedisKey: state.deleteRedisKey,
}));

vi.mock("@/server/config/logger", () => ({ logger: { error: vi.fn() } }));

import { GET as getKeys } from "../keys/route";
import { GET as getKeyDetail } from "../key-detail/route";

describe("Admin Redis inspection routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.rateLimit.mockResolvedValue({ success: true, headers: { "X-RateLimit-Limit": "10" } });
    state.scanRedisKeys.mockResolvedValue([{ key: "yomirra:site:config", type: "string", ttl: -1 }]);
    state.getRedisKeyDetail.mockResolvedValue({ key: "yomirra:site:config", type: "string", ttl: -1, value: "{}" });
    state.rateLimited = false;
  });

  it("rate limits key scans and prevents caching successful inspection responses", async () => {
    const response = await getKeys(new NextRequest("http://localhost/api/admin/redis/keys"));

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("X-RateLimit-Limit")).toBe("10");
    expect(state.rateLimit).toHaveBeenCalledWith(expect.anything(), "adminExpensive", "redis-keys-inspection");
  });

  it("rejects an out-of-scope detail key before reading Redis", async () => {
    const response = await getKeyDetail(new NextRequest("http://localhost/api/admin/redis/key-detail?key=session%3Asecret"));

    expect(response.status).toBe(400);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(state.getRedisKeyDetail).not.toHaveBeenCalled();
  });

  it("marks rate-limit rejections as private and non-cacheable", async () => {
    state.rateLimited = true;
    const response = await getKeyDetail(new NextRequest("http://localhost/api/admin/redis/key-detail?key=yomirra%3Asite%3Aconfig"));

    expect(response.status).toBe(429);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(state.getRedisKeyDetail).not.toHaveBeenCalled();
  });
});
