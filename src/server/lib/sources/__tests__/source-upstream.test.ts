import { afterEach, describe, expect, it, vi } from "vitest";
import { NEGATIVE_TTL_MS, loadSourceUpstream } from "../source-upstream";

describe("source upstream resilience", () => {
  afterEach(() => vi.useRealTimers());

  it("does not initiate a production cache-miss request while source policy is unverified", async () => {
    const upstream = vi.fn(async () => 1);
    const policy = await import("../admin-source-service");
    const guard = vi.spyOn(policy, "assertCoreSourceUpstreamAllowed").mockRejectedValue(new Error("Policy unavailable"));
    vi.stubEnv("NODE_ENV", "production");
    try {
      await expect(loadSourceUpstream("policy-fixture", "detail", null, upstream)).rejects.toThrow("Policy unavailable");
      expect(upstream).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      guard.mockRestore();
    }
  });

  it("holds a 429 until retry-after, then permits one recovery request", async () => {
    vi.useFakeTimers();
    const limited = vi.fn().mockRejectedValue(Object.assign(new Error("429"), {
      status: 429, retryAfterSeconds: 20,
    }));
    const load = (fetcher: () => Promise<unknown>) => loadSourceUpstream("limited-test", "search", null, fetcher);
    await expect(load(limited)).rejects.toMatchObject({ code: "RATE_LIMITED" });
    await expect(load(limited)).rejects.toMatchObject({ retryAfterSeconds: 20 });
    expect(limited).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(20_001);
    const probe = Promise.withResolvers<number>();
    const pending = load(() => probe.promise);
    await expect(load(limited)).rejects.toMatchObject({ code: "RATE_LIMITED" });
    probe.resolve(1);
    await expect(pending).resolves.toBe(1);
    await expect(load(async () => 2)).resolves.toBe(2);
  });

  it("backs off after repeated timeouts without blocking a different source", async () => {
    const timeout = vi.fn().mockRejectedValue(new Error("request timeout"));
    const load = () => loadSourceUpstream("timeout-test", "pages", null, timeout);
    await expect(load()).rejects.toMatchObject({ code: "UPSTREAM_TIMEOUT" });
    await expect(load()).rejects.toMatchObject({ code: "UPSTREAM_TIMEOUT" });
    await expect(load()).rejects.toMatchObject({ statusCode: 503, retryAfterSeconds: 20 });
    expect(timeout).toHaveBeenCalledTimes(2);
    await expect(loadSourceUpstream("healthy-test", "search", null, async () => 1)).resolves.toBe(1);
  });

  it("caches a missing resource for extended NEGATIVE_TTL_MS without tripping the source", async () => {
    vi.useFakeTimers();
    const upstream = vi.fn().mockRejectedValueOnce(Object.assign(new Error("404"), { status: 404 })).mockResolvedValue(2);
    const load = (key: string) => loadSourceUpstream("missing-test", "detail", key, upstream);
    await expect(load("missing-title")).rejects.toMatchObject({ code: "CONTENT_NOT_FOUND" });
    await expect(load("missing-title")).rejects.toMatchObject({ code: "CONTENT_NOT_FOUND" });
    await vi.advanceTimersByTimeAsync(30_001);
    await expect(load("missing-title")).rejects.toMatchObject({ code: "CONTENT_NOT_FOUND" });
    await expect(load("other-title")).resolves.toBe(2);
    expect(upstream).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(NEGATIVE_TTL_MS);
    await expect(load("missing-title")).resolves.toBe(2);
  });

  it("does not extend the negative cache for an unconfirmed missing response", async () => {
    const upstream = vi.fn().mockRejectedValueOnce(new Error("Title not found")).mockResolvedValue(2);
    const load = () => loadSourceUpstream("unknown-missing-test", "detail", "unknown-missing-title", upstream);
    await expect(load()).rejects.toMatchObject({ code: "CONTENT_NOT_FOUND" });
    await expect(load()).resolves.toBe(2);
  });
});
