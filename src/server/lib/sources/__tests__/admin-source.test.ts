import { describe, expect, it, vi, beforeEach } from "vitest";

// Mock redis
const mockScan = vi.fn();
const mockDel = vi.fn();
const mockGet = vi.fn();
const mockSet = vi.fn();
const mockWatch = vi.fn().mockResolvedValue("OK");
const mockUnwatch = vi.fn().mockResolvedValue("OK");

const mockMulti = {
  set: vi.fn().mockReturnThis(),
  exec: vi.fn().mockResolvedValue([[null, "OK"]]),
};

const mockEval = vi.fn(async (...args: any[]) => {
  const [, , , sourceId, overrideJson, updatedAt] = args;
  const parsed = JSON.parse(overrideJson);
  return JSON.stringify({
    id: sourceId,
    ...parsed,
    updatedAt,
  });
});

vi.mock("@/server/lib/cache/redis", () => ({
  isRedisConfigured: true,
  isRedisCommandAllowed: vi.fn().mockReturnValue(true),
  isRedisReady: vi.fn().mockReturnValue(true),
  ensureRedisReady: vi.fn().mockResolvedValue(undefined),
  redis: {
    scan: (...args: any[]) => mockScan(...args),
    del: (...args: any[]) => mockDel(...args),
    get: (...args: any[]) => mockGet(...args),
    set: (...args: any[]) => mockSet(...args),
    watch: (...args: any[]) => mockWatch(...args),
    unwatch: (...args: any[]) => mockUnwatch(...args),
    multi: vi.fn().mockReturnValue(mockMulti),
    eval: (...args: any[]) => mockEval(...args),
  },
}));

vi.mock("@/server/lib/sources/health/health-store", () => ({
  sourceHealthStore: {
    getHealth: vi.fn((sourceId) => {
      if (sourceId === "shinigami") {
        return { status: "HEALTHY", consecutiveFailures: 0, lastFailureReason: null };
      }
      return { status: "DEGRADED", consecutiveFailures: 2, lastFailureReason: "Timeout" };
    }),
  },
}));

vi.mock("@/server/lib/sources/domain-resolver", () => ({
  domainResolver: {
    resolve: vi.fn((sourceId) => `https://${sourceId}.domain.test`),
    setOverride: vi.fn(),
  },
}));

describe("Admin Source Service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("preserves known overrides and rejects live work when durable configuration is unavailable", async () => {
    const { getCoreSourceOverrides, assertCoreSourceUpstreamAllowed, _resetAdminSourceServiceForTesting } = await import("../admin-source-service");
    _resetAdminSourceServiceForTesting();
    mockGet.mockRejectedValueOnce(new Error("Redis unavailable"));
    await expect(assertCoreSourceUpstreamAllowed("shinigami", "detail")).rejects.toMatchObject({ code: "SOURCE_DOWN" });
    mockGet.mockResolvedValue(JSON.stringify({ shinigami: { id: "shinigami", isEnabled: false } }));
    await expect(assertCoreSourceUpstreamAllowed("shinigami", "detail")).rejects.toMatchObject({ code: "SOURCE_DISABLED" });
    mockGet.mockRejectedValueOnce(new Error("Redis unavailable"));
    await expect(getCoreSourceOverrides()).resolves.toMatchObject({ shinigami: { isEnabled: false } });
    mockGet.mockRejectedValueOnce(new Error("Redis unavailable"));
    await expect(assertCoreSourceUpstreamAllowed("shinigami", "detail")).rejects.toMatchObject({ code: "SOURCE_DISABLED" });
    mockGet.mockResolvedValue(null);
    await expect(assertCoreSourceUpstreamAllowed("shinigami", "detail")).resolves.toBeUndefined();
    mockGet.mockReset();
    _resetAdminSourceServiceForTesting();
  });

  it("connects lazyConnect Redis on cold-start live miss instead of failing with SOURCE_DOWN", async () => {
    const redisMod = await import("@/server/lib/cache/redis");
    const { assertCoreSourceUpstreamAllowed, _resetAdminSourceServiceForTesting } = await import("../admin-source-service");
    _resetAdminSourceServiceForTesting();

    let connected = false;
    vi.mocked(redisMod.isRedisReady).mockImplementation(() => connected);
    vi.mocked(redisMod.ensureRedisReady).mockImplementationOnce(async () => {
      connected = true;
    });
    mockGet.mockResolvedValueOnce(null);

    await expect(assertCoreSourceUpstreamAllowed("komiku-ii", "detail")).resolves.toBeUndefined();
    expect(redisMod.ensureRedisReady).toHaveBeenCalled();

    // Still fails closed if Redis remains unreachable
    connected = false;
    vi.mocked(redisMod.ensureRedisReady).mockRejectedValue(new Error("connect timeout"));
    await expect(assertCoreSourceUpstreamAllowed("komiku-ii", "detail")).rejects.toMatchObject({ code: "SOURCE_DOWN" });
    vi.mocked(redisMod.ensureRedisReady).mockResolvedValue(undefined);

    vi.mocked(redisMod.isRedisReady).mockReturnValue(true);
    mockGet.mockReset();
    _resetAdminSourceServiceForTesting();
  });

  it("should return complete source health matrix for registered sources", async () => {
    const { getSourceHealthMatrix } = await import("../admin-source-service");
    const matrix = await getSourceHealthMatrix();

    expect(Array.isArray(matrix)).toBe(true);
    expect(matrix.length).toBeGreaterThan(0);

    const shinigami = matrix.find((s) => s.id === "shinigami");
    expect(shinigami).toBeDefined();
    expect(shinigami?.name).toBe("Shinigami");
    expect(shinigami?.healthStatus).toBe("HEALTHY");
    expect(shinigami?.consecutiveFailures).toBe(0);
  });

  it("should flush specific source cache keys in Redis using SCAN", async () => {
    mockScan.mockResolvedValueOnce(["0", ["source:shinigami:popular:1", "source:shinigami:latest:1"]]);
    mockDel.mockResolvedValueOnce(2);

    const { flushSourceCache } = await import("../admin-source-service");
    const result = await flushSourceCache("shinigami");

    expect(mockScan).toHaveBeenCalled();
    expect(mockDel).toHaveBeenCalledWith("source:shinigami:popular:1", "source:shinigami:latest:1");
    expect(result.deletedCount).toBe(2);
  });

  it("should flush all source cache keys if no sourceId provided using SCAN", async () => {
    mockScan.mockResolvedValueOnce(["0", ["source:shinigami:1", "source:komikindo:1"]]);
    mockDel.mockResolvedValueOnce(2);

    const { flushSourceCache } = await import("../admin-source-service");
    const result = await flushSourceCache();

    expect(mockScan).toHaveBeenCalled();
    expect(result.deletedCount).toBe(2);
  });

  it("should save and apply dynamic core source override using atomic Lua script", async () => {
    const { saveCoreSourceOverride } = await import("../admin-source-service");
    const saved = await saveCoreSourceOverride("shinigami", {
      activeDomain: "https://shinigami-new.id",
      isEnabled: false,
    });

    expect(saved.id).toBe("shinigami");
    expect(saved.activeDomain).toBe("https://shinigami-new.id");
    expect(saved.isEnabled).toBe(false);
    expect(mockEval).toHaveBeenCalled();
  });
});
