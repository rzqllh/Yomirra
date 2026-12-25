import { afterEach, describe, it, expect, vi } from "vitest";
import {
  coverRefererForUrl,
  shouldProxyCoverUrl,
  signChapterImages,
  signCoverUrlIfNeeded,
  signImageUrl,
  signItemCover,
  verifyImageUrl,
} from "../sign-proxy-url";

describe("Utils: image signing", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
    vi.doUnmock("@/server/config/env");
  });
  it.each([
    "http://cdn.example.test/page.jpg",
    "https://reader:fixture@cdn.example.test/page.jpg",
    "https://127.0.0.1/page.jpg",
    "https://[::1]/page.jpg",
    "https://cdn.localhost/page.jpg",
    "/relative/page.jpg",
  ])("rejects unsafe chapter destinations before signing: %s", (url) => {
    const chapter = { chapterId: "fixture", pages: [{ index: 0, url }] };
    for (const hideNsfw of [true, false]) {
      expect(() => signChapterImages(chapter, "fixture", "work", undefined, { hideNsfw }))
        .toThrow("URL gambar sumber tidak aman");
    }
  });

  it("should sign and verify URL correctly", () => {
    const url = "https://example.com/image.jpg";
    const signed = signImageUrl(url);
    
    // The signed URL should contain the original URL and a sig
    expect(signed).toContain("url=https%3A%2F%2Fexample.com%2Fimage.jpg");
    expect(signed).toContain("sig=");

    // Extract signature from URL
    const sigMatch = signed.match(/sig=([a-f0-9]+)/);
    expect(sigMatch).not.toBeNull();
    
    if (sigMatch) {
      const isValid = verifyImageUrl(url, sigMatch[1]);
      expect(isValid).toBe(true);
    }
  });

  it("rejects noncanonical encodings of a valid signature", () => {
    const url = "https://example.com/image.jpg";
    const query = new URL(signImageUrl(url), "https://yomirra.test").searchParams;
    const signature = query.get("sig")!;
    expect(verifyImageUrl(url, signature + "!suffix")).toBe(false);
    expect(verifyImageUrl(url, signature.toUpperCase())).toBe(false);
  });

  it("binds the image URL and referer independently", () => {
    const url = "https://example.com/image.jpg";
    const referer = "https://source.example";
    const signature = new URL(signImageUrl(url, referer), "https://yomirra.test").searchParams.get("sig")!;
    expect(verifyImageUrl(url, signature, referer)).toBe(true);
    expect(verifyImageUrl(url + referer, signature)).toBe(false);
  });

  it("should fail verification with wrong signature", () => {
    const isValid = verifyImageUrl("https://example.com/image.jpg", "wrongsignature123");
    expect(isValid).toBe(false);
  });

  it("fails closed in production when IMAGE_PROXY_SECRET is missing", async () => {
    vi.resetModules();
    vi.stubEnv("NODE_ENV", "production");
    vi.doMock("@/server/config/env", () => ({ env: { IMAGE_PROXY_SECRET: undefined } }));

    const mod = await import("../sign-proxy-url");
    expect(() => mod.signImageUrl("https://example.com/image.jpg")).toThrowError(
      "SECURITY_CONFIG_ERROR: IMAGE_PROXY_SECRET is required in production"
    );
    expect(mod.verifyImageUrl("https://example.com/image.jpg", "a".repeat(64))).toBe(false);
  });

  it("returns unsigned URL only in non-production when IMAGE_PROXY_SECRET is missing", async () => {
    vi.resetModules();
    vi.stubEnv("NODE_ENV", "test");
    vi.doMock("@/server/config/env", () => ({ env: { IMAGE_PROXY_SECRET: undefined } }));

    const mod = await import("../sign-proxy-url");
    expect(mod.signImageUrl("https://example.com/image.jpg")).toBe("https://example.com/image.jpg");
  });

  it("proxies CORP-blocked cover hosts while omitting referer for public CDN caching", () => {
    const asura = "https://cdn.asurascans.com/asura-images/covers/solo.webp";
    const komiku = "https://cdnkomiku.xyz/wp-content/9/abc/cover.webp";
    const mangadex = "https://uploads.mangadex.org/covers/id/cover.jpg";

    expect(shouldProxyCoverUrl(asura)).toBe(true);
    expect(shouldProxyCoverUrl(komiku)).toBe(true);
    expect(shouldProxyCoverUrl(mangadex)).toBe(false);
    expect(coverRefererForUrl(asura)).toBeUndefined();
    expect(coverRefererForUrl(komiku)).toBe("https://01.komiku.asia/");

    const signedAsura = signCoverUrlIfNeeded(asura)!;
    expect(signedAsura).toContain("/api/proxy/image?");
    expect(signedAsura).not.toContain("ref=");
    expect(shouldProxyCoverUrl(signedAsura)).toBe(false);

    const signedKomiku = signCoverUrlIfNeeded(komiku)!;
    expect(signedKomiku).toContain("/api/proxy/image?");
    expect(signedKomiku).toContain("ref=https%3A%2F%2F01.komiku.asia%2F");

    expect(signItemCover({ id: "1", coverUrl: asura }).coverUrl).toBe(signedAsura);
    expect(signItemCover({ id: "2", coverUrl: mangadex }).coverUrl).toBe(mangadex);
  });
});
