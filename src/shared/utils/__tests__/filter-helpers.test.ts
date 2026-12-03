import { describe, it, expect } from "vitest";
import {
  mergeFilters,
  pruneUnsupportedFilters,
  buildPayloadForSource,
  buildPayloadsForSources,
  evaluateSourceFilterSupport,
  supportsGenreSelection,
} from "../filter-helpers";
import type { FilterList } from "@/shared/sources/source-types";

describe("filter-helpers", () => {
  const sourceA: { sourceId: string; filters: FilterList } = {
    sourceId: "sourceA",
    filters: {
      genres: [{ id: "action", name: "Action" }, { id: "romance", name: "Romance" }],
      formats: [{ id: "manga", name: "Manga" }],
      statuses: [{ id: "ongoing", name: "Ongoing" }],
      sorts: [{ id: "popular", name: "Popular" }, { id: "latest", name: "Latest" }]
    }
  };

  const sourceB: { sourceId: string; filters: FilterList } = {
    sourceId: "sourceB",
    filters: {
      genres: [{ id: "action", name: "Action" }, { id: "comedy", name: "Comedy" }],
      formats: [],
      statuses: [],
      sorts: [{ id: "popular", name: "Populer" }, { id: "latest", name: "Terbaru" }]
    }
  };

  describe("mergeFilters", () => {
    it("should union filters and track supported sources", () => {
      const merged = mergeFilters([sourceA, sourceB]);

      expect(merged.genres).toHaveLength(3); // action, romance, comedy

      const action = merged.genres.find(g => g.id === "action");
      expect(action?.supportedBy).toEqual(["sourceA", "sourceB"]);

      const romance = merged.genres.find(g => g.id === "romance");
      expect(romance?.supportedBy).toEqual(["sourceA"]);

      const comedy = merged.genres.find(g => g.id === "comedy");
      expect(comedy?.supportedBy).toEqual(["sourceB"]);
    });

    it("should handle empty filters gracefully", () => {
      const merged = mergeFilters([{ sourceId: "empty", filters: { genres: [], formats: [], statuses: [], sorts: [] } }]);
      expect(merged.genres).toHaveLength(0);
    });

    it("removes catch-alls, localizes sorts while preserving upstream IDs and aliases, and preserves multi-word genres", () => {
      const merged = mergeFilters([
        {
          sourceId: "src1",
          filters: {
            genres: [
              { id: "action", name: "Action" },
              { id: "adventure", name: "Adventure" },
              { id: "action-adventure-fantasy", name: "Action Adventure Fantasy" },
              { id: "fantasy", name: "Fantasy" },
              { id: "historical", name: "Historical" },
              { id: "romance", name: "Romance" },
              { id: "historical-romance", name: "Historical Romance" },
              { id: "martial-arts", name: "Martial Arts" },
              { id: "sci-fi", name: "Sci-Fi" },
              { id: "school-life", name: "School Life" },
              { id: "school", name: "School" },
              { id: "webtoons", name: "Webtoons" },
              { id: "apocalypse", name: "apocalypse" },
            ],
            formats: [
              { id: "all", name: "All Types" },
              { id: "manhwa", name: "Manhwa" },
            ],
            statuses: [
              { id: "all-status", name: "Semua Status" },
              { id: "ongoing", name: "Ongoing" },
            ],
            sorts: [
              { id: "update", name: "Latest Update" },
              { id: "highest_rating", name: "Highest Rating" },
              { id: "az", name: "A-Z" },
            ],
          },
        },
        {
          sourceId: "src2",
          filters: {
            genres: [
              { id: "school", name: "School" },
              { id: "webtoon", name: "Webtoon" },
            ],
            formats: [],
            statuses: [],
            sorts: [{ id: "latest", name: "Terbaru" }],
          },
        },
      ]);

      expect(merged.formats.map((f) => f.id)).toEqual(["manhwa"]);
      expect(merged.statuses.map((s) => s.id)).toEqual(["ongoing"]);

      const genreIds = merged.genres.map((g) => g.id);
      expect(genreIds).toContain("action-adventure-fantasy");
      expect(buildPayloadForSource("src1", merged, { genres: ["action-adventure-fantasy"], formats: [], status: "", sort: "" })["genre[]"]).toEqual(["action-adventure-fantasy"]);
      expect(genreIds).toContain("historical-romance");
      expect(genreIds).toContain("martial-arts");
      expect(genreIds).toContain("sci-fi");
      expect(genreIds).toContain("school");
      expect(genreIds).toContain("webtoon");
      expect(merged.genres.find((g) => g.id === "school")?.sourceValueAliases?.src1).toEqual([
        "school-life",
        "school",
      ]);
      expect(merged.genres.find((g) => g.id === "apocalypse")?.label).toBe("Apocalypse");

      expect(merged.sorts.map((s) => [s.id, s.label])).toEqual([
        ["latest", "Terbaru"],
        ["rating", "Rating Tertinggi"],
        ["alphabetical", "A-Z"],
      ]);

      const payload1 = buildPayloadForSource("src1", merged, {
        genres: ["school"],
        formats: [],
        status: "",
        sort: "latest",
      });
      expect(payload1["genre[]"]).toEqual(["school"]);
      expect(payload1["sort"]).toBe("update");

      const payload2 = buildPayloadForSource("src2", merged, {
        genres: ["school"],
        formats: [],
        status: "",
        sort: "latest",
      });
      expect(payload2["genre[]"]).toEqual(["school"]);
      expect(payload2["sort"]).toBe("latest");
    });
  });

  describe("pruneUnsupportedFilters", () => {
    it("should keep filters supported by at least one active source", () => {
      const merged = mergeFilters([sourceA, sourceB]);
      const pruned = pruneUnsupportedFilters(["action", "romance", "horror"], merged.genres);
      expect(pruned).toEqual(["action", "romance"]); // horror is dropped
    });
  });

  describe("buildPayloadForSource", () => {
    it("should build payload containing only supported filters for the source", () => {
      const merged = mergeFilters([sourceA, sourceB]);
      const activeFilters = {
        genres: ["action", "romance", "comedy"],
        formats: ["manga"],
        status: "ongoing",
        sort: "popular"
      };

      const payloadA = buildPayloadForSource("sourceA", merged, activeFilters);
      expect(payloadA["genre[]"]).toEqual(["action", "romance"]); // comedy excluded
      expect(payloadA["format[]"]).toEqual(["manga"]);
      expect(payloadA["status"]).toBe("ongoing");
      expect(payloadA["sort"]).toBe("popular");

      const payloadB = buildPayloadForSource("sourceB", merged, activeFilters);
      expect(payloadB["genre[]"]).toEqual(["action", "comedy"]); // romance excluded
      expect(payloadB["format[]"]).toBeUndefined(); // manga excluded
      expect(payloadB["status"]).toBeUndefined(); // ongoing excluded
      expect(payloadB["sort"]).toBe("popular");
    });
  });

  it("creates per-source facet payloads and skips providers that do not support the selection", () => {
    const merged = mergeFilters([sourceA, sourceB]);
    const payloads = buildPayloadsForSources(["sourceA", "sourceB"], merged, {
      genres: ["romance"],
      formats: [],
      status: "",
      sort: "",
    });
    expect(payloads).toEqual({ sourceA: { "genre[]": ["romance"] } });
  });

  it("merges unlisted genres by published label while preserving native IDs", () => {
    const merged = mergeFilters([
      { sourceId: "a", filters: { genres: [{ id: "123", name: "Survival" }], formats: [], statuses: [], sorts: [] } },
      { sourceId: "b", filters: { genres: [{ id: "survival", name: "Survival" }], formats: [], statuses: [], sorts: [] } },
      { sourceId: "c", filters: { genres: [{ id: "abcdef12-1234-1234-1234-abcdef123456", name: "Survival" }], formats: [], statuses: [], sorts: [] } },
    ]);
    expect(merged.genres).toMatchObject([{ id: "survival", label: "Survival", supportedBy: ["a", "b", "c"], sourceValues: { a: "123", b: "survival", c: "abcdef12-1234-1234-1234-abcdef123456" } }]);
    expect(buildPayloadsForSources(["a", "b", "c"], merged, { genres: ["survival"], formats: [], status: "", sort: "" })).toEqual({
      a: { "genre[]": ["123"] }, b: { "genre[]": ["survival"] }, c: { "genre[]": ["abcdef12-1234-1234-1234-abcdef123456"] },
    });
  });

  it("allows an OR include subset but never drops unknown exclusion tags", () => {
    const merged = mergeFilters([sourceA, sourceB]);
    expect(supportsGenreSelection("sourceB", merged.genres, ["action", "romance"], "AND")).toBe(false);
    expect(supportsGenreSelection("sourceB", merged.genres, ["action", "romance"], "OR")).toBe(true);
    expect(supportsGenreSelection("sourceB", merged.genres, ["action", "-romance"], "OR")).toBe(false);
    expect(buildPayloadForSource("sourceA", merged, { genres: ["action", "romance"], formats: [], status: "", sort: "", genreIncludeMode: "OR" })).toEqual({ "genre[]": ["action", "romance"], genreIncludeMode: "OR" });
    expect(buildPayloadForSource("sourceA", merged, { genres: ["-action", "-romance"], formats: [], status: "", sort: "", genreExcludeMode: "AND" })).toEqual({ "genre[]": ["-action", "-romance"], genreExcludeMode: "AND" });
  });

  it("keeps forward and reverse alphabetical sorting distinct", () => {
    const merged = mergeFilters([{ sourceId: "a", filters: {
      genres: [], formats: [], statuses: [],
      sorts: [{ id: "az", name: "A-Z" }, { id: "za", name: "Z-A" }],
    } }]);
    expect(merged.sorts.map(sort => sort.id)).toEqual(["alphabetical", "reverse-alphabetical"]);
    expect(merged.sorts.map(sort => sort.sourceValues.a)).toEqual(["az", "za"]);
  });

  it("maps excluded canonical genres to each provider's genre ID", () => {
    const merged = mergeFilters([{
      sourceId: "source-school",
      filters: {
        genres: [{ id: "school-life", name: "School Life" }],
        formats: [],
        statuses: [],
        sorts: [],
      },
    }]);

    expect(buildPayloadForSource("source-school", merged, {
      genres: ["-school"],
      formats: [],
      status: "",
      sort: "",
    })).toEqual({ "genre[]": ["-school-life"] });
  });

  it("preserves multiple selected statuses when a provider supports each one", () => {
    const merged = mergeFilters([{
      sourceId: "source-status",
      filters: {
        genres: [],
        formats: [],
        statuses: [{ id: "ongoing", name: "Ongoing" }, { id: "completed", name: "Completed" }],
        sorts: [],
      },
    }]);
    expect(buildPayloadForSource("source-status", merged, {
      genres: [],
      formats: [],
      status: ["ongoing", "completed"],
      sort: "",
    })).toEqual({ status: ["ongoing", "completed"] });
  });

  it("translates a provider genre ID only once when it overlaps another canonical ID", () => {
    const merged = mergeFilters([{
      sourceId: "sourceA",
      filters: {
        genres: [{ id: "comedy", name: "Action" }, { id: "funny", name: "Comedy" }],
        formats: [],
        statuses: [],
        sorts: [],
      },
    }]);

    expect(buildPayloadForSource("sourceA", merged, {
      genres: ["action", "-comedy"],
      formats: [],
      status: "",
      sort: "",
    })).toEqual({ "genre[]": ["comedy", "-funny"] });
  });

  describe("evaluateSourceFilterSupport", () => {
    it("reports unsupported when a source does not declare filter capability", () => {
      const support = evaluateSourceFilterSupport({
        sourceId: "komiku",
        capabilities: { search: true, filters: false },
        activeFilters: { genres: ["action"] },
      });

      expect(support.status).toBe("unsupported");
      expect(support.mode).toBe("none");
      expect(support.reasons).toContain("filters-unsupported");
    });

    it("distinguishes native vs local-filtered execution across query and browse modes", () => {
      const merged = mergeFilters([
        {
          sourceId: "komiku-ii",
          filters: {
            genres: [{ id: "Harem", name: "Harem" }, { id: "Action", name: "Action" }],
            formats: [{ id: "Manhwa", name: "Manhwa" }],
            statuses: [{ id: "Ongoing", name: "Ongoing" }],
            sorts: [],
          },
        },
        {
          sourceId: "shinigami",
          filters: {
            genres: [{ id: "action", name: "Action" }, { id: "harem", name: "Harem" }],
            formats: [{ id: "manhwa", name: "Manhwa" }],
            statuses: [{ id: "ongoing", name: "Ongoing" }, { id: "completed", name: "Completed" }],
            sorts: [{ id: "popular", name: "Populer" }],
          },
        },
      ]);

      const komikuBrowseFormat = evaluateSourceFilterSupport({
        sourceId: "komiku-ii",
        capabilities: { search: true, filters: true },
        mergedFilters: merged,
        query: "",
        activeFilters: { formats: ["manhwa"] },
      });
      expect(komikuBrowseFormat.status).toBe("supported");
      expect(komikuBrowseFormat.mode).toBe("native");

      const komikuBrowseGenre = evaluateSourceFilterSupport({
        sourceId: "komiku-ii",
        capabilities: { search: true, filters: true },
        mergedFilters: merged,
        query: "",
        activeFilters: { genres: ["harem"] },
      });
      expect(komikuBrowseGenre.status).toBe("partial");
      expect(komikuBrowseGenre.mode).toBe("local-filtered");
      expect(komikuBrowseGenre.localFiltered).toBe(true);

      const komikuQueryFormat = evaluateSourceFilterSupport({
        sourceId: "komiku-ii",
        capabilities: { search: true, filters: true },
        mergedFilters: merged,
        query: "solo",
        activeFilters: { formats: ["manhwa"] },
      });
      expect(komikuQueryFormat.status).toBe("partial");
      expect(komikuQueryFormat.mode).toBe("local-filtered");

      const shinigamiExclude = evaluateSourceFilterSupport({
        sourceId: "shinigami",
        capabilities: { search: true, filters: true },
        mergedFilters: merged,
        query: "solo",
        activeFilters: { genres: ["action"], excludedGenres: ["harem"], status: "ongoing" },
      });
      expect(shinigamiExclude.status).toBe("partial");
      expect(shinigamiExclude.mode).toBe("mixed");
      expect(shinigamiExclude.nativeSupported).toBe(true);
      expect(shinigamiExclude.localFiltered).toBe(true);
    });

    it("derives facet execution modes from explicit capabilities.filterSupport for custom sources", () => {
      const support = evaluateSourceFilterSupport({
        sourceId: "custom-adapter",
        capabilities: {
          search: true,
          filters: true,
          filterSupport: {
            genres: "native",
            excludeGenres: "native",
            formats: "none",
            statuses: "native",
            multiStatus: false,
            emptyQueryWithFilters: true,
          },
        },
        activeFilters: {
          genres: ["action"],
          excludedGenres: ["harem"],
          formats: ["manhwa"],
          status: ["ongoing", "completed"],
        },
      });

      expect(support.status).toBe("partial");
      expect(support.mode).toBe("mixed");
      expect(support.unsupportedSelections).toEqual(["format:manhwa"]);
      expect(support.localFilteredSelections).toEqual(["status:ongoing", "status:completed"]);
      expect(support.reasons).toEqual(["format-filter-unwired", "multi-status-local-filter"]);
    });
  });
});
