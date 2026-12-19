import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({
  search: vi.fn(), active: vi.fn(() => ["a"]), limit: vi.fn(async () => ({ success: true, headers: {} })),
}));
vi.mock("@/server/lib/search/plot-detective", () => ({ searchPlot: mocks.search }));
vi.mock("@/server/lib/search/title-fanout", () => ({ activeTitleSources: mocks.active }));
vi.mock("@/server/lib/sources/content-access", () => ({ getVerifiedRequestReadOptions: () => ({ hideNsfw: true }) }));
vi.mock("@/server/lib/security/rate-limit", async (original) => ({
  ...await original<typeof import("@/server/lib/security/rate-limit")>(), checkRateLimit: mocks.limit,
}));
const request = (payload: unknown) => POST(new NextRequest("http://localhost/api/search/plot-detective", {
  method: "POST", body: JSON.stringify(payload),
}));

describe("POST plot-detective", () => {
  it("rejects private notes, oversized plots and ambiguous source scopes", async () => {
    for (const payload of [{ query: "story", notes: "private" }, { query: " " }, { query: "x".repeat(1201) },
      { query: "story", sourceIds: [] }, { query: "story", sourceIds: ["a"], disabledSourceIds: ["a"] }]) {
      expect((await request(payload)).status).toBe(400);
    }
    expect(mocks.search).not.toHaveBeenCalled();
  });

  it("limits to six per IP per hour and returns a silent fallback without querying sources", async () => {
    mocks.limit.mockResolvedValueOnce({ success: false, headers: {} });
    const response = await request({ query: "story" });
    expect(mocks.limit).toHaveBeenCalledWith(expect.any(Request), 6, 3600, false, "plot-detective");
    expect(await response.json()).toEqual({ data: { ok: false, fallback: true } });
    expect(mocks.search).not.toHaveBeenCalled();
  });

  it("applies verified preferences, respects exclusions and avoids shared response caching", async () => {
    mocks.search.mockResolvedValueOnce({ ok: true, candidates: [{ title: "Moon" }] });
    const response = await request({ query: "story", disabledSourceIds: ["b"] });
    expect(mocks.active).toHaveBeenCalledWith({ disabledSourceIds: ["b"] }, { hideNsfw: true });
    expect(mocks.search).toHaveBeenCalledWith("story", expect.any(String), expect.objectContaining({
      sourceIds: ["a"], readOptions: { hideNsfw: true },
    }));
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect((await response.json()).data.ok).toBe(true);
  });
});
