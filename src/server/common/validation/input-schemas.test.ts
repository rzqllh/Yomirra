import { describe, expect, it } from "vitest";
import { adminSessionSchema, coreSourceOverrideSchema, redisScanSchema, sourceFlushSchema, sourceProbeSchema } from "./admin-input.schema";
import { siteConfigPatchSchema } from "./site-config.schema";
import { ocrRequestSchema, summaryRequestSchema, translationRequestSchema } from "./ai-input.schema";
import { deploymentNotifySchema, telegramUpdateSchema } from "./ops-input.schema";
import { filtersBySourceSchema, providerFiltersFromQuery, malRankingSchema } from "./catalog-input.schema";
import { imageProxyFlagsSchema, signedImageFieldsSchema } from "./image-proxy.schema";
import { privateCatalogSchema } from "./private-beta.schema";
import { allowsOptInQuery, isFalsePreference, isTruePreference, parsePreferredLanguages } from "./source-preferences.schema";

describe("normalized request boundary contracts", () => {
  it("preserves valid admin scope and never interprets malformed input as all-source", () => {
    expect(sourceFlushSchema.parse({ flushAll: true })).toEqual({ flushAll: true });
    expect(sourceFlushSchema.parse({ sourceId: "fixture" })).toEqual({ sourceId: "fixture" });
    expect(sourceProbeSchema.parse({})).toEqual({});
    expect(sourceFlushSchema.parse({})).toEqual({});
    for (const bad of [null, [], { sourceId: 42 }, { sourceId: "" }, { sourceId: "  " }, { flushAll: false }, { unknown: true }, { sourceId: "fixture", flushAll: true }]) {
      expect(sourceFlushSchema.safeParse(bad).success).toBe(false);
    }
    expect(sourceProbeSchema.safeParse({ sourceId: false }).success).toBe(false);
  });
  it("validates nested settings and source config types without losing valid partial updates", () => {
    expect(siteConfigPatchSchema.parse({ announcement: { enabled: true } })).toEqual({ announcement: { enabled: true } });
    expect(siteConfigPatchSchema.parse({ spotlight: { pinnedManga: [{ sourceId: "a", mangaId: "b", title: "c", coverUrl: "" }] } })).toHaveProperty("spotlight");
    expect(siteConfigPatchSchema.safeParse({ maintenanceMode: { enabled: "yes" } }).success).toBe(false);
    expect(siteConfigPatchSchema.safeParse({ features: { semanticSearchEnabled: [] } }).success).toBe(false);
    expect(siteConfigPatchSchema.safeParse({ extra: true }).success).toBe(false);
    expect(coreSourceOverrideSchema.parse({ sourceId: "fixture", activeDomain: "", mirrors: [], rateLimit: 0 })).toEqual({ sourceId: "fixture", activeDomain: "", mirrors: [], rateLimit: 0 });
    expect(coreSourceOverrideSchema.safeParse({ sourceId: "fixture", mirrors: "bad" }).success).toBe(false);
    expect(coreSourceOverrideSchema.safeParse({ sourceId: "fixture", isEnabled: "false" }).success).toBe(false);
    expect(adminSessionSchema.parse({ passkey: "  fixture  " }).passkey).toBe("fixture");
    expect(redisScanSchema.safeParse({ pattern: "yomirra:*", limit: "not-a-number" }).success).toBe(false);
  });
  it("validates optional AI arguments and preserves input text and default language", () => {
    expect(ocrRequestSchema.parse({ pageUrl: "fixture" })).toEqual({ pageUrl: "fixture" });
    expect(ocrRequestSchema.safeParse({ pageUrl: { x: 1 } }).success).toBe(false);
    expect(summaryRequestSchema.safeParse({ title: "a", genres: "bad" }).success).toBe(false);
    expect(translationRequestSchema.parse({ text: " fixture " })).toEqual({ text: " fixture ", targetLanguage: "id" });
    expect(translationRequestSchema.safeParse({ text: "a", targetLanguage: 3 }).success).toBe(false);
  });
  it("ignores legitimate non-text updates but rejects malformed command and deploy input", () => {
    expect(telegramUpdateSchema.safeParse({ update_id: 42 }).success).toBe(true);
    expect(telegramUpdateSchema.parse({ message: { chat: { id: -123 }, text: "/help" } })).toHaveProperty("message.chat.id", -123);
    expect(telegramUpdateSchema.safeParse({ message: { text: "/help" } }).success).toBe(false);
    expect(telegramUpdateSchema.safeParse({ message: { chat: { id: [] }, text: "/help" } }).success).toBe(false);
    expect(deploymentNotifySchema.parse({})).toEqual({});
    expect(deploymentNotifySchema.safeParse({ commit: 4 }).success).toBe(false);
  });
  it("keeps provider facet ordering/repetition while blocking unsafe keys and invalid source values", () => {
    const parsed = providerFiltersFromQuery(new URLSearchParams("q=x&genre%5B%5D=one&genre%5B%5D=two&order=desc"), ["q"]);
    expect(parsed.success && parsed.data).toEqual({ "genre[]": ["one", "two"], order: "desc" });
    expect(filtersBySourceSchema.safeParse({ a: { tags: ["x", "y"] } }).success).toBe(true);
    expect(filtersBySourceSchema.safeParse({ a: { tags: [2] } }).success).toBe(false);
    expect(providerFiltersFromQuery(new URLSearchParams("constructor=x"), []).success).toBe(false);
    expect(malRankingSchema.safeParse("bypopularity").success).toBe(true);
  });
  it("preserves image proxy flags, private catalog bounds and safe preference fallback", () => {
    expect(imageProxyFlagsSchema.safeParse({ retry: "3", chapter: null }).success).toBe(true);
    expect(imageProxyFlagsSchema.safeParse({ retry: "4", chapter: "1" }).success).toBe(false);
    expect(signedImageFieldsSchema.safeParse({ url: "https://fixture.test", signature: "" }).success).toBe(false);
    expect(privateCatalogSchema(20).parse({ page: "02", mode: "latest", query: "" })).toEqual({ page: 2, mode: "latest", query: "" });
    expect(privateCatalogSchema(20).safeParse({ page: "21", mode: "latest", query: "" }).success).toBe(false);
    expect(privateCatalogSchema(20).safeParse({ page: "1", mode: "search", query: "" }).success).toBe(false);
    expect(isTruePreference("true")).toBe(true);
    expect(isFalsePreference("false")).toBe(true);
    expect(isFalsePreference("0")).toBe(false);
    expect(allowsOptInQuery(null, "false")).toBe(true);
    expect(allowsOptInQuery("0", "false")).toBe(false);
    expect(parsePreferredLanguages("id,en,invalid,ja,ko,zh-CN,fr")).toEqual(["id","en","ja","ko","zh-CN"]);
  });
});
