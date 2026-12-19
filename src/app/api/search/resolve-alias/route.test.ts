import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({
  resolve: vi.fn(), limit: vi.fn(async () => ({ success: true, headers: {} })),
}));
vi.mock("@/server/lib/search/alias-rescue", () => ({ resolveAlias: mocks.resolve }));
vi.mock("@/server/lib/search/title-fanout", () => ({ activeTitleSources: () => ["a"] }));
vi.mock("@/server/lib/sources/content-access", () => ({ getVerifiedRequestReadOptions: () => ({ hideNsfw: true }) }));
vi.mock("@/server/lib/security/rate-limit", async (original) => ({
  ...await original<typeof import("@/server/lib/security/rate-limit")>(), checkRateLimit: mocks.limit,
}));
const request = (payload: unknown) => POST(new NextRequest("http://localhost/api/search/resolve-alias", {
  method: "POST", body: JSON.stringify(payload),
}));

describe("POST resolve-alias", () => {
  it("requires an explicit or empty trigger, bounded query and nonempty scope", async () => {
    for (const payload of [{ query: "orv" }, { query: "orv", trigger: "title" },
      { query: "orv", sourceIds: [], trigger: "empty" }, { query: "x".repeat(201), trigger: "explicit" }]) {
      expect((await request(payload)).status).toBe(400);
    }
    expect(mocks.resolve).not.toHaveBeenCalled();
  });

  it("applies the 10/hr limiter and preserves silent fallback", async () => {
    mocks.limit.mockResolvedValueOnce({ success: false, headers: {} });
    const response = await request({ query: "orv", trigger: "empty" });
    expect(mocks.limit).toHaveBeenCalledWith(expect.any(Request), 10, 3600, false, "resolve-alias");
    expect(await response.json()).toEqual({ data: { ok: false, fallback: true } });
    expect(mocks.resolve).not.toHaveBeenCalled();
  });

  it("uses only validated active sources and private response caching", async () => {
    mocks.resolve.mockResolvedValueOnce({ ok: true, items: [], partial: false, resolvedTitles: ["One"] });
    const response = await request({ query: "orv", trigger: "explicit" });
    expect(mocks.resolve).toHaveBeenCalledWith("orv", expect.any(String), expect.objectContaining({
      sourceIds: ["a"], readOptions: { hideNsfw: true },
    }));
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect((await response.json()).data.ok).toBe(true);
  });
});
