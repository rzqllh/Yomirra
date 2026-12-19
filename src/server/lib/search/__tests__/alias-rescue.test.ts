import { describe, expect, it, vi } from "vitest";
import { MockGeminiGateway, type MockGeminiFailure } from "@/server/lib/ai/gemini-gateway";
import { CacheManager, MemoryAiCacheStore } from "@/server/lib/cache/cache-manager";
import { MemoryCanonicalStore } from "@/server/lib/sources/canonical-store";
import { buildCanonicalSeries, buildSourceMapping } from "@/server/lib/sources/canonical-matcher";
import { resolveAlias } from "../alias-rescue";
import { aliasQueryHash, LocalTitleAliasStore } from "../title-alias-store";
import { activeTitleSources, searchAcrossTitles } from "../title-fanout";

const at = "2026-12-19T00:00:00.000Z";
const title = "Tensei Shitara Slime Datta Ken";
const english = "That Time I Got Reincarnated as a Slime";
const item = { id: "slime", title, coverUrl: "", contentRating: "safe" as const };

function setup(failure?: MockGeminiFailure) {
  const store = new MemoryCanonicalStore();
  const aliases = new LocalTitleAliasStore();
  const cache = new MemoryAiCacheStore();
  const gateway = new MockGeminiGateway({
    failure, cacheManager: new CacheManager({ store: cache }),
    response: { resolvedTitles: [title, english, title.toLowerCase()] },
  });
  const search = vi.fn(async (sourceId: string, variant: string) =>
    sourceId === "a" && variant === title ? [item] : variant === english ? [{ ...item, title: english }] : [],
  );
  return { store, aliases, cache, gateway, search, sourceIds: ["a", "b"], readOptions: { hideNsfw: true }, now: () => Date.parse(at) };
}

describe("alternate title rescue", () => {
  it("writes a normalized alias cache on miss and spends zero Gemini calls on the next search", async () => {
    const ctx = setup();
    for (const sourceId of ctx.sourceIds) {
      await ctx.store.upsertMapping(buildSourceMapping({ sourceId, sourceSlug: item.id, title }, "series", 1, at));
    }
    const result = await resolveAlias("Tensura", "client", ctx);
    expect(result).toMatchObject({
      ok: true, resolvedTitles: [title, english], items: [{ sourceId: "a", manga: { canonicalId: "series" } }],
    });
    expect(ctx.search).toHaveBeenCalledWith("b", english, ctx.readOptions);
    expect(ctx.gateway.upstreamCalls).toBe(1);
    expect(ctx.cache.size()).toBe(1);
    const freshGateway = new MockGeminiGateway({ failure: "429" });
    const again = await resolveAlias(" TENSURA!!! ", "client", { ...ctx, gateway: freshGateway });
    expect(again).toEqual(result);
    expect(freshGateway.upstreamCalls).toBe(0);
    const row = await ctx.aliases.hit(aliasQueryHash("tensura"), at);
    expect(row).toMatchObject({ canonicalIds: ["series"], hitCount: 3, expiresAt: null });
  });

  it("reuses the gateway cache when the local alias layer is cold", async () => {
    const ctx = setup();
    await resolveAlias("slime isekai", "client", ctx);
    ctx.gateway.resetUpstream();
    expect((await resolveAlias("slime isekai", "client", { ...ctx, aliases: new LocalTitleAliasStore() })).ok).toBe(true);
    expect(ctx.gateway.upstreamCalls).toBe(0);
    expect((await ctx.aliases.hit(aliasQueryHash("slime isekai"), at))?.expiresAt).not.toBeNull();
  });

  it("takes deterministic canonical alternate titles before spending quota", async () => {
    const ctx = setup();
    await ctx.store.upsertSeries(buildCanonicalSeries({
      sourceId: "a", sourceSlug: item.id, title, alternativeTitles: ["Tensura"],
    }, at));
    expect((await resolveAlias("Tensura", "client", ctx)).ok).toBe(true);
    expect(ctx.gateway.upstreamCalls).toBe(0);
  });

  it.each(["429", "timeout", "invalid_json", "invalid_schema"] as const)("keeps both caches empty on %s", async (failure) => {
    const ctx = setup(failure);
    expect(await resolveAlias("ORV", "client", ctx)).toEqual({ ok: false, fallback: true });
    expect(ctx.gateway.upstreamCalls).toBe(1);
    expect(ctx.cache.size()).toBe(0);
    expect(await ctx.aliases.hit(aliasQueryHash("orv"), at)).toBeNull();
    expect(ctx.search).not.toHaveBeenCalled();
  });

  it("caps concurrency at three, filters adult and unrelated matches and isolates a failing source", async () => {
    let active = 0;
    let peak = 0;
    const result = await searchAcrossTitles([title], {
      ...setup(), sourceIds: ["a", "b", "c", "d", "e"],
      search: async (source) => {
        active++;
        peak = Math.max(peak, active);
        await Promise.resolve();
        active--;
        if (source === "c") throw new Error("offline");
        return [item, { ...item, id: "different", title: "Unrelated" }, { ...item, id: "adult", isNsfw: true }];
      },
    });
    expect(result.partial).toBe(true);
    expect(peak).toBe(3);
    expect(result.items.map((hit) => hit.sourceId)).toEqual(["a", "b", "d", "e"]);
  });

  it("only fans out to manifest-backed sources in the allowed selection", async () => {
    expect(await activeTitleSources({ sourceIds: ["shinigami", "not-registered"] }, { hideNsfw: true })).toEqual(["shinigami"]);
    expect(await activeTitleSources({ sourceIds: [] }, { hideNsfw: true })).toEqual([]);
  });
});
