import { describe, expect, it, vi } from "vitest";
import { DEFAULT_MOCK_AI_RESPONSES, MockGeminiGateway } from "@/server/lib/ai/gemini-gateway";
import { CacheManager, MemoryAiCacheStore } from "@/server/lib/cache/cache-manager";
import { LocalEditorialStore } from "@/server/lib/explore/editorial-store";
import { buildCanonicalSeries, buildSourceMapping } from "@/server/lib/sources/canonical-matcher";
import { MemoryCanonicalStore } from "@/server/lib/sources/canonical-store";
import { runMicroShelvesCron } from "../micro-shelves-cron";

const now = () => Date.UTC(2026, 11, 19);
const at = new Date(now()).toISOString();
async function setup(count = 4) {
  const catalog = new MemoryCanonicalStore();
  const store = new LocalEditorialStore();
  const cache = new MemoryAiCacheStore({ now });
  const cacheManager = new CacheManager({ now, store: cache });
  const gateway = new MockGeminiGateway({ cacheManager, now, models: { "flash-lite": "fast-shelf-model" } });
  for (let n = 1; n <= count; n++) {
    const id = "series-" + n;
    const entry = { title: "Komik " + n + " email@example.org", sourceId: "a", sourceSlug: id, latestChapterNum: 40 };
    await catalog.upsertSeries({ ...buildCanonicalSeries(entry, at, id), cleanedSynopsis: "not-for-prompt",
      vibeTags: ["dark", "mystery"], enrichmentVersion: 1 });
    await catalog.upsertMapping(buildSourceMapping(entry, id, 1, at));
  }
  return { catalog, store, cache, cacheManager, gateway, now, sources: new Set(["a"]) };
}

describe("weekly editorial generation", () => {
  it("uses three bounded catalog-only prompts, deduplicates drafts and replays cached output without upstream calls", async () => {
    const ctx = await setup();
    const write = vi.spyOn(ctx.cache, "set");
    expect(await runMicroShelvesCron(ctx)).toMatchObject({ attempts: 3, cached: 0, published: 4 });
    expect(ctx.gateway.upstreamCalls).toBe(3);
    expect(write).toHaveBeenCalledTimes(3);
    expect(write.mock.calls[0][0].cacheKey).toMatch(/^v1:shelves:[a-f0-9]{32}$/);
    expect(write.mock.calls[0][1]).toBe(604800);
    for (const { prompt, taskType, model } of ctx.gateway.upstreamRequests) {
      expect(taskType).toBe("micro_shelves");
      expect(model).toBe("fast-shelf-model");
      expect(prompt.length).toBeLessThanOrEqual(4000);
      expect(prompt).not.toMatch(/email@|not-for-prompt|sourceSlug/);
      expect(JSON.parse(prompt)).toContainEqual(expect.objectContaining({ canonicalId: "series-1", latestChapterNum: 40 }));
    }
    expect((await ctx.store.active(at))?.shelves).toHaveLength(4);
    ctx.gateway.resetUpstream();
    ctx.cacheManager.clearL1();
    expect(await runMicroShelvesCron(ctx)).toMatchObject({ attempts: 0, reason: "already_published" });
    const replay = await runMicroShelvesCron({ ...ctx, store: new LocalEditorialStore() });
    expect(replay).toMatchObject({ attempts: 0, cached: 3, published: 4 });
    expect(ctx.gateway.upstreamCalls).toBe(0);
  });

  it("skips repeated headings and series sets across slugs before filling the six slots", async () => {
    const ctx = await setup(6);
    const generate = ctx.gateway.generate.bind(ctx.gateway);
    vi.spyOn(ctx.gateway, "generate").mockImplementation(async (request) => {
      const shelves = structuredClone(DEFAULT_MOCK_AI_RESPONSES.micro_shelves.shelves);
      shelves[0] = { slug: "first", title: "Kisah Romantis", canonicalIds: ["series-2", "series-1", "series-2"] };
      if (ctx.gateway.upstreamCalls) {
        shelves[0] = { slug: "repeat", title: "KISAH   romantis", canonicalIds: ["series-5", "series-6"] };
        shelves[1] = { slug: "reversed", title: "Other", canonicalIds: ["series-1", "series-2"] };
        shelves[2] = { slug: "five", title: "Five", canonicalIds: ["series-5"] };
        shelves[3] = { slug: "six", title: "Six", canonicalIds: ["series-6"] };
      }
      ctx.gateway.setResponse({ shelves });
      return generate(request);
    });
    expect(await runMicroShelvesCron(ctx)).toMatchObject({ published: 6 });
    const edition = await ctx.store.active(at);
    expect(edition?.shelves.map((s) => s.slug)).toEqual(["first", "shelf-2", "shelf-3", "five", "shelf-4", "six"]);
    expect(edition?.shelves[0].canonicalIds).toHaveLength(2);
  });

  it("does not publish an undersized edition when all groups contain the same books", async () => {
    const ctx = await setup();
    const shelves = DEFAULT_MOCK_AI_RESPONSES.micro_shelves.shelves.map((shelf) => ({
      ...shelf, canonicalIds: ["series-1"],
    }));
    ctx.gateway.setResponse({ shelves });
    expect(await runMicroShelvesCron(ctx)).toMatchObject({ published: 0, reason: "invalid_output" });
    expect(ctx.cache.size()).toBe(0);
    expect(await ctx.store.active(at)).toBeNull();
  });

  it("keeps a complete draft if mixing focuses would leave fewer than four distinct groups", async () => {
    const ctx = await setup();
    const generate = ctx.gateway.generate.bind(ctx.gateway);
    vi.spyOn(ctx.gateway, "generate").mockImplementation(async (request) => {
      const shelves = structuredClone(DEFAULT_MOCK_AI_RESPONSES.micro_shelves.shelves);
      if (ctx.gateway.upstreamCalls) {
        // The second focus pairs title two with book three, and title three with book one.
        shelves[0].title = "Shelf Two";
        shelves[0].canonicalIds = ["series-3"];
        shelves[0].slug = "alternative";
        shelves[1].title = "Shelf Three";
        shelves[1].canonicalIds = ["series-1"];
        shelves[2].title = "Shelf One";
        shelves[2].canonicalIds = ["series-2"];
      }
      ctx.gateway.setResponse({ shelves });
      return generate(request);
    });
    expect(await runMicroShelvesCron(ctx)).toMatchObject({ published: 4 });
    expect((await ctx.store.active(at))?.shelves.map((s) => s.slug)).toEqual(["shelf-1", "shelf-2", "shelf-3", "shelf-4"]);
  });

  it.each(["429", "timeout", "invalid_json", "invalid_schema"] as const)("keeps %s failures out of both stores", async (failure) => {
    const ctx = await setup();
    ctx.gateway.setFailure(failure);
    expect((await runMicroShelvesCron(ctx)).published).toBe(0);
    expect(ctx.gateway.upstreamCalls).toBe(1);
    expect(ctx.cache.size()).toBe(0);
    expect(await ctx.store.active(at)).toBeNull();
  });

  it("publishes only validated complete drafts if a later focus times out", async () => {
    const ctx = await setup();
    const generate = ctx.gateway.generate.bind(ctx.gateway);
    vi.spyOn(ctx.gateway, "generate").mockImplementation(async (request) => {
      if (ctx.gateway.upstreamCalls === 1) ctx.gateway.setFailure("timeout", 1);
      return generate(request);
    });
    expect(await runMicroShelvesCron(ctx)).toEqual({ attempts: 3, cached: 0, published: 4, reason: null });
    expect(ctx.cache.size()).toBe(2);
    expect((await ctx.store.active(at))?.shelves).toHaveLength(4);
  });

  it("rejects a real ID outside the submitted slice before cache or publication", async () => {
    const ctx = await setup();
    const other = { title: "Other", sourceId: "disabled", sourceSlug: "other" };
    await ctx.catalog.upsertSeries({ ...buildCanonicalSeries(other, at, "other"), enrichmentVersion: 1 });
    await ctx.catalog.upsertMapping(buildSourceMapping(other, "other", 1, at));
    const shelves = structuredClone(DEFAULT_MOCK_AI_RESPONSES.micro_shelves.shelves);
    shelves[3].canonicalIds.push("other");
    ctx.gateway.setResponse({ shelves });
    expect((await runMicroShelvesCron(ctx)).reason).toBe("invalid_output");
    expect(ctx.gateway.upstreamRequests[0].prompt).not.toContain("other");
    expect(ctx.cache.size()).toBe(0);
    expect(await ctx.store.active(at)).toBeNull();
  });

  it("binds short prompt references to real IDs on live and cached publication", async () => {
    const ctx = await setup(0);
    const ids = Array.from({ length: 4 }, (_, n) => "canon:a-long-public-title-" + n + ":abcde12345ff");
    for (const [index, id] of ids.entries()) {
      const entry = { title: "Title " + index, sourceId: "a", sourceSlug: id };
      await ctx.catalog.upsertSeries({ ...buildCanonicalSeries(entry, at, id), enrichmentVersion: 1 });
      await ctx.catalog.upsertMapping(buildSourceMapping(entry, id, 1, at));
    }
    expect(await runMicroShelvesCron(ctx)).toMatchObject({ published: 4, attempts: 3 });
    for (const request of ctx.gateway.upstreamRequests) {
      expect(request.prompt).not.toContain("canon:");
      expect(request.timeoutMs * 5).toBeLessThanOrEqual(150_000);
      expect(request.maxOutputTokens).toBe(8192);
    }
    const live = await ctx.store.active(at);
    expect(live?.shelves.flatMap((shelf) => shelf.canonicalIds).sort()).toEqual(ids);
    const replay = new LocalEditorialStore();
    ctx.cacheManager.clearL1();
    expect(await runMicroShelvesCron({ ...ctx, store: replay })).toMatchObject({ published: 4, cached: 3, attempts: 0 });
    expect(await replay.active(at)).toEqual(live);
  });

  it("finds mapped titles beyond a full page of unavailable series", async () => {
    const ctx = await setup();
    for (let n = 0; n < 64; n++) {
      const entry = { title: "Hidden", sourceId: "b", sourceSlug: String(n) };
      await ctx.catalog.upsertSeries({ ...buildCanonicalSeries(entry, at, "hidden-" + n), enrichmentVersion: 1 });
    }
    expect(await runMicroShelvesCron(ctx)).toMatchObject({ attempts: 3, published: 4 });
    expect(ctx.gateway.upstreamRequests[0].prompt).not.toContain("hidden-");
  });

  it("rechecks all IDs even if a title disappears between drafting and saving", async () => {
    const ctx = await setup();
    const original = ctx.catalog.listEnrichedPage.bind(ctx.catalog);
    vi.spyOn(ctx.catalog, "listEnrichedPage").mockImplementation(async (after, limit, ids) => {
      const rows = await original(after, limit, ids);
      return ids ? rows.slice(1) : rows;
    });
    expect(await runMicroShelvesCron(ctx)).toMatchObject({ reason: "catalog_changed", published: 0 });
    expect(await ctx.store.active(at)).toBeNull();
  });

  it("does not spend quota without sufficient public titles and charges retries", async () => {
    const ctx = await setup();
    expect((await runMicroShelvesCron({ ...ctx, sources: new Set() })).reason).toBe("insufficient_catalog");
    expect(ctx.gateway.upstreamCalls).toBe(0);
    ctx.gateway.setFailure("503", 1);
    expect((await runMicroShelvesCron(ctx)).attempts).toBe(4);
    expect(ctx.gateway.upstreamCalls).toBe(4);
  });
});
