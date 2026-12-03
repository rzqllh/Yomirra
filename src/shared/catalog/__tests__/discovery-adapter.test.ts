import { afterEach, describe, expect, it, vi } from "vitest";
import {
  adaptMangaItemsToCatalogSnapshot,
  adaptSearchFiltersToCatalogQuery,
  normalizeUnifiedCatalogMode,
  resolveDiscoveryWithCatalogFlag,
} from "../discovery-adapter";
import type { MangaItem } from "@/shared/sources/source-types";

describe("discovery-adapter (Jelajah, Cari, Beranda, Populer)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("adapts items across sources with CONFIRMED external IDs, HIGH_CONFIDENCE heuristics, and preserves undefined genres", () => {
    const items: Array<{ sourceId: string; manga: MangaItem }> = [
      {
        sourceId: "komiku-ii",
        manga: {
          id: "k-1",
          title: "Tower of God",
          coverUrl: "https://cdn.example/tog-k.jpg",
          format: "manhwa",
          status: "ongoing",
          author: "SIU",
          externalWorkIds: { anilist: "85143" },
          contentRating: "safe",
          description: "Unverified provider blurb that must be stripped",
          // genres omitted => undefined (Q13 unknown!)
        },
      },
      {
        sourceId: "mangadex",
        manga: {
          id: "md-1",
          title: "Kami no Tou",
          coverUrl: "https://cdn.example/tog-md.jpg",
          format: "manhwa",
          status: "ongoing",
          author: "SIU",
          genres: ["Action", "Fantasy"],
          externalWorkIds: { anilist: "85143" },
          contentRating: "safe",
        },
      },
      {
        sourceId: "shinigami",
        manga: {
          id: "sh-2",
          title: "Nano Machine",
          coverUrl: "https://cdn.example/nano-sh.jpg",
          format: "manhwa",
          author: "Han-Joong-Wueol-Ya",
          contentRating: "safe",
        },
      },
      {
        sourceId: "asurascans",
        manga: {
          id: "as-2",
          title: "Nano Machine",
          coverUrl: "https://cdn.example/nano-as.jpg",
          format: "manhwa",
          author: "Han Joong Wueol Ya",
          contentRating: "safe",
        },
      },
      {
        sourceId: "komiku",
        manga: {
          id: "ko-unk",
          title: "No Genre Title",
          coverUrl: "https://cdn.example/unk.jpg",
          contentRating: "safe",
        },
      },
    ];

    const snapshot = adaptMangaItemsToCatalogSnapshot({
      resultsBySource: {
        "komiku-ii": { results: [items[0].manga] },
        mangadex: { results: [items[1].manga] },
        shinigami: { results: [items[2].manga] },
        asurascans: { results: [items[3].manga] },
        komiku: { results: [items[4].manga] },
        westmanga: { results: [], error: "Timeout" },
      },
      allowHeuristicMerge: true,
    });

    // Tower of God merged via exact external ID => CONFIRMED
    const togBindings = snapshot.bindings.filter((b) => b.sourceMangaId === "k-1" || b.sourceMangaId === "md-1");
    expect(togBindings).toHaveLength(2);
    expect(new Set(togBindings.map((b) => b.workId)).size).toBe(1);
    expect(togBindings.every((b) => b.confidence === "CONFIRMED")).toBe(true);

    // Nano Machine merged via title+author heuristic => HIGH_CONFIDENCE on linked match, never CONFIRMED
    const nanoBindings = snapshot.bindings.filter((b) => b.sourceMangaId === "sh-2" || b.sourceMangaId === "as-2");
    expect(nanoBindings).toHaveLength(2);
    expect(new Set(nanoBindings.map((b) => b.workId)).size).toBe(1);
    expect(nanoBindings.some((b) => b.confidence === "HIGH_CONFIDENCE")).toBe(true);
    expect(nanoBindings.every((b) => b.confidence !== "CONFIRMED")).toBe(true);

    // Unknown genres remain undefined; unverified description is stripped
    const unkWork = snapshot.works.find((w) => w.title === "No Genre Title")!;
    expect(unkWork.genres).toBeUndefined();
    const togWork = snapshot.works.find((w) => w.title === "Tower of God")!;
    expect("description" in togWork).toBe(false);

    // Failed source captured as degraded in sourceStatus
    expect(snapshot.sourceStatus?.westmanga?.degraded).toBe(true);
  });

  it("adapts Jelajah and Cari filters including #tag / -#tag expressions and legacy sort aliases", () => {
    const cariQuery = adaptSearchFiltersToCatalogQuery({
      surface: "cari",
      q: "solo #Action -#Harem #Manhwa #Ongoing",
      selectedSources: ["mangadex", "komiku-ii"],
      sort: "alphabetical",
      hideNsfw: true,
      page: 2,
    });
    expect(cariQuery.q).toBe("solo");
    expect(cariQuery.genres).toEqual(["action"]);
    expect(cariQuery.excludedGenres).toEqual(["harem"]);
    expect(cariQuery.formats).toEqual(["manhwa"]);
    expect(cariQuery.statuses).toEqual(["ongoing"]);
    expect(cariQuery.sort).toBe("title");
    expect(cariQuery.sources).toEqual(["mangadex", "komiku-ii"]);
    expect(cariQuery.hideNsfw).toBe(true);
    expect(cariQuery.page).toBe(2);

    const jelajahQuery = adaptSearchFiltersToCatalogQuery({
      surface: "jelajah",
      activeSourceId: "all",
      selectedGenres: ["Fantasy", "-Ecchi"],
      selectedFormats: ["manga"],
      selectedStatuses: ["completed"],
      sort: "latestUploadedChapter",
    });
    expect(jelajahQuery.sources).toBeUndefined();
    expect(jelajahQuery.genres).toEqual(["Fantasy"]);
    expect(jelajahQuery.excludedGenres).toEqual(["Ecchi"]);
    expect(jelajahQuery.formats).toEqual(["manga"]);
    expect(jelajahQuery.statuses).toEqual(["completed"]);
    expect(jelajahQuery.sort).toBe("latest");
    expect(jelajahQuery.preferAvailable).toBe(true);
  });

  it("preserves exact legacy behavior when mode is off or shadow, and activates unified query when active", () => {
    expect(normalizeUnifiedCatalogMode(undefined)).toBe("off");
    expect(normalizeUnifiedCatalogMode("weird-value")).toBe("off");

    const legacyItems: Array<MangaItem & { sourceId: string }> = [
      {
        id: "1",
        sourceId: "komiku-ii",
        title: "Action Hero",
        coverUrl: "https://cdn.example/1.jpg",
        genres: ["Action"],
        contentRating: "safe",
      },
      {
        id: "2",
        sourceId: "komiku-ii",
        title: "Unknown Leak Item",
        coverUrl: "https://cdn.example/2.jpg",
        contentRating: "safe",
        // genres undefined — legacy leaked it through -Harem
      },
    ];

    const snapshot = adaptMangaItemsToCatalogSnapshot({ mangas: legacyItems });
    const query = adaptSearchFiltersToCatalogQuery({
      surface: "jelajah",
      excludedGenres: ["Harem"],
    });

    const offRes = resolveDiscoveryWithCatalogFlag({
      mode: "off",
      snapshot,
      query,
      legacyItems,
      legacyHasNextPage: true,
    });
    expect(offRes.mode).toBe("off");
    expect(offRes.items).toBe(legacyItems);
    expect(offRes.hasNextPage).toBe(true);
    expect(offRes.catalogResult).toBeNull();
    expect(offRes.shadowReport).toBeNull();

    const shadowRes = resolveDiscoveryWithCatalogFlag({
      mode: "shadow",
      snapshot,
      query,
      legacyItems,
      legacyHasNextPage: true,
    });
    expect(shadowRes.mode).toBe("shadow");
    expect(shadowRes.items).toBe(legacyItems);
    expect(shadowRes.hasNextPage).toBe(true);
    expect(shadowRes.shadowReport?.unknownTaxonomyLeaksDetected).toBe(1);
    expect(shadowRes.catalogResult?.items.map((i) => i.title)).toEqual(["Action Hero"]);

    const activeRes = resolveDiscoveryWithCatalogFlag({
      mode: "active",
      snapshot,
      query,
      legacyItems,
      legacyHasNextPage: true,
    });
    expect(activeRes.mode).toBe("active");
    expect(activeRes.items).toHaveLength(1);
    expect(activeRes.items[0].title).toBe("Action Hero");
    expect(activeRes.hasNextPage).toBe(false);
  });
});
