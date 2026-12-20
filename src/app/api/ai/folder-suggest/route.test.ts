import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { MockGeminiGateway } from "@/server/lib/ai/gemini-gateway";
import { CacheManager, MemoryAiCacheStore } from "@/server/lib/cache/cache-manager";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({
  gateway: vi.fn(), limit: vi.fn(async () => ({ success: true, headers: {} })),
}));
vi.mock("@/server/lib/ai/gemini-gateway", async (original) => ({
  ...await original<typeof import("@/server/lib/ai/gemini-gateway")>(), getGeminiGateway: mocks.gateway,
}));
vi.mock("@/server/lib/security/rate-limit", async (original) => ({
  ...await original<typeof import("@/server/lib/security/rate-limit")>(), checkRateLimit: mocks.limit,
}));

function setup() {
  const store = new MemoryAiCacheStore();
  const write = vi.spyOn(store, "set");
  const cacheManager = new CacheManager({ store });
  const gateway = new MockGeminiGateway({ cacheManager });
  mocks.gateway.mockReturnValue(gateway);
  return { gateway, write, cacheManager };
}

const item = { id: "saved-private", title: "Murim", vibeTags: ["Martial Arts"] };
const batch = { folderName: "Sistem", items: [item] };
const fallback = { data: { ok: false, fallback: true } };
const post = (payload: unknown = batch) => POST(new NextRequest("http://localhost/api/ai/folder-suggest", {
  method: "POST", body: JSON.stringify(payload),
}));

describe("folder suggestions", () => {
  it("keeps 200 escaped rows in one valid bounded prompt, including the last title", async () => {
    const { gateway } = setup();
    const items = Array.from({ length: 200 }, (_, i) => ({
      id: "private-" + i, title: String(i).padStart(3, "0") + '🐉"\n'.repeat(48),
      vibeTags: ["\t".repeat(45) + "abc", "x", "y", "z", "other"],
    }));
    gateway.setResponse({ suggestions: [{ id: "item-200", rationale: "Sama\n tema" }], folderSeedTags: ["Sistem"] });
    const response = await post({ ...batch, items });
    expect(await response.json()).toEqual({ data: {
      ok: true, suggestions: [{ id: "private-199", rationale: "Sama tema" }], folderSeedTags: ["sistem"],
    } });
    expect(gateway.upstreamCalls).toBe(1);
    const { prompt } = gateway.upstreamRequests[0];
    expect(prompt).not.toContain("private-");
    expect(prompt.length).toBeLessThanOrEqual(12000);
    expect(JSON.parse(prompt).items).toHaveLength(200);
    expect(JSON.parse(prompt).items[199][1]).toMatch(/^199/);
  });

  it("writes a 24h cache once, remaps reordered references on a hit and strips private fields", async () => {
    const { gateway, write, cacheManager } = setup();
    const other = { id: "private-2", title: "Zero me@example.org", vibeTags: ["Bearer secretKey123"] };
    const response = await post({ ...batch, items: [other, item] });
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect((await response.json()).data).toMatchObject({
      suggestions: [{ id: item.id, rationale: expect.any(String) }], folderSeedTags: ["martial-arts"],
    });
    expect(gateway.upstreamCalls).toBe(1);
    expect(gateway.upstreamRequests[0].prompt).not.toMatch(/private|example\.org|secretKey123/);
    expect(write).toHaveBeenCalledWith(expect.objectContaining({ cacheKey: expect.stringMatching(/^v1:folder:[a-f0-9]{32}$/) }), 86400);
    cacheManager.clearL1();
    gateway.resetUpstream();
    const repeat = await post({ ...batch, items: [{ ...item, id: "changed" }, other] });
    expect((await repeat.json()).data.suggestions[0].id).toBe("changed");
    expect(gateway.upstreamCalls).toBe(0);
  });

  it.each(["429", "timeout", "invalid_json", "invalid_schema"] as const)("falls back without caching %s", async (failure) => {
    const { gateway, write } = setup();
    gateway.setFailure(failure);
    expect(await (await post()).json()).toEqual(fallback);
    expect(gateway.upstreamCalls).toBe(1);
    expect(write).not.toHaveBeenCalled();
  });

  it("does not cache hallucinated or repeated references", async () => {
    const { gateway, write } = setup();
    for (const ids of [["item-2"], ["item-1", "item-1"]]) {
      gateway.setResponse({ suggestions: ids.map((id) => ({ id, rationale: "Sistem" })) });
      expect(await (await post()).json()).toEqual(fallback);
    }
    expect(write).not.toHaveBeenCalled();
  });

  it("silently limits to six requests per hour per IP", async () => {
    const { gateway } = setup();
    mocks.limit.mockResolvedValueOnce({ success: false, headers: {} });
    expect(await (await post()).json()).toEqual(fallback);
    expect(mocks.limit).toHaveBeenCalledWith(expect.any(Request), 6, 3600, false, "folder-suggest");
    expect(gateway.upstreamCalls).toBe(0);
  });

  it("rejects extra data and invalid or oversized batches before lookup", async () => {
    const { gateway } = setup();
    for (const payload of [{ ...batch, notes: "private" }, { ...batch, folderName: " " },
      { ...batch, items: [] }, { ...batch, items: [item, item] }, { ...batch, items: [{ ...item, userId: "x" }] },
      { ...batch, items: [{ ...item, vibeTags: Array(6).fill("x") }] },
      { ...batch, items: Array.from({ length: 201 }, (_, id) => ({ ...item, id: String(id) })) }]) {
      expect((await post(payload)).status).toBe(400);
    }
    expect((await post("x".repeat(384 * 1024))).status).toBe(413);
    expect(await (await post({ ...batch, folderName: "only@example.org" })).json()).toEqual(fallback);
    expect(gateway.upstreamCalls).toBe(0);
  });
});
