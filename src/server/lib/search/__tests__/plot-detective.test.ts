import { describe, expect, it, vi } from "vitest";
import { MockGeminiGateway, type MockGeminiFailure } from "@/server/lib/ai/gemini-gateway";
import { CacheManager, MemoryAiCacheStore } from "@/server/lib/cache/cache-manager";
import { buildCanonicalSeries, buildSourceMapping } from "@/server/lib/sources/canonical-matcher";
import { MemoryCanonicalStore } from "@/server/lib/sources/canonical-store";
import { searchPlot } from "../plot-detective";

const guess = { title: "Moon Academy", aliases: ["Akademi Bulan"], confidence: 0.9, reason: "Sekolah malam." };
const item = { id: "moon", title: guess.aliases[0], coverUrl: "", contentRating: "safe" as const };
const query = "Sekolah yang buka saat bulan purnama";
const at = "2026-12-19T00:00:00.000Z";

function setup(failure?: MockGeminiFailure) {
  const store = new MemoryCanonicalStore();
  const cache = new MemoryAiCacheStore();
  const gateway = new MockGeminiGateway({
    failure, cacheManager: new CacheManager({ store: cache }), response: { candidates: [guess] },
  });
  const search = vi.fn(async (source: string, title: string) =>
    source === "a" && title === item.title ? [item] : [],
  );
  return { cache, gateway, store, search, sourceIds: ["a", "b"], readOptions: { hideNsfw: true } };
}

describe("plot detective", () => {
  it("caches guesses once, strips PII and rechecks availability on a normalized cache hit with zero calls", async () => {
    const ctx = setup();
    const result = await searchPlot(query + " me@example.com", "client", ctx);
    expect(result).toMatchObject({ ok: true, candidates: [{ ...guess, hit: { sourceId: "a", manga: item } }] });
    expect(ctx.gateway.upstreamCalls).toBe(1);
    expect(ctx.gateway.upstreamRequests[0].prompt).toBe(query);
    expect(ctx.cache.size()).toBe(1);
    ctx.gateway.resetUpstream();
    const again = await searchPlot(query.toUpperCase() + "!", "other", { ...ctx, sourceIds: ["b"] });
    expect(again).toMatchObject({ ok: true, candidates: [{ hit: null, partial: false }] });
    expect(ctx.gateway.upstreamCalls).toBe(0);
  });

  it.each(["429", "timeout", "invalid_json", "invalid_schema"] as const)("falls back and skips lookups and writes on %s", async (failure) => {
    const ctx = setup(failure);
    expect(await searchPlot(query, "client", ctx)).toEqual({ ok: false, fallback: true });
    expect(ctx.gateway.upstreamCalls).toBe(1);
    expect(ctx.cache.size()).toBe(0);
    expect(ctx.search).not.toHaveBeenCalled();
  });

  it("uses active canonical bindings directly and deduplicates alternate names for one series", async () => {
    const ctx = setup();
    const input = { sourceId: "a", sourceSlug: "moon", title: item.title, alternativeTitles: [guess.title] };
    const row = buildCanonicalSeries(input, at);
    await ctx.store.upsertSeries(row);
    await ctx.store.upsertMapping(buildSourceMapping(input, row.canonicalId, 1, at));
    ctx.gateway.setResponse({ candidates: [
      { title: item.title, confidence: 0.5, aliases: [] }, guess, { ...guess, title: "Moon Academy!" },
    ] });
    const result = await searchPlot(query, "client", ctx);
    expect(result).toMatchObject({ ok: true, candidates: [{
      confidence: 0.9, hit: { sourceId: "a", manga: { canonicalId: row.canonicalId, id: "moon" } },
    }] });
    expect(ctx.search).not.toHaveBeenCalled();
    expect(await searchPlot(query, "client", { ...ctx, sourceIds: ["b"] })).toMatchObject({
      candidates: [{ hit: null }, { hit: null }],
    });
  });

  it("rejects a sixth guess at the schema boundary and never looks up rejected data", async () => {
    const ctx = setup();
    ctx.gateway.setResponse({ candidates: Array.from({ length: 6 }, () => guess) });
    expect(await searchPlot(query, "client", ctx)).toEqual({ ok: false, fallback: true });
    expect(ctx.cache.size()).toBe(0);
    expect(ctx.search).not.toHaveBeenCalled();
  });

  it("checks up to five candidates without multiplying concurrency and distinguishes source errors", async () => {
    const ctx = setup();
    ctx.gateway.setResponse({ candidates: Array.from({ length: 5 }, (_, i) => ({
      title: "Series " + i, aliases: [], confidence: i / 5,
    })) });
    let active = 0;
    let peak = 0;
    const result = await searchPlot(query, "client", {
      ...ctx, sourceIds: ["a", "b", "c", "d"],
      search: async (id, title) => {
        peak = Math.max(++active, peak);
        await Promise.resolve();
        active--;
        if (id === "d") throw new Error("offline");
        return [{ ...item, title, isNsfw: true }];
      },
    });
    expect(peak).toBe(3);
    expect(result.ok && result.candidates).toHaveLength(5);
    expect(result.ok && result.candidates[0]).toMatchObject({ title: "Series 4", hit: null, partial: true });
  });

  it("matches distinctive story clues against verified catalog details when Gemini is unavailable", async () => {
    const ctx = setup("429");
    for (const [id, synopsis] of [["exact", "The student council is transported to another world."], ["wrong", "Seorang pemburu hidup di desa."]]) {
      const input = { sourceId: "a", sourceSlug: id, title: id };
      const row = buildCanonicalSeries(input, at, id);
      await ctx.store.upsertSeries({ ...row, cleanedSynopsis: synopsis, vibeTags: ["fantasy"], enrichmentVersion: 1 });
      await ctx.store.upsertMapping(buildSourceMapping(input, row.canonicalId, 1, at));
    }
    expect(await searchPlot("Osis di isekai", "client", ctx)).toMatchObject({ ok: true, method: "catalog", candidates: [{ hit: { manga: { id: "exact" } } }] });
    expect(ctx.search).not.toHaveBeenCalled();
    expect(ctx.gateway.upstreamCalls).toBe(0);
    expect(await searchPlot("Osis di isekai robot", "client", ctx)).toMatchObject({ ok: true, method: "catalog", candidates: [{ partial: true, hit: { manga: { id: "exact" } } }] });
    expect(ctx.gateway.upstreamCalls).toBe(1);
    expect(await searchPlot("Naga robot luar angkasa", "client", ctx)).toMatchObject({ ok: true, candidates: [], needsClue: true });
    expect(await searchPlot("Isekai", "client", ctx)).toMatchObject({ ok: true, candidates: [], needsClue: true });
    // The first 429 opens the provider circuit; a later no-match is still handled locally.
    expect(ctx.gateway.upstreamCalls).toBe(1);
  });

  it("does not spend quota on an empty selection, sanitized blank query or cancelled request", async () => {
    const ctx = setup();
    await searchPlot(query, "client", { ...ctx, sourceIds: [] });
    await searchPlot("me@example.com", "client", ctx);
    await searchPlot(query, "client", { ...ctx, signal: AbortSignal.abort() });
    expect(ctx.gateway.upstreamCalls).toBe(0);
  });
});
