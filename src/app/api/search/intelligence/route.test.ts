import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const rank = vi.hoisted(() => vi.fn().mockResolvedValue({
  semanticAvailable: false, scores: {}, catalogMatches: [],
}));
vi.mock("@/server/lib/search/search-intelligence-service", () => ({ rankSearchIntelligence: rank }));
vi.mock("@/server/lib/sources/content-access", () => ({ getVerifiedRequestReadOptions: async () => ({ hideNsfw: true }) }));
vi.mock("@/server/lib/security/rate-limit", () => ({
  checkRateLimitPolicy: async () => ({ success: true }),
  applyRateLimitHeaders: (response: Response) => response,
}));

import { POST } from "./route";

describe("Search Intelligence payload", () => {
  it("rejects payloads over 256 KiB without Content-Length before ranking", async () => {
    const response = await POST(new NextRequest("http://localhost/api/search/intelligence", {
      method: "POST",
      body: JSON.stringify({ ignored: "x".repeat(256 * 1024 + 1) }),
    }));
    expect(response.status).toBe(413);
    expect(rank).not.toHaveBeenCalled();
  });

  it("preserves the result envelope and tag exclude operator for supported payloads", async () => {
    const response = await POST(new NextRequest("http://localhost/api/search/intelligence", {
      method: "POST",
      body: JSON.stringify({
        query: "petualangan",
        tags: [{ raw: "-#horror", id: "horror", label: "Horror", category: "genre", confidence: 1, operator: "exclude" }],
      }),
    }));
    expect(response.status).toBe(200);
    expect(rank).toHaveBeenCalledWith({
      query: "petualangan",
      tags: [{ raw: "-#horror", id: "horror", label: "Horror", category: "genre", confidence: 1, operator: "exclude" }],
      candidates: [],
      hideNsfw: true,
      lexicalOnly: true,
    });
    expect(await response.json()).toEqual({ data: { semanticAvailable: false, scores: {}, catalogMatches: [] } });
  });
});
