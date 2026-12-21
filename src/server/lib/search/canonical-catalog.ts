import { metadataEnrichmentSchema } from "@/server/lib/ai/schemas";
import { sourceManifestRegistry } from "@/server/lib/sources/manifest-registry";
import type { CanonicalCatalogRow, CanonicalStore } from "@/server/lib/sources/canonical-store";
import { getRuntimeSources } from "@/server/lib/sources/runtime-sources";
import { isPreferenceContentVisible, isSourceContentVisible } from "@/shared/sources/content-policy";
import { isSearchSourceSystemEligible } from "@/shared/sources/discovery-source-policy";
import type { SourceReadOptions } from "@/shared/sources/source-types";
import type { SearchHit, SearchScope } from "@/shared/types/search";
import { signCoverUrlIfNeeded } from "@/server/lib/sign-proxy-url";

export async function eligibleSearchSources(scope: SearchScope, options: SourceReadOptions) {
  const sources = await getRuntimeSources();
  return sources.filter((source) =>
    sourceManifestRegistry.has(source.id) &&
    isSearchSourceSystemEligible(source) &&
    isSourceContentVisible(source, options.hideNsfw !== false) &&
    (!source.isNsfw || options.allowRestrictedSources === true) &&
    (scope.sourceIds ? scope.sourceIds.includes(source.id) : !scope.disabledSourceIds?.includes(source.id)),
  );
}

export function projectCanonicalHit(
  row: CanonicalCatalogRow, sources: Set<string>, options: SourceReadOptions,
): SearchHit | null {
  const binding = row.bindings.find(([sourceId]) => sources.has(sourceId));
  if (!binding) return null;
  const [sourceId, id] = binding;
  const radar = metadataEnrichmentSchema.shape.readerRadar.safeParse(row.readerRadar);
  const tags = [...row.vibeTags, ...(radar.success ? radar.data.flags : [])];
  if (!isPreferenceContentVisible({ genres: tags }, options, sourceId)) return null;
  return {
    sourceId,
    manga: {
      id, canonicalId: row.canonicalId, title: row.primaryTitle, coverUrl: signCoverUrlIfNeeded(row.coverUrl ?? "") ?? "",
      format: row.format, author: row.author ?? undefined, status: row.status ?? undefined,
      description: row.cleanedSynopsis ?? undefined, genres: row.vibeTags, vibeTags: row.vibeTags,
      readerRadar: radar.success ? radar.data : undefined,
    },
  };
}

export async function* enrichedCatalog(store: CanonicalStore) {
  const pageSize = 64;
  let after = "";
  for (;;) {
    const rows = await store.listEnrichedPage(after, pageSize);
    yield* rows;
    if (rows.length < pageSize) break;
    after = rows[rows.length - 1].canonicalId;
  }
}
