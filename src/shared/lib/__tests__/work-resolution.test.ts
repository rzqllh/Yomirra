import { describe, expect, it } from "vitest";
import {
  buildHistoryCatalogEntries,
  buildVerifiedSavedWorkGroups,
  collectExplicitNsfwRefs,
  eligibleCanonicalBindings,
  filterVisibleDiscoveryItems,
  findSavedWorkGroup,
  getObservedHealthLabel,
  isCanonicalBindingAvailable,
  isCoverEligibleWork,
  isWorkContentVisible,
  prioritizeCanonicalBindings,
  resolveCanonicalResumeHref,
  resolveContinueReadingWorks,
  resolveMangaCardWork,
  resolveVerifiedWorkResume,
} from "../work-resolution";
import type { HistoryItem } from "@/shared/store/history-store";
import type { LibraryItem } from "@/shared/store/library-store";

describe("work-resolution consolidation", () => {
  describe("Rule 1: NSFW visibility & explicit refs", () => {
    it("never lets a non-explicit history preference override conflicting restricted evidence", () => {
      const item = { sourceId: "shinigami", mangaId: "fixture", contentRating: "suggestive" as const, genres: ["Ecchi"] };
      const refs = collectExplicitNsfwRefs([item], true);
      const visibility = { sourceId: item.sourceId, mangaId: item.mangaId, item, hideNsfw: true, showNonExplicit: true, nsfwStatus: "KNOWN" as const };
      expect(isWorkContentVisible({ ...visibility, explicitNsfwRefs: refs })).toBe(true);
      const conflicting = collectExplicitNsfwRefs([item, { ...item, contentRating: "erotica" }], true);
      expect(isWorkContentVisible({ ...visibility, explicitNsfwRefs: conflicting })).toBe(false);
      expect(isWorkContentVisible({ ...visibility, sourceId: "doujindesu" })).toBe(false);
    });

    it("collects explicit NSFW refs across library and history records", () => {
      const refs = collectExplicitNsfwRefs([
        { sourceId: "shinigami", mangaId: "safe-1", isNsfw: false },
        { sourceId: "shinigami", mangaId: "nsfw-1", isNsfw: true },
        { sourceId: "mangadex", mangaId: "erotica-1", contentRating: "erotica" },
      ]);

      expect(refs.size).toBe(2);
      expect(refs.has(JSON.stringify(["shinigami", "nsfw-1"]))).toBe(true);
      expect(refs.has(JSON.stringify(["mangadex", "erotica-1"]))).toBe(true);
    });

    it("fails closed when nsfwStatus is not KNOWN under hideNsfw=true", () => {
      expect(
        isWorkContentVisible({
          sourceId: "shinigami",
          mangaId: "m1",
          item: { contentRating: "safe" },
          hideNsfw: true,
          nsfwStatus: "LOADING",
        })
      ).toBe(false);

      expect(
        isWorkContentVisible({
          sourceId: "shinigami",
          mangaId: "m1",
          item: { contentRating: "safe" },
          hideNsfw: true,
          nsfwStatus: "ERROR",
        })
      ).toBe(false);
    });

    it("blocks restricted items, adult-only sources, extraSourceIds, and explicit refs", () => {
      const explicitNsfwRefs = collectExplicitNsfwRefs([
        { sourceId: "shinigami", mangaId: "flagged", isNsfw: true },
      ]);

      expect(
        isWorkContentVisible({
          sourceId: "doujindesu",
          mangaId: "m1",
          item: { contentRating: "safe" },
          hideNsfw: true,
          nsfwStatus: "KNOWN",
        })
      ).toBe(false);

      expect(
        isWorkContentVisible({
          sourceId: "shinigami",
          mangaId: "m1",
          item: { contentRating: "safe" },
          hideNsfw: true,
          extraSourceIds: ["doujindesu"],
        })
      ).toBe(false);

      expect(
        isWorkContentVisible({
          sourceId: "shinigami",
          mangaId: "flagged",
          hideNsfw: true,
          nsfwStatus: "KNOWN",
          explicitNsfwRefs,
        })
      ).toBe(false);

      expect(
        isWorkContentVisible({
          sourceId: "shinigami",
          mangaId: "unrated",
          item: {},
          hideNsfw: true,
          nsfwStatus: "KNOWN",
          explicitNsfwRefs,
        })
      ).toBe(true);

      expect(
        isWorkContentVisible({
          sourceId: "doujindesu",
          mangaId: "m1",
          item: { contentRating: "pornographic" },
          hideNsfw: false,
        })
      ).toBe(true);
    });
  });

  describe("Rule 2: Alternate-source & canonical binding eligibility", () => {
    const validBinding = {
      sourceId: "komiku",
      mangaId: "work-1",
      title: "Work 1",
    };

    it("checks provider eligibility and rejects disabled or invalid bindings", () => {
      expect(isCanonicalBindingAvailable(validBinding, [])).toBe(true);
      expect(isCanonicalBindingAvailable(validBinding, ["komiku"])).toBe(false);
      expect(
        isCanonicalBindingAvailable({ ...validBinding, mangaId: "" }, [])
      ).toBe(false);
      expect(
        isCanonicalBindingAvailable(
          { ...validBinding, sourceId: "missing-source" },
          []
        )
      ).toBe(false);
    });

    it("deduplicates providers and drops conflicting editions", () => {
      expect(eligibleCanonicalBindings([validBinding, validBinding])).toEqual([
        validBinding,
      ]);
      expect(
        eligibleCanonicalBindings([
          validBinding,
          { ...validBinding, mangaId: "edition-2" },
        ])
      ).toEqual([]);
      expect(
        eligibleCanonicalBindings([
          { ...validBinding, contentRating: "suggestive" },
        ])
      ).toEqual([]);
    });

    it("prioritizes recently healthy last-used source and produces health labels", () => {
      const now = 5_000_000;
      const bindings = [
        { sourceId: "komiku", mangaId: "a", title: "A" },
        { sourceId: "mangadex", mangaId: "b", title: "A" },
      ];
      const health = {
        komiku: { status: "online" as const, lastSuccessAt: now - 5_000 },
        mangadex: { status: "online" as const, lastSuccessAt: now - 10_000 },
      };

      expect(
        prioritizeCanonicalBindings(bindings, "mangadex", health, now).map(
          (b) => b.sourceId
        )
      ).toEqual(["mangadex", "komiku"]);
      expect(getObservedHealthLabel(health.komiku, now)).toBe(
        "Respons terakhir berhasil"
      );
      expect(getObservedHealthLabel(undefined, now)).toBe("Belum diperiksa");
    });
  });

  describe("Rule 3: Saved-work grouping, preference conflict & resume", () => {
    const libraryItem: LibraryItem = {
      id: "saved-1",
      sourceId: "shinigami",
      mangaId: "current-id",
      title: "Saved Work",
      addedAt: "2026-01-01",
      updatedAt: "2026-01-02",
      linkedSources: [
        {
          sourceId: "komiku",
          mangaId: "old-id",
          addedAt: 0,
          matchConfidence: "CONFIRMED",
        },
      ],
    };

    it("builds deduplicated history catalog entries keeping newest readAt", () => {
      const entries = buildHistoryCatalogEntries({
        "shinigami::m1::ch1": {
          sourceId: "shinigami",
          mangaId: "m1",
          chapterId: "ch1",
          mangaTitle: "Old Title",
          readAt: 1000,
        },
        "shinigami::m1::ch2": {
          sourceId: "shinigami",
          mangaId: "m1",
          chapterId: "ch2",
          mangaTitle: "Latest Title",
          readAt: 2000,
        },
      });

      expect(entries).toHaveLength(1);
      expect(entries[0]?.title).toBe("Latest Title");
    });

    it("finds saved work group and detects legacy preference conflicts", () => {
      const { groups } = buildVerifiedSavedWorkGroups([libraryItem]);
      const group = findSavedWorkGroup(groups, "komiku::old-id");
      expect(group).toBeDefined();

      const conflicted = resolveVerifiedWorkResume({
        group: group!,
        perTitlePrefs: {
          "shinigami::current-id": "shinigami",
          "komiku::old-id": "komiku",
        },
        historyItems: {},
        disabledSources: [],
        hideNsfw: true,
        nsfwStatus: "KNOWN",
        selectedMember: libraryItem,
      });

      expect(conflicted.preferenceConflict).toBe(true);
      expect(conflicted.decision).toEqual({
        action: "pick-source",
        reason: "preference-conflict",
      });
      expect(conflicted.canResume).toBe(false);
      expect(
        resolveCanonicalResumeHref(
          conflicted.decision,
          "/catalog/saved/saved-1",
          "/catalog/saved/saved-1"
        )
      ).toBe("/catalog/saved/saved-1");
    });

    it("resolves resume href to last read chapter when preference is unambiguous", () => {
      const { groups } = buildVerifiedSavedWorkGroups([libraryItem]);
      const group = findSavedWorkGroup(groups, "saved-1")!;
      const res = resolveVerifiedWorkResume({
        group,
        perTitlePrefs: { "saved-1": "shinigami" },
        historyItems: {
          "shinigami::current-id::ch-9": {
            sourceId: "shinigami",
            mangaId: "current-id",
            chapterId: "ch-9",
            mangaTitle: "Saved Work",
            readAt: 5000,
          },
        },
        disabledSources: [],
        hideNsfw: true,
        nsfwStatus: "KNOWN",
        selectedMember: libraryItem,
      });

      expect(res.canResume).toBe(true);
      expect(
        resolveCanonicalResumeHref(res.decision, "/catalog/saved/saved-1", "/")
      ).toBe("/manga/shinigami/current-id/read/ch-9?returnTo=%2F");
    });
  });

  describe("Rule 4: Card work resolution", () => {
    it.each(["mangadex", "komiku"])("opens an explicitly selected %s result and preserves NSFW gating", (sourceId) => {
      const manga = { id: "hit", title: "Result", coverUrl: "", contentRating: "safe" as const };
      const options = { sourceId, manga, disabledSources: ["mangadex", "komiku"], hideNsfw: true, fullPath: "/search" };
      expect(resolveMangaCardWork(options).noEligibleSource).toBe(true);
      const selected = { ...options, explicitSearchSourceIds: [sourceId] };
      expect(resolveMangaCardWork(selected).noEligibleSource).toBe(false);
      expect(resolveMangaCardWork({
        ...selected,
        sourceBindings: [{ sourceId, mangaId: manga.id, title: manga.title, contentRating: "safe" }],
      }).cardDetailHref).toContain(`/manga/${sourceId}/hit`);
      expect(resolveMangaCardWork({ ...selected, manga: { ...manga, isNsfw: true } }).isContentAllowed).toBe(false);
      expect(resolveMangaCardWork({ ...selected, sourceId: "unknown", explicitSearchSourceIds: ["unknown"] }).noEligibleSource).toBe(true);
    });

    it.each(["Chapter 9", undefined])("only uses alternate chapter evidence: %s", (latestChapter) => {
      const resolved = resolveMangaCardWork({
        sourceId: "komiku",
        manga: { id: "primary-id", title: "Work", coverUrl: "", latestChapter: "Chapter 42" },
        sourceBindings: [{ sourceId: "mangadex", mangaId: "alternate-id", title: "Work", latestChapter }],
        disabledSources: ["komiku"], hideNsfw: true, fullPath: "/search", showSourceBadge: true,
      });
      expect(resolved.sourceName).toBe("MangaDex");
      expect(resolved.gridLatestChapter).toBe(latestChapter);
    });

    it("does not claim an inactive primary chapter when several alternates remain", () => {
      const resolved = resolveMangaCardWork({
        sourceId: "komiku", manga: { id: "primary", title: "Work", coverUrl: "", latestChapter: "Chapter 42" },
        sourceBindings: [
          { sourceId: "mangadex", mangaId: "alt-a", title: "Work", latestChapter: "Chapter 9" },
          { sourceId: "shinigami", mangaId: "alt-b", title: "Work", latestChapter: "Chapter 12" },
        ], disabledSources: ["komiku"], hideNsfw: true, fullPath: "/search",
      });
      expect(resolved.isMultiSource).toBe(true);
      expect(resolved.gridLatestChapter).toBeUndefined();
    });

    it("switches to the sole eligible alternate source when primary is disabled", () => {
      const resolved = resolveMangaCardWork({
        sourceId: "komiku",
        manga: {
          id: "primary-id",
          title: "Work",
          coverUrl: "",
          latestChapter: "Chapter 42",
        },
        sourceBindings: [
          { sourceId: "mangadex", mangaId: "alt-id", title: "Work" },
        ],
        savedLibraryCard: true,
        savedChapterUpdates: [
          {
            sourceId: "komiku",
            mangaId: "primary-id",
            mangaTitle: "Work",
            latestChapterId: "ch-55",
            latestChapterTitle: "Chapter 55",
            detectedSourceId: "mangadex",
            detectedMangaId: "alt-id",
            isAlternateSource: true,
          },
        ],
        disabledSources: ["komiku"],
        hideNsfw: true,
        fullPath: "/bookmark",
        showSourceBadge: true,
      });

      expect(resolved.cardSourceId).toBe("mangadex");
      expect(resolved.cardMangaId).toBe("alt-id");
      expect(resolved.shownRefIsPrimary).toBe(false);
      expect(resolved.gridLatestChapter).toBe("Chapter 55");
      expect(resolved.sourceName).toBe("MangaDex");
      expect(resolved.cardDetailHref).toContain("/manga/mangadex/alt-id");
    });

    it("gates NSFW cards and opens observed catalog for explicitly safe multi-source works", () => {
      const nsfwCard = resolveMangaCardWork({
        sourceId: "doujindesu",
        manga: { id: "x", title: "Adult", coverUrl: "/a.jpg", contentRating: "safe" },
        disabledSources: [],
        hideNsfw: true,
        fullPath: "/",
      });
      expect(nsfwCard.isContentAllowed).toBe(false);

      const safeMulti = resolveMangaCardWork({
        sourceId: "shinigami",
        manga: { id: "a", title: "Safe Multi", coverUrl: "/a.jpg", contentRating: "safe" },
        sourceBindings: [
          { sourceId: "shinigami", mangaId: "a", title: "Safe Multi", contentRating: "safe" },
          { sourceId: "mangadex", mangaId: "b", title: "Safe Multi", contentRating: "safe" },
        ],
        disabledSources: [],
        hideNsfw: true,
        fullPath: "/",
      });
      expect(safeMulti.allowCatalogNavigation).toBe(true);
      expect(safeMulti.opensSourcePicker).toBe(false);
      expect(safeMulti.cardDetailHref).toContain("/catalog/observed?");
    });
  });

  describe("Rule 5: Cover eligibility, discovery filter & continue-reading shelf", () => {
    it("enforces cover + title and NSFW visibility in cover eligibility", () => {
      expect(
        isCoverEligibleWork({
          sourceId: "shinigami",
          coverUrl: "",
          title: "Missing Cover",
          requireCoverAndTitle: true,
          hideNsfw: true,
        })
      ).toBe(false);

      expect(
        isCoverEligibleWork({
          sourceId: "shinigami",
          coverUrl: "https://example.com/c.jpg",
          title: "Valid Cover",
          requireCoverAndTitle: true,
          hideNsfw: true,
        })
      ).toBe(true);
    });

    it("filters disabled and NSFW discovery items", () => {
      const items = [
        { id: "1", title: "Safe", coverUrl: "/1.jpg", sourceId: "shinigami", contentRating: "safe" as const },
        { id: "2", title: "Disabled", coverUrl: "/2.jpg", sourceId: "komiku", contentRating: "safe" as const },
        { id: "3", title: "Adult", coverUrl: "/3.jpg", sourceId: "doujindesu", contentRating: "safe" as const },
      ];
      expect(
        filterVisibleDiscoveryItems(items, {
          disabledSourceIds: ["komiku"],
          hideNsfw: true,
        }).map((i) => i.id)
      ).toEqual(["1"]);
    });

    const fixtureCursor = (mangaId: string, readAt: number): HistoryItem => ({
      sourceId: "komiku-ii", mangaId, mangaTitle: "Synthetic Work", chapterId: `chapter-${readAt}`,
      readAt, pageIndex: readAt, pageOffset: readAt * 10,
    });
    const projectHistory = (history: readonly HistoryItem[], options: Partial<Parameters<typeof resolveContinueReadingWorks>[0]> = {}) =>
      resolveContinueReadingWorks({
        rawHistoryItems: [...history].sort((a, b) => b.readAt - a.readAt),
        historyItemsMap: Object.fromEntries(history.map(item => [item.chapterId, item])),
        savedLibraryMap: {}, perTitlePrefs: {}, readingStatusByManga: {}, disabledSourceIds: [],
        hideNsfw: true, nsfwStatus: "KNOWN", nsfwSourceIds: new Set(), ...options,
      });

    it("projects a personal merge into Home and restores both cursors after splitting", () => {
      const newer = { ...fixtureCursor("first", 54), sourceId: "shinigami" };
      const primary = { ...fixtureCursor("second", 1), sourceId: "komiku" };
      const history = [newer, primary];
      const cluster = { clusterId: "pair", members: history, primary, updatedAt: "2026-12-18" };
      const cards = projectHistory(history, {
        identityOverlay: { clusters: { pair: cluster } },
      });
      expect(cards).toHaveLength(1);
      expect(cards[0]).toMatchObject(newer);
      expect(cards[0].resumeHref).toBe("/manga/shinigami/first/read/chapter-54?returnTo=%2F");
      expect(projectHistory(history)).toHaveLength(2);
    });

    it("deduplicates observed provider aliases without combining cursors or trusting a shared saved ID", () => {
      const slug = { ...fixtureCursor("synthetic-work", 4), savedTitleId: "stale-id" };
      const numeric = fixtureCursor("901", 2);
      const compound = fixtureCursor("901::synthetic-work", 1);
      const other = { ...fixtureCursor("synthetic-work", 3), sourceId: "shinigami", savedTitleId: "stale-id" };
      const history = [slug, numeric, compound, other];
      const before = structuredClone(history);

      const cards = projectHistory(history);
      expect(cards).toHaveLength(2);
      expect(cards[0]).toMatchObject(slug);
      expect(cards[0]?.canonicalDetailHref).toBe("/catalog/saved/komiku-ii%3A%3Asynthetic-work");
      expect(cards[1]).toMatchObject(other);
      expect(history).toEqual(before);
    });

    it("keeps ambiguous and unanchored provider aliases separate", () => {
      const ids = ["synthetic-work", "901::synthetic-work", "902::synthetic-work", "901", "901::different-work", "unanchored"];
      expect(projectHistory(ids.map(fixtureCursor)).map(item => item.mangaId).sort()).toEqual([...ids].sort());
    });

    const savedFixture: LibraryItem = {
      id: "current-saved-id", savedTitleAliases: ["retired-saved-id"], sourceId: "komiku-ii", mangaId: "901::synthetic-work",
      title: "Synthetic Work", addedAt: "2026-01-01", updatedAt: "2026-01-01",
      linkedSources: [{ sourceId: "shinigami", mangaId: "confirmed-work", matchConfidence: "CONFIRMED", addedAt: 0 }],
    };

    it("honors a saved preference alias while preserving the legacy cursor route and canonical detail link", () => {
      const legacy = { ...fixtureCursor("901", 4), savedTitleId: "retired-saved-id" };
      const confirmed = { ...fixtureCursor("confirmed-work", 3), sourceId: "shinigami" };
      const history = [legacy, confirmed];
      const before = structuredClone(history);
      const cards = projectHistory(history, {
        savedLibraryMap: { current: savedFixture }, perTitlePrefs: { "retired-saved-id": "komiku-ii" },
      });

      expect(cards).toHaveLength(1);
      expect(cards[0]).toMatchObject(legacy);
      expect(cards[0]?.canonicalDetailHref).toBe("/catalog/saved/current-saved-id");
      expect(cards[0]?.resumeHref).toBe("/manga/komiku-ii/901/read/chapter-4?returnTo=%2F");
      expect(history).toEqual(before);
    });

    it("uses only the persisted legacy ID to prove exact offline chapter availability", () => {
      const legacy = { ...fixtureCursor("901", 4), savedTitleId: "retired-saved-id" };
      const options = { savedLibraryMap: { current: savedFixture }, deviceOffline: true };
      const exact = projectHistory([legacy], { ...options, cachedSourceRefs: [legacy] });
      expect(exact[0]?.resumeHref).toBe("/manga/komiku-ii/901/read/chapter-4?returnTo=%2F");
      const wrong = projectHistory([legacy], { ...options, cachedSourceRefs: [{ ...legacy, mangaId: "901::synthetic-work" }] });
      expect(wrong[0]?.resumeHref).toBe(wrong[0]?.canonicalDetailHref);
    });

    it("does not use an alias cursor that fails content, completion, or source eligibility", () => {
      const legacy = fixtureCursor("901", 4);
      const confirmed = { ...fixtureCursor("confirmed-work", 3), sourceId: "shinigami" };
      const options = { savedLibraryMap: { current: savedFixture } };
      const expected = "/manga/shinigami/confirmed-work/read/chapter-3?returnTo=%2F";
      for (const cards of [
        projectHistory([{ ...legacy, isNsfw: true }, confirmed], options),
        projectHistory([legacy, confirmed], { ...options, readingStatusByManga: { "komiku-ii::901": "completed" } }),
      ]) {
        expect(cards).toHaveLength(1);
        expect(cards[0]?.resumeHref).toBe(expected);
      }
      // An explicit disable prevents the exact latest cursor from opening;
      // keep the still-available work visible, never rewind to the older source.
      const disabled = projectHistory([legacy, confirmed], { ...options, disabledSourceIds: ["komiku-ii"] });
      expect(disabled).toHaveLength(1);
      expect(disabled[0]?.resumeHref).toBe(disabled[0]?.canonicalDetailHref);
      const hidden = projectHistory([legacy, confirmed], { ...options, disabledSourceIds: ["komiku-ii", "shinigami"] });
      expect(hidden).toHaveLength(0);
    });

    it.each(["current-saved-id", "retired-saved-id"])("excludes a completed saved work under %s", (savedId) => {
      const legacy = { ...fixtureCursor("901", 4), savedTitleId: "retired-saved-id" };
      const confirmed = { ...fixtureCursor("confirmed-work", 3), sourceId: "shinigami" };
      expect(projectHistory([legacy, confirmed], {
        savedLibraryMap: { current: savedFixture },
        readingStatusByManga: { [savedId]: "completed" },
      })).toEqual([]);
    });

    it("projects continue-reading shelf while excluding completed, disabled, and NSFW works", () => {
      const historyItems: HistoryItem[] = [
        {
          sourceId: "shinigami",
          mangaId: "reading-1",
          chapterId: "ch-5",
          mangaTitle: "Reading 1",
          readAt: 5000,
        },
        {
          sourceId: "shinigami",
          mangaId: "done-1",
          chapterId: "ch-99",
          mangaTitle: "Done 1",
          readAt: 4000,
        },
        {
          sourceId: "doujindesu",
          mangaId: "adult-1",
          chapterId: "ch-1",
          mangaTitle: "Adult 1",
          readAt: 3000,
        },
      ];

      const cards = resolveContinueReadingWorks({
        rawHistoryItems: historyItems,
        historyItemsMap: Object.fromEntries(
          historyItems.map((item) => [
            `${item.sourceId}::${item.mangaId}::${item.chapterId}`,
            item,
          ])
        ),
        savedLibraryMap: {},
        perTitlePrefs: {},
        readingStatusByManga: {
          "shinigami::done-1": "completed",
        },
        disabledSourceIds: [],
        hideNsfw: true,
        nsfwStatus: "KNOWN",
        nsfwSourceIds: new Set(["doujindesu"]),
      });

      expect(cards).toHaveLength(1);
      expect(cards[0]?.mangaId).toBe("reading-1");
      expect(cards[0]?.canonicalDetailHref).toBe(
        "/catalog/saved/shinigami%3A%3Areading-1"
      );
    });

    it("only resumes the exact latest downloaded chapter offline on Home", () => {
      const latest: HistoryItem = {sourceId:"komiku",mangaId:"work",mangaTitle:"Work",
        chapterId:"new",chapterTitle:"Chapter 2",readAt:2000};
      const old = {...latest, chapterId:"old", chapterTitle:"Chapter 1", readAt:1000};
      const options = {
        rawHistoryItems:[latest], historyItemsMap:{latest,old},savedLibraryMap:{},
        perTitlePrefs:{},readingStatusByManga:{},disabledSourceIds:[],hideNsfw:true,
        nsfwStatus:"KNOWN" as const,nsfwSourceIds:new Set<string>(),deviceOffline:true,
      };
      const noCache = resolveContinueReadingWorks({...options,cachedSourceRefs:[old]});
      expect(noCache[0]?.resumeHref).toBe(noCache[0]?.canonicalDetailHref);
      const exact = resolveContinueReadingWorks({...options,cachedSourceRefs:[latest]});
      expect(exact[0]?.resumeHref).toBe("/manga/komiku/work/read/new?returnTo=%2F");
    });

    it("resumes a newer reread below the highest milestone", () => {
      const ch100: HistoryItem = {
        sourceId: "komiku",
        mangaId: "solo-leveling",
        mangaTitle: "Solo Leveling",
        chapterId: "ch-100",
        chapterTitle: "Chapter 100",
        chapterNumber: 100,
        readAt: 1000,
        progressPercent: 48,
      };
      const ch12: HistoryItem = {
        sourceId: "komiku",
        mangaId: "solo-leveling",
        mangaTitle: "Solo Leveling",
        chapterId: "ch-12",
        chapterTitle: "Chapter 12",
        chapterNumber: 12,
        readAt: 2000,
        progressPercent: 20,
      };

      const cards = resolveContinueReadingWorks({
        rawHistoryItems: [ch100],
        historyItemsMap: {
          "komiku::solo-leveling::ch-100": ch100,
          "komiku::solo-leveling::ch-12": ch12,
        },
        savedLibraryMap: {},
        perTitlePrefs: {},
        readingStatusByManga: {},
        disabledSourceIds: [],
        hideNsfw: true,
        nsfwStatus: "KNOWN",
        nsfwSourceIds: new Set(),
      });

      expect(cards).toHaveLength(1);
      expect(cards[0]?.chapterId).toBe("ch-12");
      expect(cards[0]?.resumeHref).toBe(
        "/manga/komiku/solo-leveling/read/ch-12?returnTo=%2F"
      );
    });
  });
});
