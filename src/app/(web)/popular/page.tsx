import { socialPreview } from "@/shared/lib/social-preview";
import { getMalPopular } from "@/server/lib/metadata/mal-popular";
import { Metadata } from "next";
import { cookies } from "next/headers";
import { getDiscoveryRuntimeSources } from "@/server/lib/sources/discovery-runtime-sources";
import { getServerReadOptions, loadSourceCatalog } from "@/server/lib/sources/content-access";
import { isSourceContentVisible, sourceContentCacheScope } from "@/shared/sources/content-policy";
import { sourceManager } from "@/server/lib/sources/source-manager";
import { getManifestUrlFromCookie } from "@/server/lib/sources/server-manifest";
import { CACHE_TTL, withCache } from "@/server/lib/cache/redis-cache";
import { resolvePopularUnifiedFeeds } from "@/server/lib/catalog/unified-discovery";
import {
  parseDisabledSourceIdsCookie,
  selectDiscoverySources,
} from "@/shared/sources/discovery-source-policy";
import type { SourceReadOptions, MangaItem } from "@/shared/sources/source-types";
import type { PopularSourceFeed } from "@/shared/lib/popular-ranking";
import { PageContainer } from "@/components/ui/layout";
import { Surface } from "@/components/ui/surface";
import { DestinationHeader } from "@/components/chrome/header";
import { PopularCatalogSnapshot } from "@/components/popular/popular-catalog-snapshot";
import { catalogSnapshotScope } from "@/shared/lib/catalog-snapshot-scope";

export const metadata: Metadata = {
  ...socialPreview({ path: "/popular", title: "Komik Populer — Yomirra", description: "Temukan komik paling ramai dibaca dan tren global." }),
  title: "Populer · Yomirra",
  description: "Peringkat komik paling ramai dibaca dari sumber aktif dan tren global.",
};

export const dynamic = "force-dynamic";

class NonCacheablePopularFeedsError extends Error {
  constructor(readonly feeds: PopularSourceFeed[]) {
    super("Popular feeds contain failures or empty results");
  }
}

async function loadPopularFeed(
  sourceId: string,
  sourceName: string,
  readOptions: SourceReadOptions,
  manifestUrl?: string
): Promise<PopularSourceFeed> {
  try {
    const source = await sourceManager.getSource(sourceId, manifestUrl);
    const result = await loadSourceCatalog(source, "popular", 1, readOptions);

    return {
      sourceId,
      sourceName,
      mangas: (result?.mangas || []) as MangaItem[],
      loadFailed: false,
    };
  } catch {
    return {
      sourceId,
      sourceName,
      mangas: [],
      loadFailed: true,
    };
  }
}

async function loadAllPopularFeeds(
  activeSources: Array<{ id: string; name: string; isDynamic: boolean }>,
  readOptions: SourceReadOptions
): Promise<PopularSourceFeed[]> {
  if (activeSources.length === 0) return [];

  const manifestUrls = await Promise.all(activeSources.map((source) => getManifestUrlFromCookie(source.id)));
  const canCache =
    readOptions.hideNsfw !== false &&
    !manifestUrls.some(Boolean) &&
    !activeSources.some((source) => source.isDynamic);

  const fetchFeeds = () =>
    Promise.all(
      activeSources.map((source, index) =>
        loadPopularFeed(source.id, source.name, readOptions, manifestUrls[index])
      )
    );

  if (!canCache) {
    return fetchFeeds();
  }

  const sortedSourceIds = activeSources.map((source) => source.id).slice().sort().join(",");
  const cacheKey = `source:feed:popular:v1:${sortedSourceIds}:${sourceContentCacheScope(readOptions)}`;
  try {
    return await withCache(
      cacheKey,
      async () => {
        const feeds = await fetchFeeds();
        if (feeds.some((feed) => feed.loadFailed) || feeds.every((feed) => feed.mangas.length === 0)) {
          throw new NonCacheablePopularFeedsError(feeds);
        }
        return feeds;
      },
      CACHE_TTL.DISCOVERY,
      { allowStaleOnError: false }
    );
  } catch (error) {
    if (error instanceof NonCacheablePopularFeedsError) {
      return error.feeds;
    }
    throw error;
  }
}

export default async function PopularPage() {
  const cookieStore = await cookies();
  const readOptions = await getServerReadOptions();
  const disabledSourceIds = parseDisabledSourceIdsCookie(
    cookieStore.get("yomirra-disabled-sources")?.value
  );
  const activeSources = selectDiscoverySources(
    await getDiscoveryRuntimeSources(),
    disabledSourceIds
  ).filter((source) => isSourceContentVisible(source, readOptions.hideNsfw !== false) &&
    (source.isNsfw !== true || readOptions.allowRestrictedSources === true));

  const [popularResult, mal] = await Promise.all([
    resolvePopularUnifiedFeeds({
      activeSources,
      options: readOptions,
      legacyLoader: () => loadAllPopularFeeds(activeSources, readOptions),
    }),
    getMalPopular(readOptions.hideNsfw !== false),
  ]);
  const feeds = popularResult.feeds;

  return (
    <Surface variant="base" className="w-full">
      <PageContainer hasMobileHeader>
        <DestinationHeader destination="popular" />
        <PopularCatalogSnapshot
          feeds={feeds}
          mal={mal}
          scope={readOptions.hideNsfw !== false ? catalogSnapshotScope((name) => cookieStore.get(name)?.value) : undefined}
        />
      </PageContainer>
    </Surface>
  );
}
