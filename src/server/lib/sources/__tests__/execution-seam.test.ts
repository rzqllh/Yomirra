import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { z } from "zod";
import {
  executeMultiSourceRoute,
  executeSourceRoute,
  SourceExecutionError,
} from "../execution-seam";
import { sourceManager } from "../source-manager";
import { checkRateLimitPolicy } from "@/server/lib/security/rate-limit";
import type { MangaSource } from "@/shared/sources/source-types";

vi.mock("@/server/lib/cache/redis", () => ({
  isRedisConfigured: false,
  isRedisCommandAllowed: () => false,
  redis: null,
}));

vi.mock("@/server/lib/security/rate-limit", () => ({
  checkRateLimitPolicy: vi.fn(),
  createRateLimitRejection: vi.fn((rateLimit: { headers: Record<string, string>; unavailable?: boolean }) =>
    new Response(
      JSON.stringify({
        error: { message: rateLimit.unavailable ? "Service temporarily unavailable" : "Too Many Requests" },
      }),
      {
        status: rateLimit.unavailable ? 503 : 429,
        headers: { ...rateLimit.headers, "Cache-Control": "private, no-store" },
      }
    )
  ),
  applyRateLimitHeaders: vi.fn((response: Response, rateLimit: { headers: Record<string, string> }) => {
    Object.entries(rateLimit.headers).forEach(([key, value]) => response.headers.set(key, value));
    return response;
  }),
}));

function makeSource(overrides: Partial<MangaSource> = {}): MangaSource {
  return {
    id: "shinigami",
    name: "Shinigami",
    baseUrl: "https://s1.shinigami.mx",
    isEnabled: true,
    isInstalled: true,
    isNsfw: false,
    isDynamic: false,
    capabilities: {
      popular: true,
      latest: true,
      search: true,
      detail: true,
      chapters: true,
      pages: true,
      filters: true,
    },
    getPopular: vi.fn(async () => ({ mangas: [], hasNextPage: false })),
    getLatest: vi.fn(async () => ({ mangas: [], hasNextPage: false })),
    search: vi.fn(async () => ({ mangas: [], hasNextPage: false })),
    getDetail: vi.fn(),
    getChapters: vi.fn(),
    getPages: vi.fn(),
    getFilters: vi.fn(async () => ({ genres: [], formats: [], statuses: [], sorts: [] })),
    ...overrides,
  };
}

describe("SourceExecutionSeam", () => {
  const policy = { maxAge: 120, sMaxAge: 900, staleWhileRevalidate: 3600 };

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(checkRateLimitPolicy).mockResolvedValue({
      success: true,
      headers: {
        "X-RateLimit-Limit": "120",
        "X-RateLimit-Remaining": "119",
        "X-RateLimit-Reset": "60",
      },
    });
  });

  it("enforces rate limit policy and returns 429 with private no-store and Retry-After", async () => {
    vi.mocked(checkRateLimitPolicy).mockResolvedValueOnce({
      success: false,
      headers: {
        "X-RateLimit-Limit": "120",
        "X-RateLimit-Remaining": "0",
        "X-RateLimit-Reset": "45",
      },
    });

    const getSource = vi.spyOn(sourceManager, "getSource");
    const res = await executeSourceRoute({
      request: new NextRequest("https://yomirra.example/api/sources/shinigami/popular?page=1"),
      params: Promise.resolve({ sourceId: "shinigami" }),
      paramsSchema: z.object({ sourceId: z.string().min(1) }),
      stage: "search",
      requiredCapability: "popular",
      cachePolicy: policy,
      execute: async () => ({ ok: true }),
    });

    expect(res.status).toBe(429);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("Retry-After")).toBe("45");
    expect(res.headers.get("X-RateLimit-Remaining")).toBe("0");
    expect(getSource).not.toHaveBeenCalled();
  });

  it("invokes sourceManager.withScopedSource and applies public cache headers for safe static sources", async () => {
    const source = makeSource();
    const withScopedSpy = vi.spyOn(sourceManager, "withScopedSource").mockImplementation(async (_id, handler) => {
      return handler(source);
    });

    const res = await executeSourceRoute({
      request: new NextRequest("https://yomirra.example/api/sources/shinigami/popular?page=1"),
      params: Promise.resolve({ sourceId: "shinigami" }),
      paramsSchema: z.object({ sourceId: z.string().min(1) }),
      stage: "search",
      requiredCapability: "popular",
      cachePolicy: policy,
      execute: async ({ source: scoped }) => scoped.getPopular(1),
    });

    expect(withScopedSpy).toHaveBeenCalledWith("shinigami", expect.any(Function), { manifestUrl: null });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=120, s-maxage=900, stale-while-revalidate=3600");
    expect(res.headers.get("CDN-Cache-Control")).toBe("public, s-maxage=900, stale-while-revalidate=3600");
  });

  it("rejects NSFW sources fail-closed by default with 403 and Cache-Control private no-store", async () => {
    const nsfwSource = makeSource({ id: "komikindo", isNsfw: true });
    vi.spyOn(sourceManager, "getSource").mockResolvedValue(nsfwSource);

    const res = await executeSourceRoute({
      request: new NextRequest("https://yomirra.example/api/sources/komikindo/popular?hideNsfw=false"),
      params: Promise.resolve({ sourceId: "komikindo" }),
      paramsSchema: z.object({ sourceId: z.string().min(1) }),
      stage: "search",
      requiredCapability: "popular",
      cachePolicy: policy,
      execute: async ({ source }) => source.getPopular(1),
    });

    expect(res.status).toBe(403);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("CDN-Cache-Control")).toBeNull();
    expect(res.headers.get("X-RateLimit-Remaining")).toBe("119");
    expect(nsfwSource.getPopular).not.toHaveBeenCalled();
    const json = await res.json();
    expect(json.error.code).toBe("CONTENT_RESTRICTED");
  });

  it("maps unsupported capabilities via SourceExecutionError with status 501 and private no-store", async () => {
    const source = makeSource({
      capabilities: {
        popular: false,
        latest: true,
        search: true,
        detail: true,
        chapters: true,
        pages: true,
      },
    });
    vi.spyOn(sourceManager, "getSource").mockResolvedValue(source);

    const res = await executeSourceRoute({
      request: new NextRequest("https://yomirra.example/api/sources/shinigami/popular"),
      params: Promise.resolve({ sourceId: "shinigami" }),
      paramsSchema: z.object({ sourceId: z.string().min(1) }),
      stage: "search",
      requiredCapability: "popular",
      cachePolicy: policy,
      execute: async ({ source: src }) => src.getPopular(1),
    });

    expect(res.status).toBe(501);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(source.getPopular).not.toHaveBeenCalled();
    const json = await res.json();
    expect(json.error.code).toBe("CAPABILITY_UNSUPPORTED");
  });

  it("keeps ephemeral capabilities private with max-age=120 when safe", async () => {
    const ephemeralSource = makeSource({
      id: "custom-ephemeral-cdn",
      capabilities: {
        popular: true,
        latest: true,
        search: true,
        detail: true,
        chapters: true,
        pages: true,
        ephemeralPageUrls: true,
      },
    });
    vi.spyOn(sourceManager, "getSource").mockResolvedValue(ephemeralSource);

    const res = await executeSourceRoute({
      request: new NextRequest("https://yomirra.example/api/sources/custom-ephemeral-cdn/manga/1/chapters/2/pages"),
      params: Promise.resolve({ sourceId: "custom-ephemeral-cdn" }),
      paramsSchema: z.object({ sourceId: z.string().min(1) }),
      stage: "pages",
      requiredCapability: "pages",
      cachePolicy: policy,
      ephemeral: ({ capabilities }) => capabilities.ephemeralPageUrls,
      execute: async () => ({ chapterId: "2", pages: [] }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, max-age=120");
    expect(res.headers.get("CDN-Cache-Control")).toBeNull();
  });

  it("maps SourceExecutionError in executeMultiSourceRoute to private no-store with rate-limit headers", async () => {
    const res = await executeMultiSourceRoute({
      request: new NextRequest("https://yomirra.example/api/sources/search"),
      cachePolicy: policy,
      parseContext: () => {
        throw new SourceExecutionError("Missing sources", {
          code: "INVALID_REQUEST",
          statusCode: 400,
          stage: "search",
        });
      },
      execute: async () => ({ data: {} }),
    });

    expect(res.status).toBe(400);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("X-RateLimit-Limit")).toBe("120");
    const json = await res.json();
    expect(json.error.code).toBe("INVALID_REQUEST");
  });
});
