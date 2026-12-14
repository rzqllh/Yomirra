import { describe, expect, it } from "vitest";
import { isPreferenceContentVisible, classifyContent, isContentVisible, shouldHideNsfw, sourceReadScope, sourceContentCacheScope } from "../content-policy";

describe("tri-state content classification", () => {
  it("separates non-explicit preference from restricted access", () => {
    const options = { hideNsfw: true, showNonExplicit: true };
    expect(isPreferenceContentVisible({ contentRating: "suggestive", genres: ["Ecchi"] }, options)).toBe(true);
    expect(isPreferenceContentVisible({ contentRating: "safe", genres: ["Ecchi"] }, options)).toBe(true);
    expect(isPreferenceContentVisible({ contentRating: "erotica", genres: ["Ecchi"] }, options)).toBe(false);
    expect(isPreferenceContentVisible({ contentRating: "suggestive", genres: ["Ecchi", "Hentai"] }, options)).toBe(false);
    expect(isPreferenceContentVisible({ contentRating: "suggestive", genres: ["Mature"] }, options)).toBe(true);
    expect(isPreferenceContentVisible({ contentRating: "erotica", genres: ["Mature"] }, options)).toBe(false);
    expect(isPreferenceContentVisible({ contentRating: "suggestive", genres: ["Mature", "Smut"] }, options)).toBe(false);
    expect(isPreferenceContentVisible({ isNsfw: true }, options)).toBe(false);
    expect(sourceReadScope(options)).not.toBe(sourceReadScope());
  });

  it("never guesses that missing or explicitly unknown ratings are SAFE", () => {
    expect(classifyContent({})).toBe("UNKNOWN");
    expect(classifyContent({ contentRating: "unknown", isNsfw: false })).toBe("UNKNOWN");
    expect(classifyContent({ contentRating: "safe" })).toBe("SAFE");
  });

  it("keeps confirmed restricted and suggestive ratings hidden with NSFW OFF", () => {
    for (const item of [
      { isNsfw: true },
      { contentRating: "suggestive" as const },
      { contentRating: "erotica" as const },
      { contentRating: "pornographic" as const },
      { contentRating: "safe" as const, isNsfw: true },
    ]) {
      expect(classifyContent(item)).toBe("NSFW");
      expect(isContentVisible(item)).toBe(false);
      expect(isContentVisible(item, false)).toBe(true);
    }
  });

  it.each(["Ecchi", " EROTICA ", "Smut", "１８＋", "borderline_h", "Mature"])("hides conflicting genre evidence even if provider rating is safe: %s", (genre) => {
    const item = { contentRating: "safe" as const, isNsfw: false, genres: ["Action", genre] };
    expect(classifyContent(item)).toBe("NSFW");
    expect(isContentVisible(item)).toBe(false);
    expect(isContentVisible(item, false)).toBe(true);
  });

  it("does not infer restricted content from ordinary demographics or unrelated words", () => {
    expect(isContentVisible({ contentRating: "safe", genres: ["Seinen", "Josei", "Romance", "18"] })).toBe(true);
  });

  it("permits unverified records only as UNKNOWN, never as inferred SAFE", () => {
    expect(isContentVisible({ contentRating: "unknown" })).toBe(true);
    expect(isContentVisible({})).toBe(true);
    expect(isContentVisible({ isNsfw: true, contentRating: "unknown" })).toBe(false);
    expect(shouldHideNsfw(undefined)).toBe(true);
  });

  it("changes safe cache scope to avoid reusing pre-warning catalog cache", () => {
    expect(sourceReadScope()).toContain("safe-v3");
    expect(sourceReadScope({ hideNsfw: false })).toContain("opt-in-v2");
    expect(sourceReadScope()).not.toEqual(sourceReadScope({ hideNsfw: false }));
  });

  it("isolates public and restricted opt-in Redis content namespaces", () => {
    const safe = sourceContentCacheScope();
    const optIn = sourceContentCacheScope({ hideNsfw: false });
    const restrictedOptIn = sourceContentCacheScope({ hideNsfw: false, allowRestrictedSources: true });
    expect(safe).toBe(`content-v3:public:${sourceReadScope()}`);
    expect(optIn).toBe(`content-v3:public:${sourceReadScope({ hideNsfw: false })}`);
    expect(restrictedOptIn).toBe(`content-v3:restricted-opt-in:${sourceReadScope({ hideNsfw: false })}`);
    expect(new Set([safe, optIn, restrictedOptIn]).size).toBe(3);
  });

  it.each(["shinigami", "kiryuu", "asurascans", "westmanga", "komiku", "komiku-ii", "komikindo", "komiknesia", "mangadex"])("does not turn UNKNOWN into CONTENT_RESTRICTED for %s", (sourceId) => {
    expect(isContentVisible({ contentRating: "unknown" }, true, sourceId)).toBe(true);
    expect(isContentVisible({ genres: [" "] }, true, sourceId)).toBe(true);
    expect(isContentVisible({ genres: ["Action"] }, true, sourceId)).toBe(true);
    expect(isContentVisible({ contentRating: "safe" }, true, sourceId)).toBe(true);
    expect(isContentVisible({ genres: ["Action"], isNsfw: true }, true, sourceId)).toBe(false);
    expect(isContentVisible({}, false, sourceId)).toBe(true);
  });
});
