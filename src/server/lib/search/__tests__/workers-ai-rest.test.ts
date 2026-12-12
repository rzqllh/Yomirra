// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CatalogQueryItem,
  CatalogQueryResult,
} from "@/shared/catalog/catalog-query-engine";
import { extractDiscoverySearchIntent } from "@/shared/lib/search/discovery-intent";
import {
  buildWorkersAiRestUrl,
  clearSemanticModelCacheForTests,
  embedSemanticQuery,
  getSemanticModelStatus,
  l2Normalize,
  MAX_QUERY_CHARS,
  quantizeUnitVectorInt8,
  QUERY_CACHE_MAX,
  SEMANTIC_MAX_CONCURRENT,
  setSemanticEmbedderForTests,
  warmupSemanticModel,
} from "../semantic-model";
import {
  augmentCatalogResultWithSemanticRetrieval,
  clearSemanticIndexCacheForTests,
  setSemanticIndexForTests,
  type SemanticIndexData,
  type SemanticIndexEntry,
} from "../semantic-retrieval";

// This suite resets process-local guards between cases. Redis admission is covered in semantic-guards.test.ts.
vi.mock("@/server/lib/cache/redis", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/server/lib/cache/redis")>(),
  isRedisConfigured: false,
}));

const BGE_DIMS = 1024;

function basisVector1024(dimsMap: Record<number, number>): Float32Array {
  const vec = new Float32Array(BGE_DIMS);
  for (const [idx, val] of Object.entries(dimsMap)) {
    vec[Number(idx)] = val;
  }
  return l2Normalize(vec);
}

function buildBgeIndex(
  rows: Array<{ entry: SemanticIndexEntry; vec: Float32Array }>,
): SemanticIndexData {
  const vectors = new Int8Array(rows.length * BGE_DIMS);
  rows.forEach((row, idx) => {
    vectors.set(quantizeUnitVectorInt8(row.vec), idx * BGE_DIMS);
  });
  return {
    modelId: "@cf/baai/bge-m3",
    dims: BGE_DIMS,
    verifiedMetadataOnly: true,
    unverifiedSynopsisCount: 0,
    safeOnly: true,
    snapshotId: "snap-bge-test",
    entries: rows.map((r) => r.entry),
    vectors,
  };
}

function makeCatalogItem(
  workId: string,
  title: string,
  opts: {
    relevanceScore?: number;
    genres?: string[];
  } = {},
): CatalogQueryItem {
  return {
    workId,
    title,
    aliases: [],
    authors: [],
    format: "manhwa",
    status: "ongoing",
    contentRating: "safe",
    isNsfw: false,
    ...(opts.genres !== undefined ? { genres: opts.genres } : {}),
    popularScore: 100,
    latestChapterAt: "2026-12-01T00:00:00Z",
    chapterCount: 25,
    primaryBinding: {
      bindingId: `b:${workId}`,
      workId,
      sourceId: "komiku-ii",
      sourceMangaId: workId,
      confidence: "CONFIRMED",
      language: "id",
      isAvailable: true,
    },
    bindingConfidence: "CONFIRMED",
    bindings: [],
    isAvailable: true,
    availability: "available",
    ...(opts.relevanceScore !== undefined ? { relevanceScore: opts.relevanceScore } : {}),
  };
}

function emptyBaseResult(pageSize = 10): CatalogQueryResult {
  return {
    snapshotId: "snap-bge-test",
    items: [],
    facets: { genres: [], formats: [], statuses: [] },
    page: 1,
    pageSize,
    totalMatched: 0,
    hasNextPage: false,
    degradedSources: [],
    emptyReason: "no-matches",
    appliedQuery: {
      q: "test",
      sources: [],
      genres: [],
      genreMode: "and",
      excludedGenres: [],
      formats: [],
      statuses: [],
      languages: [],
      hideNsfw: true,
      sort: "relevance",
    },
  };
}

function okRestResponse(vec: ArrayLike<number>, promptTokens?: number): Response {
  return new Response(
    JSON.stringify({
      success: true,
      result: {
        data: [Array.from(vec)],
        ...(promptTokens !== undefined ? { usage: { prompt_tokens: promptTokens } } : {}),
      },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

describe("Cloudflare Workers AI REST integration (@cf/baai/bge-m3)", () => {
  beforeEach(() => {
    vi.stubEnv("YOMIRRA_SEMANTIC_MODEL_ENABLED", "yes");
    vi.stubEnv("YOMIRRA_SEMANTIC_PROVIDER", "workers-ai");
    vi.stubEnv("YOMIRRA_SEMANTIC_MODEL_ID", "@cf/baai/bge-m3");
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acct_test_123456");
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "test-cf-token-placeholder");
    clearSemanticModelCacheForTests();
    clearSemanticIndexCacheForTests();
    setSemanticEmbedderForTests(null);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    delete (globalThis as Record<symbol, unknown>)[Symbol.for("__cloudflare-context__")];
    clearSemanticModelCacheForTests();
    clearSemanticIndexCacheForTests();
    setSemanticEmbedderForTests(null);
  });

  it("validates strict Cloudflare endpoint URL construction and rejects traversal/unknown models", () => {
    const valid = buildWorkersAiRestUrl("acct_test_123456", "@cf/baai/bge-m3");
    expect(valid.toString()).toBe(
      "https://api.cloudflare.com/client/v4/accounts/acct_test_123456/ai/run/@cf/baai/bge-m3",
    );

    expect(() => buildWorkersAiRestUrl("../evil", "@cf/baai/bge-m3")).toThrow(/Invalid Cloudflare account ID/i);
    expect(() => buildWorkersAiRestUrl("acct?foo=bar", "@cf/baai/bge-m3")).toThrow(/Invalid Cloudflare account ID/i);
    expect(() => buildWorkersAiRestUrl("acct_test_123456", "Xenova/multilingual-e5-small")).toThrow(
      /Unsupported Workers AI model/i,
    );
    expect(() => buildWorkersAiRestUrl("acct_test_123456", "@cf/unknown/model")).toThrow(
      /Unsupported Workers AI model/i,
    );
  });

  it("embeds 1024-d query via HTTPS REST with redirect: error, Signal, query truncation, and CF_API_TOKEN fallback", async () => {
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "");
    vi.stubEnv("CF_API_TOKEN", "test-cf-fallback-token");

    const targetVec = basisVector1024({ 0: 1 });
    const fetchSpy = vi.fn<(...args: Parameters<typeof fetch>) => Promise<Response>>(async () =>
      okRestResponse(targetVec, 42),
    );
    vi.stubGlobal("fetch", fetchSpy);

    const warmup = await warmupSemanticModel();
    expect(warmup).toEqual({ ready: true, loadMs: 0 });

    const oversized = "petualangan sihir ".repeat(60);
    const outcome = await embedSemanticQuery(oversized);

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.vector.length).toBe(BGE_DIMS);
    expect(outcome.cacheHit).toBe(false);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [calledUrl, init] = fetchSpy.mock.calls[0]!;
    expect(calledUrl).toBe(
      "https://api.cloudflare.com/client/v4/accounts/acct_test_123456/ai/run/@cf/baai/bge-m3",
    );
    expect(init?.method).toBe("POST");
    expect(init?.redirect).toBe("error");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect((init?.headers as Record<string, string>)?.Authorization).toBe("Bearer test-cf-fallback-token");
    const sentBody = JSON.parse(String(init?.body)) as { text: string[] };
    expect(sentBody.text).toHaveLength(1);
    expect(sentBody.text[0]!.length).toBeLessThanOrEqual(MAX_QUERY_CHARS);

    // Cache hit should avoid network call
    const cached = await embedSemanticQuery(oversized);
    expect(cached.ok).toBe(true);
    if (cached.ok) expect(cached.cacheHit).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const status = getSemanticModelStatus();
    expect(status.restConfigured).toBe(true);
    expect(status.dailyRequestsCount).toBe(1);
    expect(status.dailyNeuronsUsed).toBeGreaterThan(0);
  });

  it("evicts oldest entries when bounded query cache exceeds QUERY_CACHE_MAX", async () => {
    vi.stubEnv("YOMIRRA_SEMANTIC_RPM_LIMIT", "1000");
    const vec = basisVector1024({ 3: 1 });
    const fetchSpy = vi.fn(async () => okRestResponse(vec));
    vi.stubGlobal("fetch", fetchSpy);

    for (let i = 0; i < QUERY_CACHE_MAX + 5; i += 1) {
      const res = await embedSemanticQuery(`unique semantic query ${i}`);
      expect(res.ok).toBe(true);
    }
    expect(getSemanticModelStatus().cacheSize).toBe(QUERY_CACHE_MAX);
    expect(fetchSpy).toHaveBeenCalledTimes(QUERY_CACHE_MAX + 5);

    // Query 0 was evicted; querying it again triggers a fetch
    await embedSemanticQuery("unique semantic query 0");
    expect(fetchSpy).toHaveBeenCalledTimes(QUERY_CACHE_MAX + 6);
  });

  it("fails closed on redirect error, malformed JSON, non-finite elements, and 384-d mismatch without breaking retrieval", async () => {
    const base = emptyBaseResult(5);
    const index = buildBgeIndex(
      Array.from({ length: 18 }, (_, i) => ({
        entry: {
          workId: `w:${i}`,
          format: "manhwa",
          status: "ongoing",
          contentRating: "safe",
          isNsfw: false,
          taxonomyKnown: true,
          genreIds: ["action"],
          hasAvailableBinding: true,
          sources: ["komiku-ii"],
          bindings: [{ sourceId: "komiku-ii", isAvailable: true }],
          languages: ["id"],
        },
        vec: basisVector1024({ [i + 1]: 1 }),
      })),
    );
    setSemanticIndexForTests(index);

    // 1) Wrong dimension (384 instead of 1024)
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ success: true, result: { data: [Array.from({ length: 384 }, () => 0.1)] } }), {
          status: 200,
        }),
      ),
    );
    const dimErr = await augmentCatalogResultWithSemanticRetrieval({
      rawQuery: "action fantasy",
      catalogRequest: { hideNsfw: true, page: 1, pageSize: 5 },
      baseResult: base,
      hydrateWorkIds: async () => ({ available: true, items: [] }),
    });
    expect(dimErr.semantic.applied).toBe(false);
    expect(dimErr.semantic.reason).toBe("runtime-error");
    expect(dimErr.result).toEqual(base);

    // 2) Malformed JSON body
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{not-json", { status: 200 })));
    const jsonErr = await embedSemanticQuery("malformed json probe");
    expect(jsonErr).toMatchObject({ ok: false, reason: "runtime-error" });

    // 3) Non-finite / NaN vector values or success=false
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            success: true,
            result: { data: [[null, ...Array.from({ length: BGE_DIMS - 1 }, () => 0.1)]] },
          }),
          { status: 200 },
        ),
      ),
    );
    const nanErr = await embedSemanticQuery("nan element probe");
    expect(nanErr).toMatchObject({ ok: false, reason: "runtime-error" });

    // 4) Redirect error (fetch rejects when redirect: "error" encounters 3xx) -> trips circuit cooldown
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("redirect mode is set to error"))));
    const redirectErr = await embedSemanticQuery("redirect probe");
    expect(redirectErr).toMatchObject({ ok: false, reason: "runtime-error" });
    expect(getSemanticModelStatus().circuitOpen).toBe(true);
    expect(getSemanticModelStatus().lastCircuitReason).toBe("network-error");
  });

  it("handles HTTP 429 quota exhaustion with circuit cooldown and auto-recovery while serving cached queries", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-05T10:00:00Z"));
    vi.stubEnv("YOMIRRA_SEMANTIC_CIRCUIT_COOLDOWN_MS", "5000");

    const vec = basisVector1024({ 7: 1 });
    const fetchSpy = vi
      .fn<(...args: Parameters<typeof fetch>) => Promise<Response>>()
      .mockResolvedValueOnce(okRestResponse(vec))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: false, errors: [{ message: "Rate limit" }] }), {
          status: 429,
          headers: { "Retry-After": "6" },
        }),
      )
      .mockResolvedValueOnce(okRestResponse(vec));
    vi.stubGlobal("fetch", fetchSpy);

    // Warm cache on query A
    const first = await embedSemanticQuery("cached query alpha");
    expect(first.ok).toBe(true);

    // Query B hits 429 -> quota-exhausted + circuit opens
    const exhausted = await embedSemanticQuery("uncached query beta");
    expect(exhausted).toMatchObject({ ok: false, reason: "quota-exhausted" });
    expect(getSemanticModelStatus().circuitOpen).toBe(true);
    expect(getSemanticModelStatus().lastCircuitReason).toBe("http-429");

    // Query C during cooldown -> blocked locally with circuit-open (no fetch)
    const duringCooldown = await embedSemanticQuery("uncached query gamma");
    expect(duringCooldown).toMatchObject({ ok: false, reason: "circuit-open" });
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    // Cached query A still works during cooldown
    const cachedDuringCooldown = await embedSemanticQuery("cached query alpha");
    expect(cachedDuringCooldown.ok).toBe(true);
    if (cachedDuringCooldown.ok) expect(cachedDuringCooldown.cacheHit).toBe(true);

    // Advance past Retry-After (6000ms) -> circuit recovers
    vi.advanceTimersByTime(6100);
    const recovered = await embedSemanticQuery("uncached query gamma");
    expect(recovered.ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it("enforces per-minute rate limit, daily Neuron budget ceiling, and SEMANTIC_MAX_CONCURRENT=4", async () => {
    const vec = basisVector1024({ 2: 1 });

    // 1) RPM limit
    vi.stubEnv("YOMIRRA_SEMANTIC_RPM_LIMIT", "2");
    const rpmFetch = vi.fn(async () => okRestResponse(vec));
    vi.stubGlobal("fetch", rpmFetch);
    expect((await embedSemanticQuery("rpm query 1")).ok).toBe(true);
    expect((await embedSemanticQuery("rpm query 2")).ok).toBe(true);
    expect(await embedSemanticQuery("rpm query 3")).toMatchObject({ ok: false, reason: "rate-limited" });
    expect(rpmFetch).toHaveBeenCalledTimes(2);

    // 2) Daily Neuron budget ceiling
    clearSemanticModelCacheForTests();
    vi.stubEnv("YOMIRRA_SEMANTIC_RPM_LIMIT", "60");
    vi.stubEnv("YOMIRRA_SEMANTIC_DAILY_NEURON_BUDGET", "0.02");
    const budgetFetch = vi.fn(async () => okRestResponse(vec));
    vi.stubGlobal("fetch", budgetFetch);
    const overBudget = await embedSemanticQuery("x".repeat(200)); // ~67 tokens * 1075/1M = ~0.072 neurons > 0.02
    expect(overBudget).toMatchObject({ ok: false, reason: "budget-exceeded" });
    expect(budgetFetch).toHaveBeenCalledTimes(0);

    // 3) Concurrency cap (SEMANTIC_MAX_CONCURRENT = 4)
    clearSemanticModelCacheForTests();
    vi.stubEnv("YOMIRRA_SEMANTIC_DAILY_NEURON_BUDGET", "8000");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const concFetch = vi.fn(async () => {
      await gate;
      return okRestResponse(vec);
    });
    vi.stubGlobal("fetch", concFetch);

    const pending = Array.from({ length: 6 }, (_, i) => embedSemanticQuery(`concurrent probe ${i}`));
    await Promise.resolve();
    release();
    const outcomes = await Promise.all(pending);
    expect(outcomes.filter((o) => o.ok)).toHaveLength(SEMANTIC_MAX_CONCURRENT);
    expect(outcomes.filter((o) => !o.ok && o.reason === "concurrency-limit")).toHaveLength(2);
  });

  it("degrades gracefully when credentials are missing or upstream returns 5xx", async () => {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "");
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "");
    vi.stubEnv("CF_API_TOKEN", "");

    const missing = await embedSemanticQuery("missing creds query");
    expect(missing).toMatchObject({ ok: false, reason: "credentials-missing" });

    // Restore creds and test 503 circuit breaker
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acct_test_123456");
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "test-cf-token-placeholder");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Service Unavailable", { status: 503 })),
    );
    const err503 = await embedSemanticQuery("upstream 503 probe");
    expect(err503).toMatchObject({ ok: false, reason: "runtime-error" });
    expect(getSemanticModelStatus().circuitOpen).toBe(true);
    expect(getSemanticModelStatus().lastCircuitReason).toBe("http-503");
  });

  it("enforces negation (tanpa harem / bukan isekai), Q13 unknown exclusion, NSFW block, and Solo Leveling literal pin with bge-m3", async () => {
    const qVec = basisVector1024({ 0: 1 });
    const index = buildBgeIndex([
      {
        // High semantic match BUT has harem (must be excluded by negation)
        entry: {
          workId: "w:harem-trap",
          format: "manhwa",
          status: "ongoing",
          contentRating: "safe",
          isNsfw: false,
          taxonomyKnown: true,
          genreIds: ["action", "harem"],
          hasAvailableBinding: true,
          sources: ["komiku-ii"],
          bindings: [{ sourceId: "komiku-ii", isAvailable: true }],
          languages: ["id"],
        },
        vec: basisVector1024({ 0: 1 }),
      },
      {
        // High semantic match BUT taxonomyKnown: false (must be excluded by Q13)
        entry: {
          workId: "w:q13-unknown",
          format: "manhwa",
          status: "ongoing",
          contentRating: "safe",
          isNsfw: false,
          taxonomyKnown: false,
          genreIds: [],
          hasAvailableBinding: true,
          sources: ["komiku-ii"],
          bindings: [{ sourceId: "komiku-ii", isAvailable: true }],
          languages: ["id"],
        },
        vec: basisVector1024({ 0: 1 }),
      },
      {
        // High semantic match BUT NSFW (must be excluded)
        entry: {
          workId: "w:nsfw-trap",
          format: "manhwa",
          status: "ongoing",
          contentRating: "erotica",
          isNsfw: true,
          taxonomyKnown: true,
          genreIds: ["action"],
          hasAvailableBinding: true,
          sources: ["komiku-ii"],
          bindings: [{ sourceId: "komiku-ii", isAvailable: true }],
          languages: ["id"],
        },
        vec: basisVector1024({ 0: 1 }),
      },
      {
        // Valid safe action without harem
        entry: {
          workId: "w:valid-action",
          format: "manhwa",
          status: "ongoing",
          contentRating: "safe",
          isNsfw: false,
          taxonomyKnown: true,
          genreIds: ["action", "fantasy"],
          hasAvailableBinding: true,
          sources: ["komiku-ii"],
          bindings: [{ sourceId: "komiku-ii", isAvailable: true }],
          languages: ["id"],
        },
        vec: basisVector1024({ 0: 0.9, 1: 0.43 }),
      },
      ...Array.from({ length: 18 }, (_, i) => ({
        entry: {
          workId: `w:bg-${i}`,
          format: "manhwa",
          status: "ongoing",
          contentRating: "safe",
          isNsfw: false,
          taxonomyKnown: true,
          genreIds: ["comedy"],
          hasAvailableBinding: true,
          sources: ["komiku-ii"],
          bindings: [{ sourceId: "komiku-ii", isAvailable: true }],
          languages: ["id"],
        },
        vec: basisVector1024({ [(i % 20) + 10]: 1 }),
      })),
    ]);
    setSemanticIndexForTests(index);
    vi.stubGlobal("fetch", vi.fn(async () => okRestResponse(qVec)));

    const rawQuery = "komik action tanpa harem";
    const intent = extractDiscoverySearchIntent(rawQuery, { hideNsfw: true });
    expect(intent.excludedGenres).toContain("Harem");

    const negResult = await augmentCatalogResultWithSemanticRetrieval({
      rawQuery,
      catalogRequest: {
        hideNsfw: true,
        excludedGenres: intent.excludedGenres,
        page: 1,
        pageSize: 5,
      },
      baseResult: emptyBaseResult(5),
      hydrateWorkIds: async (ids) => ({
        available: true,
        items: ids.map((id) => makeCatalogItem(id, `Title ${id}`, { genres: ["Action", "Fantasy"] })),
      }),
    });

    expect(negResult.semantic.applied).toBe(true);
    expect(negResult.result.items[0]?.workId).toBe("w:valid-action");
    expect(negResult.result.items.map((i) => i.workId)).not.toContain("w:harem-trap");
    expect(negResult.result.items.map((i) => i.workId)).not.toContain("w:q13-unknown");
    expect(negResult.result.items.map((i) => i.workId)).not.toContain("w:nsfw-trap");

    // Also verify "bukan isekai" negation extraction + exclusion
    const isekaiIntent = extractDiscoverySearchIntent("fantasi petualangan bukan isekai", { hideNsfw: true });
    expect(isekaiIntent.excludedGenres).toContain("Isekai");

    // Exact literal pin preservation (Solo Leveling stays #1)
    const baseWithPin: CatalogQueryResult = {
      ...emptyBaseResult(5),
      items: [makeCatalogItem("mangabaka:3397", "Solo Leveling", { relevanceScore: 1.0, genres: ["Action"] })],
      totalMatched: 1,
      emptyReason: null,
    };
    const pinResult = await augmentCatalogResultWithSemanticRetrieval({
      rawQuery: "Solo Leveling",
      catalogRequest: { q: "Solo Leveling", hideNsfw: true, page: 1, pageSize: 5 },
      baseResult: baseWithPin,
      hydrateWorkIds: async (ids) => ({
        available: true,
        items: ids.map((id) => makeCatalogItem(id, `Title ${id}`, { genres: ["Action"] })),
      }),
    });
    expect(pinResult.result.items[0]?.workId).toBe("mangabaka:3397");
    expect(pinResult.result.items[0]?.title).toBe("Solo Leveling");
  });
});
