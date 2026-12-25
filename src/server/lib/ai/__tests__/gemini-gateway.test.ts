import { describe, expect, it, vi } from "vitest";
import { logger } from "@/server/config/logger";
import {
  DEFAULT_MOCK_AI_RESPONSES,
  GeminiGateway,
  GeminiRestUpstream,
  MockGeminiGateway,
  resolveGeminiEndpoint,
  resolveGeminiEndpointMode,
  resolveGeminiModels,
} from "../gemini-gateway";
import { AI_TASK_POLICIES } from "@/server/lib/cache/ttl-policy";
import { MemoryAiCacheStore, CacheManager } from "@/server/lib/cache/cache-manager";

function clock(start = 1_800_000_000_000) {
  let value = start;
  return {
    now: () => value,
    advance: (ms: number) => {
      value += ms;
    },
  };
}

function createGateway(
  options: ConstructorParameters<typeof MockGeminiGateway>[0] = {},
) {
  const time = clock();
  const store = new MemoryAiCacheStore({ now: time.now });
  const cacheManager = new CacheManager({ store, now: time.now });
  const gateway = new MockGeminiGateway({
    ...options,
    now: time.now,
    cacheManager,
  });
  return { gateway, store, cacheManager, time };
}

describe("GeminiGateway pipeline", () => {
  it("returns a cached result with 0 upstream calls on the second request", async () => {
    const { gateway } = createGateway();

    const first = await gateway.generate({
      taskType: "vibe_search",
      prompt: "cari komik gelap tentang balas dendam",
      cacheInput: "cari komik gelap tentang balas dendam",
      clientId: "client-a",
    });
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error("expected live success");
    expect(first.source).toBe("live");
    expect(gateway.upstreamCalls).toBe(1);

    const second = await gateway.generate({
      taskType: "vibe_search",
      prompt: "Cari komik gelap tentang BALAS DENDAM!!!",
      cacheInput: "  Cari   komik   gelap tentang BALAS DENDAM!!! ",
      clientId: "client-a",
    });
    expect(second.ok).toBe(true);
    if (!second.ok) throw new Error("expected cache hit");
    expect(second.source).toBe("cache");
    expect(second.data).toEqual(first.data);
    expect(gateway.upstreamCalls).toBe(1);
  });

  it("writes a schema-valid response to L1 and L2 on a cache miss", async () => {
    const { gateway, store, cacheManager } = createGateway();

    const result = await gateway.generate({
      taskType: "term_glossary",
      prompt: "jelaskan istilah murim",
      cacheInput: "murim",
      clientId: "client-b",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    expect(result.source).toBe("live");
    expect(result.data).toEqual(DEFAULT_MOCK_AI_RESPONSES.term_glossary);
    expect(gateway.upstreamCalls).toBe(1);
    expect(store.size()).toBe(1);

    cacheManager.clearL1();
    const fromL2 = await gateway.generate({
      taskType: "term_glossary",
      prompt: "jelaskan istilah murim",
      cacheInput: "murim",
      clientId: "client-b",
    });
    expect(fromL2.ok).toBe(true);
    if (!fromL2.ok) throw new Error("expected L2 hit");
    expect(fromL2.source).toBe("cache");
    expect(fromL2.data).toEqual(result.data);
    expect(gateway.upstreamCalls).toBe(1);
  });

  it("sends the task's JSON response schema and enforces token policy", async () => {
    const { gateway, store } = createGateway();

    await gateway.generate({
      taskType: "dna_blender",
      prompt: "gabungkan vibe a dan b",
      cacheInput: { chips: ["slow-burn", "Action", "slow-burn"] },
      clientId: "client-c",
    });
    expect(gateway.upstreamCalls).toBe(1);
    expect(gateway.upstreamRequests[0]?.responseMimeType).toBe("application/json");
    expect(gateway.upstreamRequests[0]?.maxOutputTokens).toBe(2048);
    expect(store.size()).toBe(1);
  });

  it("maps upstream 429 to rate_limited, trips the 60s circuit breaker, and never caches", async () => {
    const { gateway, store, time } = createGateway({ failure: "429" });

    const first = await gateway.generate({
      taskType: "vibe_search",
      prompt: "komik horor psikologis",
      cacheInput: "horor psikologis",
      clientId: "client-d",
    });
    expect(first).toEqual({ ok: false, fallback: true, reason: "rate_limited" });
    expect(gateway.upstreamCalls).toBe(1);
    expect(store.size()).toBe(0);

    const second = await gateway.generate({
      taskType: "vibe_search",
      prompt: "komik romantis sekolah",
      cacheInput: "romantis sekolah",
      clientId: "client-e",
    });
    expect(second).toEqual({ ok: false, fallback: true, reason: "circuit_open" });
    expect(gateway.upstreamCalls).toBe(1);

    time.advance(60_001);
    gateway.setFailure(null);
    const third = await gateway.generate({
      taskType: "vibe_search",
      prompt: "komik romantis sekolah",
      cacheInput: "romantis sekolah",
      clientId: "client-f",
    });
    expect(third.ok).toBe(true);
    expect(gateway.upstreamCalls).toBe(2);
  });

  it("maps upstream timeout to timeout fallback without writing cache", async () => {
    const { gateway, store } = createGateway({ failure: "timeout" });

    const result = await gateway.generate({
      taskType: "plot_detective",
      prompt: "komik tentang dua sahabat yang bertukar tubuh",
      cacheInput: "dua sahabat bertukar tubuh",
      clientId: "client-g",
    });

    expect(result).toEqual({ ok: false, fallback: true, reason: "timeout" });
    expect(gateway.upstreamCalls).toBe(1);
    expect(store.size()).toBe(0);
  });

  it("rejects invalid JSON with invalid_output and does not cache it", async () => {
    const { gateway, store } = createGateway({ failure: "invalid_json" });

    const invalid = await gateway.generate({
      taskType: "alias_rescue",
      prompt: "cari judul lain untuk tensura",
      cacheInput: "tensura",
      clientId: "client-h",
    });
    expect(invalid).toEqual({ ok: false, fallback: true, reason: "invalid_output" });
    expect(store.size()).toBe(0);

    gateway.setFailure(null);
    const valid = await gateway.generate({
      taskType: "alias_rescue",
      prompt: "cari judul lain untuk tensura",
      cacheInput: "tensura",
      clientId: "client-h",
    });
    expect(valid.ok).toBe(true);
    expect(gateway.upstreamCalls).toBe(2);
  });

  it("rejects schema-invalid JSON with invalid_output and does not cache it", async () => {
    const { gateway, store } = createGateway({ failure: "invalid_schema" });

    const result = await gateway.generate({
      taskType: "term_glossary",
      prompt: "istilah qi deviation",
      cacheInput: "qi deviation",
      clientId: "client-i",
    });

    expect(result).toEqual({ ok: false, fallback: true, reason: "invalid_output" });
    expect(store.size()).toBe(0);
  });

  it("returns disabled when no upstream or API key is configured", async () => {
    const gateway = new GeminiGateway({ upstream: null });
    const result = await gateway.generate({
      taskType: "vibe_search",
      prompt: "komik aksi",
      cacheInput: "komik aksi",
      clientId: "client-j",
    });
    expect(result).toEqual({ ok: false, fallback: true, reason: "disabled" });
  });

  it("enforces per-client sliding-window rate limits", async () => {
    const { gateway } = createGateway({
      rateLimiterOptions: { interactivePerMinute: 1, interactivePerHour: 10 },
    });

    const first = await gateway.generate({
      taskType: "vibe_search",
      prompt: "komik pertama",
      cacheInput: "komik pertama",
      clientId: "client-same",
    });
    expect(first.ok).toBe(true);

    const second = await gateway.generate({
      taskType: "vibe_search",
      prompt: "komik kedua",
      cacheInput: "komik kedua",
      clientId: "client-same",
    });
    expect(second).toEqual({ ok: false, fallback: true, reason: "rate_limited" });
  });

  it("enforces the background daily budget cap separately from interactive budget", async () => {
    const { gateway } = createGateway({
      rateLimiterOptions: { dailyBudget: 5, interactiveShare: 0.8 },
    });

    const first = await gateway.generate({
      taskType: "metadata_enrichment",
      prompt: "ringkas sinopsis komik satu",
      cacheInput: "series-1",
      clientId: "worker",
    });
    expect(first.ok).toBe(true);

    const second = await gateway.generate({
      taskType: "metadata_enrichment",
      prompt: "ringkas sinopsis komik dua",
      cacheInput: "series-2",
      clientId: "worker",
    });
    expect(second).toEqual({ ok: false, fallback: true, reason: "budget_exhausted" });

    const interactive = await gateway.generate({
      taskType: "vibe_search",
      prompt: "komik aksi",
      cacheInput: "komik aksi",
      clientId: "client-k",
    });
    expect(interactive.ok).toBe(true);
  });

  it("retries transient 503 once for background tasks only", async () => {
    const { gateway } = createGateway({ failure: "503", remainingFailures: 1 });

    const background = await gateway.generate({
      taskType: "micro_shelves",
      prompt: "rak editorial mingguan",
      cacheInput: "weekly",
      clientId: "cron",
    });
    expect(background.ok).toBe(true);
    expect(gateway.upstreamCalls).toBe(2);

    gateway.setFailure("503", 1);
    const interactive = await gateway.generate({
      taskType: "vibe_search",
      prompt: "komik aksi",
      cacheInput: "komik aksi",
      clientId: "client-l",
    });
    expect(interactive).toEqual({ ok: false, fallback: true, reason: "disabled" });
    expect(gateway.upstreamCalls).toBe(3);
  });

  it("sends the task schema, strict timeout, and max tokens per policy", async () => {
    const { gateway } = createGateway();

    await gateway.generate({
      taskType: "arc_dividers",
      prompt: "pecah arc komik",
      cacheInput: "series-arc",
      clientId: "worker",
    });

    const request = gateway.upstreamRequests[0];
    expect(request).toBeDefined();
    expect(request?.timeoutMs).toBe(30_000);
    expect(request?.maxOutputTokens).toBe(8192);
    expect(request?.responseMimeType).toBe("application/json");
    expect(request?.responseSchema).toMatchObject({ type: "object" });
    expect(request?.responseSchema.additionalProperties).toBeUndefined();
  });

  it("caps folder cache input at 200 items and sanitizes oversized prompts", async () => {
    const { gateway } = createGateway();
    const items = Array.from({ length: 250 }, (_, index) => `id-${index}`);

    const result = await gateway.generate({
      taskType: "folder_autosuggest",
      prompt: "x".repeat(20_000),
      cacheInput: { folderName: "Tumpukan", items },
      clientId: "client-m",
    });
    expect(result.ok).toBe(true);
    expect(gateway.upstreamRequests[0]?.prompt.length).toBeLessThanOrEqual(12_000);
  });

  it("uses the explicit hiatus catch-up key format by chapter bucket", async () => {
    const { gateway, store } = createGateway();

    await gateway.generate({
      taskType: "hiatus_catchup",
      prompt: "rangkum chapter 31-40",
      cacheInput: { canonicalId: "series-abc", chapterNumber: 37 },
      clientId: "client-n",
    });
    expect(store.size()).toBe(1);

    const second = await gateway.generate({
      taskType: "hiatus_catchup",
      prompt: "rangkum chapter 31-40",
      cacheInput: { canonicalId: "series-abc", chapterNumber: 31 },
      clientId: "client-n",
    });
    expect(second.ok).toBe(true);
    if (second.ok) expect(second.source).toBe("cache");
    expect(gateway.upstreamCalls).toBe(1);
  });
});

describe("GeminiRestUpstream", () => {
  it("uses current model defaults and respects both environment overrides", () => {
    try {
      vi.stubEnv("YOMIRRA_GEMINI_FLASH_MODEL", undefined);
      vi.stubEnv("YOMIRRA_GEMINI_FLASH_LITE_MODEL", undefined);
      expect(resolveGeminiModels()).toEqual({
        flash: "gemini-3.8-flash",
        "flash-lite": "gemini-3.5-flash-lite",
      });
      vi.stubEnv("YOMIRRA_GEMINI_FLASH_MODEL", "gemini-4-hydrogen");
      vi.stubEnv("YOMIRRA_GEMINI_FLASH_LITE_MODEL", "gemini-helium");
      expect(resolveGeminiModels()).toEqual({ flash: "gemini-4-hydrogen", "flash-lite": "gemini-helium" });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("reserves space for reasoning in addition to the final JSON", () => {
    for (const policy of Object.values(AI_TASK_POLICIES)) {
      expect(policy.maxOutputTokens, policy.taskType).toBeGreaterThanOrEqual(2048);
    }
    expect(AI_TASK_POLICIES.metadata_enrichment.maxOutputTokens).toBe(4096);
    expect(AI_TASK_POLICIES.folder_autosuggest.maxOutputTokens).toBe(8192);
    expect(AI_TASK_POLICIES.plot_detective.maxOutputTokens).toBe(4096);
    expect(AI_TASK_POLICIES.micro_shelves.maxOutputTokens).toBe(8192);
  });

  it("parses only the final answer across text parts and rejects exhausted output before caching", async () => {
    const store = new MemoryAiCacheStore();
    const responses = ["MAX_TOKENS", "STOP"];
    const fetchImpl = async () => Response.json({
      candidates: [{ finishReason: responses.shift(), content: { parts: [
        { thought: true, text: "private reasoning" },
        { text: '{"resolvedTitles":' }, { text: '["Hunter"]}' },
      ] } }],
      usageMetadata: { thoughtsTokenCount: 900, candidatesTokenCount: 12 },
    });
    const gateway = new GeminiGateway({
      upstream: new GeminiRestUpstream({ apiKey: "test-key", fetchImpl }),
      cacheManager: new CacheManager({ store }),
    });
    const input = { taskType: "alias_rescue", clientId: "reader", prompt: "hunter", cacheInput: "hunter" } as const;
    const warn = vi.spyOn(logger, "warn");
    try {
      expect(await gateway.generate(input)).toEqual({ ok: false, fallback: true, reason: "invalid_output" });
      expect(store.size()).toBe(0);
      expect(warn).toHaveBeenCalledWith("AI output limit reached", {
        taskType: "alias_rescue", limit: 2048, thoughts: 900, answer: 12,
      });
      expect(JSON.stringify(warn.mock.calls)).not.toContain("private reasoning");
      expect(await gateway.generate(input)).toMatchObject({
        ok: true, source: "live", data: { resolvedTitles: ["Hunter"] },
      });
      expect(store.size()).toBe(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("sends JSON schema config, API key header, and abort signal", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return {
        ok: true,
        status: 200,
        body: null,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: '{"term":"Murim","explanation":"Dunia persilatan."}' }] } }],
        }),
      } as unknown as Response;
    }) as unknown as typeof fetch;

    const upstream = new GeminiRestUpstream({ apiKey: "test-key", fetchImpl });
    const result = await upstream.generate({
      taskType: "term_glossary",
      model: "gemini-3.5-flash-lite",
      prompt: "jelaskan murim",
      maxOutputTokens: 512,
      timeoutMs: 6000,
      responseMimeType: "application/json",
      responseSchema: { type: "object", properties: { term: { type: "string" } } },
    });

    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toContain("gemini-3.5-flash-lite:generateContent");
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers["x-goog-api-key"]).toBe("test-key");
    expect(calls[0]?.init.redirect).toBe("error");
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
    const body = JSON.parse(String(calls[0]?.init.body)) as {
      generationConfig: Record<string, unknown>;
    };
    expect(body.generationConfig.responseMimeType).toBe("application/json");
    expect(body.generationConfig.responseSchema).toEqual({
      type: "object",
      properties: { term: { type: "string" } },
    });
    expect(body.generationConfig.maxOutputTokens).toBe(512);
    expect(body.generationConfig).not.toHaveProperty("thinkingConfig");
  });

  it("maps 429, timeout, and unavailable responses to upstream kinds", async () => {
    const make = (status: number) =>
      (async () =>
        ({
          ok: status >= 200 && status < 300,
          status,
          body: { cancel: async () => {} },
          json: async () => ({}),
        }) as unknown as Response) as unknown as typeof fetch;

    const base = {
      taskType: "vibe_search" as const,
      model: "gemini-3.5-flash-lite",
      prompt: "test",
      maxOutputTokens: 512,
      timeoutMs: 6000,
      responseMimeType: "application/json" as const,
      responseSchema: { type: "object" },
    };

    const rateLimited = await new GeminiRestUpstream({ apiKey: "k", fetchImpl: make(429) }).generate(base);
    expect(rateLimited).toEqual({ ok: false, kind: "rate_limited" });

    const unavailable = await new GeminiRestUpstream({ apiKey: "k", fetchImpl: make(503) }).generate(base);
    expect(unavailable).toEqual({ ok: false, kind: "unavailable" });

    const timeoutFetch = (async () => {
      const error = new Error("The operation was aborted due to timeout");
      error.name = "TimeoutError";
      throw error;
    }) as unknown as typeof fetch;
    const timeout = await new GeminiRestUpstream({ apiKey: "k", fetchImpl: timeoutFetch }).generate(base);
    expect(timeout).toEqual({ ok: false, kind: "timeout" });
  });

  it.each(["AIzaSyDummyKey123", "AQ.AbCdEf12345"])("defaults to AI Studio regardless of key prefix (%s)", (key) => {
    expect(resolveGeminiEndpoint(key, "gemini-3.8-flash")).toEqual({
      family: "ai-studio",
      url: "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent",
    });
    expect(resolveGeminiEndpoint(key, "gemini-3.8-flash", "auto").family).toBe("ai-studio");
    expect(resolveGeminiEndpoint(key, "gemini-3.8-flash", "ai-studio").family).toBe("ai-studio");
    expect(resolveGeminiEndpoint(key, "gemini-3.8-flash", "vertex-express").family).toBe("vertex-express");
  });

  it("accepts explicit endpoint overrides and treats invalid modes as auto", () => {
    expect(resolveGeminiEndpointMode(undefined, "vertex-express")).toBe("vertex-express");
    expect(resolveGeminiEndpointMode(undefined, "ai-studio")).toBe("ai-studio");
    expect(resolveGeminiEndpointMode(undefined, "invalid")).toBe("auto");
  });

  it.each([
    [undefined, "generativelanguage.googleapis.com/v1beta"],
    ["auto", "generativelanguage.googleapis.com/v1beta"],
    ["vertex-express", "aiplatform.googleapis.com/v1/publishers/google"],
  ])("routes AQ. requests with endpoint mode %s and keeps the key in the header", async (mode, base) => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"text":"OK"}' }] } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const apiKey = "AQ.UnitTestVertexExpressKey.999";
    vi.stubEnv("YOMIRRA_GEMINI_ENDPOINT_MODE", mode);
    const upstream = new GeminiRestUpstream({ apiKey, fetchImpl });
    vi.unstubAllEnvs();
    const result = await upstream.generate({
      taskType: "legacy_text",
      model: "gemini-3.5-flash-lite",
      prompt: "reply ok",
      maxOutputTokens: 64,
      timeoutMs: 6000,
      responseMimeType: "application/json",
      responseSchema: { type: "object" },
    });

    expect(result).toEqual({ ok: true, text: '{"text":"OK"}' });
    expect(calls[0]?.url).toBe(
      `https://${base}/models/gemini-3.5-flash-lite:generateContent`,
    );
    expect(calls[0]?.headers["x-goog-api-key"]).toBe(apiKey);
  });

  it("logs sanitized upstream diagnostics without leaking API keys or prompts", async () => {
    const warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const secretKey = "AQ.VerySecretVertexKeyValue.123456";
    const userPrompt = "my private comic plot clue";
    try {
      for (const status of [400, 401, 404, 429, 503]) {
        warnSpy.mockClear();
        const fetchImpl = (async () =>
          new Response(
            JSON.stringify({
              error: {
                code: status,
                status: status === 429 ? "RESOURCE_EXHAUSTED" : "INVALID_ARGUMENT",
                message: `Bad request with key ${secretKey} and AIzaFakeOtherKey1234567890 ?key=leak123`,
              },
            }),
            { status, headers: { "Content-Type": "application/json" } },
          )) as unknown as typeof fetch;

        const out = await new GeminiRestUpstream({ apiKey: secretKey, fetchImpl, endpointMode: "auto" }).generate({
          taskType: "vibe_search",
          model: "gemini-3.5-flash-lite",
          prompt: userPrompt,
          maxOutputTokens: 128,
          timeoutMs: 6000,
          responseMimeType: "application/json",
          responseSchema: { type: "object" },
        });
        expect(out.ok).toBe(false);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        const [msg, meta] = warnSpy.mock.calls[0]!;
        expect(msg).toBe("Gemini upstream request failed");
        expect(meta).toMatchObject({
          status,
          model: "gemini-3.5-flash-lite",
          endpointFamily: "ai-studio",
          taskType: "vibe_search",
          upstreamCode: status,
        });
        const serialized = JSON.stringify(warnSpy.mock.calls);
        expect(serialized).not.toContain(secretKey);
        expect(serialized).not.toContain("AIzaFakeOtherKey1234567890");
        expect(serialized).not.toContain("leak123");
        expect(serialized).not.toContain(userPrompt);
      }
    } finally {
      warnSpy.mockRestore();
    }
  });
});

describe("getGeminiGateway singleton guard", () => {
  it("can be reset for test isolation", async () => {
    vi.stubEnv("GEMINI_API_KEY", "");
    const { getGeminiGateway, resetGeminiGatewayForTesting } = await import("../gemini-gateway");
    resetGeminiGatewayForTesting();
    const gateway = getGeminiGateway();
    expect(gateway).toBeInstanceOf(GeminiGateway);
    resetGeminiGatewayForTesting();
    vi.unstubAllEnvs();
  });
});
