import { afterEach, describe, it, expect, vi } from "vitest";
import { signImageUrl, verifyImageUrl } from "../sign-proxy-url";

describe("Utils: image signing", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
    vi.doUnmock("@/env");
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
    vi.doMock("@/env", () => ({ env: { IMAGE_PROXY_SECRET: undefined } }));

    const mod = await import("../sign-proxy-url");
    expect(() => mod.signImageUrl("https://example.com/image.jpg")).toThrowError(
      "SECURITY_CONFIG_ERROR: IMAGE_PROXY_SECRET is required in production"
    );
    expect(mod.verifyImageUrl("https://example.com/image.jpg", "a".repeat(64))).toBe(false);
  });

  it("returns unsigned URL only in non-production when IMAGE_PROXY_SECRET is missing", async () => {
    vi.resetModules();
    vi.stubEnv("NODE_ENV", "test");
    vi.doMock("@/env", () => ({ env: { IMAGE_PROXY_SECRET: undefined } }));

    const mod = await import("../sign-proxy-url");
    expect(mod.signImageUrl("https://example.com/image.jpg")).toBe("https://example.com/image.jpg");
  });
});
