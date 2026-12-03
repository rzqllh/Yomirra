import { describe, expect, it } from "vitest";
import {
  applySearchTagsToFilters,
  buildHardFilterTags,
  candidateMatchesTags,
  canonicalizeFilterValue,
  parseSearchExpression,
  resolveSearchTag,
  rankHybridScore,
  suggestSearchTags,
} from "../search-intelligence";
import { mergeFilters, buildPayloadForSource } from "@/shared/utils/filter-helpers";

describe("search intelligence", () => {
  it("parses Indonesian aliases into hard filters", () => {
    const parsed = parseSearchExpression("solo leveling #fantasi #tamat");

    expect(parsed.textQuery).toBe("solo leveling");
    expect(parsed.tags.map((tag) => [tag.category, tag.id])).toEqual([
      ["genre", "fantasy"],
      ["status", "completed"],
    ]);
  });

  it("resolves a clear tag typo but leaves short ambiguous fragments unresolved", () => {
    expect(resolveSearchTag("#fantassy")?.id).toBe("fantasy");
    expect(resolveSearchTag("#rom")).toBeNull();
    expect(suggestSearchTags("rom")[0]?.id).toBe("romance");
  });

  it("keeps unknown hashtags as ordinary search text", () => {
    const parsed = parseSearchExpression("#onepiece bajak laut");

    expect(parsed.textQuery).toBe("onepiece bajak laut");
    expect(parsed.tags).toEqual([]);
    expect(parsed.unresolvedTags).toEqual(["#onepiece"]);
  });

  it("turns drawer selections into the same hard-filter tag shape", () => {
    const merged = mergeFilters([
      {
        sourceId: "source-a",
        filters: {
          genres: [{ id: "fantasy", name: "Fantasy" }],
          formats: [{ id: "manhwa", name: "Manhwa" }],
          statuses: [{ id: "completed", name: "Completed" }],
          sorts: [],
        },
      },
    ]);

    expect(
      buildHardFilterTags(
        {
          genres: ["fantasy"],
          formats: ["manhwa"],
          status: "completed",
        },
        merged
      ).map((tag) => [tag.category, tag.id])
    ).toEqual([
      ["genre", "fantasy"],
      ["format", "manhwa"],
      ["status", "completed"],
    ]);
  });

  it("maps canonical filters back to each source value", () => {
    const merged = mergeFilters([
      {
        sourceId: "source-a",
        filters: {
          genres: [{ id: "fantasy", name: "Fantasy" }],
          formats: [],
          statuses: [{ id: "completed", name: "Completed" }],
          sorts: [],
        },
      },
      {
        sourceId: "source-b",
        filters: {
          genres: [{ id: "fantasi", name: "Fantasi" }],
          formats: [],
          statuses: [{ id: "tamat", name: "Tamat" }],
          sorts: [],
        },
      },
    ]);

    expect(merged.genres).toHaveLength(1);
    expect(merged.genres[0].id).toBe("fantasy");
    expect(merged.genres[0].supportedBy).toEqual(["source-a", "source-b"]);

    expect(
      buildPayloadForSource("source-b", merged, {
        genres: ["fantasy"],
        formats: [],
        status: "completed",
        sort: "",
      })
    ).toEqual({
      "genre[]": ["fantasi"],
      status: "tamat",
    });
  });

  it("carries excluded genre tags through URL parsing, provider payload and cached candidate checks", () => {
    const merged = mergeFilters([{ sourceId: "a", filters: { genres: [{ id: "native-romance", name: "Romance" }], formats: [], statuses: [], sorts: [] } }]);
    const parsed = parseSearchExpression("-#romance", merged);
    const active = applySearchTagsToFilters({ genres: [], formats: [], status: "", sort: "" }, parsed.tags);
    expect(active.excludedGenres).toEqual(["romance"]);
    expect(buildPayloadForSource("a", merged, active)).toEqual({ "genre[]": ["-native-romance"] });
    const tags = buildHardFilterTags(active, merged);
    expect(tags[0]).toMatchObject({ id: "romance", operator: "exclude" });
    const candidate = { canonicalKey: "a::1", sourceId: "a", mangaId: "1", title: "Example" };
    expect(candidateMatchesTags(candidate, tags)).toBe(false);
    expect(candidateMatchesTags({ ...candidate, genres: ["Action"] }, tags)).toBe(true);
    expect(candidateMatchesTags({ ...candidate, genres: ["Romance"] }, tags)).toBe(false);
  });

  it("prioritizes provider labels over colliding native slugs", () => {
    expect(canonicalizeFilterValue("genre", "action", "Romance")).toEqual({ id: "romance", label: "Romance" });
    expect(canonicalizeFilterValue("genre", "action", "Survival")).toEqual({ id: "survival", label: "Survival" });
    const merged = mergeFilters([{ sourceId: "native", filters: { genres: [{ id: "action", name: "Romance" }], formats: [], statuses: [], sorts: [] } }]);
    expect(buildPayloadForSource("native", merged, { genres: ["romance"], formats: [], status: "", sort: "" })).toEqual({ "genre[]": ["action"] });
  });

  it("keeps exact title matches ahead of semantic-only matches", () => {
    const exact = rankHybridScore(
      "Solo Leveling",
      {
        canonicalKey: "canonical:solo-leveling",
        sourceId: "a",
        mangaId: "1",
        title: "Solo Leveling",
      },
      0.2
    );

    const semanticOnly = rankHybridScore(
      "Solo Leveling",
      {
        canonicalKey: "canonical:other",
        sourceId: "a",
        mangaId: "2",
        title: "Unrelated Story",
      },
      1
    );

    expect(exact).toBeGreaterThan(semanticOnly);
  });

  it("deduplicates School/School Life, Webtoon/Webtoons genres and title-cases lowercase fallback labels", () => {
    expect(canonicalizeFilterValue("genre", "school-life", "School Life")).toEqual({
      id: "school",
      label: "School",
    });
    expect(canonicalizeFilterValue("genre", "123", "Joseï")).toEqual({ id: "josei", label: "Josei" });
    expect(canonicalizeFilterValue("genre", "romantis", "Romantis")).toEqual({ id: "romance", label: "Romance" });
    expect(canonicalizeFilterValue("genre", "fiksi-sains", "Fiksi Sains")).toEqual({ id: "sci-fi", label: "Sci-Fi" });
    expect(canonicalizeFilterValue("genre", "webtoons", "Webtoons")).toEqual({
      id: "webtoon",
      label: "Webtoon",
    });
    expect(canonicalizeFilterValue("genre", "apocalypse", "apocalypse")).toEqual({
      id: "apocalypse",
      label: "Apocalypse",
    });
  });

  it("populates excludedGenres and multi-status in applySearchTagsToFilters and preserves them in buildHardFilterTags", () => {
    const parsed = parseSearchExpression("solo #action -#horror #ongoing #completed");
    const applied = applySearchTagsToFilters(
      { genres: [], formats: [], status: "", sort: "popular" },
      parsed.tags,
    );

    expect(applied.genres).toEqual(["action"]);
    expect(applied.excludedGenres).toEqual(["horror"]);
    expect(applied.statuses).toEqual(["ongoing", "completed"]);
    expect(applied.status).toBe("ongoing");

    const merged = mergeFilters([
      {
        sourceId: "source-a",
        filters: {
          genres: [{ id: "action", name: "Action" }, { id: "horror", name: "Horror" }],
          formats: [],
          statuses: [{ id: "ongoing", name: "Ongoing" }, { id: "completed", name: "Completed" }],
          sorts: [],
        },
      },
    ]);

    const tags = buildHardFilterTags(applied, merged);
    expect(tags.map((t) => [t.operator, t.category, t.id])).toEqual([
      ["include", "genre", "action"],
      ["exclude", "genre", "horror"],
      ["include", "status", "ongoing"],
      ["include", "status", "completed"],
    ]);
  });

  it("enforces strict Q13 unknown metadata rules in candidateMatchesTags", () => {
    const missingMetadata = {
      canonicalKey: "c:unknown",
      sourceId: "src",
      mangaId: "1",
      title: "Unknown Metadata",
    };

    const includeGenre = parseSearchExpression("#action").tags;
    const excludeGenre = parseSearchExpression("-#horror").tags;
    const includeFormat = parseSearchExpression("#manhwa").tags;
    const excludeFormat = parseSearchExpression("-#manhwa").tags;
    const includeStatus = parseSearchExpression("#ongoing").tags;
    const excludeStatus = parseSearchExpression("-#completed").tags;

    expect(candidateMatchesTags(missingMetadata, includeGenre)).toBe(false);
    expect(candidateMatchesTags(missingMetadata, excludeGenre)).toBe(false);
    expect(candidateMatchesTags(missingMetadata, includeFormat)).toBe(false);
    expect(candidateMatchesTags(missingMetadata, excludeFormat)).toBe(false);
    expect(candidateMatchesTags(missingMetadata, includeStatus)).toBe(false);
    expect(candidateMatchesTags(missingMetadata, excludeStatus)).toBe(false);
    expect(candidateMatchesTags({ ...missingMetadata, status: "UNKNOWN" }, excludeStatus)).toBe(false);

    const knownCandidate = {
      ...missingMetadata,
      genres: ["Action"],
      format: "Manga",
      status: "ONGOING",
    };
    expect(candidateMatchesTags(knownCandidate, [...includeGenre, ...excludeGenre, ...excludeFormat, ...includeStatus, ...excludeStatus])).toBe(true);
  });
});
