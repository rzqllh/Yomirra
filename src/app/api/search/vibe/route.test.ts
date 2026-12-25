import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { MockGeminiGateway } from "@/server/lib/ai/gemini-gateway";
import { CacheManager, MemoryAiCacheStore } from "@/server/lib/cache/cache-manager";
import { MemoryCanonicalStore } from "@/server/lib/sources/canonical-store";
import { buildCanonicalSeries, buildSourceMapping } from "@/server/lib/sources/canonical-matcher";
import { sourceRegistry } from "@/shared/sources/source-registry";
import { logger } from "@/shared/logger";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({
  store: vi.fn(), gateway: vi.fn(), sources: vi.fn(), check: vi.fn(),
}));
vi.mock("@/server/lib/ai/gemini-gateway", async (original) => ({
  ...await original<typeof import("@/server/lib/ai/gemini-gateway")>(), getGeminiGateway: mocks.gateway,
}));
vi.mock("@/server/lib/sources/canonical-store", async (original) => ({
  ...await original<typeof import("@/server/lib/sources/canonical-store")>(), getCanonicalStore: mocks.store,
}));
vi.mock("@/server/lib/sources/runtime-sources", () => ({ getRuntimeSources: mocks.sources }));
vi.mock("@/server/lib/sources/content-access", () => ({ getVerifiedRequestReadOptions: async () => ({ hideNsfw: true }) }));
vi.mock("@/server/lib/security/rate-limit", async (original) => ({
  ...await original<typeof import("@/server/lib/security/rate-limit")>(), checkRateLimit: mocks.check,
}));

const source = sourceRegistry[0];
const query = "komik gelap tanpa romansa";
const post = (data: unknown = { query }) => POST(new NextRequest("http://localhost/api/search/vibe", {
  method: "POST", body: JSON.stringify(data),
}));
let store: MemoryCanonicalStore;
let gateway: MockGeminiGateway;
let cache: MemoryAiCacheStore;

async function seed(id: string, tags: string[], format = "manga", sourceId = source.id) {
  const row = { sourceId, sourceSlug: id, title: id, format };
  const at = new Date(0).toISOString();
  await store.upsertSeries({
    ...buildCanonicalSeries(row, at, id), vibeTags: tags, cleanedSynopsis: "A masked hero.",
    readerRadar: { mcArchetype: "underdog", tone: ["dark"], pacing: "fast", flags: [] },
    enrichmentVersion: 1,
  });
  await store.upsertMapping(buildSourceMapping(row, id, 1, at));
}

describe("POST search/vibe", () => {
  beforeEach(() => {
    store = new MemoryCanonicalStore();
    cache = new MemoryAiCacheStore();
    gateway = new MockGeminiGateway({
      cacheManager: new CacheManager({ store: cache }),
      response: { genres: ["action"], vibeTags: ["dark", "slow burn"], excludedTags: ["romance"], format: "manga", keywords: [] },
    });
    mocks.gateway.mockReturnValue(gateway);
    mocks.store.mockReturnValue(store);
    mocks.sources.mockResolvedValue([source]);
    mocks.check.mockResolvedValue({ success: true, headers: {} });
  });

  it("ranks the local catalog by tag and radar overlap with hard format, exclusion, safety and source boundaries", async () => {
    await seed("a", ["fantasy"]);
    await seed("b", ["action", "slow-burn"]);
    await seed("excluded", ["romance", "action"]);
    await seed("restricted", ["hentai", "action"]);
    await seed("other-format", ["action"], "manhwa");
    await seed("disabled", ["action"], "manga", "disabled");
    const res = await post();
    expect(mocks.check).toHaveBeenCalledWith(expect.any(Request), 10, 3600, false, "search-vibe");
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect((await res.json()).data).toMatchObject({
      ok: true, fallback: false, items: [{ manga: { id: "b" } }, { manga: { id: "a" } }],
    });
    expect(gateway.upstreamCalls).toBe(1);
    expect(cache.size()).toBe(1);
  });

  it("uses a normalized cache hit with 0 calls and recomputes results from newly enriched rows", async () => {
    const log = vi.spyOn(logger, "info");
    try {
      await post();
      gateway.resetUpstream();
      await seed("new", ["action"]);
      const res = await post({ query: query.toUpperCase() + "!!!" });
      expect((await res.json()).data.items).toHaveLength(1);
      expect(gateway.upstreamCalls).toBe(0);
      expect(log).toHaveBeenCalledWith("Vibe filters resolved", { source: "live", latencyMs: expect.any(Number) });
      expect(log).toHaveBeenCalledWith("Vibe filters resolved", { source: "cache", latencyMs: expect.any(Number) });
      expect(JSON.stringify(log.mock.calls)).not.toContain(query);
    } finally {
      log.mockRestore();
    }
  });

  it.each(["429", "timeout", "invalid_json", "invalid_schema"] as const)("returns keyword fallback on %s without cache pollution", async (failure) => {
    gateway.setFailure(failure);
    expect(await (await post()).json()).toEqual({ data: { ok: false, fallback: true } });
    expect(cache.size()).toBe(0);
    expect(gateway.upstreamCalls).toBe(1);
  });

  it("rejects extra or oversized inputs, empty scope and blocked clients without model traffic", async () => {
    expect((await post({ query, notes: "private" })).status).toBe(400);
    expect((await post({ query: " " })).status).toBe(400);
    expect((await post({ query: "x".repeat(8200) })).status).toBe(413);
    expect((await (await post({ query, sourceIds: [] })).json()).data.items).toEqual([]);
    mocks.check.mockResolvedValueOnce({ success: false, headers: {} });
    expect((await (await post()).json()).data.fallback).toBe(true);
    expect(gateway.upstreamCalls).toBe(0);
  });

  it("requires all explicit genre concepts for an exact vibe match and rejects one-tag noise", async () => {
    gateway.setResponse({ genres: ["romance", "isekai", "harem"], vibeTags: [], excludedTags: [], format: "any", keywords: [] });
    await seed("wrong", ["romance"]);
    await seed("partial", ["romance", "isekai"]);
    await seed("exact", ["romance", "isekai", "harem"]);
    const data = (await (await post({ query: "Romansa isekai harem" })).json()).data;
    expect(data.items).toMatchObject([{ manga: { id: "exact" }, match: { partial: false } }, { manga: { id: "partial" }, match: { partial: true } }]);
  });

  it("uses catalog evidence when Gemini is unavailable for explicit genres", async () => {
    gateway.setFailure("429");
    await seed("exact", ["romance", "isekai", "harem"]);
    await seed("wrong", ["romance"]);
    const data = (await (await post({ query: "Romansa isekai harem" })).json()).data;
    expect(data).toMatchObject({ ok: true, items: [{ manga: { id: "exact" } }], method: "catalog" });
  });

  it("reaches the next page of enriched canonical records", async () => {
    await Promise.all(Array.from({ length: 65 }, (_, i) => seed(String(i).padStart(2, "0"), i === 64 ? ["action"] : ["romance"])));
    expect((await (await post()).json()).data.items).toMatchObject([{ manga: { id: "64" } }]);
  });
});
