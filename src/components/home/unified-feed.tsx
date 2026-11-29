import { loadSourceCatalog } from "@/server/lib/sources/content-access";
import { sourceManager } from "@/server/lib/sources/source-manager";
import { getManifestUrlFromCookie } from "@/server/lib/sources/server-manifest";
import type { SourceReadOptions, SourceMetadata } from "@/shared/sources/source-types";
import { HomeCatalogSnapshot } from "./home-catalog-snapshot";
import type { HomeFeedManga } from "./home-feed-selection";

interface UnifiedFeedProps {
  activeSources: SourceMetadata[];
  options?: SourceReadOptions;
  snapshotScope?: (string | undefined)[];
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

export async function UnifiedFeed({ activeSources, options = {}, snapshotScope }: UnifiedFeedProps) {
  if (activeSources.length === 0) return <HomeCatalogSnapshot scope={snapshotScope} unifiedPopular={[]} unifiedLatest={[]} />;

  const fetchPromises = activeSources.map(async (sourceInfo) => {
    try {
      const manifestUrl = await getManifestUrlFromCookie(sourceInfo.id);
      const source = await sourceManager.getSource(sourceInfo.id, manifestUrl);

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

  return (
    <HomeCatalogSnapshot
      scope={snapshotScope}
      unifiedPopular={unifiedPopular}
      unifiedLatest={unifiedLatest}
      catalogState={validResults.length === 0 ? "unavailable" : hasFailedCatalog ? "partial" : unifiedPopular.length + unifiedLatest.length === 0 ? "empty" : undefined}
    />
  );
}
