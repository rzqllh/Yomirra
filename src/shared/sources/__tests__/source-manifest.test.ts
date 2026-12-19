import { describe, expect, it } from "vitest";
import {
  SOURCE_MANIFEST_QUIRKS,
  SourceManifestSchema,
  fillSourcePath,
} from "../source-manifest";

const validManifest = {
  id: "example-source",
  name: "Example Source",
  description: "Fixture source manifest",
  language: "id",
  baseUrl: "https://example.test",
  apiBaseUrl: "https://api.example.test",
  upstreamDomain: "api.example.test",
  allowedHosts: ["api.example.test"],
  rateLimitRpm: 30,
  transport: "rest-json" as const,
  healthCheckUrl: "https://api.example.test/health",
  headers: { Accept: "application/json" },
  urlPatterns: {
    popular: "/manga",
    latest: "/manga/latest",
    search: "/manga/search",
    detail: "/manga/{id}",
    chapters: "/manga/{id}/chapters",
    pages: "/chapter/{id}",
  },
  selectors: {},
  quirks: ["encrypted-api", "referer-required"] as const,
};

describe("SourceManifestSchema", () => {
  it("accepts a valid complete manifest", () => {
    const parsed = SourceManifestSchema.parse(validManifest);
    expect(parsed.id).toBe("example-source");
    expect(parsed.quirks).toEqual(["encrypted-api", "referer-required"]);
  });

  it("applies defaults for optional headers, selectors and quirks", () => {
    const parsed = SourceManifestSchema.parse({
      id: validManifest.id,
      name: validManifest.name,
      description: validManifest.description,
      language: validManifest.language,
      baseUrl: validManifest.baseUrl,
      apiBaseUrl: validManifest.apiBaseUrl,
      upstreamDomain: validManifest.upstreamDomain,
      allowedHosts: validManifest.allowedHosts,
      rateLimitRpm: validManifest.rateLimitRpm,
      transport: validManifest.transport,
      healthCheckUrl: validManifest.healthCheckUrl,
      urlPatterns: validManifest.urlPatterns,
    });
    expect(parsed.headers).toEqual({});
    expect(parsed.selectors).toEqual({});
    expect(parsed.quirks).toEqual([]);
  });

  it.each([
    ["non-slug id", { ...validManifest, id: "Example_Source" }],
    ["missing name", { ...validManifest, name: "" }],
    ["relative baseUrl", { ...validManifest, baseUrl: "/relative" }],
    ["invalid apiBaseUrl", { ...validManifest, apiBaseUrl: "not-a-url" }],
    ["empty allowedHosts", { ...validManifest, allowedHosts: [] }],
    ["rate limit below 1", { ...validManifest, rateLimitRpm: 0 }],
    ["unknown transport", { ...validManifest, transport: "graphql" }],
    ["unknown quirk", { ...validManifest, quirks: ["not-a-quirk"] }],
    ["relative url pattern", { ...validManifest, urlPatterns: { ...validManifest.urlPatterns, popular: "manga" } }],
    ["missing url pattern key", { ...validManifest, urlPatterns: { popular: "/manga" } }],
    ["whitespace in url pattern", { ...validManifest, urlPatterns: { ...validManifest.urlPatterns, search: "/manga /search" } }],
    ["non-string selector", { ...validManifest, selectors: { list: 1 } }],
  ])("rejects %s", (_label, input) => {
    expect(SourceManifestSchema.safeParse(input).success).toBe(false);
  });

  it("exposes the closed quirk vocabulary", () => {
    expect(new Set(SOURCE_MANIFEST_QUIRKS).size).toBe(SOURCE_MANIFEST_QUIRKS.length);
  });
});

describe("fillSourcePath", () => {
  it("fills named placeholders with raw values", () => {
    expect(fillSourcePath("/manga/{id}/chapters", { id: "one-piece" })).toBe(
      "/manga/one-piece/chapters",
    );
    expect(
      fillSourcePath("/series/{id}/chapters/{chapter}", { id: "solo", chapter: 12 }),
    ).toBe("/series/solo/chapters/12");
  });

  it("leaves unknown placeholders intact and returns patterns without params unchanged", () => {
    expect(fillSourcePath("/manga/{id}/{missing}", { id: "abc" })).toBe("/manga/abc/{missing}");
    expect(fillSourcePath("/manga")).toBe("/manga");
  });

  it("preserves an already-encoded segment passed by the caller", () => {
    expect(fillSourcePath("/manga/{id}", { id: encodeURIComponent("a b/c") })).toBe(
      "/manga/a%20b%2Fc",
    );
  });
});
