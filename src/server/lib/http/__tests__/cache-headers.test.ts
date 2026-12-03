import { describe, expect, it } from "vitest";
import type { NextRequest } from "next/server";
import { ADULT_SESSION_COOKIE } from "@/server/lib/auth/admin-auth";
import {
  CONTENT_PREFERENCE_COOKIE,
  DATA_SAVER_COOKIE,
  LANGUAGE_PREFERENCE_COOKIE,
} from "@/shared/sources/content-policy";
import {
  applySourceCacheHeaders,
  applyStaticPublicCacheHeaders,
  isPubliclyCacheableRequest,
} from "../cache-headers";

function mockRequest(url: string, cookies: Record<string, string> = {}): NextRequest {
  const nextUrl = new URL(url, "https://yomirra.local");
  const cookieMap = new Map(Object.entries(cookies));
  return {
    nextUrl,
    cookies: {
      has: (name: string) => cookieMap.has(name),
      get: (name: string) => (cookieMap.has(name) ? { name, value: cookieMap.get(name)! } : undefined),
    },
  } as unknown as NextRequest;
}

describe("http cache-headers", () => {
  const policy = { maxAge: 120, sMaxAge: 900, staleWhileRevalidate: 3600 };

  it("allows public CDN caching only when request cookies/query do not diverge", () => {
    expect(
      isPubliclyCacheableRequest(mockRequest("https://yomirra.local/api/sources/komiku/popular"), {
        hideNsfw: true,
      }),
    ).toBe(true);

    expect(
      isPubliclyCacheableRequest(
        mockRequest("https://yomirra.local/api/sources/komiku/popular?languages=id,en&dataSaver=1", {
          [LANGUAGE_PREFERENCE_COOKIE]: "id,en",
          [DATA_SAVER_COOKIE]: "1",
        }),
        { hideNsfw: true, preferredLanguages: ["id", "en"] },
      ),
    ).toBe(true);
  });

  it("rejects public CDN caching for unkeyed preference cookies, dynamic manifests, and adult signals", () => {
    expect(
      isPubliclyCacheableRequest(
        mockRequest("https://yomirra.local/api/sources/komiku/popular", {
          [LANGUAGE_PREFERENCE_COOKIE]: "en",
        }),
        { hideNsfw: true },
      ),
    ).toBe(false);

    expect(
      isPubliclyCacheableRequest(
        mockRequest("https://yomirra.local/api/sources/komiku/popular", {
          [DATA_SAVER_COOKIE]: "1",
        }),
        { hideNsfw: true },
      ),
    ).toBe(false);

    expect(
      isPubliclyCacheableRequest(
        mockRequest("https://yomirra.local/api/sources/komiku/popular", {
          [ADULT_SESSION_COOKIE]: "token",
        }),
        { hideNsfw: true },
      ),
    ).toBe(false);

    expect(
      isPubliclyCacheableRequest(
        mockRequest("https://yomirra.local/api/sources/komiku/popular", {
          [CONTENT_PREFERENCE_COOKIE]: "false",
        }),
        { hideNsfw: true },
      ),
    ).toBe(false);

    expect(
      isPubliclyCacheableRequest(
        mockRequest("https://yomirra.local/api/sources/custom/popular?manifestUrl=https%3A%2F%2Fexample.com"),
        { hideNsfw: true },
      ),
    ).toBe(false);

    expect(
      isPubliclyCacheableRequest(mockRequest("https://yomirra.local/api/sources/custom/popular"), {
        hideNsfw: true,
      }, { hasDynamicManifest: true }),
    ).toBe(false);
  });

  it("applies private no-store on errors and adult ephemeral responses, private max-age on safe ephemeral", () => {
    const okRes = new Response("ok", { status: 200 });
    applySourceCacheHeaders(
      okRes,
      mockRequest("https://yomirra.local/api/sources/mangadex/manga/1/chapters/2/pages"),
      { hideNsfw: true },
      { headers: { "X-RateLimit-Remaining": "59" } },
      policy,
      { ephemeral: true },
    );
    expect(okRes.headers.get("Cache-Control")).toBe("private, max-age=120");
    expect(okRes.headers.get("CDN-Cache-Control")).toBeNull();
    expect(okRes.headers.get("X-RateLimit-Remaining")).toBe("59");

    const adultEphemeral = new Response("ok", { status: 200 });
    applySourceCacheHeaders(
      adultEphemeral,
      mockRequest("https://yomirra.local/api/sources/mangadex/manga/1/chapters/2/pages", {
        [ADULT_SESSION_COOKIE]: "1",
      }),
      { hideNsfw: false },
      { headers: { "X-RateLimit-Remaining": "58" } },
      policy,
      { ephemeral: true },
    );
    expect(adultEphemeral.headers.get("Cache-Control")).toBe("private, no-store");

    const errRes = applyStaticPublicCacheHeaders(new Response("err", { status: 500 }), policy);
    expect(errRes.headers.get("Cache-Control")).toBe("private, no-store");
  });
});
