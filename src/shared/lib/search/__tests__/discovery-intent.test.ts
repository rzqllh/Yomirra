import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  CatalogSnapshot,
  CatalogSourceBinding,
  CatalogWorkRecord,
} from "@/shared/catalog/catalog-query-engine";
import {
  evaluateDiscoveryWithOptionalEnhancer,
  extractDiscoverySearchIntent,
  parseBilingualDiscoveryIntent,
  type LocalDiscoveryEnhancer,
} from "../discovery-intent";

function makeWork(
  overrides: Partial<CatalogWorkRecord> & { workId: string; title: string },
): CatalogWorkRecord {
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
    latestChapterLabel: "Ch. 12",
    updatedAt: "2026-12-01T00:00:00Z",
    ...overrides,
  };
}

describe("Bilingual Discovery Intent Parser & Grounded Evaluation", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("parses Indonesian queries with origin format aliases, statuses, exclusions, and sort hints", () => {
    const q1 = parseBilingualDiscoveryIntent("manhwa action tanpa harem yang sudah tamat");
    expect(q1.groundedOnly).toBe(true);
    expect(q1.normalizedQuery).toBe("");
    expect(q1.extractedFormats).toEqual(["manhwa"]);
    expect(q1.extractedGenres).toEqual(["Action"]);
    expect(q1.excludedGenres).toEqual(["Harem"]);
    expect(q1.extractedStatuses).toEqual(["completed"]);
    expect(q1.confidence).toBe("high");
    expect(q1.catalogRequest).toEqual({
      hideNsfw: true,
      genres: ["Action"],
      excludedGenres: ["Harem"],
      formats: ["manhwa"],
      statuses: ["completed"],
    });

    const q2 = parseBilingualDiscoveryIntent("komik jepang fantasi terbaru");
    expect(q2.normalizedQuery).toBe("");
    expect(q2.extractedFormats).toEqual(["manga"]);
    expect(q2.extractedGenres).toEqual(["Fantasy"]);
    expect(q2.sortHint).toBe("latest");
    expect(q2.catalogRequest.sort).toBe("latest");

    const q3 = parseBilingualDiscoveryIntent("komik cina bela diri yang sudah selesai");
    expect(q3.normalizedQuery).toBe("");
    expect(q3.extractedFormats).toEqual(["manhua"]);
    expect(q3.extractedGenres).toEqual(["Martial Arts"]);
    expect(q3.extractedStatuses).toEqual(["completed"]);

    const q4 = parseBilingualDiscoveryIntent("komik korea misteri yang belum tamat terpopuler");
    expect(q4.normalizedQuery).toBe("");
    expect(q4.extractedFormats).toEqual(["manhwa"]);
    expect(q4.extractedGenres).toEqual(["Mystery"]);
    expect(q4.extractedStatuses).toEqual(["ongoing"]);
    expect(q4.sortHint).toBe("popular");

    const q5 = parseBilingualDiscoveryIntent("fantasi gelap bukan isekai");
    expect(q5.normalizedQuery).toBe("");
    expect(q5.extractedGenres).toEqual(["Fantasy", "Dark"]);
    expect(q5.excludedGenres).toEqual(["Isekai"]);

    const q6 = parseBilingualDiscoveryIntent(
      "carikan komik korea isekai tanpa harem dan ecchi yang paling bagus",
    );
    expect(q6.normalizedQuery).toBe("");
    expect(q6.extractedFormats).toEqual(["manhwa"]);
    expect(q6.extractedGenres).toEqual(["Isekai"]);
    expect(q6.excludedGenres).toEqual(["Harem", "Ecchi"]);
    expect(q6.sortHint).toBe("popular");
  });

  it("parses English and mixed ID+EN queries including -tag / -#tag / hashtag typos", () => {
    const en1 = parseBilingualDiscoveryIntent("completed comedy romance manga -ecchi");
    expect(en1.normalizedQuery).toBe("");
    expect(en1.extractedFormats).toEqual(["manga"]);
    expect(en1.extractedStatuses).toEqual(["completed"]);
    expect(en1.extractedGenres).toEqual(["Comedy", "Romance"]);
    expect(en1.excludedGenres).toEqual(["Ecchi"]);

    const en2 = parseBilingualDiscoveryIntent("ongoing reincarnation manhwa popular");
    expect(en2.normalizedQuery).toBe("");
    expect(en2.extractedFormats).toEqual(["manhwa"]);
    expect(en2.extractedStatuses).toEqual(["ongoing"]);
    expect(en2.extractedGenres).toEqual(["Reincarnation"]);
    expect(en2.sortHint).toBe("popular");

    const en3 = parseBilingualDiscoveryIntent("dropped psychological manga exclude comedy, harem");
    expect(en3.normalizedQuery).toBe("");
    expect(en3.extractedFormats).toEqual(["manga"]);
    expect(en3.extractedStatuses).toEqual(["cancelled"]);
    expect(en3.extractedGenres).toEqual(["Psychological"]);
    expect(en3.excludedGenres).toEqual(["Comedy", "Harem"]);

    const mixed = parseBilingualDiscoveryIntent("solo leveling #fantassy -#harrem #tamat");
    expect(mixed.normalizedQuery).toBe("solo leveling");
    expect(mixed.extractedGenres).toEqual(["Fantasy"]);
    expect(mixed.excludedGenres).toEqual(["Harem"]);
    expect(mixed.extractedStatuses).toEqual(["completed"]);
    expect(mixed.confidence).toBe("high");

    const titleAndWrap = parseBilingualDiscoveryIntent("Tower of God webtoon masih berjalan");
    expect(titleAndWrap.normalizedQuery).toBe("tower of god");
    expect(titleAndWrap.extractedFormats).toEqual(["manhwa"]);
    expect(titleAndWrap.extractedStatuses).toEqual(["ongoing"]);
  });

  it("preserves ambiguous or trap comic titles without corrupting keywords", () => {
    const solo = parseBilingualDiscoveryIntent("Solo Leveling");
    expect(solo.normalizedQuery).toBe("solo leveling");
    expect(solo.extractedGenres).toEqual([]);
    expect(solo.excludedGenres).toEqual([]);
    expect(solo.confidence).toBe("medium");

    const kingdom = parseBilingualDiscoveryIntent("Kingdom");
    expect(kingdom.normalizedQuery).toBe("kingdom");
    expect(kingdom.extractedGenres).toEqual([]);

    const ngnl = parseBilingualDiscoveryIntent("No Game No Life");
    expect(ngnl.normalizedQuery).toBe("no game no life");
    expect(ngnl.excludedGenres).toEqual([]);
    expect(ngnl.extractedGenres).toEqual([]);

    const tbate = parseBilingualDiscoveryIntent("The Beginning After the End");
    expect(tbate.normalizedQuery).toBe("the beginning after the end");
    expect(tbate.extractedStatuses).toEqual([]);

    const empty = parseBilingualDiscoveryIntent("   ");
    expect(empty.normalizedQuery).toBe("");
    expect(empty.confidence).toBe("low");
    expect(empty.catalogRequest).toEqual({ hideNsfw: true });

    const commaExcludes = parseBilingualDiscoveryIntent("action tanpa harem, ecchi");
    expect(commaExcludes.extractedGenres).toEqual(["Action"]);
    expect(commaExcludes.excludedGenres).toEqual(["Harem", "Ecchi"]);
    expect(commaExcludes.normalizedQuery).toBe("");

    const unresolvedHash = parseBilingualDiscoveryIntent("#onepiece bajak laut");
    expect(unresolvedHash.normalizedQuery).toBe("onepiece bajak laut");
    expect(unresolvedHash.extractedGenres).toEqual([]);
    expect(unresolvedHash.confidence).toBe("low");
  });

  it("never sets hideNsfw: false from natural-language query text alone", () => {
    const attempts = [
      "show nsfw romance manga",
      "include nsfw manhwa action",
      "komik dewasa 18+ harem",
      "tampilkan nsfw tanpa sensor",
    ];

    for (const raw of attempts) {
      const parsed = parseBilingualDiscoveryIntent(raw);
      expect(parsed.catalogRequest.hideNsfw).toBe(true);
      expect(parsed.matchedSignals).toContain("safety:nsfw-query-ignored");
    }

    // Only explicit verified caller preference may relax hideNsfw
    const verifiedAdultMode = parseBilingualDiscoveryIntent("romance manga", { hideNsfw: false });
    expect(verifiedAdultMode.catalogRequest.hideNsfw).toBe(false);
  });

  it("enforces Q13 unknown-taxonomy exclusion and NSFW safety when evaluated via CatalogQueryEngine", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const snapshot: CatalogSnapshot = {
      snapshotId: "snap-discovery-test",
      works: [
        makeWork({
          workId: "w-clean",
          title: "Pure Iron Knight",
          format: "manhwa",
          status: "completed",
          genres: ["Action", "Fantasy"],
          popularScore: 950,
          synopsisVerified: "Verified summary only.",
          // @ts-expect-error verifying unverified description is stripped at runtime
          description: "UNVERIFIED SCRAPED DESCRIPTION MUST NOT LEAK",
        }),
        makeWork({
          workId: "w-has-harem",
          title: "Harem Blade",
          format: "manhwa",
          status: "completed",
          genres: ["Action", "Harem"],
          popularScore: 999,
        }),
        makeWork({
          workId: "w-unknown-tax",
          title: "Unknown Genre Knight",
          format: "manhwa",
          status: "completed",
          genres: undefined,
          popularScore: 990,
        }),
        makeWork({
          workId: "w-adult",
          title: "Forbidden Romance",
          format: "manga",
          status: "completed",
          contentRating: "erotica",
          isNsfw: true,
          genres: ["Romance", "Action"],
          popularScore: 980,
        }),
      ],
      bindings: [
        makeBinding({ bindingId: "b1", workId: "w-clean", sourceId: "komiku-ii", sourceMangaId: "1" }),
        makeBinding({ bindingId: "b2", workId: "w-has-harem", sourceId: "komiku-ii", sourceMangaId: "2" }),
        makeBinding({ bindingId: "b3", workId: "w-unknown-tax", sourceId: "komiku-ii", sourceMangaId: "3" }),
        makeBinding({
          bindingId: "b4",
          workId: "w-adult",
          sourceId: "mangadex",
          sourceMangaId: "4",
          isNsfw: true,
          contentRating: "erotica",
        }),
      ],
    };

    const res = await evaluateDiscoveryWithOptionalEnhancer(
      "manhwa action tanpa harem yang sudah tamat",
      snapshot,
    );

    expect(res.groundedOnly).toBe(true);
    expect(res.items.map((i) => i.workId)).toEqual(["w-clean"]);
    // Q13: unknown taxonomy & harem work both excluded
    expect(res.items.some((i) => i.workId === "w-unknown-tax")).toBe(false);
    expect(res.items.some((i) => i.workId === "w-has-harem")).toBe(false);
    // Zero unverified description leakage
    expect("description" in res.items[0]).toBe(false);
    expect(res.items[0].synopsisVerified).toBe("Verified summary only.");

    // -#harem also enforces Q13 unknown exclusion
    const hashExclude = await evaluateDiscoveryWithOptionalEnhancer("manhwa -#harem", snapshot);
    expect(hashExclude.items.map((i) => i.workId)).toEqual(["w-clean"]);

    // NSFW override attempt in query text must still return 0 adult works
    const nsfwAttempt = await evaluateDiscoveryWithOptionalEnhancer(
      "show nsfw romance manga",
      snapshot,
    );
    expect(nsfwAttempt.items).toEqual([]);
    expect(nsfwAttempt.emptyReason).toBe("adult-restricted");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("grounds optional LocalDiscoveryEnhancer output without inventing items/fields and falls back gracefully on errors", async () => {
    const snapshot: CatalogSnapshot = {
      snapshotId: "snap-enhancer",
      works: [
        makeWork({
          workId: "w-solo",
          title: "Solo Leveling",
          format: "manhwa",
          genres: ["Action", "Fantasy"],
          popularScore: 900,
          synopsisVerified: "Authoritative blurb A",
        }),
        makeWork({
          workId: "w-solo-ragnarok",
          title: "Solo Leveling Ragnarok",
          format: "manhwa",
          genres: ["Action", "Fantasy"],
          popularScore: 800,
          synopsisVerified: "Authoritative blurb B",
        }),
        makeWork({
          workId: "w-other-action",
          title: "Shadow Action Hero",
          format: "manhwa",
          genres: ["Action"],
          popularScore: 950,
          synopsisVerified: "Authoritative blurb C",
        }),
      ],
      bindings: [
        makeBinding({ bindingId: "b1", workId: "w-solo", sourceId: "komiku-ii", sourceMangaId: "1" }),
        makeBinding({ bindingId: "b2", workId: "w-solo-ragnarok", sourceId: "komiku-ii", sourceMangaId: "2" }),
        makeBinding({ bindingId: "b3", workId: "w-other-action", sourceId: "komiku-ii", sourceMangaId: "3" }),
      ],
    };

    // Mock enhancer attempts to inject an unknown workId and lower exact title score
    const maliciousOrNoisyEnhancer: LocalDiscoveryEnhancer = {
      id: "mock-local-onnx",
      license: "Apache-2.0",
      async rerank() {
        return [
          { workId: "w-fabricated-999", score: 1.0 },
          { workId: "w-solo-ragnarok", score: 0.99 },
          { workId: "w-solo", score: 0.1 },
        ];
      },
    };

    const enhanced = await evaluateDiscoveryWithOptionalEnhancer(
      "solo leveling manhwa",
      snapshot,
      maliciousOrNoisyEnhancer,
    );

    expect(enhanced.enhancerUsed).toBe(true);
    expect(enhanced.enhancerId).toBe("mock-local-onnx");
    expect(enhanced.enhancerLicense).toBe("Apache-2.0");
    expect(enhanced.fallbackUsed).toBe(false);
    // Fabricated ID ignored; exact lexical match w-solo stays anchored first
    expect(enhanced.items.map((i) => i.workId)).toEqual(["w-solo", "w-solo-ragnarok"]);
    expect(enhanced.items[0].synopsisVerified).toBe("Authoritative blurb A");

    // Enhancer throwing error falls back cleanly to deterministic CatalogQueryEngine order
    const throwingEnhancer: LocalDiscoveryEnhancer = {
      id: "broken-wasm-runtime",
      license: "MIT",
      async rerank() {
        throw new Error("WebGPU/WASM OOM simulated failure");
      },
    };

    const fallbackRes = await evaluateDiscoveryWithOptionalEnhancer(
      "manhwa action",
      snapshot,
      throwingEnhancer,
    );
    expect(fallbackRes.enhancerUsed).toBe(false);
    expect(fallbackRes.fallbackUsed).toBe(true);
    expect(fallbackRes.fallbackError).toContain("WebGPU/WASM OOM");
    expect(fallbackRes.items.map((i) => i.workId)).toEqual([
      "w-other-action",
      "w-solo",
      "w-solo-ragnarok",
    ]);

    // Enhancer returning invalid/unknown-only IDs triggers clean fallback without drops
    const unknownOnlyEnhancer: LocalDiscoveryEnhancer = {
      id: "unknown-only-reranker",
      license: "MIT",
      async rerank() {
        return ["w-does-not-exist"];
      },
    };
    const invalidRes = await evaluateDiscoveryWithOptionalEnhancer(
      "manhwa action",
      snapshot,
      unknownOnlyEnhancer,
    );
    expect(invalidRes.enhancerUsed).toBe(false);
    expect(invalidRes.fallbackUsed).toBe(true);
    expect(invalidRes.items.map((i) => i.workId)).toEqual([
      "w-other-action",
      "w-solo",
      "w-solo-ragnarok",
    ]);

    // String-ID ordered enhancer reorders grounded results without inventing items
    const stringIdEnhancer: LocalDiscoveryEnhancer = {
      id: "id-order-reranker",
      license: "Apache-2.0",
      rerank() {
        return ["w-solo-ragnarok", "w-fabricated"];
      },
    };
    const idOrderedRes = await evaluateDiscoveryWithOptionalEnhancer(
      "manhwa action",
      snapshot,
      stringIdEnhancer,
    );
    expect(idOrderedRes.enhancerUsed).toBe(true);
    expect(idOrderedRes.fallbackUsed).toBe(false);
    expect(idOrderedRes.items.map((i) => i.workId)).toEqual([
      "w-solo-ragnarok",
      "w-other-action",
      "w-solo",
    ]);
  });

  it("applies extractDiscoverySearchIntent only for unambiguous structured intent while leaving ordinary titles unaltered", () => {
    for (const literalTitle of ["Solo Leveling", "Action Mask", "School Rumble", "One Piece", "No Game No Life"]) {
      const extracted = extractDiscoverySearchIntent(literalTitle);
      expect(extracted.applied).toBe(false);
      expect(extracted.textQuery).toBe(literalTitle);
      expect(extracted.extractedGenres).toEqual([]);
      expect(extracted.excludedGenres).toEqual([]);
      expect(extracted.extractedFormats).toEqual([]);
      expect(extracted.extractedStatuses).toEqual([]);
      expect(extracted.sortHint).toBeUndefined();
    }

    const multiConstraint = extractDiscoverySearchIntent("manhwa aksi tanpa harem");
    expect(multiConstraint.applied).toBe(true);
    expect(multiConstraint.textQuery).toBe("");
    expect(multiConstraint.extractedGenres).toEqual(["Action"]);
    expect(multiConstraint.excludedGenres).toEqual(["Harem"]);
    expect(multiConstraint.extractedFormats).toEqual(["manhwa"]);

    const scaffoldPlusOne = extractDiscoverySearchIntent("rekomendasi komik fantasi");
    expect(scaffoldPlusOne.applied).toBe(true);
    expect(scaffoldPlusOne.textQuery).toBe("");
    expect(scaffoldPlusOne.extractedGenres).toEqual(["Fantasy"]);

    const negationOnly = extractDiscoverySearchIntent("solo -harem");
    expect(negationOnly.applied).toBe(true);
    expect(negationOnly.textQuery).toBe("solo");
    expect(negationOnly.excludedGenres).toEqual(["Harem"]);

    const hashtagQuery = extractDiscoverySearchIntent("Tower of God #action");
    expect(hashtagQuery.applied).toBe(true);
    expect(hashtagQuery.textQuery).toBe("tower of god");
    expect(hashtagQuery.extractedGenres).toEqual(["Action"]);
  });
});
