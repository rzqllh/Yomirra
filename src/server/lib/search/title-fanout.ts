import { withCache, CACHE_TTL } from "@/server/lib/cache/redis-cache";
import { hashCacheKey, normalizeQuery } from "@/server/lib/cache/normalizer";
import { getCanonicalStore, type CanonicalStore } from "@/server/lib/sources/canonical-store";
import { assertSourceAccess, contentCacheKey } from "@/server/lib/sources/content-access";
import { getEnabledSourceManifests } from "@/server/lib/sources/manifest-registry";
import { sourceManager } from "@/server/lib/sources/source-manager";
import { loadSourceUpstream } from "@/server/lib/sources/source-upstream";
import { isPreferenceContentVisible } from "@/shared/sources/content-policy";
import type { MangaItem, SourceReadOptions } from "@/shared/sources/source-types";
import type { SearchHit, SearchScope } from "@/shared/types/search";
import { isExactNormalizedTitleMatch, matchTitles } from "@/shared/lib/title-matcher";
import { eligibleSearchSources } from "./canonical-catalog";

export function distinctTitles(titles: readonly string[]) {
  const seen = new Set<string>();
  return titles.map((title) => title.trim()).filter((title) => {
    const key = normalizeQuery(title);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 8);
}

export async function activeTitleSources(scope: SearchScope, options: SourceReadOptions) {
  const eligible = new Set((await eligibleSearchSources(scope, options)).map((source) => source.id));
  return getEnabledSourceManifests().map((manifest) => manifest.id).filter((id) => eligible.has(id));
}

async function searchSource(sourceId: string, title: string, options: SourceReadOptions) {
  const source = await sourceManager.getSource(sourceId);
  assertSourceAccess(source, options);
  const key = contentCacheKey(source, "alternate-title", hashCacheKey(normalizeQuery(title)), options);
  const result = await withCache(key, () => loadSourceUpstream(
    sourceId, "search", null, () => source.search(title, 1, {}, options), source.cacheFingerprint,
  ), CACHE_TTL.SEARCH);
  return result.mangas;
}

function matchesTitle(title: string, item: MangaItem) {
  return isExactNormalizedTitleMatch(title, item.title, [
    ...(item.alternativeTitles ?? []), ...(item.originalTitle ? [item.originalTitle] : []),
  ]) || matchTitles(title, item.title.slice(0, 300)).confidence === "HIGH_CONFIDENCE";
}

export interface FanoutOptions {
  sourceIds: string[];
  readOptions: SourceReadOptions;
  store?: CanonicalStore;
  search?: typeof searchSource;
  signal?: AbortSignal;
  firstMatchOnly?: boolean;
}

/** One in-flight request per source, up to three sources. Stop at the first matching variant per source. */
export async function searchAcrossTitles(titles: string[], options: FanoutOptions) {
  const { sourceIds, readOptions, store = getCanonicalStore(), search = searchSource, signal } = options;
  const results: SearchHit[][] = sourceIds.map(() => []);
  let next = 0;
  let partial = false;
  let found = false;
  async function worker() {
    while (next < sourceIds.length && !signal?.aborted && !found) {
      const index = next++;
      const sourceId = sourceIds[index];
      for (const title of titles) {
        if (signal?.aborted || found) break;
        try {
          const matches = (await search(sourceId, title, readOptions))
            .filter((item) => isPreferenceContentVisible(item, readOptions, sourceId) && matchesTitle(title, item))
            .slice(0, 5);
          for (const manga of matches) {
            if (found || signal?.aborted) break;
            if (options.firstMatchOnly) found = true;
            const mapping = await store.getMapping(sourceId, manga.id).catch(() => null);
            results[index].push({ sourceId, manga: { ...manga, canonicalId: mapping?.canonicalId } });
          }
          if (matches.length) break;
        } catch {
          partial = true;
          break;
        }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, sourceIds.length) }, worker));
  const unique = new Map<string, SearchHit>();
  for (const hit of results.flat()) {
    const key = hit.manga.canonicalId ?? JSON.stringify([hit.sourceId, hit.manga.id]);
    if (!unique.has(key)) unique.set(key, hit);
  }
  return { items: [...unique.values()], partial };
}
