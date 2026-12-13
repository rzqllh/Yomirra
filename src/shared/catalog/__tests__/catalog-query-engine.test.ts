import { describe, expect, it } from "vitest";
import {
  runCatalogQuery,
  type CatalogSnapshot,
  type CatalogSourceBinding,
  type CatalogWorkRecord,
} from "../catalog-query-engine";

function makeWork(overrides: Partial<CatalogWorkRecord> & { workId: string; title: string }): CatalogWorkRecord {
  return {
    aliases: [],
    authors: ["Test Author"],
    format: "manhwa",
    status: "ongoing",
    contentRating: "safe",
    isNsfw: false,
    genres: ["Action", "Fantasy"],
    popularScore: 100,
    latestChapterAt: "2026-12-01T00:00:00Z",
    ...overrides,
  };
}

function makeBinding(
  overrides: Partial<CatalogSourceBinding> & {
    bindingId: string;
    workId: string;
    sourceId: string;
    sourceMangaId: string;
  },
): CatalogSourceBinding {
  return {
    confidence: "CONFIRMED",
    language: "id",
    isAvailable: true,
    coverUrl: `https://cdn.example/${overrides.sourceMangaId}.jpg`,
    latestChapterLabel: "Ch. 10",
    updatedAt: "2026-12-01T00:00:00Z",
    ...overrides,
  };
}

describe("CatalogQueryEngine (Q1-Q15)", () => {
  it("Q1-Q4: deduplicates multi-source union by workId and selects deterministic primary binding", () => {
    const snapshot: CatalogSnapshot = {
      snapshotId: "snap-q1-q4",
      works: [
        makeWork({
          workId: "w-solo",
          title: "Solo Leveling",
          aliases: ["Na Honjaman Level Up"],
          popularScore: 980,
          genres: ["Action", "Fantasy"],
        }),
        makeWork({
          workId: "w-solo",
          title: "Solo Leveling",
          aliases: ["Only I Level Up"],
          genres: undefined, // must not overwrite existing known genres with undefined
          popularScore: 990,
        }),
        makeWork({
          workId: "w-meta-only",
          title: "Metadata Only Work",
          popularScore: 500,
        }),
      ],
      bindings: [
        makeBinding({
          bindingId: "b-unverified",
          workId: "w-solo",
          sourceId: "komiku",
          sourceMangaId: "k-1",
          confidence: "UNVERIFIED",
          language: "id",
          isAvailable: true,
        }),
        makeBinding({
          bindingId: "b-high",
          workId: "w-solo",
          sourceId: "asurascans",
          sourceMangaId: "a-1",
          confidence: "HIGH_CONFIDENCE",
          language: "en",
          isAvailable: true,
        }),
        makeBinding({
          bindingId: "b-confirmed-en",
          workId: "w-solo",
          sourceId: "mangadex",
          sourceMangaId: "md-en",
          confidence: "CONFIRMED",
          language: "en",
          isAvailable: true,
        }),
        makeBinding({
          bindingId: "b-confirmed-id-down",
          workId: "w-solo",
          sourceId: "shinigami",
          sourceMangaId: "sh-id",
          confidence: "CONFIRMED",
          language: "id",
          isAvailable: false,
        }),
      ],
    };

    const res = runCatalogQuery(snapshot, { preferredLanguages: ["id", "en"] });
    expect(res.totalMatched).toBe(2);

    const solo = res.items.find((item) => item.workId === "w-solo")!;
    // CONFIRMED + isAvailable=true beats CONFIRMED + isAvailable=false and HIGH_CONFIDENCE/UNVERIFIED
    expect(solo.primaryBinding?.bindingId).toBe("b-confirmed-en");
    expect(solo.bindingConfidence).toBe("CONFIRMED");
    expect(solo.bindings).toHaveLength(4);
    expect(solo.isAvailable).toBe(true);
    expect(solo.genres).toEqual(["Action", "Fantasy"]);
    expect(solo.aliases).toEqual(["Na Honjaman Level Up", "Only I Level Up"]);

    const metaOnly = res.items.find((item) => item.workId === "w-meta-only")!;
    expect(metaOnly.primaryBinding).toBeNull();
    expect(metaOnly.bindingConfidence).toBeNull();
    expect(metaOnly.isAvailable).toBe(false);
    expect(metaOnly.availability).toBe("unavailable");

    // Jelajah surface prioritizes readable works before unavailable works
    const jelajah = runCatalogQuery(snapshot, { surface: "jelajah" });
    expect(jelajah.items.map((item) => item.workId)).toEqual(["w-solo", "w-meta-only"]);

    // onlyAvailable excludes unavailable works cleanly
    const availOnly = runCatalogQuery(snapshot, { onlyAvailable: true });
    expect(availOnly.items.map((item) => item.workId)).toEqual(["w-solo"]);
  });

  it("Q5-Q8: supports Harem multi-genre AND, NOT exclude, format OR, status OR, languages, and q search", () => {
    const snapshot: CatalogSnapshot = {
      snapshotId: "snap-q5-q8",
      works: [
        makeWork({
          workId: "w-harem-action",
          title: "Chronicles of Harem Knight",
          aliases: ["Ksatria Harem"],
          authors: ["Kenji Sato"],
          format: "Manhwa",
          status: "Berjalan",
          genres: ["Action", "Harem", "Fantasy"],
          popularScore: 800,
        }),
        makeWork({
          workId: "w-action-only",
          title: "Pure Action Blade",
          authors: ["Rina Oda"],
          format: "Manga",
          status: "Tamat",
          genres: ["Action", "Adventure"],
          popularScore: 900,
        }),
        makeWork({
          workId: "w-harem-romance",
          title: "Campus Harem Comedy",
          format: "Manhua",
          status: "Hiatus",
          genres: ["Romance", "Harem", "Comedy"],
          popularScore: 700,
        }),
      ],
      bindings: [
        makeBinding({ bindingId: "b1", workId: "w-harem-action", sourceId: "komiku-ii", sourceMangaId: "1", language: "id" }),
        makeBinding({ bindingId: "b2", workId: "w-action-only", sourceId: "komiku-ii", sourceMangaId: "2", language: "en" }),
        makeBinding({ bindingId: "b3", workId: "w-harem-romance", sourceId: "mangadex", sourceMangaId: "3", language: "id" }),
      ],
    };

    // Multi-genre AND: Action + Harem
    const andRes = runCatalogQuery(snapshot, { genres: ["Action", "Harem"] });
    expect(andRes.items.map((i) => i.workId)).toEqual(["w-harem-action"]);

    // Genre exclude via excludedGenres and -tag
    const excludeRes = runCatalogQuery(snapshot, { genres: ["Action"], excludedGenres: ["Harem"] });
    expect(excludeRes.items.map((i) => i.workId)).toEqual(["w-action-only"]);
    const dashRes = runCatalogQuery(snapshot, { genres: ["Action", "-Harem"] });
    expect(dashRes.items.map((i) => i.workId)).toEqual(["w-action-only"]);

    // Configurable genre OR
    const orGenreRes = runCatalogQuery(snapshot, { genres: ["Fantasy", "Comedy"], genreMode: "or" });
    expect(orGenreRes.items.map((i) => i.workId)).toEqual(["w-harem-action", "w-harem-romance"]);

    // Format OR + Status OR (with localized status normalization)
    const multiFilter = runCatalogQuery(snapshot, {
      formats: ["manga", "manhwa"],
      statuses: ["ongoing", "completed"],
    });
    expect(multiFilter.items.map((i) => i.workId)).toEqual(["w-action-only", "w-harem-action"]);

    // Language filter excludes works with only non-matching languages
    const idOnly = runCatalogQuery(snapshot, { languages: ["id"] });
    expect(idOnly.items.map((i) => i.workId)).toEqual(["w-harem-action", "w-harem-romance"]);

    // Search q across alias & author
    expect(runCatalogQuery(snapshot, { q: "Ksatria Harem" }).items.map((i) => i.workId)).toEqual(["w-harem-action"]);
    expect(runCatalogQuery(snapshot, { q: "Rina Oda" }).items.map((i) => i.workId)).toEqual(["w-action-only"]);
  });

  it("Q5-Q8 fail-closed: hides suggestive, erotica, pornographic, unknown, and isNsfw in safe mode", () => {
    const snapshot: CatalogSnapshot = {
      snapshotId: "snap-nsfw",
      works: [
        makeWork({ workId: "w-safe", title: "Safe Title", contentRating: "safe", isNsfw: false }),
        makeWork({ workId: "w-sugg", title: "Suggestive Title", contentRating: "suggestive", isNsfw: false }),
        makeWork({ workId: "w-ero", title: "Erotica Title", contentRating: "erotica", isNsfw: true }),
        makeWork({ workId: "w-porn", title: "Pornographic Title", contentRating: "pornographic", isNsfw: true }),
        makeWork({ workId: "w-unk", title: "Unknown Rating Title", contentRating: "unknown", isNsfw: false }),
        makeWork({ workId: "w-flag", title: "Flagged Safe", contentRating: "safe", isNsfw: true }),
        makeWork({ workId: "w-tag", title: "Conflicting Tag", contentRating: "safe", isNsfw: false, genres: ["Action", "Ecchi"] }),
      ],
      bindings: [],
    };

    const safeDefault = runCatalogQuery(snapshot, {});
    expect(safeDefault.items.map((i) => i.workId)).toEqual(["w-safe"]);

    const explicitAdult = runCatalogQuery(snapshot, { hideNsfw: false });
    expect(explicitAdult.totalMatched).toBe(7);
    expect(safeDefault.facets.genres.some((genre) => genre.label.toLowerCase() === "ecchi")).toBe(false);

    // Adult-restricted emptyReason when safe mode hides the only matching work
    const restricted = runCatalogQuery(snapshot, { q: "Erotica Title", hideNsfw: true });
    expect(restricted.totalMatched).toBe(0);
    expect(restricted.emptyReason).toBe("adult-restricted");
  });

  it("Q13: strictly rejects works with unknown taxonomy on BOTH include AND exclude", () => {
    const snapshot: CatalogSnapshot = {
      snapshotId: "snap-q13",
      works: [
        makeWork({ workId: "w-unknown-genres", title: "Unknown Genres Work", genres: undefined }),
        makeWork({ workId: "w-empty-genres", title: "Known Empty Genres", genres: [] }),
        makeWork({ workId: "w-has-harem", title: "Has Harem", genres: ["Action", "Harem"] }),
        makeWork({ workId: "w-clean", title: "Known Safe Action", genres: ["Action"] }),
        makeWork({ workId: "w-unknown-format", title: "Unknown Format", format: undefined, status: "ongoing", genres: ["Action"] }),
        makeWork({ workId: "w-unknown-status", title: "Unknown Status", format: "manhwa", status: "unknown", genres: ["Action"] }),
      ],
      bindings: [],
    };

    // Include genre rejects unknown genres
    const includeRes = runCatalogQuery(snapshot, { genres: ["Harem"] });
    expect(includeRes.items.map((i) => i.workId)).toEqual(["w-has-harem"]);

    // Exclude genre MUST ALSO reject unknown genres (zero leak through -Harem!)
    const excludeRes = runCatalogQuery(snapshot, { excludedGenres: ["Harem"] });
    const excludedIds = excludeRes.items.map((i) => i.workId);
    expect(excludedIds).not.toContain("w-unknown-genres");
    expect(excludedIds).not.toContain("w-has-harem");
    expect(excludedIds).toContain("w-empty-genres");
    expect(excludedIds).toContain("w-clean");

    // Unknown format & unknown status fail when format/status filter is active
    const formatFiltered = runCatalogQuery(snapshot, { formats: ["manhwa"] });
    expect(formatFiltered.items.some((i) => i.workId === "w-unknown-format")).toBe(false);

    const statusFiltered = runCatalogQuery(snapshot, { statuses: ["ongoing"] });
    expect(statusFiltered.items.some((i) => i.workId === "w-unknown-status")).toBe(false);

    // Unknown-only match produces explicit emptyReason = "unknown-taxonomy-excluded"
    const onlyUnknownSnap: CatalogSnapshot = {
      snapshotId: "snap-unk-only",
      works: [makeWork({ workId: "w-only-unk", title: "Mystery", genres: undefined })],
      bindings: [],
    };
    const unkExcludeEmpty = runCatalogQuery(onlyUnknownSnap, { excludedGenres: ["Harem"] });
    expect(unkExcludeEmpty.totalMatched).toBe(0);
    expect(unkExcludeEmpty.emptyReason).toBe("unknown-taxonomy-excluded");
  });

  it("Q9-Q11: computes same-snapshot facets after base scope, tracks degradedSources, and differentiates emptyReason", () => {
    const snapshot: CatalogSnapshot = {
      snapshotId: "snap-facets",
      works: [
        makeWork({ workId: "w1", title: "Alpha", format: "Manhwa", status: "Ongoing", genres: ["Action", "Harem"] }),
        makeWork({ workId: "w2", title: "Beta", format: "Manga", status: "Completed", genres: ["Action", "Comedy"] }),
        makeWork({ workId: "w3", title: "Gamma Adult", contentRating: "erotica", genres: ["Ecchi", "Harem"] }),
        makeWork({ workId: "w4", title: "Delta Unknown", genres: undefined, format: undefined, status: undefined }),
      ],
      bindings: [
        makeBinding({ bindingId: "b1", workId: "w1", sourceId: "komiku-ii", sourceMangaId: "1" }),
        makeBinding({ bindingId: "b2", workId: "w2", sourceId: "mangadex", sourceMangaId: "2" }),
        makeBinding({ bindingId: "b3", workId: "w3", sourceId: "komiku-ii", sourceMangaId: "3" }),
        makeBinding({ bindingId: "b4", workId: "w4", sourceId: "komiku-ii", sourceMangaId: "4" }),
      ],
      sourceStatus: {
        "komiku-ii": { status: "degraded", degraded: true },
        mangadex: { status: "online", degraded: false },
      },
    };

    // Scoped to komiku-ii safe mode: only w1 has known genres (Action, Harem), w3 adult excluded, w4 unknown ignored
    const komikuRes = runCatalogQuery(snapshot, { sources: ["komiku-ii"] });
    expect(komikuRes.degradedSources).toEqual(["komiku-ii"]);
    expect(komikuRes.facets.genres).toEqual([
      { id: "action", label: "Action", count: 1 },
      { id: "harem", label: "Harem", count: 1 },
    ]);
    expect(komikuRes.facets.formats).toEqual([{ id: "manhwa", label: "Manhwa", count: 1 }]);
    expect(komikuRes.facets.statuses).toEqual([{ id: "ongoing", label: "Ongoing", count: 1 }]);

    // Even when a genre filter narrows items to 0, facets reflect the base snapshot scope (same snapshot)
    const noMatch = runCatalogQuery(snapshot, { sources: ["komiku-ii"], genres: ["Horror"] });
    expect(noMatch.totalMatched).toBe(0);
    expect(noMatch.facets.genres.map((g) => g.id)).toEqual(["action", "harem"]);
    expect(noMatch.emptyReason).toBe("unknown-taxonomy-excluded"); // w4 had unknown genres in komiku-ii

    // Pure known mismatch without unknown works => "no-matches"
    const pureMismatch = runCatalogQuery(snapshot, { sources: ["mangadex"], genres: ["Horror"] });
    expect(pureMismatch.emptyReason).toBe("no-matches");

    // Unsupported filters reason
    const unsupported = runCatalogQuery(snapshot, {
      sources: ["mangadex"],
      genres: ["Horror"],
      unsupportedFilters: ["format:novel"],
    });
    expect(unsupported.emptyReason).toBe("unsupported-filters");

    // Sources unavailable reason
    const downSnapshot: CatalogSnapshot = {
      snapshotId: "snap-down",
      works: [],
      bindings: [],
      sourceStatus: {
        "komiku-ii": { status: "unavailable", degraded: true },
      },
    };
    const unavailableRes = runCatalogQuery(downSnapshot, { sources: ["komiku-ii"] });
    expect(unavailableRes.emptyReason).toBe("sources-unavailable");
  });

  it("Q14-Q15: performs deterministic ranking and stable pagination without pageSize drift or unverified description leak", () => {
    const works = Array.from({ length: 5 }, (_, idx) =>
      makeWork({
        workId: `w-${5 - idx}`,
        title: `Series ${idx + 1}`,
        genres: idx === 4 ? ["Harem"] : ["Action"],
        popularScore: idx === 4 ? 10 : 100 + idx * 10,
        latestChapterAt: `2026-12-0${idx + 1}T00:00:00Z`,
        synopsisVerified: `Verified blurb ${idx + 1}`,
        // @ts-expect-error verifying runtime stripping of unverified description
        description: "UNVERIFIED RAW SCRAPED DESCRIPTION",
      }),
    );
    const snapshot: CatalogSnapshot = { snapshotId: "snap-page", works, bindings: [] };

    const p1 = runCatalogQuery(snapshot, { sort: "popular", page: 1, pageSize: 2 });
    const p2 = runCatalogQuery(snapshot, { sort: "popular", page: 2, pageSize: 2 });
    const p3 = runCatalogQuery(snapshot, { sort: "popular", page: 3, pageSize: 2 });

    expect(p1.totalMatched).toBe(5);
    expect(p1.items).toHaveLength(2);
    expect(p1.hasNextPage).toBe(true);
    expect(p2.items).toHaveLength(2);
    expect(p2.hasNextPage).toBe(true);
    expect(p3.items).toHaveLength(1);
    expect(p3.hasNextPage).toBe(false);

    // Filtering happens BEFORE pagination: Harem item (ranked 5th overall) appears on page 1 when filtered!
    const haremPage1 = runCatalogQuery(snapshot, { genres: ["Harem"], page: 1, pageSize: 2 });
    expect(haremPage1.totalMatched).toBe(1);
    expect(haremPage1.items.map((i) => i.workId)).toEqual(["w-1"]);
    expect(haremPage1.hasNextPage).toBe(false);

    // Never leaks unverified `description`, preserves `synopsisVerified`
    expect("description" in p1.items[0]).toBe(false);
    expect(p1.items[0].synopsisVerified).toBe("Verified blurb 4");

    // Deterministic tiebreakers on equal popularScore: bindingQuality -> workId asc
    const tiedSnapshot: CatalogSnapshot = {
      snapshotId: "snap-tie",
      works: [
        makeWork({ workId: "w-b", title: "Tie B", popularScore: 500 }),
        makeWork({ workId: "w-a", title: "Tie A", popularScore: 500 }),
      ],
      bindings: [
        makeBinding({ bindingId: "b-b", workId: "w-b", sourceId: "s1", sourceMangaId: "1", confidence: "CONFIRMED" }),
        makeBinding({ bindingId: "b-a", workId: "w-a", sourceId: "s2", sourceMangaId: "2", confidence: "UNVERIFIED" }),
      ],
    };
    const tied = runCatalogQuery(tiedSnapshot, { sort: "popular" });
    expect(tied.items.map((i) => i.workId)).toEqual(["w-b", "w-a"]);

    // Title sort
    const titleSorted = runCatalogQuery(tiedSnapshot, { sort: "title" });
    expect(titleSorted.items.map((i) => i.workId)).toEqual(["w-a", "w-b"]);
  });
});
