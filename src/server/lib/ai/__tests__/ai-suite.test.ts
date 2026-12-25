import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "@/server/config/env";
import { safeFetch } from "@/server/lib/security/outbound-policy";
import { callGeminiGenerateContent, generateAiVision, isAIConfigured } from "../ai-provider";
import { getGeminiGateway, MockGeminiGateway, resetGeminiGatewayForTesting } from "../gemini-gateway";
import { generateTitleSummary } from "../ai-text-service";
import { performPageOCR } from "../ocr-service";
import { translateMangaText } from "../translation-service";
import { analyzeMangaPageVision } from "../vision-service";
import { summarizeMangaMetadata } from "../text-summary-service";

vi.mock("@/server/config/env", () => ({ env: { GEMINI_API_KEY: "fixture-key" } }));
vi.mock("@/server/lib/security/outbound-policy", () => ({ safeFetch: vi.fn() }));

describe("legacy server AI admission", () => {
  let gateway: MockGeminiGateway;
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", vi.fn());
    env.GEMINI_API_KEY = "fixture-key";
    resetGeminiGatewayForTesting();
    gateway = getGeminiGateway() as MockGeminiGateway;
    expect(gateway).toBeInstanceOf(MockGeminiGateway);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    resetGeminiGatewayForTesting();
  });

  it("requires a configured key and rejects empty and oversized text", async () => {
    expect(isAIConfigured()).toBe(true);
    expect(await translateMangaText({ text: " " })).toMatchObject({ success: false, code: "EMPTY_TEXT" });
    expect(await callGeminiGenerateContent([{ text: "x".repeat(10001) }])).toMatchObject({ error: { code: "INVALID_PROMPT" } });
    env.GEMINI_API_KEY = undefined;
    expect(await callGeminiGenerateContent([{ text: "hello" }])).toMatchObject({ error: { code: "AI_UNCONFIGURED" } });
    expect(gateway.upstreamCalls).toBe(0);
  });

  it.each(["no", "yes"])("blocks images before any fetch or gateway call with public AI %s", async flag => {
    vi.stubEnv("YOMIRRA_PUBLIC_GEMINI_ALLOWED", flag);
    const image = { imageBase64: "aGVsbG8=", mimeType: "image/jpeg" };
    const remote = { imageUrl: "https://example.test/page.webp" };
    for (const service of [performPageOCR, analyzeMangaPageVision]) {
      expect(await service({})).toMatchObject({ success: false, code: "MISSING_IMAGE" });
      for (const input of [image, remote]) {
        expect(await service(input)).toMatchObject({ success: false, code: "BYOK_REQUIRED" });
      }
    }
    expect(await generateAiVision({ ...image, prompt: "read" })).toMatchObject({ code: "BYOK_REQUIRED" });
    expect(await callGeminiGenerateContent([{ text: "read" }, {
      inlineData: { mimeType: image.mimeType, data: image.imageBase64 },
    }])).toMatchObject({ error: { code: "BYOK_REQUIRED" } });
    expect(safeFetch).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(gateway.upstreamCalls).toBe(0);
  });

  it("caches validated text, redacts PII and keeps punctuation distinct", async () => {
    gateway.setResponse({ text: "Kisah petualangan epik." });
    const input = { title: "Komik", synopsis: "Contact name@example.com" };
    expect(await generateTitleSummary(input, "a")).toEqual({ success: true, summary: "Kisah petualangan epik." });
    expect(gateway.upstreamCalls).toBe(1);
    expect(gateway.upstreamRequests[0].prompt).not.toContain("name@example.com");
    gateway.resetUpstream();
    expect(await generateTitleSummary(input, "b")).toMatchObject({ success: true });
    expect(gateway.upstreamCalls).toBe(0);
    gateway.setResponse({ text: "Halo!" });
    expect(await translateMangaText({ text: "Hello!" })).toEqual({
      success: true, originalText: "Hello!", translatedText: "Halo!", targetLanguage: "id",
    });
    gateway.setResponse({ text: "Halo?" });
    expect(await translateMangaText({ text: "Hello?" })).toMatchObject({ translatedText: "Halo?" });
    expect(gateway.upstreamCalls).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(["429", "timeout", "invalid_json", "invalid_schema"] as const)("falls back on %s", async failure => {
    gateway.setFailure(failure);
    expect(await summarizeMangaMetadata("id", "Title", "Original")).toEqual({
      summary: "Original", source: "fallback", cached: false,
    });
    expect(gateway.upstreamCalls).toBe(1);
    expect(fetch).not.toHaveBeenCalled();
  });
});
