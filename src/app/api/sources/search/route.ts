export const dynamic = "force-dynamic";
import { applyRateLimitHeaders, checkRateLimitPolicy, createRateLimitRejection } from "@/server/lib/security/rate-limit";
import { NextRequest, NextResponse } from "next/server";
import { sourceManager } from "@/server/lib/sources/source-manager";
import { withCache, CACHE_TTL } from "@/server/lib/cache/redis-cache";

import { createHash } from "crypto";

import { assertSourceAccess, contentCacheKey, getVerifiedRequestReadOptions } from "@/server/lib/sources/content-access";
import { isContentVisible } from "@/shared/sources/content-policy";
import { applyLocalCanonicalMetadata } from "@/server/lib/metadata/local-catalog-index";
import { SourceError } from "@/server/lib/sources/error";
import { loadSourceUpstream } from "@/server/lib/sources/source-upstream";
import { deduplicateResultsBySource } from "@/shared/lib/canonical-search";
import { getReviewedCatalogIndex } from "@/shared/lib/reviewed-catalog";
import { buildTrustedCatalogCandidate, upsertSearchCatalogRecords } from "@/server/lib/search/semantic-catalog";
import type { MangaSource } from "@/shared/sources/source-types";
import type { GlobalSearchResponse } from "@/shared/types/search";
import { hasHardCatalogFacets } from "@/shared/utils/genre-filter";

export type { GlobalSearchResponse };

function hasSourceErrors(results: GlobalSearchResponse["resultsBySource"]): boolean {
  return Object.values(results).some((result) => Boolean(result.error));
}

export async function GET(req: NextRequest) {
  const rateLimit = await checkRateLimitPolicy(req, "publicSearch");
  if (!rateLimit.success) {
    return createRateLimitRejection(rateLimit);
  }

  const limitedJson = (body: unknown, init?: ResponseInit) =>
    applyRateLimitHeaders(NextResponse.json(body, init), rateLimit);

  const searchParams = req.nextUrl.searchParams;
  const q = searchParams.get("q");
  const sourcesParam = searchParams.get("sources");
  const pageParam = searchParams.get("page");
  const page = pageParam ? Number(pageParam) : 1;
  const readOptions = await getVerifiedRequestReadOptions(req);
  if (!Number.isInteger(page) || page < 1) return limitedJson({ error: { message: "Invalid page" } }, { status: 400 });

  const filters: Record<string, string | string[]> = {};
  let filtersBySource: Record<string, Record<string, string | string[]>> = {};
  const filtersBySourceParam = searchParams.get("filtersBySource");
  if (filtersBySourceParam) {
    try {
      const parsed: unknown = JSON.parse(filtersBySourceParam);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return limitedJson({ error: { message: "Invalid filtersBySource" } }, { status: 400 });
      }
      filtersBySource = parsed as Record<string, Record<string, string | string[]>>;
      if (Object.values(filtersBySource).some((value) =>
        !value || typeof value !== "object" || Array.isArray(value) ||
        Object.values(value).some((filter) =>
          typeof filter !== "string" && !(Array.isArray(filter) && filter.every((item) => typeof item === "string"))
        )
      )) {
        return limitedJson({ error: { message: "Invalid filtersBySource" } }, { status: 400 });
      }
    } catch {
      return limitedJson({ error: { message: "Invalid filtersBySource" } }, { status: 400 });
    }
  }
  searchParams.forEach((value, key) => {
    if (!["q", "sources", "page", "hideNsfw", "dataSaver", "languages", "filtersBySource"].includes(key)) {
      const existing = filters[key];
      if (existing) {
        filters[key] = Array.isArray(existing) ? [...existing, value] : [existing, value];
      } else {
        filters[key] = key.endsWith("[]") ? [value] : value;
      }
    }
  });

  const queryStr = q || "";

  if (!sourcesParam) {
    return limitedJson({ error: { message: "Missing 'sources' parameter (comma separated)" } }, { status: 400 });
  }

  const sourceIds = Array.from(new Set(sourcesParam.split(",").map((id) => id.trim().toLowerCase()).filter(Boolean)));

  if (!sourceIds.length || sourceIds.length > 32) return limitedJson({ error: { message: "Select between 1 and 32 sources" } }, { status: 400 });

  let filterKey = "";
  if (Object.keys(filters).length > 0 || Object.keys(filtersBySource).length > 0) {
    filterKey = `:facets-v4:${createHash("md5").update(JSON.stringify({ filters, filtersBySource })).digest("hex").slice(0, 8)}`;
  }

  const loadedSources: Record<string, MangaSource> = Object.create(null);
  const sourceKeys: string[] = [];
  const sourceErrors: GlobalSearchResponse["resultsBySource"] = Object.create(null);

  await Promise.all(sourceIds.map(async (sourceId) => {
    try {
      const source = await sourceManager.getSource(sourceId);
      assertSourceAccess(source, readOptions);
      sourceKeys.push(contentCacheKey(source, "global", "", readOptions));
      loadedSources[sourceId] = source;
    } catch (error) {
      const classified = SourceError.classify(error, sourceId, "search");
      sourceErrors[sourceId] = { results: [], error: classified.message, errorCode: classified.code };
    }
  }));

  const sourcesFingerprint = createHash("md5").update(sourceKeys.sort().join(",")).digest("hex").slice(0, 8);
  const cacheKey = `global:search:v4:content-v1:${queryStr}:requested:${sourceIds.slice().sort().join(",")}:sources:${sourcesFingerprint}:page:${page}${filterKey}`;

  try {
    const cachedData = await withCache(
      cacheKey,
      async () => {
        const results: GlobalSearchResponse["resultsBySource"] = Object.create(null);
        
        const promises = sourceIds.map(async (sourceId) => {
          const source = loadedSources[sourceId];
          if (!source) {
            results[sourceId] = sourceErrors[sourceId] ?? { results: [], error: "Source not found", errorCode: "SOURCE_DOWN" };
            return;
          }

          try {
            let searchResult;
            const sourceFilters = filtersBySource[sourceId] ?? {};
            const activeFilters = { ...filters, ...sourceFilters };
            if (!queryStr && Object.keys(activeFilters).length === 0) {
              if (!source.capabilities.latest) {
                results[sourceId] = { results: [], error: "Latest not supported by source", errorCode: "UNKNOWN" };
                return;
              }
              searchResult = await loadSourceUpstream(sourceId, "search", null, () => source.getLatest(page, readOptions), source.cacheFingerprint);
            } else {
              if (!source.capabilities.search) {
                results[sourceId] = { results: [], error: "Search not supported by source", errorCode: "UNKNOWN" };
                return;
              }
              if (hasHardCatalogFacets(activeFilters) && source.capabilities.filters !== true) {
                results[sourceId] = { results: [], partial: true, error: "Sumber ini tidak mendukung filter yang dipilih.", errorCode: "UNKNOWN" };
                return;
              }
              const supportedFilters = Object.keys(activeFilters).length > 0 && source.capabilities.filters ? activeFilters : undefined;
              searchResult = await loadSourceUpstream(sourceId, "search", null, () => source.search(queryStr, page, supportedFilters, readOptions), source.cacheFingerprint);
            }
            results[sourceId] = {
              results: searchResult.mangas.filter((item: import("@/shared/sources/source-types").MangaItem) => isContentVisible(item, readOptions.hideNsfw !== false)),
              hasNextPage: searchResult.hasNextPage,
              ...(searchResult.partial ? { partial: true } : {}),
            };
          } catch (error: unknown) {
            const classified = SourceError.classify(error, sourceId, "search");
            results[sourceId] = {
              results: [],
              error: classified.message,
              errorCode: classified.code,
            };
          }

        });

        await Promise.allSettled(promises);
        // Only reviewed public evidence may group cross-provider work IDs.
        const canonicalResults = deduplicateResultsBySource(results, {
          mergePolicy: "verified-only", verifiedIndex: getReviewedCatalogIndex(),
        });
        if (!hasSourceErrors(results)) {
          await upsertSearchCatalogRecords(
            Object.entries(results).flatMap(([sourceId, group]) =>
              group.error ? [] : group.results.map(manga => buildTrustedCatalogCandidate(sourceId, manga))
            ).slice(0, 24)
          );
        }
        return { resultsBySource: results, canonicalResults };
      },
      CACHE_TTL.SEARCH,
      { shouldPersist: ({ resultsBySource }) => !hasSourceErrors(resultsBySource) }
    );

    const classified=Object.fromEntries(Object.entries(cachedData.resultsBySource).map(([id,group])=>[id,{
      ...group,results:group.results.map(applyLocalCanonicalMetadata).filter(item=>isContentVisible(item,readOptions.hideNsfw!==false)),
    }]));
    return limitedJson({ data: {...cachedData,resultsBySource:classified,canonicalResults:deduplicateResultsBySource(classified,{
      mergePolicy:"verified-only",verifiedIndex:getReviewedCatalogIndex(),
    })} });
  } catch {
    return limitedJson({ error: { message: "Internal server error" } }, { status: 500 });
  }
}

