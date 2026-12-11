import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  decodeMangaDexReadingScope,
  encodeMangaDexReadingScope,
  mangaDexReadingScope,
} from "../reading-policy";
import { ensureRedisReady, redis } from "@/server/lib/cache/redis";

const redisConfig = vi.hoisted(() => ({ configured: true }));

vi.mock("@/server/lib/cache/redis", () => ({
  ensureRedisReady: vi.fn(),
  get isRedisConfigured() { return redisConfig.configured; },
  redis: { get: vi.fn() },
}));

describe("MangaDex removal policy", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.resetAllMocks();
    vi.stubEnv("NODE_ENV", "production");
    redisConfig.configured = true;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it.each([[null], ["not JSON"], ['{"works":[],"chapters":[]}']])("denies production reading when the registry is %j", async (raw) => {
    const { assertMangaDexReadingAllowed } = await import("../reading-policy");
    vi.mocked(redis.get).mockResolvedValueOnce(raw);

    await expect(assertMangaDexReadingAllowed(mangaDexReadingScope("work", "chapter", [])))
      .rejects.toMatchObject({ code: "NOT_CONFIGURED", statusCode: 503 });
    expect(redis.get).toHaveBeenCalledExactlyOnceWith("mangadex:reader-removals:v1");
  });

  it("allows isolated development reading without Redis", async () => {
    vi.stubEnv("NODE_ENV", "development");
    redisConfig.configured = false;
    const { assertMangaDexReadingAllowed } = await import("../reading-policy");

    await expect(assertMangaDexReadingAllowed(mangaDexReadingScope("work", "chapter", []))).resolves.toBeUndefined();
    expect(ensureRedisReady).not.toHaveBeenCalled();
    expect(redis.get).not.toHaveBeenCalled();
  });

  it("checks current group removals against existing signed scope and fails closed if refresh fails", async () => {
    const { assertMangaDexReadingAllowed } = await import("../reading-policy");
    vi.useFakeTimers();
    const scope = mangaDexReadingScope("work", "chapter", ["group"]);
    const saved = encodeMangaDexReadingScope(scope);
    const get = vi.mocked(redis.get);
    get.mockResolvedValueOnce(JSON.stringify({ works: [], chapters: [], groups: [] }))
      .mockResolvedValueOnce(JSON.stringify({ works: [], chapters: [], groups: ["group"] }))
      .mockRejectedValueOnce(new Error("Redis unavailable"));

    await expect(assertMangaDexReadingAllowed(decodeMangaDexReadingScope(saved))).resolves.toBeUndefined();
    vi.advanceTimersByTime(30_001);
    await expect(assertMangaDexReadingAllowed(decodeMangaDexReadingScope(saved))).rejects.toMatchObject({ statusCode: 404 });
    vi.advanceTimersByTime(30_001);
    await expect(assertMangaDexReadingAllowed(decodeMangaDexReadingScope(saved))).rejects.toMatchObject({ statusCode: 503 });
    expect(get).toHaveBeenCalledTimes(3);
  });
});
