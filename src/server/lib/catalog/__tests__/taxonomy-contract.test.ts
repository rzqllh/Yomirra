// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  PROVIDER_TAXONOMY_CONTRACTS,
  resolveProviderTaxonomy,
} from "../taxonomy-contract";

describe("provider taxonomy contract", () => {
  it("maps documented detail genres and themes to canonical taxonomy and marks taxonomyKnown", () => {
    const res = resolveProviderTaxonomy({
      sourceId: "shinigami",
      rawTags: ["Action", "School Life", "Demon", "Murim"],
      fromDetailEndpoint: true,
    });

    expect(res.taxonomyKnown).toBe(true);
    expect(res.canonicalTerms.map((t) => ({ termId: t.termId, category: t.category }))).toEqual([
      { termId: "canonical:action", category: "genre" },
      { termId: "canonical:school", category: "genre" },
      { termId: "canonical:demons", category: "theme" },
      { termId: "canonical:murim", category: "theme" },
    ]);
    expect(res.rawTerms).toEqual([]);
    expect(res.hasAdultWarningTag).toBe(false);
  });

  it("never sets taxonomyKnown=true from listing-only observations and preserves raw tags (Q4)", () => {
    const res = resolveProviderTaxonomy({
      sourceId: "asurascans",
      rawTags: ["Action", "System", "Some Custom Unmapped Tag"],
      fromDetailEndpoint: false,
    });

    expect(res.taxonomyKnown).toBe(false);
    expect(res.canonicalTerms).toEqual([]);
    expect(res.rawTerms.map((t) => t.termId)).toEqual([
      "asurascans:observed:action",
      "asurascans:observed:system",
      "asurascans:observed:some-custom-unmapped-tag",
    ]);
    expect(res.rawTerms.every((t) => t.category === "raw")).toBe(true);
  });

  it("keeps unmapped compound tags as raw while preserving verified canonical ones", () => {
    const res = resolveProviderTaxonomy({
      sourceId: "komiku-ii",
      rawTags: ["Action", "Action Adventure Fantasy", "Sci-Fi"],
      fromDetailEndpoint: true,
    });

    expect(res.taxonomyKnown).toBe(true);
    expect(res.canonicalTerms.map((t) => t.canonicalId)).toEqual(["action", "sci-fi"]);
    expect(res.unmappedRawTags).toEqual(["Action Adventure Fantasy"]);
    expect(res.rawTerms).toEqual([
      {
        termId: "komiku-ii:observed:action-adventure-fantasy",
        label: "Action Adventure Fantasy",
        category: "raw",
        sourceProvenance: "komiku-ii",
      },
    ]);
  });

  it("flags adult warning tags without promoting them to safe canonical taxonomy", () => {
    const res = resolveProviderTaxonomy({
      sourceId: "shinigami",
      rawTags: ["Adult", "Romance"],
      fromDetailEndpoint: true,
    });

    expect(res.hasAdultWarningTag).toBe(true);
    expect(res.canonicalTerms.map((t) => t.canonicalId)).toEqual(["romance"]);
    expect(res.rawTerms.map((t) => t.termId)).toEqual(["shinigami:observed:adult"]);
  });

  it("exposes explicit closed contracts for all four primary catalog sources", () => {
    expect(Object.keys(PROVIDER_TAXONOMY_CONTRACTS).sort()).toEqual([
      "asurascans",
      "komiku-ii",
      "mangadex",
      "shinigami",
    ]);
  });
});
