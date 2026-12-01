import { describe, expect, it } from "vitest";
import { hasHardCatalogFacets, matchesGenreFilter } from "../genre-filter";

describe("genre filters", () => {
  it.each([
    ["AND", "OR", false, false, true],
    ["AND", "AND", false, true, true],
    ["OR", "OR", true, false, true],
    ["OR", "AND", true, true, true],
  ] as const)("evaluates independent include %s / exclude %s", (includeMode, excludeMode, oneInclude, oneExclude, bothInclude) => {
    expect(matchesGenreFilter(["a"], ["a", "b"], [], includeMode, excludeMode)).toBe(oneInclude);
    expect(matchesGenreFilter(["a", "b", "c"], ["a", "b"], ["c", "d"], includeMode, excludeMode)).toBe(oneExclude);
    expect(matchesGenreFilter(["a", "b"], ["a", "b"], ["c", "d"], includeMode, excludeMode)).toBe(bothInclude);
    expect(matchesGenreFilter(["a", "b", "c", "d"], ["a", "b"], ["c", "d"], includeMode, excludeMode)).toBe(false);
  });

  it("does not treat missing taxonomy as an exclusion match", () => {
    expect(matchesGenreFilter(undefined, [], ["a"])).toBe(false);
    expect(matchesGenreFilter(undefined, ["a"], [])).toBe(false);
    expect(matchesGenreFilter([], [], ["a"])).toBe(true);
    expect(matchesGenreFilter(undefined, [], [])).toBe(true);
  });
});

describe("hard catalog facets", () => {
  it("distinguishes selected facets from sort-only requests", () => {
    expect(hasHardCatalogFacets({ sort: "popular" })).toBe(false);
    expect(hasHardCatalogFacets({ "genre[]": ["-romance"] })).toBe(true);
    expect(hasHardCatalogFacets({ "format[]": ["manga"] })).toBe(true);
    expect(hasHardCatalogFacets({ status: "ongoing" })).toBe(true);
    expect(hasHardCatalogFacets({ "genre[]": [] })).toBe(false);
  });
});
