import type { HomeFeedManga } from "@/components/home/home-feed-selection";
import { queryCatalogIndex, type CatalogIndexOptions } from "@/server/lib/catalog/catalog-index";
import {
  compareLegacyAndCatalogResults,
  getUnifiedCatalogMode,
  type CatalogParityReport,
  type UnifiedCatalogMode,
} from "@/server/lib/catalog/shadow-comparator";
import type {
  CatalogQueryItem,
  CatalogQueryRequest,
} from "@/shared/catalog/catalog-query-engine";
import {
  adaptMangaItemsToCatalogSnapshot,
  resolveDiscoveryWithCatalogFlag,
} from "@/shared/catalog/discovery-adapter";
import {
  buildCatalogIdentityLookup,
  isCatalogCoveragePartial,
  overlayCatalogIdentityOnManga,
  projectCatalogItemToLegacyShape,
} from "@/shared/catalog/project-catalog-item";

export { projectCatalogItemToLegacyShape };
import type { PopularSourceFeed } from "@/shared/lib/popular-ranking";
import type { MangaItem, SourceReadOptions } from "@/shared/sources/source-types";
import { signCoverUrlIfNeeded, signItemCover } from "@/server/lib/sign-proxy-url";

export interface UnifiedDiscoverySourceInfo {
  id: string;
  name: string;
}

export interface HomeUnifiedFeedData {
  unifiedPopular: HomeFeedManga[];
  unifiedLatest: HomeFeedManga[];
  catalogState?: "unavailable" | "partial" | "empty";
}

export interface ResolveHomeUnifiedFeedInput {
  activeSources: readonly UnifiedDiscoverySourceInfo[];
  options?: SourceReadOptions;
  legacyLoader: () => Promise<HomeUnifiedFeedData>;
  modeOverride?: string | null;
  catalogOptions?: CatalogIndexOptions;
}

export interface ResolveHomeUnifiedFeedResult extends HomeUnifiedFeedData {
  mode: UnifiedCatalogMode;
  shadowReport?: CatalogParityReport | null;
  fallbackUsed?: boolean;
}

export interface ResolvePopularUnifiedFeedsInput {
  activeSources: readonly UnifiedDiscoverySourceInfo[];
  options?: SourceReadOptions;
  legacyLoader: () => Promise<PopularSourceFeed[]>;
  modeOverride?: string | null;
  catalogOptions?: CatalogIndexOptions;
}

export interface ResolvePopularUnifiedFeedsResult {
  feeds: PopularSourceFeed[];
  mode: UnifiedCatalogMode;
  shadowReport?: CatalogParityReport | null;
  fallbackUsed?: boolean;
}

function toHomeFeedManga(
  item: CatalogQueryItem,
  sourceNameById: ReadonlyMap<string, string>,
): HomeFeedManga {
  const projected = projectCatalogItemToLegacyShape(item);
  const sourceName =
    sourceNameById.get(projected.sourceId.toLowerCase()) ?? projected.sourceId;
  return {
    ...signItemCover(projected),
    sourceName,
  };
}

export async function resolveHomeUnifiedFeed(
  input: ResolveHomeUnifiedFeedInput,
): Promise<ResolveHomeUnifiedFeedResult> {
  const { activeSources, options = {}, legacyLoader, modeOverride, catalogOptions } = input;
  const mode = getUnifiedCatalogMode(modeOverride);

  if (mode === "off") {
    const legacy = await legacyLoader();
    return { ...legacy, mode: "off" };
  }

  const sourceIds = activeSources.map((source) => source.id);
  const baseRequest: Omit<CatalogQueryRequest, "sort"> = {
    surface: "beranda",
    onlyAvailable: true,
    hideNsfw: options.hideNsfw !== false,
    sources: sourceIds,
    ...(options.preferredLanguages?.length
      ? { preferredLanguages: options.preferredLanguages }
      : {}),
    page: 1,
    pageSize: 24,
  };

  if (mode === "shadow") {
    const legacy = await legacyLoader();
    let shadowReport: CatalogParityReport | null = null;
    try {
      const request: CatalogQueryRequest = { ...baseRequest, sort: "popular" };
      const indexResult = await queryCatalogIndex(request, catalogOptions);
      if (indexResult.available) {
        shadowReport = compareLegacyAndCatalogResults({
          request,
          legacyItems: legacy.unifiedPopular,
          catalogResult: indexResult.result,
        });
      } else {
        const snapshot = adaptMangaItemsToCatalogSnapshot({
          items: legacy.unifiedPopular.map((manga) => ({
            sourceId: manga.sourceId,
            manga,
          })),
        });
        shadowReport = resolveDiscoveryWithCatalogFlag({
          mode: "shadow",
          surface: "beranda",
          snapshot,
          query: request,
          legacyItems: legacy.unifiedPopular,
        }).shadowReport;
      }
    } catch {
      shadowReport = null;
    }

    return {
      ...legacy,
      mode: "shadow",
      shadowReport,
    };
  }

  if (activeSources.length === 0) {
    return { unifiedPopular: [], unifiedLatest: [], mode: "active", fallbackUsed: false };
  }

  try {
    const [popularRes, latestRes] = await Promise.all([
      queryCatalogIndex({ ...baseRequest, sort: "popular" }, catalogOptions),
      queryCatalogIndex({ ...baseRequest, sort: "latest" }, catalogOptions),
    ]);

    if (
      popularRes.available &&
      latestRes.available &&
      popularRes.snapshotId === latestRes.snapshotId
    ) {
      const sourceNameById = new Map(
        activeSources.map((source) => [source.id.toLowerCase(), source.name]),
      );
      const needsHybridLive =
        isCatalogCoveragePartial(popularRes.coverage, sourceIds) ||
        isCatalogCoveragePartial(latestRes.coverage, sourceIds);

      if (needsHybridLive) {
        const legacy = await legacyLoader();
        const identityLookup = buildCatalogIdentityLookup([
          ...popularRes.result.items,
          ...latestRes.result.items,
        ]);
        const popularPresent = new Set(legacy.unifiedPopular.map((m) => m.sourceId.toLowerCase()));
        const latestPresent = new Set(legacy.unifiedLatest.map((m) => m.sourceId.toLowerCase()));

        const enrichedPopular = legacy.unifiedPopular.map((manga) =>
          signItemCover(overlayCatalogIdentityOnManga(manga, manga.sourceId, identityLookup)),
        );
        for (const item of popularRes.result.items) {
          const projected = toHomeFeedManga(item, sourceNameById);
          if (!popularPresent.has(projected.sourceId.toLowerCase())) {
            enrichedPopular.push(projected);
          }
        }

        const enrichedLatest = legacy.unifiedLatest.map((manga) =>
          signItemCover(overlayCatalogIdentityOnManga(manga, manga.sourceId, identityLookup)),
        );
        for (const item of latestRes.result.items) {
          const projected = toHomeFeedManga(item, sourceNameById);
          if (!latestPresent.has(projected.sourceId.toLowerCase())) {
            enrichedLatest.push(projected);
          }
        }

        return {
          ...legacy,
          unifiedPopular: enrichedPopular,
          unifiedLatest: enrichedLatest,
          mode: "active",
          fallbackUsed: false,
        };
      }

      const unifiedPopular = popularRes.result.items.map((item) =>
        toHomeFeedManga(item, sourceNameById),
      );
      const unifiedLatest = latestRes.result.items.map((item) =>
        toHomeFeedManga(item, sourceNameById),
      );
      const hasDegraded =
        popularRes.result.degradedSources.length > 0 ||
        latestRes.result.degradedSources.length > 0;
      return {
        unifiedPopular,
        unifiedLatest,
        ...(hasDegraded ? { catalogState: "partial" as const } : {}),
        ...(unifiedPopular.length === 0 && unifiedLatest.length === 0 ? { catalogState: "empty" as const } : {}),
        mode: "active",
        fallbackUsed: false,
      };
    }
  } catch {
    // The index owns admissible last-known-good snapshots.
  }

  return { unifiedPopular: [], unifiedLatest: [], catalogState: "unavailable", mode: "active", fallbackUsed: false };
}

export async function resolvePopularUnifiedFeeds(
  input: ResolvePopularUnifiedFeedsInput,
): Promise<ResolvePopularUnifiedFeedsResult> {
  const { activeSources, options = {}, legacyLoader, modeOverride, catalogOptions } = input;
  const mode = getUnifiedCatalogMode(modeOverride);

  if (mode === "off") {
    const feeds = await legacyLoader();
    return { feeds, mode: "off" };
  }

  const request: CatalogQueryRequest = {
    surface: "populer",
    onlyAvailable: true,
    hideNsfw: options.hideNsfw !== false,
    sources: activeSources.map((source) => source.id),
    ...(options.preferredLanguages?.length
      ? { preferredLanguages: options.preferredLanguages }
      : {}),
    page: 1,
    pageSize: 50,
    sort: "popular",
  };

  if (mode === "shadow") {
    const feeds = await legacyLoader();
    let shadowReport: CatalogParityReport | null = null;
    try {
      const legacyItems = feeds.flatMap((feed) =>
        feed.loadFailed
          ? []
          : feed.mangas.map((manga) => ({ ...manga, sourceId: feed.sourceId })),
      );
      const indexResult = await queryCatalogIndex(request, catalogOptions);
      if (indexResult.available) {
        shadowReport = compareLegacyAndCatalogResults({
          request,
          legacyItems,
          catalogResult: indexResult.result,
        });
      } else {
        const snapshot = adaptMangaItemsToCatalogSnapshot({ feeds });
        shadowReport = resolveDiscoveryWithCatalogFlag({
          mode: "shadow",
          surface: "populer",
          snapshot,
          query: request,
          legacyItems,
        }).shadowReport;
      }
    } catch {
      shadowReport = null;
    }

    return {
      feeds,
      mode: "shadow",
      shadowReport,
    };
  }

  if (activeSources.length === 0) {
    return { feeds: [], mode: "active", fallbackUsed: false };
  }

  try {
    const indexRes = await queryCatalogIndex(request, catalogOptions);
    if (indexRes.available) {
      const mangasBySource = new Map<string, Array<MangaItem & { sourceId?: string }>>();
      const seenBySource = new Map<string, Set<string>>();
      for (const source of activeSources) {
        const sid = source.id.toLowerCase();
        mangasBySource.set(sid, []);
        seenBySource.set(sid, new Set<string>());
      }
      const degradedSet = new Set(
        indexRes.result.degradedSources.map((sourceId) => sourceId.toLowerCase()),
      );

      for (const item of indexRes.result.items) {
        const projected = projectCatalogItemToLegacyShape(item);
        for (const binding of item.bindings) {
          const sid = binding.sourceId.toLowerCase();
          if (!binding.isAvailable || degradedSet.has(sid)) continue;
          const list = mangasBySource.get(sid);
          const seen = seenBySource.get(sid);
          if (!list || !seen || seen.has(binding.sourceMangaId)) continue;
          seen.add(binding.sourceMangaId);
          list.push({
            ...projected,
            id: binding.sourceMangaId,
            sourceId: binding.sourceId,
            coverUrl: signCoverUrlIfNeeded(binding.coverUrl ?? projected.coverUrl) ?? "",
            ...(binding.latestChapterLabel
              ? { latestChapter: binding.latestChapterLabel }
              : {}),
            ...(binding.language ? { language: binding.language } : {}),
          });
        }
      }

      if (isCatalogCoveragePartial(indexRes.coverage, request.sources)) {
        const legacyFeeds = await legacyLoader();
        const identityLookup = buildCatalogIdentityLookup(indexRes.result.items);
        const feeds: PopularSourceFeed[] = legacyFeeds.map((feed) => {
          const sid = feed.sourceId.toLowerCase();
          if (feed.loadFailed && feed.mangas.length === 0) {
            const rescued = mangasBySource.get(sid) ?? [];
            if (rescued.length > 0) {
              return {
                sourceId: feed.sourceId,
                sourceName: feed.sourceName,
                mangas: rescued,
                loadFailed: false,
              };
            }
            return feed;
          }
          return {
            ...feed,
            mangas: feed.mangas.map((manga) =>
              overlayCatalogIdentityOnManga(manga, feed.sourceId, identityLookup),
            ),
          };
        });

        return { feeds, mode: "active", fallbackUsed: false };
      }

      const feeds: PopularSourceFeed[] = activeSources.map((source) => {
        const sid = source.id.toLowerCase();
        const mangas = mangasBySource.get(sid) ?? [];
        return {
          sourceId: source.id,
          sourceName: source.name,
          mangas,
          loadFailed: degradedSet.has(sid) && mangas.length === 0,
        };
      });

      return { feeds, mode: "active", fallbackUsed: false };
    }
  } catch {
    // The index owns admissible last-known-good snapshots.
  }

  return {
    feeds: activeSources.map(source => ({ sourceId: source.id, sourceName: source.name, mangas: [], loadFailed: true })),
    mode: "active",
    fallbackUsed: false,
  };
}
