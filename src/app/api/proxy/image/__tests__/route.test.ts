import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { GET } from "../route";
import { verifyVerifiedAdultSession } from "@/server/lib/auth/admin-auth";
import { signChapterImages, signImageUrl } from "@/server/lib/sign-proxy-url";
import { IMAGE_PROXY_VERSION } from "@/shared/lib/image-proxy-version";
import { safeFetch } from "@/server/lib/security/outbound-policy";
import { encodeMangaDexReadingScope } from "@/server/lib/sources/adapters/mangadex/reading-policy";

vi.mock("@/server/lib/auth/admin-auth", () => ({
  ADULT_SESSION_COOKIE: "yomirra_adult_session",
  verifyVerifiedAdultSession: vi.fn(),
}));
vi.mock("@/server/lib/cache/redis", () => ({
  ensureRedisReady: vi.fn(),
  isRedisConfigured: false,
  redis: { get: vi.fn() },
}));
vi.mock("@/server/lib/security/outbound-policy", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/server/lib/security/outbound-policy")>(),
  safeFetch: vi.fn(),
}));
vi.mock("@/server/lib/security/rate-limit", () => ({
  checkRateLimitPolicy: async () => ({
    success: true,
    headers: { "X-RateLimit-Limit": "600", "X-RateLimit-Remaining": "599", "X-RateLimit-Reset": "60" },
  }),
  applyRateLimitHeaders: (response: Response, rateLimit: { headers: Record<string, string> }) => {
    for (const [key, value] of Object.entries(rateLimit.headers)) {
      response.headers.set(key, value);
    }
    return response;
  },
}));

const fixtureOrigin = "https://yomirra.test";
const fixturePage = "https://example.test/page.jpg";
const publicImage = (url = fixturePage, scope?: string) => new URL(signImageUrl(url, undefined, scope), fixtureOrigin);
const restrictedImage = (url = fixturePage) => signChapterImages(
  { chapterId: "Chapter-Exact", pages: [{ index: 0, url }] }, "fixture-source", "work", undefined,
  { hideNsfw: false }, "fixture-session",
).pages[0].url;
const requestFor = (url: string | URL, session?: string, optedIn = true) => new NextRequest(new URL(url, fixtureOrigin), {
  headers: session ? { cookie: `yomirra_adult_session=${session}; yomirra-hide-nsfw=${!optedIn}` } : undefined,
});

beforeEach(() => {
  vi.mocked(safeFetch).mockReset();
  vi.mocked(verifyVerifiedAdultSession).mockReset();
});

it("bounds concurrent image streams and frees slots when a client cancels", async () => {
  const cancel = vi.fn();
  vi.mocked(safeFetch).mockImplementation(async () => new Response(
    new ReadableStream({ cancel }),
    { headers: { "Content-Type": "image/jpeg" } },
  ));
  const request = () => requestFor(publicImage());
  const streams = await Promise.all(Array.from({ length: 16 }, () => GET(request())));
  try {
    expect(streams.every((response) => response.ok)).toBe(true);
    const busy = await GET(request());
    expect(busy.status).toBe(503);
    expect(busy.headers.get("Retry-After")).toBe("2");
    expect(safeFetch).toHaveBeenCalledTimes(16);

    await streams[0].body!.cancel();
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
    const next = await GET(request());
    expect(next.status).toBe(200);
    await next.body!.cancel();
  } finally {
    await Promise.all(streams.map((stream) => stream.body?.cancel()));
  }
});

it.each(["v=2", "sig=second", "url=https://example.test/other.jpg", "ref=a&ref=b", "retry=4", "alias=1"])(
  "rejects ambiguous cache-key query %s before fetching upstream",
  async (suffix) => {
    vi.mocked(safeFetch).mockClear();
    const request = requestFor(`${publicImage()}&${suffix}`);
    expect((await GET(request)).status).toBe(400);
    expect(safeFetch).not.toHaveBeenCalled();
  }
);

it("rejects URLs from the retired signature format before fetching", async () => {
  const url = publicImage();
  url.searchParams.set("v", "2");
  expect((await GET(requestFor(url))).status).toBe(403);
  url.searchParams.set("v", IMAGE_PROXY_VERSION);
  url.searchParams.delete("sig");
  expect((await GET(requestFor(url))).status).toBe(400);
  expect(safeFetch).not.toHaveBeenCalled();
});

it("binds the signed public chapter to its initial HTTPS origin without changing the upstream URL", async () => {
  const url = "https://EXAMPLE.test:443/page.jpg?signature=a%2Fb";
  const chapter = signChapterImages(
    { chapterId: "fixture", pages: [{ index: 0, url }] }, "fixture-source", "work", undefined,
    { hideNsfw: true }, undefined,
  );
  const requestUrl = new URL(chapter.pages[0].url, fixtureOrigin);
  expect(requestUrl.searchParams.get("chapter")).toBe("1");
  const tampered = new URL(requestUrl);
  tampered.searchParams.delete("chapter");
  expect((await GET(requestFor(tampered))).status).toBe(403);
  const cover = publicImage();
  cover.searchParams.set("chapter", "1");
  expect((await GET(requestFor(cover))).status).toBe(403);
  expect(safeFetch).not.toHaveBeenCalled();

  vi.mocked(safeFetch).mockResolvedValueOnce(new Response("image", { headers: { "Content-Type": "image/jpeg" } }));
  const response = await GET(requestFor(requestUrl));
  expect(response.status).toBe(200);
  expect(safeFetch).toHaveBeenCalledWith(url, expect.objectContaining({ allowedOrigins: ["https://example.test"] }));
  await response.text();
});

it("preserves supported retry URLs", async () => {
  vi.mocked(safeFetch).mockResolvedValueOnce(new Response("image", { headers: { "Content-Type": "image/jpeg" } }));
  const response = await GET(requestFor(`${publicImage()}&retry=3`));
  expect(response.status).toBe(200);
  expect(vi.mocked(safeFetch).mock.calls[0][1]?.allowedOrigins).toBeUndefined();
  await response.text();
});

it.each(["image/svg+xml", "text/html", "application/octet-stream", ""])(
  "rejects active, missing and unsupported image type %j",
  async (contentType) => {
    const headers = contentType ? { "Content-Type": contentType } : undefined;
    vi.mocked(safeFetch).mockResolvedValueOnce(new Response(new Uint8Array([1, 2]), { headers }));
    const request = requestFor(publicImage());
    expect((await GET(request)).status).toBe(400);
  }
);

it("isolates accepted raster images if opened as documents and marks stable URLs CDN-cacheable without client rate-limit headers", async () => {
  vi.mocked(safeFetch).mockResolvedValueOnce(new Response("image", { headers: { "Content-Type": "image/webp" } }));
  const response = await GET(requestFor(publicImage(), "fixture-session"));
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Security-Policy")).toContain("sandbox");
  expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(response.headers.get("Cache-Control")).toBe("public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800");
  expect(response.headers.get("CDN-Cache-Control")).toBe("public, s-maxage=86400, stale-while-revalidate=604800");
  expect(response.headers.get("X-RateLimit-Limit")).toBeNull();
  await response.text();
});

it("keeps scoped MangaDex reader images private and disables caching", async () => {
  vi.mocked(safeFetch).mockResolvedValueOnce(new Response("image", { headers: { "Content-Type": "image/jpeg" } }));
  const scope = encodeMangaDexReadingScope({ mangaId: "work", chapterId: "chapter", groupIds: ["group"] });
  const response = await GET(requestFor(publicImage("https://img.mangadex.network/data/hash/1.jpg", scope)));
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(response.headers.get("CDN-Cache-Control")).toBeNull();
  expect(response.headers.get("X-RateLimit-Limit")).toBe("600");
  await response.text();
});

it("rejects previously signed MangaDex reader images without removal scope", async () => {
  vi.mocked(safeFetch).mockClear();
  const response = await GET(requestFor(publicImage("https://uploads.mangadex.org/data/hash/1.jpg")));
  expect(response.status).toBe(403);
  expect(safeFetch).not.toHaveBeenCalled();
});

it("redeems a restricted ticket only in its current verified owner session and never caches or redirects it", async () => {
  const url = restrictedImage("https://content.komiku.me/fixture.jpg");
  expect(new URL(url, fixtureOrigin).searchParams.has("url")).toBe(false);
  vi.mocked(verifyVerifiedAdultSession).mockResolvedValue(true);
  for (const request of [requestFor(url), requestFor(url, "different-session"), requestFor(url, "fixture-session", false)]) {
    const denied = await GET(request);
    expect(denied.status).toBe(403);
    expect(denied.headers.get("Cache-Control")).toBe("private, no-store");
  }
  vi.mocked(verifyVerifiedAdultSession).mockResolvedValueOnce(false);
  expect((await GET(requestFor(url, "fixture-session"))).status).toBe(403);
  expect(verifyVerifiedAdultSession).toHaveBeenLastCalledWith("fixture-session", true);
  expect(safeFetch).not.toHaveBeenCalled();

  vi.mocked(safeFetch).mockResolvedValueOnce(new Response("image", { headers: { "Content-Type": "image/jpeg" } }));
  const response = await GET(requestFor(url, "fixture-session"));
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(response.headers.get("CDN-Cache-Control")).toBeNull();
  expect(response.headers.get("X-RateLimit-Limit")).toBe("600");
  expect(vi.mocked(safeFetch).mock.calls[0][1]?.allowedOrigins).toEqual(["https://content.komiku.me"]);
  await response.text();

  vi.mocked(safeFetch).mockResolvedValueOnce(new Response(null, { status: 403 }));
  const blocked = await GET(requestFor(url, "fixture-session"));
  expect(blocked.status).toBe(403);
  expect(blocked.headers.get("Location")).toBeNull();
});

it("returns upstream 403 for a public CDN image without a browser redirect", async () => {
  vi.mocked(safeFetch).mockResolvedValueOnce(new Response(null, { status: 403 }));
  const response = await GET(requestFor(publicImage("https://content.komiku.me/page.jpg")));
  expect(response.status).toBe(403);
  expect(await response.text()).toBe("Failed to fetch image");
  expect(response.headers.get("Location")).toBeNull();
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(response.headers.get("CDN-Cache-Control")).toBeNull();
  expect(response.headers.get("X-RateLimit-Limit")).toBe("600");
});

it("marks 500 error responses private no-store", async () => {
  vi.mocked(safeFetch).mockRejectedValueOnce(new Error("upstream boom"));
  const response = await GET(requestFor(publicImage()));
  expect(response.status).toBe(500);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(response.headers.get("CDN-Cache-Control")).toBeNull();
});

it("maps SSRF SECURITY_REJECTED errors to HTTP 403 private no-store", async () => {
  vi.mocked(safeFetch).mockRejectedValueOnce(new Error("SECURITY_REJECTED: Blocked private IP"));
  const response = await GET(requestFor(publicImage()));
  expect(response.status).toBe(403);
  expect(await response.text()).toBe("Forbidden: Unsafe image URL");
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(response.headers.get("CDN-Cache-Control")).toBeNull();
});
