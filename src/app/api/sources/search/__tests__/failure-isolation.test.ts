import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { searchSchema } from "@/server/lib/validation/api";
import { GET } from "../route";
import { sourceManager } from "@/server/lib/sources/source-manager";

vi.mock("@/server/lib/cache/redis", () => ({
  isRedisConfigured: false,
  redis: null,
}));

vi.mock("@/server/lib/security/rate-limit", () => ({
  checkRateLimitPolicy: vi.fn().mockResolvedValue({
    success: true,
    headers: { "X-RateLimit-Limit": "120" },
  }),
  createRateLimitRejection: vi.fn(),
  applyRateLimitHeaders: vi.fn((response: Response, rateLimit: { headers: Record<string, string> }) => {
    Object.entries(rateLimit.headers).forEach(([key, value]) => response.headers.set(key, value));
    return response;
  }),
}));

describe("Global Search Failure Isolation", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("distinguishes the single-source 100-code-point limit from global search", async () => {
    const search = vi.fn().mockResolvedValue({ mangas: [], hasNextPage: false });
    vi.spyOn(sourceManager, "getSource").mockResolvedValue({
      id: "shinigami", isEnabled: true, isInstalled: true, isNsfw: false,
      capabilities: { search: true }, search,
    } as unknown as Awaited<ReturnType<typeof sourceManager.getSource>>);
    const term = "東京🌙" + "a".repeat(97);
    expect(Array.from(term)).toHaveLength(100);
    for (const q of [term, term + "z", "   "]) {
      const parsed = searchSchema.safeParse({ q });
      expect(parsed.success).toBe(Array.from(q).length <= 100);
      if (parsed.success) expect(parsed.data.q).toBe(q);
      const params = new URLSearchParams({ q, sources: "shinigami" });
      const response = await GET(new NextRequest("http://localhost/api/sources/search?" + params));
      expect(response.status).toBe(200);
      expect(search.mock.calls.at(-1)?.[0]).toBe(q);
    }
  });

  it("returns 200 with partial results and failure metadata when 1 source fails and others succeed", async () => {
    const successSourceA: any = {
      id: "shinigami",
      isEnabled: true, isInstalled: true, isNsfw: false,
      capabilities: { search: true },
      search: vi.fn().mockResolvedValue({
        mangas: [{ id: "manga-1", title: "Manga 1", coverUrl: "https://img.com/1.jpg" }],
        hasNextPage: false,
      }),
    };

    const successSourceB: any = {
      id: "mangadex",
      isEnabled: true, isInstalled: true, isNsfw: false,
      capabilities: { search: true },
      search: vi.fn().mockResolvedValue({
        mangas: [{ id: "manga-2", title: "Manga 2", coverUrl: "https://img.com/2.jpg" }],
        hasNextPage: true,
      }),
    };

    const failedSource: any = {
      id: "komikindo",
      isEnabled: true, isInstalled: true, isNsfw: false,
      capabilities: { search: true },
      search: vi.fn().mockRejectedValue(new Error("Request timed out after 10000ms")),
    };

    vi.spyOn(sourceManager, "getSource").mockImplementation(async (id: string) => {
      if (id === "shinigami") return successSourceA;
      if (id === "mangadex") return successSourceB;
      if (id === "komikindo") return failedSource;
      throw new Error(`Source ${id} not found`);
    });

    const req = new NextRequest("http://localhost:3000/api/sources/search?q=solo&sources=shinigami,mangadex,komikindo&page=1");
    const res = await GET(req);

    expect(res.status).toBe(200);
    expect(res.headers.get("X-RateLimit-Limit")).toBe("120");

    const json = await res.json();
    const results = json.data.resultsBySource;

    // Successful sources return results
    expect(results.shinigami.results).toHaveLength(1);
    expect(results.shinigami.results[0].title).toBe("Manga 1");
    expect(results.shinigami.error).toBeUndefined();

    expect(results.mangadex.results).toHaveLength(1);
    expect(results.mangadex.results[0].title).toBe("Manga 2");
    expect(results.mangadex.error).toBeUndefined();

    // Failed source returns isolated error metadata without breaking the request
    expect(results.komikindo.results).toHaveLength(0);
    expect(results.komikindo.error).toBeDefined();
    expect(results.komikindo.errorCode).toBe("UPSTREAM_TIMEOUT");
  });

  it("initializes requested sources concurrently and preserves per-source failures", async () => {
    let releaseInitializations!: () => void;
    const initializationGate = new Promise<void>((resolve) => {
      releaseInitializations = resolve;
    });
    const sourceA: any = {
      id: "source-a",
      isEnabled: true,
      isInstalled: true,
      isNsfw: false,
      capabilities: { search: true },
      search: vi.fn().mockResolvedValue({ mangas: [{ id: "a", title: "A" }], hasNextPage: false }),
    };
    const sourceB: any = {
      id: "source-b",
      isEnabled: true,
      isInstalled: true,
      isNsfw: false,
      capabilities: { search: true },
      search: vi.fn().mockResolvedValue({ mangas: [{ id: "b", title: "B" }], hasNextPage: false }),
    };
    const getSource = vi.spyOn(sourceManager, "getSource").mockImplementation(async (id: string) => {
      await initializationGate;
      if (id === "source-a") return sourceA;
      if (id === "source-b") return sourceB;
      throw new Error(`Source ${id} unavailable`);
    });

    const responsePromise = GET(new NextRequest(
      "http://localhost:3000/api/sources/search?q=title&sources=source-a,source-b,source-missing&page=1",
    ));

    try {
      await vi.waitFor(() => expect(getSource).toHaveBeenCalled());
      expect(getSource).toHaveBeenCalledTimes(3);
    } finally {
      releaseInitializations();
    }

    const response = await responsePromise;
    expect(response.status).toBe(200);
    const results = (await response.json()).data.resultsBySource;
    expect(results["source-a"].results[0].title).toBe("A");
    expect(results["source-b"].results[0].title).toBe("B");
    expect(results["source-missing"].error).toContain("unavailable");
  });

  it("keeps independent provider records distinct even when IDs and titles match", async () => {
    vi.spyOn(sourceManager, "getSource").mockImplementation(async (id: string) => ({
      id, isEnabled: true, isInstalled: true, isNsfw: false,
      capabilities: { search: true },
      search: vi.fn().mockResolvedValue({
        mangas: [{ id: "same", title: "Same title", coverUrl: "/cover.jpg" }],
        hasNextPage: true,
      }),
    }) as any);
    const res = await GET(new NextRequest("http://localhost:3000/api/sources/search?q=same&sources=shinigami,mangadex&page=1"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.canonicalResults).toHaveLength(2);
    expect(json.data.canonicalResults.map((row: any) => row.primaryResult.sourceId).sort()).toEqual(["mangadex", "shinigami"]);
    expect(json.data.canonicalResults.every((row: any) => row.sourceBindings.length === 1)).toBe(true);
  });

  it("handles non-existent source gracefully with SOURCE_DOWN error code", async () => {
    vi.spyOn(sourceManager, "getSource").mockImplementation(async (id: string) => {
      throw new Error(`Source ${id} not found`);
    });

    const req = new NextRequest("http://localhost:3000/api/sources/search?q=naruto&sources=invalid-source&page=1");
    const res = await GET(req);

    expect(res.status).toBe(200);
    const json = await res.json();
    const results = json.data.resultsBySource;

    expect(results["invalid-source"].results).toHaveLength(0);
    expect(results["invalid-source"].error).toContain("not found");
    expect(results["invalid-source"].errorCode).toBe("SOURCE_DOWN");
  });

  it("applies validated per-source facets over shared filters", async () => {
    const search = vi.fn().mockResolvedValue({ mangas: [], hasNextPage: false });
    vi.spyOn(sourceManager, "getSource").mockResolvedValue({
      id: "mangadex",
      isEnabled: true,
      isInstalled: true,
      isNsfw: false,
      capabilities: { search: true, filters: true },
      search,
    } as any);

    const filtersBySource = encodeURIComponent(JSON.stringify({
      mangadex: { "genre[]": ["romance"], "format[]": ["manga"] },
    }));
    const res = await GET(new NextRequest(
      `http://localhost:3000/api/sources/search?q=&sources=mangadex&page=1&status=ongoing&filtersBySource=${filtersBySource}`,
    ));

    expect(res.status).toBe(200);
    expect(search).toHaveBeenCalledWith("", 1, {
      status: "ongoing",
      "genre[]": ["romance"],
      "format[]": ["manga"],
    }, expect.any(Object));
  });

  it("never returns unfiltered rows as matches for unsupported source facets", async () => {
    const search = vi.fn().mockResolvedValue({ mangas: [{ id: "unfiltered", title: "Unfiltered" }], hasNextPage: false });
    vi.spyOn(sourceManager, "getSource").mockResolvedValue({
      id: "source-without-facets", isEnabled: true, isInstalled: true, isNsfw: false,
      capabilities: { search: true, filters: false }, search,
    } as any);
    const res = await GET(new NextRequest(
      "http://localhost:3000/api/sources/search?q=&sources=source-without-facets&page=1&genre%5B%5D=action",
    ));
    expect(res.status).toBe(200);
    expect((await res.json()).data.resultsBySource["source-without-facets"]).toMatchObject({
      results: [], partial: true, error: expect.any(String),
    });
    expect(search).not.toHaveBeenCalled();
  });

  it("rejects malformed per-source facets before loading a provider", async () => {
    const getSource = vi.spyOn(sourceManager, "getSource");
    const invalid = encodeURIComponent(JSON.stringify({ mangadex: { "genre[]": ["romance", 1] } }));
    const res = await GET(new NextRequest(
      `http://localhost:3000/api/sources/search?q=&sources=mangadex&page=1&filtersBySource=${invalid}`,
    ));

    expect(res.status).toBe(400);
    expect(getSource).not.toHaveBeenCalled();
  });
});
