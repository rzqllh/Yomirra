import { describe, expect, it, vi, beforeEach } from "vitest";
import { getRedisKeyNamespace } from "../redis-key-scope";

const scopedKeys = [
  getRedisKeyNamespace({ vercelEnv: "preview", branch: "feature/isolation" }),
  getRedisKeyNamespace({ vercelEnv: "development" }),
].map((namespace) => `${namespace}yomirra:site:config`);

// Mock redis
const mockInfo = vi.fn();
const mockScan = vi.fn();
const mockTtl = vi.fn();
const mockType = vi.fn();
const mockGet = vi.fn();
const mockGetRange = vi.fn();
const mockDel = vi.fn();

vi.mock("@/server/lib/cache/redis", () => ({
  redis: {
    info: (...args: any[]) => mockInfo(...args),
    scan: (...args: any[]) => mockScan(...args),
    ttl: (...args: any[]) => mockTtl(...args),
    type: (...args: any[]) => mockType(...args),
    get: (...args: any[]) => mockGet(...args),
    getrange: (...args: any[]) => mockGetRange(...args),
    del: (...args: any[]) => mockDel(...args),
  },
}));

describe("Admin Redis Service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should return telemetry info with memory and keyspace", async () => {
    mockInfo.mockResolvedValueOnce("used_memory_human:14.2M\nuptime_in_days:12\nconnected_clients:4");
    mockScan.mockResolvedValueOnce(["0", ["yomirra:k1", "yomirra:k2"]]);
    mockTtl.mockResolvedValue(-1);
    mockType.mockResolvedValue("string");

    const { getRedisTelemetry } = await import("../admin-redis-service");
    const telem = await getRedisTelemetry();

    expect(telem.usedMemory).toBe("14.2M");
    expect(telem.uptimeDays).toBe(12);
    expect(telem.totalSampledKeys).toBe(2);
    expect(mockType).not.toHaveBeenCalled();
    expect(mockTtl).not.toHaveBeenCalled();
  });

  it("caps telemetry work on a large keyspace and deduplicates sampled keys", async () => {
    mockInfo.mockResolvedValueOnce("connected_clients:4");
    for (const cursor of ["1", "2", "3", "4"]) {
      mockScan.mockResolvedValueOnce([cursor, ["yomirra:k1"]]);
    }
    const { getRedisTelemetry } = await import("../admin-redis-service");

    const telemetry = await getRedisTelemetry();

    expect(telemetry.totalSampledKeys).toBe(1);
    expect(mockScan).toHaveBeenCalledTimes(4);
    expect(mockType).not.toHaveBeenCalled();
    expect(mockTtl).not.toHaveBeenCalled();
  });

  it("should scan keys and return metadata with TTL and type", async () => {
    mockScan.mockResolvedValueOnce(["0", [...scopedKeys, "yomirra:site:config"]]);
    mockTtl.mockResolvedValueOnce(-1);
    mockType.mockResolvedValueOnce("string");

    const { scanRedisKeys } = await import("../admin-redis-service");
    const result = await scanRedisKeys("yomirra:*");

    expect(result.length).toBe(1);
    expect(result[0].key).toBe("yomirra:site:config");
    expect(result[0].type).toBe("string");
    expect(result[0].ttl).toBe(-1);
    expect(mockScan).toHaveBeenCalledWith("0", "MATCH", "yomirra:*", "COUNT", 100);
    expect(mockType).toHaveBeenCalledExactlyOnceWith("yomirra:site:config");
    expect(mockTtl).toHaveBeenCalledExactlyOnceWith("yomirra:site:config");
  });

  it("rejects scan patterns outside the application namespace before Redis access", async () => {
    const { scanRedisKeys } = await import("../admin-redis-service");

    await expect(scanRedisKeys("*")).resolves.toEqual([]);
    await expect(scanRedisKeys("other-app:*")).resolves.toEqual([]);
    await expect(scanRedisKeys("yomirra:preview:*")).resolves.toEqual([]);
    await expect(scanRedisKeys("yomirra:development:*")).resolves.toEqual([]);
    expect(mockScan).not.toHaveBeenCalled();
  });

  it("rejects detail and deletion requests for keys outside the application namespace", async () => {
    const { getRedisKeyDetail, deleteRedisKey } = await import("../admin-redis-service");

    for (const key of ["session:secret", ...scopedKeys]) {
      await expect(getRedisKeyDetail(key)).resolves.toBeNull();
      await expect(deleteRedisKey(key)).resolves.toBe(false);
    }
    expect(mockType).not.toHaveBeenCalled();
    expect(mockDel).not.toHaveBeenCalled();
  });

  it("limits inspected string values to one bounded Redis range", async () => {
    mockType.mockResolvedValueOnce("string");
    mockTtl.mockResolvedValueOnce(60);
    mockGetRange.mockResolvedValueOnce("bounded-value");
    const { getRedisKeyDetail } = await import("../admin-redis-service");

    await expect(getRedisKeyDetail("yomirra:site:config")).resolves.toMatchObject({ value: "bounded-value" });
    expect(mockGetRange).toHaveBeenCalledWith("yomirra:site:config", 0, 16 * 1024 - 1);
    expect(mockGet).not.toHaveBeenCalled();
  });

  it("should delete key successfully", async () => {
    mockDel.mockResolvedValueOnce(1);
    const { deleteRedisKey } = await import("../admin-redis-service");
    const result = await deleteRedisKey("yomirra:temp:key");
    expect(result).toBe(true);
    expect(mockDel).toHaveBeenCalledWith("yomirra:temp:key");
  });
});
