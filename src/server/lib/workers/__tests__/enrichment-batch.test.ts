import { describe, expect, it, vi } from "vitest";
import { DEFAULT_MOCK_AI_RESPONSES, MockGeminiGateway, type MockGeminiGatewayOptions } from "@/server/lib/ai/gemini-gateway";
import { CacheManager, MemoryAiCacheStore } from "@/server/lib/cache/cache-manager";
import { attachCanonicalMirrorsToDetail, buildCanonicalSeries, buildSourceMapping } from "@/server/lib/sources/canonical-matcher";
import { MemoryCanonicalStore } from "@/server/lib/sources/canonical-store";
import { getEnabledSourceManifests } from "@/server/lib/sources/manifest-registry";
import { runEnrichmentBatch } from "../enrichment-batch";

const raw = { genres: ["Action"], description: "A hunter awakens. Contact team@example.org" };
const output = DEFAULT_MOCK_AI_RESPONSES.metadata_enrichment;
const candidate = { sourceId: "test", sourceSlug: "hunter", title: "Hunter" };

const source = vi.hoisted(() => ({ getSource: vi.fn(), load: vi.fn() }));
vi.mock("@/server/lib/sources/source-manager", () => ({ sourceManager: { getSource: source.getSource } }));
vi.mock("@/server/lib/sources/content-access", () => ({ loadSourceMetadata: source.load }));

async function setup(count = 1, options: MockGeminiGatewayOptions = {}) {
  let clock = Date.UTC(2026, 11, 19);
  const now = () => clock;
  const sleep = vi.fn(async (ms: number) => { clock += ms; });
  const store = new MemoryCanonicalStore();
  const cache = new MemoryAiCacheStore({ now });
  const cacheManager = new CacheManager({ store: cache, now });
  const gateway = new MockGeminiGateway({ ...options, cacheManager, now });
  const loadMetadata = vi.fn(async () => raw);
  const seed = async (id: string) => store.upsertSeries(buildCanonicalSeries(candidate, new Date(0).toISOString(), id));
  for (let i = 0; i < count; i++) await seed(String(i));
  return { store, sleep, now, gateway, cacheManager, cache, loadMetadata, seed, rpm: 4 };
}

describe("metadata enrichment", () => {
  it("reads a mapped public detail without forwarding arbitrary adapter fields", async () => {
    const ctx = await setup();
    const sourceId = getEnabledSourceManifests()[0].id;
    source.getSource.mockResolvedValueOnce({ id: sourceId });
    source.load.mockResolvedValueOnce({ ...raw, notes: "private text", coverUrl: "https://invalid.test" });
    await ctx.store.upsertMapping(buildSourceMapping({ ...candidate, sourceId }, "0", 1, new Date(ctx.now()).toISOString()));
    expect((await runEnrichmentBatch({ ...ctx, loadMetadata: undefined })).enriched).toBe(1);
    expect(source.load).toHaveBeenCalledWith({ id: sourceId }, "hunter", { hideNsfw: true });
    expect(ctx.gateway.upstreamRequests[0].prompt).not.toMatch(/private text|invalid\.test/);
  });

  it("writes valid metadata once, skips enriched rows and decorates detail without new calls", async () => {
    const ctx = await setup();
    const { store, gateway, cache, loadMetadata } = ctx;
    await store.upsertMapping(buildSourceMapping(candidate, "0", 1, new Date(ctx.now()).toISOString()));
    expect(await runEnrichmentBatch(ctx)).toMatchObject({ enriched: 1, failed: 0, cached: 0 });
    expect(gateway.upstreamCalls).toBe(1);
    expect(gateway.upstreamRequests[0].prompt).toContain("Action");
    expect(gateway.upstreamRequests[0].prompt).not.toContain("team@example.org");
    expect(cache.size()).toBe(1);
    expect(await store.getSeries("0")).toMatchObject({ ...output, enrichmentVersion: 1, enrichedAt: expect.any(String) });
    gateway.resetUpstream();
    expect((await runEnrichmentBatch(ctx)).selected).toBe(0);
    expect(loadMetadata).toHaveBeenCalledTimes(1);
    const detail = await attachCanonicalMirrorsToDetail("test", {
      ...raw, id: "hunter", title: "Hunter", status: "ONGOING", coverUrl: "",
    }, { store });
    expect(detail).toMatchObject({ description: output.cleanedSynopsis, vibeTags: output.vibeTags, readerRadar: output.readerRadar });
    expect(gateway.upstreamCalls).toBe(0);
  });

  it("recovers from a failed DB write using L2 with zero upstream calls or waits", async () => {
    const ctx = await setup();
    vi.spyOn(ctx.store, "saveEnrichment").mockRejectedValueOnce(new Error("offline"));
    expect((await runEnrichmentBatch(ctx)).failed).toBe(1);
    ctx.cacheManager.clearL1();
    ctx.gateway.resetUpstream();
    expect(await runEnrichmentBatch(ctx)).toMatchObject({ enriched: 1, cached: 1 });
    expect(ctx.gateway.upstreamCalls).toBe(0);
    expect(ctx.sleep).not.toHaveBeenCalled();
  });

  it.each(["429", "invalid_json", "invalid_schema", "timeout"] as const)("leaves %s retryable without caching", async (failure) => {
    const ctx = await setup(1, { failure });
    expect((await runEnrichmentBatch(ctx)).failed).toBe(1);
    expect(ctx.cache.size()).toBe(0);
    expect(ctx.gateway.upstreamCalls).toBe(1);
    expect(await ctx.store.getSeries("0")).toMatchObject({ enrichmentVersion: 0, cleanedSynopsis: null });
  });

  it("stops at the shared 20% background budget including transient retries", async () => {
    const ctx = await setup(3, { rateLimiterOptions: { dailyBudget: 5 } });
    expect(await runEnrichmentBatch(ctx)).toMatchObject({ enriched: 1, stopped: "budget_exhausted" });
    expect(ctx.gateway.upstreamCalls).toBe(1);
    const limited = await setup(1, { failure: "503", rateLimiterOptions: { dailyBudget: 5 } });
    expect((await runEnrichmentBatch(limited)).stopped).toBe("budget_exhausted");
    expect(limited.gateway.upstreamCalls).toBe(1);
  });

  it.each([[0, 20_000], [4, 15_000], [10, 12_000]])("paces %i RPM including retries and consecutive invocations", async (rpm, interval) => {
    const ctx = await setup(2, { failure: "503", remainingFailures: 1 });
    await runEnrichmentBatch({ ...ctx, rpm, limit: 1 });
    await runEnrichmentBatch({ ...ctx, rpm, limit: 1 });
    expect(ctx.gateway.upstreamCalls).toBe(3);
    expect(ctx.sleep.mock.calls).toEqual([[interval], [interval]]);
  });

  it("continues after a bad source and rotates failures behind untouched records", async () => {
    const ctx = await setup(3, { response: { ...output, vibeTags: ["Dark Fantasy", "dark-fantasy"] } });
    ctx.loadMetadata.mockRejectedValueOnce(new Error("source offline"));
    expect(await runEnrichmentBatch({ ...ctx, limit: 2 })).toMatchObject({ failed: 1, enriched: 1 });
    expect((await ctx.store.getSeries("1"))?.vibeTags).toEqual(["dark-fantasy"]);
    await runEnrichmentBatch({ ...ctx, limit: 1 });
    expect((await ctx.store.getSeries("2"))?.enrichmentVersion).toBe(1);
    expect((await ctx.store.getSeries("0"))?.enrichmentVersion).toBe(0);
  });

  it("does not fabricate a synopsis if no public mapping is available", async () => {
    const ctx = await setup();
    expect((await runEnrichmentBatch({ ...ctx, loadMetadata: undefined })).failed).toBe(1);
    expect(ctx.gateway.upstreamCalls).toBe(0);
  });
});
