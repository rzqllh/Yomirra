// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface FakeRedisEntry {
  value: string;
  expiresAtMs: number | null;
}

interface FakeRedisHarness {
  store: Map<string, FakeRedisEntry>;
  ttlsSet: Array<{ key: string; unit: "EX" | "PX"; ttl: number }>;
  state: {
    configured: boolean;
    commandAllowed: boolean;
    readyError: Error | null;
    evalError: Error | null;
  };
  eval: (script: string, numKeys: number, ...args: Array<string | number>) => Promise<unknown>;
}

function createFakeRedisHarness(): FakeRedisHarness {
  const store = new Map<string, FakeRedisEntry>();
  const ttlsSet: Array<{ key: string; unit: "EX" | "PX"; ttl: number }> = [];
  const state = {
    configured: true,
    commandAllowed: true,
    readyError: null as Error | null,
    evalError: null as Error | null,
  };

  function getLive(key: string, nowMs: number): string | null {
    const entry = store.get(key);
    if (!entry) return null;
    if (entry.expiresAtMs !== null && nowMs >= entry.expiresAtMs) {
      store.delete(key);
      return null;
    }
    return entry.value;
  }

  function hasLiveTtl(key: string, nowMs: number): number {
    const entry = store.get(key);
    if (!entry) return -2;
    if (entry.expiresAtMs === null) return -1;
    if (nowMs >= entry.expiresAtMs) {
      store.delete(key);
      return -2;
    }
    return Math.ceil((entry.expiresAtMs - nowMs) / 1000);
  }

  return {
    store,
    ttlsSet,
    state,
    async eval(script: string, numKeys: number, ...args: Array<string | number>): Promise<unknown> {
      if (state.evalError) throw state.evalError;
      const keys = args.slice(0, numKeys).map(String);
      const argv = args.slice(numKeys);
      const nowMs = Date.now();

      // 1) Atomic admission Lua script (3 keys: circuit, rpm, neurons)
      if (numKeys === 3 && script.includes("budgetMicro")) {
        const [circuitKey, rpmKey, neuronsKey] = keys;
        const epochNow = Number(argv[0]);
        const rpmLimit = Number(argv[1]);
        const rpmTtlSec = Number(argv[2]);
        const estMicro = Number(argv[3]);
        const budgetMicro = Number(argv[4]);
        const dayTtlSec = Number(argv[5]);

        const circuitRaw = getLive(circuitKey, epochNow);
        if (circuitRaw) {
          const untilMs = Number(circuitRaw.split("|")[0]);
          if (epochNow < untilMs) {
            return [0, "circuit-open", untilMs];
          }
        }

        const rpmCount = Number(getLive(rpmKey, epochNow) ?? "0");
        if (rpmCount >= rpmLimit) {
          return [0, "rate-limited", rpmCount];
        }

        const usedMicro = Number(getLive(neuronsKey, epochNow) ?? "0");
        if (usedMicro + estMicro > budgetMicro) {
          return [0, "budget-exceeded", usedMicro];
        }

        const nextRpm = rpmCount + 1;
        const existingRpm = store.get(rpmKey);
        store.set(rpmKey, {
          value: String(nextRpm),
          expiresAtMs:
            nextRpm === 1
              ? epochNow + rpmTtlSec * 1000
              : existingRpm?.expiresAtMs ?? epochNow + rpmTtlSec * 1000,
        });
        if (nextRpm === 1) {
          ttlsSet.push({ key: rpmKey, unit: "EX", ttl: rpmTtlSec });
        }

        const nextNeurons = usedMicro + estMicro;
        const prevTtl = hasLiveTtl(neuronsKey, epochNow);
        const existingNeurons = store.get(neuronsKey);
        store.set(neuronsKey, {
          value: String(nextNeurons),
          expiresAtMs:
            prevTtl < 0
              ? epochNow + dayTtlSec * 1000
              : existingNeurons?.expiresAtMs ?? epochNow + dayTtlSec * 1000,
        });
        if (prevTtl < 0) {
          ttlsSet.push({ key: neuronsKey, unit: "EX", ttl: dayTtlSec });
        }

        return [1, "ok", nextNeurons];
      }

      // 2) Reconcile actual prompt_tokens delta
      if (numKeys === 1 && script.includes("deltaMicro")) {
        const [neuronsKey] = keys;
        const deltaMicro = Number(argv[0]);
        const dayTtlSec = Number(argv[1]);
        const cur = Number(getLive(neuronsKey, nowMs) ?? "0");
        if (deltaMicro <= 0) return cur;
        const nextVal = cur + deltaMicro;
        const prevTtl = hasLiveTtl(neuronsKey, nowMs);
        store.set(neuronsKey, {
          value: String(nextVal),
          expiresAtMs:
            prevTtl < 0
              ? nowMs + dayTtlSec * 1000
              : store.get(neuronsKey)?.expiresAtMs ?? nowMs + dayTtlSec * 1000,
        });
        return nextVal;
      }

      // 3) Open shared circuit cooldown
      if (numKeys === 1 && script.includes("newUntil")) {
        const [circuitKey] = keys;
        const payload = String(argv[0]);
        const newUntil = Number(argv[1]);
        const pxMs = Number(argv[2]);
        const existing = getLive(circuitKey, nowMs);
        if (existing) {
          const oldUntil = Number(existing.split("|")[0]);
          if (oldUntil >= newUntil) return oldUntil;
        }
        store.set(circuitKey, {
          value: payload,
          expiresAtMs: nowMs + pxMs,
        });
        ttlsSet.push({ key: circuitKey, unit: "PX", ttl: pxMs });
        return newUntil;
      }

      throw new Error(`Unexpected Lua script in test harness: numKeys=${numKeys}`);
    },
  };
}

function okRestVector(dim0 = 1, promptTokens?: number): Response {
  const vec = new Array<number>(1024).fill(0);
  vec[0] = dim0;
  return new Response(
    JSON.stringify({
      success: true,
      result: {
        data: [vec],
        ...(promptTokens !== undefined ? { usage: { prompt_tokens: promptTokens } } : {}),
      },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

describe("semantic-model multi-isolate Redis enforcement & host memory-budget guards", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("YOMIRRA_SEMANTIC_MODEL_ENABLED", "yes");
    vi.stubEnv("YOMIRRA_SEMANTIC_PROVIDER", "workers-ai");
    vi.stubEnv("YOMIRRA_SEMANTIC_MODEL_ID", "@cf/baai/bge-m3");
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acct_test_123456");
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "test-cf-token-placeholder");
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.doUnmock("@/server/lib/cache/redis");
    vi.doUnmock("@huggingface/transformers");
  });

  async function importFreshIsolate(harness: FakeRedisHarness) {
    vi.resetModules();
    vi.doMock("@/server/lib/cache/redis", () => ({
      get isRedisConfigured() {
        return harness.state.configured;
      },
      isRedisCommandAllowed: () => harness.state.commandAllowed,
      ensureRedisReady: async () => {
        if (harness.state.readyError) throw harness.state.readyError;
      },
      redis: {
        eval: harness.eval,
      },
    }));
    return import("../semantic-model");
  }

  it.each([undefined, "1", "no", "yes", "true"])("requires explicit opt-in (%s) in production", async (value) => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("YOMIRRA_SEMANTIC_MODEL_ENABLED", value);
    const { isSemanticModelEnabled } = await importFreshIsolate(createFakeRedisHarness());
    expect(isSemanticModelEnabled()).toBe(value === "yes" || value === "true");
  });

  it("reports active discovery only with a usable provider and safeguards local ONNX", async () => {
    const { isSemanticDiscoveryEnabled } = await importFreshIsolate(createFakeRedisHarness());
    expect(isSemanticDiscoveryEnabled("active")).toBe(true);
    expect(isSemanticDiscoveryEnabled("shadow")).toBe(false);
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "invalid/account");
    expect(isSemanticDiscoveryEnabled("active")).toBe(false);

    vi.stubEnv("YOMIRRA_SEMANTIC_MODEL_ID", "Xenova/multilingual-e5-small");
    vi.stubEnv("YOMIRRA_SEMANTIC_PROVIDER", "local-e5");
    vi.stubEnv("YOMIRRA_SEMANTIC_ALLOW_LOCAL_ONNX", undefined);
    vi.stubEnv("YOMIRRA_MEMORY_LIMIT_MB", "512");
    expect(isSemanticDiscoveryEnabled("active")).toBe(false);
    vi.stubEnv("YOMIRRA_MEMORY_LIMIT_MB", "2048");
    vi.stubEnv("VERCEL", "1");
    expect(isSemanticDiscoveryEnabled("active")).toBe(false);
    vi.stubEnv("YOMIRRA_SEMANTIC_ALLOW_LOCAL_ONNX", "yes");
    expect(isSemanticDiscoveryEnabled("active")).toBe(true);
  });

  it("enforces shared daily neuron budget across separate isolates with strict UTC day TTL", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-05T20:00:00.000Z")); // 4 hours (14400s) before UTC midnight
    vi.stubEnv("YOMIRRA_SEMANTIC_DAILY_NEURON_BUDGET", "0.02");
    vi.stubEnv("YOMIRRA_SEMANTIC_RPM_LIMIT", "100");

    const harness = createFakeRedisHarness();
    const fetchSpy = vi.fn(async () => okRestVector(1, 15));
    vi.stubGlobal("fetch", fetchSpy);

    const isolateA = await importFreshIsolate(harness);
    const isolateB = await importFreshIsolate(harness);

    // Query of 36 chars -> ~12 tokens -> ~0.0129 neurons (fits within 0.02)
    const resA = await isolateA.embedSemanticQuery("a".repeat(36));
    expect(resA.ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Verify strict UTC day TTL (exactly 4h = 14400s remaining in UTC day)
    const neuronTtl = harness.ttlsSet.find((t) => t.key === "yomirra:semantic:ai:neurons:2026-12-05");
    expect(neuronTtl).toEqual({
      key: "yomirra:semantic:ai:neurons:2026-12-05",
      unit: "EX",
      ttl: 14400,
    });

    // Isolate B has 0 local neurons used, yet shares the 0.02 budget in Redis -> rejected!
    expect(isolateB.getSemanticModelStatus().dailyNeuronsUsed).toBe(0);
    const resB = await isolateB.embedSemanticQuery("b".repeat(36));
    expect(resB).toMatchObject({ ok: false, reason: "budget-exceeded" });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Advance past UTC midnight -> new UTC day key allows fresh quota
    vi.setSystemTime(new Date("2026-12-06T00:00:01.000Z"));
    const resNextDay = await isolateB.embedSemanticQuery("c".repeat(36));
    expect(resNextDay.ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("enforces shared RPM throttling across separate isolates", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-05T12:10:05.000Z"));
    vi.stubEnv("YOMIRRA_SEMANTIC_RPM_LIMIT", "2");
    vi.stubEnv("YOMIRRA_SEMANTIC_DAILY_NEURON_BUDGET", "8000");

    const harness = createFakeRedisHarness();
    const fetchSpy = vi.fn(async () => okRestVector());
    vi.stubGlobal("fetch", fetchSpy);

    const isolateA = await importFreshIsolate(harness);
    const isolateB = await importFreshIsolate(harness);

    expect((await isolateA.embedSemanticQuery("rpm isolate a 1")).ok).toBe(true);
    expect((await isolateB.embedSemanticQuery("rpm isolate b 2")).ok).toBe(true);

    // 3rd request in same UTC minute from Isolate A is blocked globally
    const blocked = await isolateA.embedSemanticQuery("rpm isolate a 3");
    expect(blocked).toMatchObject({ ok: false, reason: "rate-limited" });
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    // Next UTC minute allows again
    vi.setSystemTime(new Date("2026-12-05T12:11:01.000Z"));
    expect((await isolateA.embedSemanticQuery("rpm isolate a 4")).ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it("propagates 429 circuit cooldown across separate isolates and recovers after Retry-After", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-05T14:00:00.000Z"));
    vi.stubEnv("YOMIRRA_SEMANTIC_CIRCUIT_COOLDOWN_MS", "5000");

    const harness = createFakeRedisHarness();
    const fetchSpy = vi
      .fn<(...args: Parameters<typeof fetch>) => Promise<Response>>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: false }), {
          status: 429,
          headers: { "Retry-After": "8" },
        }),
      )
      .mockResolvedValueOnce(okRestVector());
    vi.stubGlobal("fetch", fetchSpy);

    const isolateA = await importFreshIsolate(harness);
    const isolateB = await importFreshIsolate(harness);

    const resA = await isolateA.embedSemanticQuery("trigger 429 on isolate a");
    expect(resA).toMatchObject({ ok: false, reason: "quota-exhausted" });
    expect(harness.store.has("yomirra:semantic:ai:circuit")).toBe(true);

    // Isolate B has local circuitOpen=false, but Redis blocks it immediately with circuit-open
    expect(isolateB.getSemanticModelStatus().circuitOpen).toBe(false);
    const resB = await isolateB.embedSemanticQuery("blocked on isolate b");
    expect(resB).toMatchObject({ ok: false, reason: "circuit-open" });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Advance past 8s Retry-After -> Isolate B recovers cleanly
    vi.advanceTimersByTime(8100);
    const recoveredB = await isolateB.embedSemanticQuery("recovered on isolate b");
    expect(recoveredB.ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("fails safe to process-local counters when Redis is unavailable or throws", async () => {
    vi.stubEnv("YOMIRRA_SEMANTIC_RPM_LIMIT", "2");
    vi.stubEnv("YOMIRRA_SEMANTIC_DAILY_NEURON_BUDGET", "8000");

    const harness = createFakeRedisHarness();
    harness.state.readyError = new Error("Redis ECONNREFUSED");
    const fetchSpy = vi.fn(async () => okRestVector());
    vi.stubGlobal("fetch", fetchSpy);

    const isolate = await importFreshIsolate(harness);

    // Should still succeed using process-local counters rather than throwing or breaking /api/catalog/query
    expect((await isolate.embedSemanticQuery("fallback q1")).ok).toBe(true);
    expect((await isolate.embedSemanticQuery("fallback q2")).ok).toBe(true);
    expect(await isolate.embedSemanticQuery("fallback q3")).toMatchObject({
      ok: false,
      reason: "rate-limited",
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    // Also verify eval failure with configured Redis still falls back gracefully
    harness.state.readyError = null;
    harness.state.evalError = new Error("ERR max requests limit exceeded");
    isolate.clearSemanticModelCacheForTests();
    expect((await isolate.embedSemanticQuery("fallback after eval error")).ok).toBe(true);
  });

  it("blocks local E5 ONNX fallback on <= 768 MiB hosts or workers-ai provider without explicit opt-in", async () => {
    const transformersImportSpy = vi.fn(() => {
      throw new Error("CRITICAL: @huggingface/transformers should never be imported under memory guard");
    });
    vi.doMock("@huggingface/transformers", () => transformersImportSpy());

    vi.stubEnv("YOMIRRA_SEMANTIC_PROVIDER", "");
    vi.stubEnv("YOMIRRA_SEMANTIC_MODEL_ID", "");
    vi.stubEnv("YOMIRRA_SEMANTIC_ALLOW_LOCAL_ONNX", "");
    vi.stubEnv("YOMIRRA_MEMORY_LIMIT_MB", "512");

    const harness = createFakeRedisHarness();
    harness.state.configured = false;
    const mod512 = await importFreshIsolate(harness);

    expect(mod512.resolveSemanticMemoryBudgetAllowLocalOnnx()).toBe(false);
    expect(mod512.resolveHostMemoryLimitMb()).toBe(512);
    expect(mod512.getSemanticModelStatus().localOnnxAllowed).toBe(false);
    await expect(mod512.warmupSemanticModel()).resolves.toEqual({
      ready: false,
      loadMs: null,
      error: "memory-budget-exceeded",
    });
    await expect(mod512.embedSemanticQuery("komik aksi")).resolves.toMatchObject({
      ok: false,
      reason: "memory-budget-exceeded",
    });
    await expect(mod512.getSemanticExtractor()).rejects.toThrow(/memory-budget-exceeded/i);
    expect(transformersImportSpy).not.toHaveBeenCalled();

    // Boundary check: exact 768 MiB is still blocked
    vi.stubEnv("YOMIRRA_MEMORY_LIMIT_MB", "768");
    const mod768 = await importFreshIsolate(harness);
    expect(mod768.resolveSemanticMemoryBudgetAllowLocalOnnx()).toBe(false);

    // process.constrainedMemory() <= 768 MiB also blocks even without YOMIRRA_MEMORY_LIMIT_MB
    vi.stubEnv("YOMIRRA_MEMORY_LIMIT_MB", "");
    const procWithConstrained = process as NodeJS.Process & {
      constrainedMemory?: () => number | undefined;
    };
    const origConstrained = procWithConstrained.constrainedMemory;
    procWithConstrained.constrainedMemory = () => 512 * 1024 * 1024;
    try {
      const modContainer = await importFreshIsolate(harness);
      expect(modContainer.resolveHostMemoryLimitMb()).toBe(512);
      expect(modContainer.resolveSemanticMemoryBudgetAllowLocalOnnx()).toBe(false);
      await expect(modContainer.embedSemanticQuery("petualangan sihir")).resolves.toMatchObject({
        ok: false,
        reason: "memory-budget-exceeded",
      });
    } finally {
      procWithConstrained.constrainedMemory = origConstrained;
    }

    // YOMIRRA_SEMANTIC_PROVIDER=workers-ai blocks accidental local E5 fallback even if model ID overridden
    vi.stubEnv("YOMIRRA_SEMANTIC_PROVIDER", "workers-ai");
    vi.stubEnv("YOMIRRA_SEMANTIC_MODEL_ID", "Xenova/multilingual-e5-small");
    const modWorkersOverride = await importFreshIsolate(harness);
    expect(modWorkersOverride.resolveSemanticMemoryBudgetAllowLocalOnnx()).toBe(false);
    await expect(modWorkersOverride.embedSemanticQuery("blocked fallback")).resolves.toMatchObject({
      ok: false,
      reason: "memory-budget-exceeded",
    });

    // Explicit opt-in allows local ONNX (and > 768 MiB container allows it)
    vi.stubEnv("YOMIRRA_SEMANTIC_ALLOW_LOCAL_ONNX", "yes");
    const modOptIn = await importFreshIsolate(harness);
    expect(modOptIn.resolveSemanticMemoryBudgetAllowLocalOnnx()).toBe(true);

    vi.stubEnv("YOMIRRA_SEMANTIC_PROVIDER", "local-e5");
    vi.stubEnv("YOMIRRA_SEMANTIC_MODEL_ID", "");
    vi.stubEnv("YOMIRRA_SEMANTIC_ALLOW_LOCAL_ONNX", "");
    vi.stubEnv("YOMIRRA_MEMORY_LIMIT_MB", "1024");
    const mod1024 = await importFreshIsolate(harness);
    expect(mod1024.resolveSemanticMemoryBudgetAllowLocalOnnx()).toBe(true);
  });

  it("respects configured redis.options?.keyPrefix cleanly without double-prefixing on ioredis or plain clients", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-05T12:15:00.000Z"));
    vi.stubEnv("YOMIRRA_SEMANTIC_RPM_LIMIT", "10");
    vi.stubEnv("YOMIRRA_SEMANTIC_DAILY_NEURON_BUDGET", "100");

    // 1) Real ioredis client with options.keyPrefix: Command._iterateKeys prefixes EVAL KEYS once.
    const { default: Redis } = await import("ioredis");
    const wireCommands: Array<{ name: string; args: unknown[] }> = [];
    const prefixedIoredis = new Redis({ lazyConnect: true, keyPrefix: "yomirra:preview:branch-a:" });
    prefixedIoredis.sendCommand = (async (cmd: { name: string; args: unknown[] }) => {
      wireCommands.push({ name: cmd.name, args: [...cmd.args] });
      return [1, "ok", 100];
    }) as typeof prefixedIoredis.sendCommand;

    vi.stubGlobal("fetch", vi.fn(async () => okRestVector(1, 10)));
    vi.resetModules();
    vi.doMock("@/server/lib/cache/redis", () => ({
      isRedisConfigured: true,
      isRedisCommandAllowed: () => true,
      ensureRedisReady: async () => undefined,
      redis: prefixedIoredis,
    }));
    const modIoredis = await import("../semantic-model");
    const ioRes = await modIoredis.embedSemanticQuery("test ioredis prefix");
    expect(ioRes.ok).toBe(true);
    expect(wireCommands.length).toBeGreaterThanOrEqual(1);
    const evalArgs = wireCommands[0]!.args;
    expect(evalArgs[2]).toBe("yomirra:preview:branch-a:yomirra:semantic:ai:circuit");
    expect(evalArgs[3]).toBe("yomirra:preview:branch-a:yomirra:semantic:ai:rpm:2026-12-05T12:15");
    expect(evalArgs[4]).toBe("yomirra:preview:branch-a:yomirra:semantic:ai:neurons:2026-12-05");

    // 2) Minimal non-ioredis mock with options.keyPrefix: semantic-model prepends prefix and isolates budgets.
    const harness = createFakeRedisHarness();
    const importWithPrefix = async (keyPrefix: string) => {
      vi.resetModules();
      vi.doMock("@/server/lib/cache/redis", () => ({
        isRedisConfigured: true,
        isRedisCommandAllowed: () => true,
        ensureRedisReady: async () => undefined,
        redis: {
          options: keyPrefix ? { keyPrefix } : undefined,
          eval: harness.eval,
        },
      }));
      return import("../semantic-model");
    };

    vi.stubEnv("YOMIRRA_SEMANTIC_RPM_LIMIT", "1");
    const stagingMod = await importWithPrefix("yomirra:cf-staging:");
    const prodMod = await importWithPrefix("");

    expect((await stagingMod.embedSemanticQuery("staging q1")).ok).toBe(true);
    expect(harness.store.has("yomirra:cf-staging:yomirra:semantic:ai:rpm:2026-12-05T12:15")).toBe(true);
    expect(harness.store.has("yomirra:semantic:ai:rpm:2026-12-05T12:15")).toBe(false);
    expect((await stagingMod.embedSemanticQuery("staging q2")).ok).toBe(false);

    // Production namespace (unprefixed) remains completely unaffected by staging exhaustion
    expect((await prodMod.embedSemanticQuery("prod q1")).ok).toBe(true);
    expect(harness.store.has("yomirra:semantic:ai:rpm:2026-12-05T12:15")).toBe(true);
  });
});
