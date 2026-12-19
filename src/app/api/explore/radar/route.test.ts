import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getGeminiGateway, MockGeminiGateway, resetGeminiGatewayForTesting } from "@/server/lib/ai/gemini-gateway";
import { MemoryCanonicalStore, setCanonicalStoreForTesting } from "@/server/lib/sources/canonical-store";
import { buildSourceMapping } from "@/server/lib/sources/canonical-matcher";
import { GET } from "./route";

const ready = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/server/lib/cache/redis", () => ({ isRedisConfigured: true, ensureRedisReady: ready }));
vi.mock("@/server/lib/sources/runtime-sources", async () => {
  const { sourceRegistry } = await import("@/shared/sources/source-registry");
  return { getRuntimeSources: async () => sourceRegistry };
});

const sourceId = "shinigami";
const at = "2026-12-19T00:00:00.000Z";
const radar = { mcArchetype: "anti hero", tone: ["dark", "Dark"], pacing: "slow-burn", flags: ["non-harem"] };
let store: MemoryCanonicalStore;

async function seed(id: string, readerRadar: unknown, vibeTags: string[] = []) {
  await store.upsertSeries({
    canonicalId: id, primaryTitle: "Title " + id, altTitles: [], format: "manga", readerRadar, vibeTags,
    enrichmentVersion: 1, createdAt: at, updatedAt: at,
  });
  await store.upsertMapping(buildSourceMapping({ sourceId, sourceSlug: id, title: "Title " + id }, id, 1, at));
}

function request(params = "", disabled: string[] = []) {
  return GET(new NextRequest("https://local.test/api/explore/radar?" + params, {
    headers: { cookie: "yomirra-disabled-sources=" + encodeURIComponent(JSON.stringify(disabled)) },
  }));
}

describe("GET reader radar", () => {
  beforeEach(() => {
    resetGeminiGatewayForTesting();
    store = new MemoryCanonicalStore();
    setCanonicalStoreForTesting(store);
  });
  afterEach(() => {
    setCanonicalStoreForTesting(null);
    resetGeminiGatewayForTesting();
  });

  it("intersects exact normalized chips, keeps unfiltered facets and never invokes Gemini", async () => {
    await seed("a", radar);
    await seed("b", { ...radar, flags: ["harem"] });
    await seed("c", { ...radar, tone: ["light"] });
    await seed("d", { ...radar, flags: ["hidden"] }, ["hentai"]);
    await seed("e", { tone: "invalid" });
    const gateway = getGeminiGateway();
    expect(gateway).toBeInstanceOf(MockGeminiGateway);
    const generate = vi.spyOn(gateway, "generate");
    const response = await request("chip=tone:dark&chip=flags:non-harem&chip=mcArchetype:anti-hero&chip=pacing:slow-burn");
    expect(response.headers.get("cache-control")).toContain("private");
    expect((await response.json()).data).toMatchObject({
      items: [{ sourceId, manga: { id: "a" } }], total: 1, hasNextPage: false,
      facets: { flags: ["harem", "non-harem"], tone: ["dark", "light"] },
    });
    expect(generate).not.toHaveBeenCalled();
  });

  it("applies disabled source preferences to badges as well as cards", async () => {
    await seed("a", radar);
    for (const response of [await request("source=" + sourceId, [sourceId]), await request("source=unknown")]) {
      expect((await response.json()).data).toMatchObject({ total: 0, items: [], facets: { flags: [] } });
    }
  });

  it("filters the enriched catalog before pagination, including later cursor pages", async () => {
    for (let i = 0; i < 68; i++) await seed(String(i).padStart(2, "0"), i === 67 ? { ...radar, flags: ["hiatus"] } : radar);
    const last = (await (await request("page=3")).json()).data;
    expect(last.items).toHaveLength(20);
    expect(last.hasNextPage).toBe(false);
    expect((await (await request("chip=flags:hiatus")).json()).data).toMatchObject({ total: 1, items: [{ manga: { id: "67" } }] });
  });

  it("rejects malformed filters and reports a failed catalog read to the retry UI", async () => {
    expect((await request("chip=unknown:dark")).status).toBe(400);
    expect((await request("page=0")).status).toBe(400);
    vi.spyOn(store, "listEnrichedPage").mockRejectedValueOnce(new Error("offline"));
    expect((await request()).status).toBe(503);
  });

  it("does not report an empty catalog when the configured source store is unavailable", async () => {
    await seed("moon", radar);
    ready.mockRejectedValueOnce(new Error("not connected"));
    expect((await request()).status).toBe(503);
    expect((await (await request()).json()).data.total).toBe(1);
  });

  it("stops walking cursor pages when a newer chip selection cancels the request", async () => {
    const controller = new AbortController();
    const read = vi.spyOn(store, "listEnrichedPage").mockImplementationOnce(async () => {
      controller.abort();
      return Array.from({ length: 64 }, (_, index) => ({
        canonicalId: String(index), primaryTitle: "Moon", format: "manga" as const,
        vibeTags: [], bindings: [], readerRadar: radar,
      }));
    });
    const response = await GET(new NextRequest("https://local.test/api/explore/radar", {
      signal: controller.signal,
    }));
    expect(response.status).toBe(503);
    expect(read).toHaveBeenCalledTimes(1);
  });
});
