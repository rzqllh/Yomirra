export const dynamic = "force-dynamic";
import { createHash } from "crypto";
import { NextRequest } from "next/server";
import { CACHE_TTL, withCache } from "@/server/lib/cache/redis-cache";
import { applyLocalCanonicalMetadata } from "@/server/lib/metadata/local-catalog-index";
import {
  buildTrustedCatalogCandidate,
  upsertSearchCatalogRecords,
} from "@/server/lib/search/semantic-catalog";
import { SourceError } from "@/server/lib/sources/error";
import {
  executeMultiSourceRoute,
  SourceExecutionError,
} from "@/server/lib/sources/execution-seam";
import { loadSourceUpstream } from "@/server/lib/sources/source-upstream";
import { deduplicateResultsBySource } from "@/shared/lib/canonical-search";
import { getReviewedCatalogIndex } from "@/shared/lib/reviewed-catalog";
import { isPreferenceContentVisible, sourceReadScope } from "@/shared/sources/content-policy";
import { getSourceCapabilities } from "@/shared/sources/source-capabilities";
import type { MangaItem } from "@/shared/sources/source-types";
import type { GlobalSearchResponse } from "@/shared/types/search";
import { hasHardCatalogFacets } from "@/shared/utils/genre-filter";
import { signItemCover } from "@/server/lib/sign-proxy-url";

const GLOBAL_SEARCH_CACHE_POLICY = { maxAge: 120, sMaxAge: 900, staleWhileRevalidate: 3600 };

export type { GlobalSearchResponse };

function hasSourceErrors(results: GlobalSearchResponse["resultsBySource"]): boolean {
  return Object.values(results).some((result) => Boolean(result.error));
}

function badRequest(message: string): SourceExecutionError {
  return new SourceExecutionError(message, {
    code: "INVALID_REQUEST",
    statusCode: 400,
    stage: "search",
  });
}

export async function GET(req: NextRequest) {
  return executeMultiSourceRoute({
    request: req,
    rateLimitPolicy: "publicSearch",
    cachePolicy: GLOBAL_SEARCH_CACHE_POLICY,
    parseContext: ({ request }) => {
      const searchParams = request.nextUrl.searchParams;
      const q = searchParams.get("q");
      const sourcesParam = searchParams.get("sources");
      const pageParam = searchParams.get("page");
      const page = pageParam ? Number(pageParam) : 1;

      if (!Number.isInteger(page) || page < 1) {
        throw badRequest("Invalid page");
      }

      const filters: Record<string, string | string[]> = {};
      let filtersBySource: Record<string, Record<string, string | string[]>> = {};
      const filtersBySourceParam = searchParams.get("filtersBySource");
      if (filtersBySourceParam) {
        try {
          const parsed: unknown = JSON.parse(filtersBySourceParam);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            throw badRequest("Invalid filtersBySource");
          }
          filtersBySource = parsed as Record<string, Record<string, string | string[]>>;
          if (
            Object.values(filtersBySource).some(
              (value) =>
                !value ||
                typeof value !== "object" ||
                Array.isArray(value) ||
                Object.values(value).some(
                  (filter) =>
                    typeof filter !== "string" &&
                    !(Array.isArray(filter) && filter.every((item) => typeof item === "string"))
                )
            )
          ) {
            throw badRequest("Invalid filtersBySource");
          }
        } catch (err) {
          if (err instanceof SourceExecutionError) throw err;
          throw badRequest("Invalid filtersBySource");
        }
      }

      searchParams.forEach((value, key) => {
        if (
          !["q", "sources", "page", "hideNsfw", "showNonExplicit", "dataSaver", "languages", "filtersBySource"].includes(
            key
          )
        ) {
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
        throw badRequest("Missing 'sources' parameter (comma separated)");
      }

      const sourceIds = Array.from(
        new Set(
          sourcesParam
            .split(",")
            .map((id) => id.trim().toLowerCase())
            .filter(Boolean)
        )
      );

      if (!sourceIds.length || sourceIds.length > 32) {
        throw badRequest("Select between 1 and 32 sources");
      }

      return { queryStr, sourceIds, page, filters, filtersBySource };
    },
    execute: async ({
      queryStr,
      sourceIds,
      page,
      filters,
      filtersBySource,
      readOptions,
      resolveSources,
    }) => {
      let filterKey = "";
      if (Object.keys(filters).length > 0 || Object.keys(filtersBySource).length > 0) {
        const facetVersion = sourceIds.includes("komikindo") ? "facets-v5" : "facets-v4";
        filterKey = `:${facetVersion}:${createHash("md5")
          .update(JSON.stringify({ filters, filtersBySource }))
          .digest("hex")
          .slice(0, 8)}`;
      }

      const { loadedSources, sourceKeys, sourceErrors } = await resolveSources(sourceIds, {
        stage: "search",
      });

      const sourcesFingerprint = createHash("md5")
        .update(sourceKeys.sort().join(","))
        .digest("hex")
        .slice(0, 8);
      const cacheKey = `global:search:v4:content-v2:${sourceReadScope(readOptions)}:${queryStr}:requested:${sourceIds
        .slice()
        .sort()
        .join(",")}:sources:${sourcesFingerprint}:page:${page}${filterKey}`;

      const cachedData = await withCache(
        cacheKey,
        async () => {
          const results: GlobalSearchResponse["resultsBySource"] = Object.create(null);

          const promises = sourceIds.map(async (sourceId) => {
            const source = loadedSources[sourceId];
            if (!source) {
              results[sourceId] = sourceErrors[sourceId] ?? {
                results: [],
                error: "Source not found",
                errorCode: "SOURCE_DOWN",
              };
              return;
            }

            try {
              const capabilities = getSourceCapabilities(source);
              let searchResult;
              const sourceFilters = filtersBySource[sourceId] ?? {};
              const activeFilters = { ...filters, ...sourceFilters };
              if (!queryStr && Object.keys(activeFilters).length === 0) {
                if (!capabilities.latest) {
                  results[sourceId] = {
                    results: [],
                    error: "Latest not supported by source",
                    errorCode: "UNKNOWN",
                  };
                  return;
                }
                searchResult = await loadSourceUpstream(
                  sourceId,
                  "search",
                  null,
                  () => source.getLatest(page, readOptions),
                  source.cacheFingerprint
                );
              } else {
                if (!capabilities.search) {
                  results[sourceId] = {
                    results: [],
                    error: "Search not supported by source",
                    errorCode: "UNKNOWN",
                  };
                  return;
                }
                if (hasHardCatalogFacets(activeFilters) && capabilities.filters !== true) {
                  results[sourceId] = {
                    results: [],
                    partial: true,
                    error: "Sumber ini tidak mendukung filter yang dipilih.",
                    errorCode: "UNKNOWN",
                  };
                  return;
                }
                const supportedFilters =
                  Object.keys(activeFilters).length > 0 && capabilities.filters
                    ? activeFilters
                    : undefined;
                searchResult = await loadSourceUpstream(
                  sourceId,
                  "search",
                  null,
                  () => source.search(queryStr, page, supportedFilters, readOptions),
                  source.cacheFingerprint
                );
              }
              results[sourceId] = {
                results: searchResult.mangas.filter((item: MangaItem) =>
                  isPreferenceContentVisible(item, readOptions, sourceId)
                ),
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
            mergePolicy: "verified-only",
            verifiedIndex: getReviewedCatalogIndex(),
          });
          if (process.env.YOMIRRA_SEARCH_CATALOG_WRITE === "true" && !hasSourceErrors(results)) {
            await upsertSearchCatalogRecords(
              Object.entries(results)
                .flatMap(([sourceId, group]) =>
                  group.error
                    ? []
                    : group.results.map((manga) => buildTrustedCatalogCandidate(sourceId, manga))
                )
                .slice(0, 24)
            );
          }
          return { resultsBySource: results, canonicalResults };
        },
        CACHE_TTL.SEARCH,
        { shouldPersist: ({ resultsBySource }) => !hasSourceErrors(resultsBySource) }
      );

      const classified = Object.fromEntries(
        Object.entries(cachedData.resultsBySource).map(([id, group]) => [
          id,
          {
            ...group,
            results: group.results
              .map(applyLocalCanonicalMetadata)
              .filter((item) => isPreferenceContentVisible(item, readOptions, id))
              .map((item) => signItemCover(item)),
          },
        ])
      );

      return {
        data: {
          ...cachedData,
          resultsBySource: classified,
          canonicalResults: deduplicateResultsBySource(classified, {
            mergePolicy: "verified-only",
            verifiedIndex: getReviewedCatalogIndex(),
          }),
        },
        privateNoStore: hasSourceErrors(classified),
        hasDynamicManifest: Object.values(loadedSources).some((source) => source.isDynamic),
      };
    },
  });
}
