import { loadSourceCatalog } from "@/server/lib/sources/content-access";
import { sourceManager } from "@/server/lib/sources/source-manager";
import { getManifestUrlFromCookie } from "@/server/lib/sources/server-manifest";
import { sourceHealthStore } from "@/server/lib/sources/health/health-store";
import { toPublicSourceHealth } from "@/server/lib/sources/health/public-health";
import { isSourceHealthyForDiscovery } from "@/shared/sources/health-evidence";
import { CACHE_TTL, withCache } from "@/server/lib/cache/redis-cache";
import { resolveHomeUnifiedFeed } from "@/server/lib/catalog/unified-discovery";
import { sourceContentCacheScope } from "@/shared/sources/content-policy";
import type { SourceReadOptions, SourceMetadata } from "@/shared/sources/source-types";
import { HomeCatalogSnapshot } from "./home-catalog-snapshot";
import type { HomeFeedManga } from "./home-feed-selection";

interface UnifiedFeedProps {
  activeSources: SourceMetadata[];
  options?: SourceReadOptions;
  snapshotScope?: (string | undefined)[];
}

interface AssembledUnifiedFeed {
  unifiedPopular: HomeFeedManga[];
  unifiedLatest: HomeFeedManga[];
  catalogState?: "unavailable" | "partial" | "empty";
}

class NonCacheableUnifiedFeedError extends Error {
  constructor(readonly feed: AssembledUnifiedFeed) {
    super("Unified feed is partial, empty, or unavailable");
  }
}

function interleaveArrays<T>(arrays: T[][]): T[] {
  const result: T[] = [];
  const maxLen = Math.max(...arrays.map((array) => array.length), 0);

  for (let index = 0; index < maxLen; index++) {
    for (const array of arrays) {
      if (index < array.length) {
        result.push(array[index]);
      }
    }
  }

  return result;
}

async function assembleUnifiedFeed(
  activeSources: SourceMetadata[],
  manifestUrls: Array<string | undefined>,
  options: SourceReadOptions
): Promise<AssembledUnifiedFeed> {
  // Monitoring is advisory. Keep sole selections and try all if every probe failed.
  const snapshots = activeSources.length > 1
    ? await sourceHealthStore.getAllSnapshots(activeSources.map(source => source.id))
    : {};
  const eligible = activeSources.map((source, index) => {
    const snapshot = snapshots[source.id.toLowerCase()];
    return source.isDynamic || Boolean(manifestUrls[index]) || !snapshot ||
      isSourceHealthyForDiscovery(toPublicSourceHealth(snapshot));
  });
  const hasCandidate = eligible.some(Boolean);
  const fetchPromises = activeSources.map(async (sourceInfo, index) => {
    if (hasCandidate && !eligible[index]) return null;
    try {
      const source = await sourceManager.getSource(sourceInfo.id, manifestUrls[index]);

      const [popular, latest] = await Promise.allSettled([
        loadSourceCatalog(source, "popular", 1, options),
        loadSourceCatalog(source, "latest", 1, options),
      ]);

      if (popular.status === "rejected" && latest.status === "rejected") {
        throw popular.reason;
      }

      return {
        sourceId: sourceInfo.id,
        sourceName: sourceInfo.name,
        popular: popular.status === "fulfilled" ? popular.value : null,
        latest: latest.status === "fulfilled" ? latest.value : null,
      };
    } catch (error) {
      if (process.env.NODE_ENV === "development") {
        const message = error instanceof Error ? error.message : String(error);
        console.log(
          `\x1b[33m[UnifiedFeed] Skipped ${sourceInfo.id}: ${message}\x1b[0m`
        );
      }
      return null;
    }
  });

  const results = await Promise.all(fetchPromises);
  const validResults = results.filter(
    (result): result is NonNullable<typeof result> => Boolean(result)
  );

  const popularArrays: HomeFeedManga[][] = validResults.map((result) =>
    (result.popular?.mangas ?? []).map((manga) => ({
      ...manga,
      sourceId: result.sourceId,
      sourceName: result.sourceName,
    }))
  );

  const latestArrays: HomeFeedManga[][] = validResults.map((result) =>
    (result.latest?.mangas ?? []).map((manga) => ({
      ...manga,
      sourceId: result.sourceId,
      sourceName: result.sourceName,
    }))
  );

  const unifiedPopular = interleaveArrays(popularArrays);
  const unifiedLatest = interleaveArrays(latestArrays);
  const hasFailedCatalog = results.some((result) => !result?.popular || !result.latest);
  const catalogState =
    validResults.length === 0
      ? "unavailable"
      : hasFailedCatalog
        ? "partial"
        : unifiedPopular.length + unifiedLatest.length === 0
          ? "empty"
          : undefined;

  return { unifiedPopular, unifiedLatest, catalogState };
}

export async function UnifiedFeed({ activeSources, options = {}, snapshotScope }: UnifiedFeedProps) {
  if (activeSources.length === 0) return <HomeCatalogSnapshot scope={snapshotScope} unifiedPopular={[]} unifiedLatest={[]} />;

  const legacyLoader = async (): Promise<AssembledUnifiedFeed> => {
    const manifestUrls = await Promise.all(activeSources.map((sourceInfo) => getManifestUrlFromCookie(sourceInfo.id)));
    const canCacheFeed =
      options.hideNsfw !== false &&
      !manifestUrls.some(Boolean) &&
      !activeSources.some((sourceInfo) => sourceInfo.isDynamic);

    if (canCacheFeed) {
      const sortedSourceIds = activeSources.map((sourceInfo) => sourceInfo.id).slice().sort().join(",");
      const cacheKey = `source:feed:unified:v1:${sortedSourceIds}:${sourceContentCacheScope(options)}`;
      try {
        return await withCache(
          cacheKey,
          async () => {
            const assembled = await assembleUnifiedFeed(activeSources, manifestUrls, options);
            if (assembled.catalogState !== undefined) {
              throw new NonCacheableUnifiedFeedError(assembled);
            }
            return assembled;
          },
          CACHE_TTL.DISCOVERY,
          { allowStaleOnError: false }
        );
      } catch (error) {
        if (error instanceof NonCacheableUnifiedFeedError) {
          return error.feed;
        }
        throw error;
      }
    }

    return assembleUnifiedFeed(activeSources, manifestUrls, options);
  };

  const feed = await resolveHomeUnifiedFeed({
    activeSources,
    options,
    legacyLoader,
  });

  return (
    <HomeCatalogSnapshot
      scope={snapshotScope}
      unifiedPopular={feed.unifiedPopular}
      unifiedLatest={feed.unifiedLatest}
      catalogState={feed.catalogState}
    />
  );
}
