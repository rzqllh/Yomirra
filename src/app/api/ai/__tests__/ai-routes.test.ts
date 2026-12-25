import { afterEach, describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/server/lib/security/rate-limit", () => ({
  getRateLimitIdentity: () => "route-client",
  checkRateLimitPolicy: vi.fn().mockResolvedValue({ success: true, headers: {} }),
  createRateLimitRejection: vi.fn(() => new Response(JSON.stringify({ error: "Rate limit" }), { status: 429 })),
}));

vi.mock("@/server/lib/ai/ai-text-service", () => ({
  generateTitleSummary: vi.fn(),
}));

vi.mock("@/server/lib/ai/ocr-service", { spy: true });

vi.mock("@/server/lib/ai/translation-service", () => ({
  translateMangaText: vi.fn(),
}));

vi.mock("@/server/lib/ai/vision-service", { spy: true });

import { POST as handleSummary } from "../summary/route";
import { POST as handleOcr } from "../ocr/route";
import { POST as handleTranslate } from "../translate/route";
import { POST as handleVision } from "../vision/route";
import { generateTitleSummary } from "@/server/lib/ai/ai-text-service";
import { performPageOCR } from "@/server/lib/ai/ocr-service";
import { translateMangaText } from "@/server/lib/ai/translation-service";
import { analyzeMangaPageVision } from "@/server/lib/ai/vision-service";

describe("AI API Routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    delete process.env.YOMIRRA_PUBLIC_GEMINI_ALLOWED;
    delete process.env.ADMIN_KEY;
    delete process.env.ADMIN_SECRET;
    delete process.env.ADMIN_SESSION_SECRET;
    delete process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("G-SEC-01 Public AI access gate", () => {
    it("fails closed with 403 AI_PUBLIC_DISABLED across all AI routes by default", async () => {
      const cases = [
        {
          handler: handleSummary,
          url: "https://yomirra.example/api/ai/summary",
          body: { title: "Manga One" },
        },
        {
          handler: handleOcr,
          url: "https://yomirra.example/api/ai/ocr",
          body: { pageUrl: "https://example.com/page.jpg" },
        },
        {
          handler: handleTranslate,
          url: "https://yomirra.example/api/ai/translate",
          body: { text: "Hello" },
        },
        {
          handler: handleVision,
          url: "https://yomirra.example/api/ai/vision",
          body: { imageUrl: "https://example.com/page.jpg" },
        },
      ] as const;

      for (const testCase of cases) {
        const res = await testCase.handler(
          new NextRequest(testCase.url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(testCase.body),
          })
        );
        expect(res.status).toBe(403);
        expect(res.headers.get("Cache-Control")).toBe("private, no-store");
        await expect(res.json()).resolves.toEqual({
          error: "Fitur AI publik dinonaktifkan sementara demi kepatuhan layanan dan kuota.",
          code: "AI_PUBLIC_DISABLED",
        });
      }

      expect(generateTitleSummary).not.toHaveBeenCalled();
      expect(performPageOCR).not.toHaveBeenCalled();
      expect(translateMangaText).not.toHaveBeenCalled();
      expect(analyzeMangaPageVision).not.toHaveBeenCalled();
    });

    it("allows authorized admin requests even when public AI is disabled", async () => {
      vi.stubEnv("ADMIN_KEY", "test-admin-key");
      vi.mocked(generateTitleSummary).mockResolvedValueOnce({
        success: true,
        summary: "Admin summary",
      });

      const res = await handleSummary(
        new NextRequest("https://yomirra.example/api/ai/summary", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-admin-key": "test-admin-key",
          },
          body: JSON.stringify({ title: "Manga One" }),
        })
      );

      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toEqual({ success: true, summary: "Admin summary" });
    });

    it("keeps image services disabled even when public text AI is authorized", async () => {
      vi.stubEnv("YOMIRRA_PUBLIC_GEMINI_ALLOWED", "yes");
      for (const [handler, body] of [
        [handleVision, { imageUrl: "https://example.test/page.jpg" }],
        [handleOcr, { imageBase64: "aGVsbG8=" }],
        [handleTranslate, { pageUrl: "https://example.test/page.jpg", text: "Hello" }],
      ] as const) {
        const res = await handler(new NextRequest("https://example.test", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        }));
        expect(res.status).toBe(403);
        await expect(res.json()).resolves.toMatchObject({ code: "BYOK_REQUIRED" });
      }
      expect(translateMangaText).not.toHaveBeenCalled();
    });
  });

  describe("Authorized AI request admission and routing", () => {
    beforeEach(() => {
      vi.stubEnv("YOMIRRA_PUBLIC_GEMINI_ALLOWED", "yes");
    });

    it("rejects invalid optional fields before invoking authorized provider work", async () => {
      for (const [handler, body] of [
        [handleSummary, { title: "Fixture", genres: "invalid" }],
        [handleOcr, { pageUrl: { invalid: true } }],
        [handleTranslate, { text: "Fixture", targetLanguage: 42 }],
      ] as const) {
        const res = await handler(new NextRequest("https://fixture.test", {
          method: "POST", body: JSON.stringify(body),
        }));
        expect(res.status).toBe(400);
      }
      expect(generateTitleSummary).not.toHaveBeenCalled();
      expect(performPageOCR).not.toHaveBeenCalled();
      expect(translateMangaText).not.toHaveBeenCalled();
    });

    it("rejects an oversized streamed text payload before provider work", async () => {
    const response = await handleSummary(new NextRequest("https://yomirra.example/api/ai/summary", {
      method: "POST",
      body: JSON.stringify({ title: "x".repeat(65_536) }),
    }));
    expect(response.status).toBe(413);
    expect(generateTitleSummary).not.toHaveBeenCalled();
  });

  it("bounds shared provider work across AI routes and releases capacity", async () => {
    let release!: () => void;
    let reachedCapacity!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const atCapacity = new Promise<void>((resolve) => { reachedCapacity = resolve; });
    vi.mocked(generateTitleSummary).mockImplementation(async () => {
      if (vi.mocked(generateTitleSummary).mock.calls.length === 8) reachedCapacity();
      await held;
      return { success: true, summary: "Ringkasan" };
    });
    const pending = Array.from({ length: 8 }, () => handleSummary(new NextRequest(
      "https://yomirra.example/api/ai/summary",
      { method: "POST", body: JSON.stringify({ title: "Manga" }) },
    )));
    const translate = () => handleTranslate(new NextRequest("https://yomirra.example/api/ai/translate", {
      method: "POST", body: "{}",
    }));
    try {
      await atCapacity;
      const response = await translate();
      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).toBe("2");
      expect(translateMangaText).not.toHaveBeenCalled();
    } finally {
      release();
      await Promise.all(pending);
    }
    expect((await translate()).status).toBe(400);
  });

  describe("POST /api/ai/summary", () => {
    it("returns summary result", async () => {
      vi.mocked(generateTitleSummary).mockResolvedValue({
        success: true,
        summary: "Ringkasan cerita",
      });

      const req = new NextRequest("https://yomirra.example/api/ai/summary", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Manga One", synopsis: "Long synopsis" }),
      });

      const res = await handleSummary(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.summary).toBe("Ringkasan cerita");
    });

    it("rejects request missing title", async () => {
      const req = new NextRequest("https://yomirra.example/api/ai/summary", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });

      const res = await handleSummary(req);
      expect(res.status).toBe(400);
    });
  });

  describe("POST /api/ai/translate", () => {
    it("translates text directly", async () => {
      vi.mocked(translateMangaText).mockResolvedValue({
        success: true,
        originalText: "Hello",
        translatedText: "Teks terjemahan",
        targetLanguage: "id",
      });

      const req = new NextRequest("https://yomirra.example/api/ai/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Hello", targetLanguage: "id" }),
      });

      const res = await handleTranslate(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.translatedText).toBe("Teks terjemahan");
    });
  });
  });
});
