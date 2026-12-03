// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCatalogQuery, type CatalogSnapshot } from "@/shared/catalog/catalog-query-engine";
import type { MangaItem } from "@/shared/sources/source-types";
import {
  compareLegacyAndCatalogResults,
  evaluateShadowParityIfEnabled,
  getUnifiedCatalogMode,
  isUnifiedCatalogActive,
  isUnifiedCatalogShadowEnabled,
} from "../shadow-comparator";

describe("shadow-comparator & YOMIRRA_UNIFIED_CATALOG_MODE", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("strictly reads YOMIRRA_UNIFIED_CATALOG_MODE defaulting to off when unset or unknown", () => {
    delete process.env.YOMIRRA_UNIFIED_CATALOG_MODE;
    expect(getUnifiedCatalogMode()).toBe("off");
    expect(isUnifiedCatalogShadowEnabled()).toBe(false);
    expect(isUnifiedCatalogActive()).toBe(false);

    vi.stubEnv("YOMIRRA_UNIFIED_CATALOG_MODE", "unexpected-mode");
    expect(getUnifiedCatalogMode()).toBe("off");

    vi.stubEnv("YOMIRRA_UNIFIED_CATALOG_MODE", "shadow");
    expect(getUnifiedCatalogMode()).toBe("shadow");
    expect(isUnifiedCatalogShadowEnabled()).toBe(true);
    expect(isUnifiedCatalogActive()).toBe(false);

    vi.stubEnv("YOMIRRA_UNIFIED_CATALOG_MODE", "active");
    expect(getUnifiedCatalogMode()).toBe("active");
    expect(isUnifiedCatalogActive()).toBe(true);
  });

  it("detects excluded genre leaks, NSFW leaks, Q13 unknown taxonomy leaks, and pagination mismatches without mutating inputs", () => {
    const snapshot: CatalogSnapshot = {
      snapshotId: "snap-shadow",
      works: [
        {
          workId: "w-clean",
          title: "Clean Fantasy",
          aliases: [],
          authors: ["A"],
          format: "manhwa",
          status: "ongoing",
          contentRating: "safe",
          isNsfw: false,
          genres: ["Action", "Fantasy"],
          popularScore: 800,
        },
        {
          workId: "w-harem",
          title: "Leaked Harem",
          aliases: [],
          authors: ["B"],
          format: "manhwa",
          status: "ongoing",
          contentRating: "safe",
          isNsfw: false,
          genres: ["Action", "Harem"],
          popularScore: 700,
        },
        {
          workId: "w-unknown",
          title: "Unknown Genres Leak",
          aliases: [],
          authors: ["C"],
          format: "manhwa",
          status: "ongoing",
          contentRating: "safe",
          isNsfw: false,
          genres: undefined,
          popularScore: 600,
        },
      ],
      bindings: [
        {
          bindingId: "b-1",
          workId: "w-clean",
          sourceId: "komiku-ii",
          sourceMangaId: "1",
          confidence: "CONFIRMED",
          language: "id",
          isAvailable: true,
        },
      ],
    };

    const request = {
      excludedGenres: ["Harem"],
      hideNsfw: true,
    };
    const catalogResult = runCatalogQuery(snapshot, request);
    expect(catalogResult.items.map((i) => i.workId)).toEqual(["w-clean"]);

    const legacyItems: Array<MangaItem & { sourceId: string }> = [
      {
        id: "1",
        sourceId: "komiku-ii",
        title: "Clean Fantasy",
        coverUrl: "https://cdn.example/1.jpg",
        genres: ["Action", "Fantasy"],
        contentRating: "safe",
      },
      {
        id: "2",
        sourceId: "komiku-ii",
        title: "Leaked Harem",
        coverUrl: "https://cdn.example/2.jpg",
        genres: ["Action", "Harem"], // excluded leak!
        contentRating: "safe",
      },
      {
        id: "3",
        sourceId: "komiku-ii",
        title: "Unknown Genres Leak",
        coverUrl: "https://cdn.example/3.jpg",
        // genres: undefined => Q13 unknown taxonomy leak!
        contentRating: "safe",
      },
      {
        id: "4",
        sourceId: "komiku-ii",
        title: "Adult Leak",
        coverUrl: "https://cdn.example/4.jpg",
        genres: ["Action"],
        contentRating: "erotica", // NSFW leak in safe mode!
        isNsfw: true,
      },
    ];
    const frozenSnapshotBefore = JSON.stringify(legacyItems);

    const report = compareLegacyAndCatalogResults({
      request,
      legacyItems,
      legacyHasNextPage: true,
      catalogResult,
    });

    expect(JSON.stringify(legacyItems)).toBe(frozenSnapshotBefore);
    expect(report.legacyCount).toBe(4);
    expect(report.catalogCount).toBe(1);
    expect(report.topWorkOverlapCount).toBe(1);
    expect(report.topWorkOverlap).toBe(0.25);
    expect(report.legacyExcludedLeaks).toBe(2); // Leaked Harem + Adult Leak
    expect(report.catalogExcludedLeaks).toBe(0);
    expect(report.excludedLeaksDetected).toBe(2);
    expect(report.legacyUnknownTaxonomyLeaks).toBe(1); // Unknown Genres Leak
    expect(report.catalogUnknownTaxonomyLeaks).toBe(0);
    expect(report.unknownTaxonomyLeaksDetected).toBe(1);
    expect(report.paginationMismatch).toBe(true);
    expect(report.divergenceSummary).toContain("excluded-leaks:2");
    expect(report.divergenceSummary).toContain("unknown-taxonomy-leaks:1");
    expect(report.divergenceSummary).toContain("pagination-mismatch");
  });

  it("evaluateShadowParityIfEnabled only executes in shadow mode", () => {
    const snapshot: CatalogSnapshot = {
      snapshotId: "s1",
      works: [
        {
          workId: "w1",
          title: "One",
          aliases: [],
          authors: [],
          contentRating: "safe",
          isNsfw: false,
          genres: ["Action"],
        },
      ],
      bindings: [],
    };
    const legacyItems: MangaItem[] = [
      { id: "w1", title: "One", coverUrl: "", genres: ["Action"], contentRating: "safe" },
    ];

    vi.stubEnv("YOMIRRA_UNIFIED_CATALOG_MODE", "off");
    expect(
      evaluateShadowParityIfEnabled({ request: {}, legacyItems, legacyHasNextPage: false, snapshot }),
    ).toEqual({ mode: "off", report: null });

    vi.stubEnv("YOMIRRA_UNIFIED_CATALOG_MODE", "shadow");
    const res = evaluateShadowParityIfEnabled({
      request: {},
      legacyItems,
      legacyHasNextPage: false,
      snapshot,
    });
    expect(res.mode).toBe("shadow");
    expect(res.report?.divergenceSummary).toBe("parity-ok");
    expect(res.report?.topWorkOverlap).toBe(1);
  });
});
