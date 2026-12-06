// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CatalogQueryItem,
  CatalogQueryResult,
} from "@/shared/catalog/catalog-query-engine";
import {
  clearSemanticModelCacheForTests,
  embedSemanticQuery,
  getSemanticExtractor,
  getSemanticModelStatus,
  l2Normalize,
  quantizeUnitVectorInt8,
  resolveSemanticCacheDir,
  SEMANTIC_MODEL_DIMS,
  setSemanticEmbedderForTests,
} from "../semantic-model";
import {
  augmentCatalogResultWithSemanticRetrieval,
  clearSemanticIndexCacheForTests,
  distillSemanticQuery,
  setSemanticIndexForTests,
  type SemanticIndexData,
  type SemanticIndexEntry,
} from "../semantic-retrieval";

function basisVector(dimsMap: Record<number, number>): Float32Array {
  const vec = new Float32Array(SEMANTIC_MODEL_DIMS);
  for (const [idx, val] of Object.entries(dimsMap)) {
    vec[Number(idx)] = val;
  }
  return l2Normalize(vec);
}

function buildTestIndex(
  rows: Array<{ entry: SemanticIndexEntry; vec: Float32Array }>,
): SemanticIndexData {
  const vectors = new Int8Array(rows.length * SEMANTIC_MODEL_DIMS);
  rows.forEach((row, idx) => {
    const q = quantizeUnitVectorInt8(row.vec);
    vectors.set(q, idx * SEMANTIC_MODEL_DIMS);
  });
  return {
    modelId: "test-e5-small",
    dims: SEMANTIC_MODEL_DIMS,
    verifiedMetadataOnly: true,
    unverifiedSynopsisCount: 0,
    safeOnly: true,
    snapshotId: "snap-test-1",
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
    isNsfw?: boolean;
    contentRating?: CatalogQueryItem["contentRating"];
    format?: string;
    status?: string;
    isAvailable?: boolean;
  } = {},
): CatalogQueryItem {
  return {
    workId,
    title,
    aliases: [],
    authors: [],
    format: opts.format ?? "manhwa",
    status: opts.status ?? "ongoing",
    contentRating: opts.contentRating ?? "safe",
    isNsfw: opts.isNsfw ?? false,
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
      isAvailable: opts.isAvailable ?? true,
    },
    bindingConfidence: "CONFIRMED",
    bindings: [],
    isAvailable: opts.isAvailable ?? true,
    availability: (opts.isAvailable ?? true) ? "available" : "unavailable",
    ...(opts.relevanceScore !== undefined ? { relevanceScore: opts.relevanceScore } : {}),
  };
}

function emptyBaseResult(pageSize = 24): CatalogQueryResult {
  return {
    snapshotId: "snap-test-1",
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

describe("semantic-retrieval (hybrid RRF + pre-filter + exact pinning + fallback)", () => {
  beforeEach(() => {
    vi.stubEnv("YOMIRRA_SEMANTIC_MODEL_ENABLED", "yes");
    clearSemanticIndexCacheForTests();
    setSemanticEmbedderForTests(null);
  });

  afterEach(() => {
    delete (globalThis as Record<symbol, unknown>)[Symbol.for("__cloudflare-context__")];
    vi.unstubAllEnvs();
    clearSemanticIndexCacheForTests();
    clearSemanticModelCacheForTests();
    setSemanticEmbedderForTests(null);
  });

  it("enforces Q13 unknown exclusion, negated genre, format/source/availability, and NSFW guard BEFORE scoring", async () => {
    const queryVec = basisVector({ 0: 0.92, 1: 0.39 });
    // Distractor works that align almost 1.0 with queryVec MUST be pre-filtered out
    const index = buildTestIndex([
      {
        entry: {
          workId: "w:nsfw",
          format: "manhwa",
          status: "ongoing",
          contentRating: "erotica",
          isNsfw: true,
          taxonomyKnown: true,
          genreIds: ["comedy", "school"],
          hasAvailableBinding: true,
          sources: ["komiku-ii"],
          bindings: [{ sourceId: "komiku-ii", isAvailable: true }],
          languages: ["id"],
        },
        vec: basisVector({ 0: 0.99, 1: 0.14 }),
      },
      {
        entry: {
          workId: "w:unknown-tax",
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
        vec: basisVector({ 0: 0.98, 1: 0.2 }),
      },
      {
        entry: {
          workId: "w:harem-excluded",
          format: "manhwa",
          status: "ongoing",
          contentRating: "safe",
          isNsfw: false,
          taxonomyKnown: true,
          genreIds: ["comedy", "harem", "school"],
          hasAvailableBinding: true,
          sources: ["komiku-ii"],
          bindings: [{ sourceId: "komiku-ii", isAvailable: true }],
          languages: ["id"],
        },
        vec: basisVector({ 0: 0.97, 1: 0.24 }),
      },
      {
        entry: {
          workId: "w:wrong-format",
          format: "manga",
          status: "ongoing",
          contentRating: "safe",
          isNsfw: false,
          taxonomyKnown: true,
          genreIds: ["comedy", "school"],
          hasAvailableBinding: true,
          sources: ["komiku-ii"],
          bindings: [{ sourceId: "komiku-ii", isAvailable: true }],
          languages: ["id"],
        },
        vec: basisVector({ 0: 0.96, 1: 0.28 }),
      },
      {
        entry: {
          workId: "w:unavailable-on-komiku",
          format: "manhwa",
          status: "ongoing",
          contentRating: "safe",
          isNsfw: false,
          taxonomyKnown: true,
          genreIds: ["comedy", "school"],
          hasAvailableBinding: true,
          sources: ["komiku-ii", "mangadex"],
          bindings: [
            { sourceId: "komiku-ii", isAvailable: false },
            { sourceId: "mangadex", isAvailable: true },
          ],
          languages: ["id"],
        },
        vec: basisVector({ 0: 0.95, 1: 0.31 }),
      },
      {
        entry: {
          workId: "w:eligible",
          format: "manhwa",
          status: "ongoing",
          contentRating: "safe",
          isNsfw: false,
          taxonomyKnown: true,
          genreIds: ["comedy", "school"],
          hasAvailableBinding: true,
          sources: ["komiku-ii"],
          bindings: [{ sourceId: "komiku-ii", isAvailable: true }],
          languages: ["id"],
        },
        vec: queryVec,
      },
    ]);

    setSemanticIndexForTests(index);
    setSemanticEmbedderForTests(async () => queryVec);

    const hydratedRequests: string[][] = [];
    const { result, semantic } = await augmentCatalogResultWithSemanticRetrieval({
      rawQuery: "funny school comedy manhwa without harem",
      catalogRequest: {
        formats: ["manhwa"],
        genres: ["comedy"],
        excludedGenres: ["harem"],
        sources: ["komiku-ii"],
        onlyAvailable: true,
        hideNsfw: true,
      },
      baseResult: emptyBaseResult(),
      hydrateWorkIds: async (ids) => {
        hydratedRequests.push([...ids]);
        return {
          available: true,
          items: ids.map((id) => makeCatalogItem(id, "Eligible School Comedy", { genres: ["Comedy", "School"] })),
        };
      },
    });

    expect(semantic.applied).toBe(true);
    expect(semantic.eligibleCount).toBe(1);
    expect(hydratedRequests).toEqual([["w:eligible"]]);
    expect(result.items.map((i) => i.workId)).toEqual(["w:eligible"]);
    expect(result.emptyReason).toBeNull();
  });

  it("pins exact lexical title matches strictly before semantic neighbors (exactTitleMRR = 1.0)", async () => {
    const queryVec = basisVector({ 0: 1 });
    const semBestVec = basisVector({ 0: 1 });
    const weakVec = basisVector({ 0: 0.85, 1: 0.52 });

    setSemanticIndexForTests(
      buildTestIndex([
        {
          entry: {
            workId: "w:semantic-neighbor",
            format: "manhwa",
            status: "ongoing",
            contentRating: "safe",
            isNsfw: false,
            taxonomyKnown: true,
            genreIds: ["action", "fantasy"],
            hasAvailableBinding: true,
            sources: ["asurascans"],
            languages: ["en"],
          },
          vec: semBestVec,
        },
        {
          entry: {
            workId: "w:exact-title",
            format: "manhwa",
            status: "completed",
            contentRating: "safe",
            isNsfw: false,
            taxonomyKnown: false,
            genreIds: [],
            hasAvailableBinding: false,
            sources: [],
            languages: [],
          },
          vec: weakVec,
        },
      ]),
    );
    setSemanticEmbedderForTests(async () => queryVec);

    const base: CatalogQueryResult = {
      ...emptyBaseResult(),
      emptyReason: null,
      totalMatched: 2,
      items: [
        makeCatalogItem("w:exact-title", "Solo Leveling", { relevanceScore: 1.0 }),
        makeCatalogItem("w:partial-match", "Solo Side Story", { relevanceScore: 0.78 }),
      ],
    };

    const { result, semantic } = await augmentCatalogResultWithSemanticRetrieval({
      rawQuery: "Solo Leveling",
      catalogRequest: { q: "Solo Leveling", hideNsfw: true },
      baseResult: base,
      hydrateWorkIds: async (ids) => ({
        available: true,
        items: ids.map((id) => makeCatalogItem(id, "Max-Level Newbie")),
      }),
    });

    expect(semantic.applied).toBe(true);
    expect(result.items[0].workId).toBe("w:exact-title");
    expect(result.items.map((i) => i.workId)).toContain("w:semantic-neighbor");
  });

  it("abstains on low-confidence or obfuscated noise queries and leaves baseResult untouched", async () => {
    const rows = Array.from({ length: 20 }, (_, i) => ({
      entry: {
        workId: `w:${i}`,
        format: "manga",
        status: "ongoing",
        contentRating: "safe",
        isNsfw: false,
        taxonomyKnown: false,
        genreIds: [],
        hasAvailableBinding: false,
        sources: [],
        languages: [],
      },
      // Orthogonal on dim 0..19 -> cosine similarity ~ 0 against query axis 30
      vec: basisVector({ [i % 15]: 1 }),
    }));
    setSemanticIndexForTests(buildTestIndex(rows));
    setSemanticEmbedderForTests(async () => basisVector({ 40: 1 }));

    const base = emptyBaseResult();
    const offTopic = await augmentCatalogResultWithSemanticRetrieval({
      rawQuery: "cuaca jakarta besok pagi",
      catalogRequest: { q: "cuaca jakarta besok pagi" },
      baseResult: base,
      hydrateWorkIds: async () => {
        throw new Error("Should never hydrate when abstaining");
      },
    });
    expect(offTopic.semantic.applied).toBe(false);
    expect(offTopic.semantic.abstained).toBe(true);
    expect(offTopic.result).toBe(base);

    const noise = await augmentCatalogResultWithSemanticRetrieval({
      rawQuery: "zxqvbnm 998877",
      catalogRequest: { q: "zxqvbnm 998877" },
      baseResult: base,
      hydrateWorkIds: async () => {
        throw new Error("Should never call embedder or hydrate for consonant-smash noise");
      },
    });
    expect(noise.semantic.applied).toBe(false);
    expect(noise.semantic.abstained).toBe(true);
    expect(noise.semantic.reason).toBe("abstained-noise");
  });

  it("falls back deterministically when disabled, timed out, or hydration fails", async () => {
    const base = emptyBaseResult();
    vi.stubEnv("YOMIRRA_SEMANTIC_MODEL_ENABLED", "no");
    const disabledRes = await augmentCatalogResultWithSemanticRetrieval({
      rawQuery: "fantasy magic",
      catalogRequest: { q: "fantasy magic" },
      baseResult: base,
      hydrateWorkIds: async () => ({ available: true, items: [] }),
    });
    expect(disabledRes.semantic.enabled).toBe(false);
    expect(disabledRes.semantic.applied).toBe(false);
    expect(disabledRes.result).toBe(base);

    vi.stubEnv("YOMIRRA_SEMANTIC_MODEL_ENABLED", "yes");
    const queryVec = basisVector({ 0: 1 });
    setSemanticIndexForTests(
      buildTestIndex([
        {
          entry: {
            workId: "w:ok",
            format: "manga",
            status: "ongoing",
            contentRating: "safe",
            isNsfw: false,
            taxonomyKnown: false,
            genreIds: [],
            hasAvailableBinding: false,
            sources: [],
            languages: [],
          },
          vec: queryVec,
        },
      ]),
    );
    setSemanticEmbedderForTests(
      () => new Promise<Float32Array>((resolve) => setTimeout(() => resolve(queryVec), 120)),
    );
    const timeoutRes = await augmentCatalogResultWithSemanticRetrieval({
      rawQuery: "fantasy magic",
      catalogRequest: { q: "fantasy magic" },
      baseResult: base,
      timeoutMs: 15,
      hydrateWorkIds: async () => ({ available: true, items: [] }),
    });
    expect(timeoutRes.semantic.applied).toBe(false);
    expect(timeoutRes.semantic.reason).toBe("timeout");
    expect(timeoutRes.result).toBe(base);

    setSemanticEmbedderForTests(async () => queryVec);
    const hydraFailRes = await augmentCatalogResultWithSemanticRetrieval({
      rawQuery: "fantasy magic",
      catalogRequest: { q: "fantasy magic" },
      baseResult: base,
      hydrateWorkIds: async () => ({ available: false, reason: "provider-error" }),
    });
    expect(hydraFailRes.semantic.applied).toBe(false);
    expect(hydraFailRes.semantic.reason).toBe("hydration-unavailable:provider-error");
    expect(hydraFailRes.result).toBe(base);
  });

  it("computes background-corpus zScore under homogeneous source filters and applies hardConstraintRequest without soft NL starvation", async () => {
    const queryVec = basisVector({ 0: 1 });
    // Build >=16 background works where most (14) are unrelated other-source noise and 2 match
    // a homogeneous target source (`shinigami`) cleanly against the full safe background.
    const rows: Array<{ entry: SemanticIndexEntry; vec: Float32Array }> = [
      {
        entry: {
          workId: "w:target-1",
          format: "manhwa",
          status: "ongoing",
          contentRating: "safe",
          isNsfw: false,
          taxonomyKnown: true,
          genreIds: ["action", "martial-arts"],
          hasAvailableBinding: true,
          sources: ["shinigami"],
          bindings: [{ sourceId: "shinigami", isAvailable: true }],
          languages: ["id"],
        },
        vec: basisVector({ 0: 0.81, 1: 0.58 }),
      },
      {
        entry: {
          workId: "w:target-blocked-neg",
          format: "manhwa",
          status: "ongoing",
          contentRating: "safe",
          isNsfw: false,
          taxonomyKnown: true,
          genreIds: ["action", "harem"],
          hasAvailableBinding: true,
          sources: ["shinigami"],
          bindings: [{ sourceId: "shinigami", isAvailable: true }],
          languages: ["id"],
        },
        vec: basisVector({ 0: 0.99, 1: 0.14 }),
      },
      ...Array.from({ length: 32 }, (_, idx) => ({
        entry: {
          workId: `w:bg-${idx}`,
          format: "manga",
          status: "ongoing",
          contentRating: "safe",
          isNsfw: false,
          taxonomyKnown: false,
          genreIds: [],
          hasAvailableBinding: true,
          sources: ["mangadex"],
          bindings: [{ sourceId: "mangadex", isAvailable: true }],
          languages: ["en"],
        },
        vec: basisVector({ [(idx % 12) + 2]: 1 }),
      })),
    ];

    setSemanticIndexForTests(buildTestIndex(rows));
    setSemanticEmbedderForTests(async () => queryVec);

    const hydrated: string[][] = [];
    const { result, semantic } = await augmentCatalogResultWithSemanticRetrieval({
      rawQuery: "pendekar silat fantasy shinigami",
      catalogRequest: {
        sources: ["shinigami"],
        genres: ["fantasy", "comedy"], // Soft NL hints that would starve w:target-1 if used as hard prefilter
        excludedGenres: ["harem"],
        hideNsfw: true,
      },
      hardConstraintRequest: {
        sources: ["shinigami"],
        excludedGenres: ["harem"],
        hideNsfw: true,
      },
      baseResult: emptyBaseResult(),
      hydrateWorkIds: async (ids) => {
        hydrated.push([...ids]);
        return {
          available: true,
          items: ids.map((id) => makeCatalogItem(id, "Nano Machine", { genres: ["Action", "Martial Arts"] })),
        };
      },
    });

    expect(semantic.applied).toBe(true);
    expect(semantic.abstained).toBe(false);
    expect(semantic.eligibleCount).toBe(1);
    expect(semantic.zScore).toBeGreaterThan(2.7);
    expect(hydrated).toEqual([["w:target-1"]]);
    expect(result.items.map((i) => i.workId)).toEqual(["w:target-1"]);
  });

  it("applies bounded softIntentHints without starving partial hits or inflating off-topic raw abstention", async () => {
    const baseVec = basisVector({ 0: 0.85, 1: 0.52 });
    const rows = [
      {
        // Slightly lower raw cosine (0.83) than generic neighbor, but matches verified horror+manga hints
        entry: {
          workId: "w:mieruko-match",
          format: "manga",
          status: "ongoing",
          contentRating: "safe",
          isNsfw: false,
          taxonomyKnown: true,
          genreIds: ["horror", "comedy"],
          hasAvailableBinding: true,
          sources: ["mangadex"],
          bindings: [{ sourceId: "mangadex", isAvailable: true }],
          languages: ["en"],
        },
        vec: basisVector({ 0: 0.83, 1: 0.55 }),
      },
      {
        // Slightly higher raw cosine (0.85), no genre/format match
        entry: {
          workId: "w:partial-no-hint",
          format: "manhwa",
          status: "ongoing",
          contentRating: "safe",
          isNsfw: false,
          taxonomyKnown: true,
          genreIds: ["action"],
          hasAvailableBinding: true,
          sources: ["mangadex"],
          bindings: [{ sourceId: "mangadex", isAvailable: true }],
          languages: ["en"],
        },
        vec: baseVec,
      },
      {
        // Q13 unknown taxonomy should NOT receive soft genre hint boost even if genreIds has noise
        entry: {
          workId: "w:q13-unknown",
          format: "manga",
          status: "ongoing",
          contentRating: "safe",
          isNsfw: false,
          taxonomyKnown: false,
          genreIds: ["horror"],
          hasAvailableBinding: true,
          sources: ["mangadex"],
          bindings: [{ sourceId: "mangadex", isAvailable: true }],
          languages: ["en"],
        },
        vec: basisVector({ 0: 0.84, 1: 0.54 }),
      },
      {
        // Explicit NSFW must still be blocked by hardConstraintRequest
        entry: {
          workId: "w:nsfw-blocked",
          format: "manga",
          status: "ongoing",
          contentRating: "erotica",
          isNsfw: true,
          taxonomyKnown: true,
          genreIds: ["horror"],
          hasAvailableBinding: true,
          sources: ["mangadex"],
          bindings: [{ sourceId: "mangadex", isAvailable: true }],
          languages: ["en"],
        },
        vec: basisVector({ 0: 0.99, 1: 0.14 }),
      },
      ...Array.from({ length: 24 }, (_, idx) => ({
        entry: {
          workId: `w:bg-soft-${idx}`,
          format: "manga",
          status: "ongoing",
          contentRating: "safe",
          isNsfw: false,
          taxonomyKnown: true,
          genreIds: ["horror"],
          hasAvailableBinding: true,
          sources: ["mangadex"],
          bindings: [{ sourceId: "mangadex", isAvailable: true }],
          languages: ["en"],
        },
        vec: basisVector({ [(idx % 12) + 4]: 1 }),
      })),
    ];

    setSemanticIndexForTests(buildTestIndex(rows));
    setSemanticEmbedderForTests(async () => basisVector({ 0: 1 }));

    const resMatched = await augmentCatalogResultWithSemanticRetrieval({
      rawQuery: "manga horor komedi gadis melihat hantu",
      catalogRequest: { genres: ["horror"], formats: ["manga"], hideNsfw: true, page: 1, pageSize: 5 },
      hardConstraintRequest: { hideNsfw: true, page: 1, pageSize: 5 },
      softIntentHints: { genres: ["horror"], formats: ["manga"] },
      baseResult: emptyBaseResult(5),
      hydrateWorkIds: async (ids) => ({
        available: true,
        items: ids.map((id) =>
          makeCatalogItem(id, id, {
            format: id === "w:partial-no-hint" ? "manhwa" : "manga",
            genres: id === "w:q13-unknown" ? undefined : ["Horror"],
          }),
        ),
      }),
    });

    expect(resMatched.semantic.applied).toBe(true);
    // All 3 eligible works (including partial without horror/manga match) stay eligible; matched one ranks #1
    expect(resMatched.result.items[0]?.workId).toBe("w:mieruko-match");
    expect(resMatched.result.items.map((i) => i.workId)).toContain("w:partial-no-hint");
    expect(resMatched.result.items.map((i) => i.workId)).not.toContain("w:nsfw-blocked");

    // Off-topic query hitting dim 30 MUST still abstain even with softIntentHints matching every entry
    setSemanticEmbedderForTests(async () => basisVector({ 30: 1 }));
    const resAbstain = await augmentCatalogResultWithSemanticRetrieval({
      rawQuery: "resep nasi goreng horror manga",
      catalogRequest: { hideNsfw: true, page: 1, pageSize: 5 },
      hardConstraintRequest: { hideNsfw: true, page: 1, pageSize: 5 },
      softIntentHints: { genres: ["horror"], formats: ["manga"] },
      baseResult: emptyBaseResult(5),
      hydrateWorkIds: async () => {
        throw new Error("Should abstain on unboosted raw similarity");
      },
    });
    expect(resAbstain.semantic.applied).toBe(false);
    expect(resAbstain.semantic.abstained).toBe(true);
  });

  it("resolves semantic cache dir from YOMIRRA_SEMANTIC_CACHE_DIR or HF_HOME", () => {
    vi.stubEnv("YOMIRRA_SEMANTIC_CACHE_DIR", "");
    vi.stubEnv("HF_HOME", "/opt/yomirra/cache/huggingface");
    expect(resolveSemanticCacheDir()).toBe("/opt/yomirra/cache/huggingface");

    vi.stubEnv("YOMIRRA_SEMANTIC_CACHE_DIR", "/var/cache/yomirra-e5");
    expect(resolveSemanticCacheDir()).toBe("/var/cache/yomirra-e5");

    vi.stubEnv("YOMIRRA_SEMANTIC_CACHE_DIR", "");
    vi.stubEnv("HF_HOME", "");
    expect(resolveSemanticCacheDir()).toBeUndefined();
  });

  it("uses Workers AI env.AI and ASSETS.fetch in Cloudflare Workers runtime without loading ONNX", async () => {
    const dims = 1024;
    const targetVec = new Float32Array(dims);
    targetVec[0] = 1;
    const normTarget = l2Normalize(targetVec);

    const entryMeta = {
      modelId: "@cf/baai/bge-m3",
      dims,
      verifiedMetadataOnly: true,
      unverifiedSynopsisCount: 0,
      safeOnly: true,
      snapshotId: "snap-workers-1",
      entries: [
        {
          workId: "w:cf-hit",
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
        ...Array.from({ length: 18 }, (_, i) => ({
          workId: `w:cf-bg-${i}`,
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
        })),
      ],
    };

    const vectors = new Int8Array(entryMeta.entries.length * dims);
    vectors.set(quantizeUnitVectorInt8(normTarget), 0);
    for (let i = 1; i < entryMeta.entries.length; i += 1) {
      const bg = new Float32Array(dims);
      bg[(i % 20) + 10] = 1;
      vectors.set(quantizeUnitVectorInt8(l2Normalize(bg)), i * dims);
    }

    const aiCalls: Array<{ model: string; input: unknown }> = [];
    const assetPaths: string[] = [];

    (globalThis as Record<symbol, unknown>)[Symbol.for("__cloudflare-context__")] = {
      env: {
        AI: {
          run: async (model: string, input: unknown) => {
            aiCalls.push({ model, input });
            return { data: [Array.from(normTarget)] };
          },
        },
        ASSETS: {
          fetch: async (req: RequestInfo | URL) => {
            const url = new URL(req.toString());
            assetPaths.push(url.pathname);
            if (url.pathname === "/semantic/embeddings-bge-m3-v1.json") {
              return new Response(JSON.stringify(entryMeta), { status: 200 });
            }
            if (url.pathname === "/semantic/embeddings-bge-m3-v1.bin") {
              return new Response(Buffer.from(vectors.buffer), { status: 200 });
            }
            return new Response("Not Found", { status: 404 });
          },
        },
      },
    };

    vi.stubEnv("YOMIRRA_SEMANTIC_PROVIDER", "workers-ai");
    vi.stubEnv("YOMIRRA_SEMANTIC_MODEL_ID", "@cf/baai/bge-m3");

    await expect(getSemanticExtractor()).rejects.toThrow(/unsupported in Cloudflare Workers/i);
    expect(getSemanticModelStatus()).toMatchObject({
      modelId: "@cf/baai/bge-m3",
      provider: "workers-ai",
      dims: 1024,
      loaded: true,
    });

    const { result, semantic } = await augmentCatalogResultWithSemanticRetrieval({
      rawQuery: "action reincarnation manhwa",
      catalogRequest: { hideNsfw: true, page: 1, pageSize: 5 },
      baseResult: emptyBaseResult(5),
      hydrateWorkIds: async (ids) => ({
        available: true,
        items: ids.map((id) => makeCatalogItem(id, "CF Match", { genres: ["Action"] })),
      }),
    });

    expect(assetPaths).toEqual([
      "/semantic/embeddings-bge-m3-v1.json",
      "/semantic/embeddings-bge-m3-v1.bin",
    ]);
    expect(aiCalls).toEqual([
      {
        model: "@cf/baai/bge-m3",
        input: { text: ["action reincarnation manhwa"] },
      },
    ]);
    expect(semantic.applied).toBe(true);
    expect(semantic.modelId).toBe("@cf/baai/bge-m3");
    expect(result.items[0]?.workId).toBe("w:cf-hit");
  });

  it("fails closed on mixed-model or dimension mismatch when loading semantic index", async () => {
    (globalThis as Record<symbol, unknown>)[Symbol.for("__cloudflare-context__")] = {
      env: {
        AI: {
          run: async () => ({ data: [Array.from({ length: 1024 }, () => 0.01)] }),
        },
        ASSETS: {
          fetch: async (req: RequestInfo | URL) => {
            const url = new URL(req.toString());
            if (url.pathname === "/semantic/embeddings-bge-m3-v1.json") {
              return new Response(
                JSON.stringify({
                  modelId: "Xenova/multilingual-e5-small",
                  dims: 384,
                  verifiedMetadataOnly: true,
                  unverifiedSynopsisCount: 0,
                  snapshotId: "snap-wrong",
                  entries: [],
                }),
                { status: 200 },
              );
            }
            return new Response(new Uint8Array(0), { status: 200 });
          },
        },
      },
    };

    vi.stubEnv("YOMIRRA_SEMANTIC_PROVIDER", "workers-ai");
    vi.stubEnv("YOMIRRA_SEMANTIC_MODEL_ID", "@cf/baai/bge-m3");

    const { semantic } = await augmentCatalogResultWithSemanticRetrieval({
      rawQuery: "dark fantasy vengeance",
      catalogRequest: { hideNsfw: true, page: 1, pageSize: 5 },
      baseResult: emptyBaseResult(5),
      hydrateWorkIds: async () => ({ available: true, items: [] }),
    });

    expect(semantic.applied).toBe(false);
    expect(semantic.degraded).toBe(true);
    expect(semantic.reason).toBe("model-index-mismatch");
    expect(semantic.coverageScope).toBe("bounded-subset");
    const embedCheck = await embedSemanticQuery("dark fantasy vengeance");
    expect(embedCheck.ok).toBe(true);
  });

  it("fails closed with snapshot-incompatible before embedding when catalog and semantic sourceSha256 differ", async () => {
    const queryVec = basisVector({ 0: 1 });
    const index = {
      ...buildTestIndex([
        {
          entry: {
            workId: "w:match",
            format: "manhwa",
            status: "ongoing",
            contentRating: "safe",
            isNsfw: false,
            taxonomyKnown: true,
            genreIds: ["action"],
            hasAvailableBinding: true,
            sources: ["komiku-ii"],
            languages: ["id"],
          },
          vec: queryVec,
        },
      ]),
      sourceSha256: "corpus-sha256-aaa",
    };
    setSemanticIndexForTests(index);
    const embedSpy = vi.fn(async () => queryVec);
    setSemanticEmbedderForTests(embedSpy);
    const hydrateSpy = vi.fn(async () => ({ available: true as const, items: [] }));

    const mismatch = await augmentCatalogResultWithSemanticRetrieval({
      rawQuery: "action dungeon hunter",
      catalogRequest: { hideNsfw: true, page: 1, pageSize: 5 },
      catalogSnapshotId: "snap-live-2",
      catalogSourceSha256: "catalog-sha256-bbb",
      baseResult: emptyBaseResult(5),
      hydrateWorkIds: hydrateSpy,
    });

    expect(mismatch.semantic).toMatchObject({
      enabled: true,
      applied: false,
      abstained: false,
      degraded: true,
      reason: "snapshot-incompatible",
      corpusSize: 1,
      coverageScope: "bounded-subset",
      corpusSnapshotId: "snap-test-1",
      snapshotCompatible: false,
    });
    expect(embedSpy).not.toHaveBeenCalled();
    expect(hydrateSpy).not.toHaveBeenCalled();

    const matching = await augmentCatalogResultWithSemanticRetrieval({
      rawQuery: "action dungeon hunter",
      catalogRequest: { hideNsfw: true, page: 1, pageSize: 5 },
      catalogSnapshotId: "snap-live-2",
      catalogSourceSha256: "corpus-sha256-aaa",
      baseResult: emptyBaseResult(5),
      hydrateWorkIds: async (ids) => ({
        available: true,
        items: ids.map((id) => makeCatalogItem(id, "Dungeon Match", { genres: ["Action"] })),
      }),
    });

    expect(matching.semantic).toMatchObject({
      enabled: true,
      applied: true,
      abstained: false,
      degraded: false,
      reason: "applied",
      corpusSize: 1,
      coverageScope: "bounded-subset",
      corpusSnapshotId: "snap-test-1",
      snapshotCompatible: true,
    });
    expect(embedSpy).toHaveBeenCalledTimes(1);
  });

  it("distinguishes degraded operational failures from normal abstentions and exposes coverageScope", async () => {
    const base = emptyBaseResult(5);
    const rows = Array.from({ length: 18 }, (_, i) => ({
      entry: {
        workId: `w:d-${i}`,
        format: "manhwa",
        status: "ongoing",
        contentRating: "safe",
        isNsfw: false,
        taxonomyKnown: true,
        genreIds: ["action"],
        hasAvailableBinding: true,
        sources: ["komiku-ii"],
        languages: ["id"],
      },
      vec: basisVector({ [i % 12]: 1 }),
    }));
    setSemanticIndexForTests(buildTestIndex(rows));

    // Normal low-confidence abstention => abstained: true, degraded: false
    setSemanticEmbedderForTests(async () => basisVector({ 40: 1 }));
    const abstained = await augmentCatalogResultWithSemanticRetrieval({
      rawQuery: "cuaca jakarta hari ini",
      catalogRequest: { q: "cuaca jakarta hari ini", hideNsfw: true, page: 1, pageSize: 5 },
      baseResult: base,
      hydrateWorkIds: async () => ({ available: true, items: [] }),
    });
    expect(abstained.semantic).toMatchObject({
      enabled: true,
      applied: false,
      abstained: true,
      degraded: false,
      reason: "low-confidence",
      corpusSize: 18,
      coverageScope: "bounded-subset",
      provider: "local-e5",
    });

    // Operational embedder error => abstained: false, degraded: true
    setSemanticEmbedderForTests(async () => {
      throw new Error("boom");
    });
    const runtimeFailed = await augmentCatalogResultWithSemanticRetrieval({
      rawQuery: "action dungeon hunter",
      catalogRequest: { q: "action dungeon hunter", hideNsfw: true, page: 1, pageSize: 5 },
      baseResult: base,
      hydrateWorkIds: async () => ({ available: true, items: [] }),
    });
    expect(runtimeFailed.semantic).toMatchObject({
      enabled: true,
      applied: false,
      abstained: false,
      degraded: true,
      reason: "runtime-error",
      corpusSize: 18,
      coverageScope: "bounded-subset",
      provider: "local-e5",
    });

    // Operational vector-byte-length-mismatch => degraded: true
    clearSemanticIndexCacheForTests();
    (globalThis as Record<symbol, unknown>)[Symbol.for("__cloudflare-context__")] = {
      env: {
        AI: { run: async () => ({ data: [Array.from({ length: 1024 }, () => 0.1)] }) },
        ASSETS: {
          fetch: async (req: RequestInfo | URL) => {
            const url = new URL(req.toString());
            if (url.pathname === "/semantic/embeddings-bge-m3-v1.json") {
              return new Response(
                JSON.stringify({
                  modelId: "@cf/baai/bge-m3",
                  dims: 1024,
                  verifiedMetadataOnly: true,
                  unverifiedSynopsisCount: 0,
                  snapshotId: "snap-len-bad",
                  sourceSha256: "sha-len-bad",
                  entries: [rows[0]!.entry],
                }),
                { status: 200 },
              );
            }
            return new Response(new Uint8Array(12), { status: 200 });
          },
        },
      },
    };
    vi.stubEnv("YOMIRRA_SEMANTIC_PROVIDER", "workers-ai");
    vi.stubEnv("YOMIRRA_SEMANTIC_MODEL_ID", "@cf/baai/bge-m3");
    const badBytes = await augmentCatalogResultWithSemanticRetrieval({
      rawQuery: "action dungeon hunter",
      catalogRequest: { hideNsfw: true, page: 1, pageSize: 5 },
      baseResult: base,
      hydrateWorkIds: async () => ({ available: true, items: [] }),
    });
    expect(badBytes.semantic).toMatchObject({
      enabled: true,
      applied: false,
      abstained: false,
      degraded: true,
      reason: "vector-byte-length-mismatch",
      corpusSize: 0,
      coverageScope: "bounded-subset",
      provider: "workers-ai",
    });
  });

  it("abstains on pure NSFW override or pure-negation queries without invoking embedder", async () => {
    expect(distillSemanticQuery("nsfw")).toBe("");
    expect(distillSemanticQuery("show nsfw")).toBe("");
    expect(distillSemanticQuery("18+")).toBe("");
    expect(distillSemanticQuery("tanpa harem")).toBe("");
    expect(distillSemanticQuery("bukan isekai")).toBe("");
    expect(distillSemanticQuery("-harem -ecchi")).toBe("");
    expect(distillSemanticQuery("nsfw a")).toBe("");
    expect(distillSemanticQuery("komik action tanpa harem")).toBe("komik action");

    const index = buildTestIndex([
      {
        entry: {
          workId: "w:safe-1",
          format: "manhwa",
          status: "ongoing",
          contentRating: "safe",
          isNsfw: false,
          taxonomyKnown: true,
          genreIds: ["action"],
          hasAvailableBinding: true,
          sources: ["komiku-ii"],
          languages: ["id"],
        },
        vec: basisVector({ 0: 1 }),
      },
    ]);
    setSemanticIndexForTests(index);
    const embedSpy = vi.fn(async () => basisVector({ 0: 1 }));
    setSemanticEmbedderForTests(embedSpy);

    for (const rawQuery of ["nsfw", "show nsfw", "tanpa harem", "bukan isekai"]) {
      const { result, semantic } = await augmentCatalogResultWithSemanticRetrieval({
        rawQuery,
        catalogRequest: { hideNsfw: true, page: 1, pageSize: 5 },
        baseResult: emptyBaseResult(5),
        hydrateWorkIds: async () => {
          throw new Error("Should never hydrate when abstaining on no-positive-query");
        },
      });
      expect(result.items).toEqual([]);
      expect(semantic).toMatchObject({
        enabled: true,
        applied: false,
        abstained: true,
        degraded: false,
        reason: "no-positive-query",
        corpusSize: 1,
        coverageScope: "bounded-subset",
      });
    }
    expect(embedSpy).not.toHaveBeenCalled();
  });
});
