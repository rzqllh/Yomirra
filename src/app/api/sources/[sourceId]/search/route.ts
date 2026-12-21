export const dynamic = "force-dynamic";
import { createHash } from "crypto";
import { NextRequest } from "next/server";
import { CACHE_TTL } from "@/server/lib/cache/redis-cache";
import { applyLocalCanonicalMetadata } from "@/server/lib/metadata/local-catalog-index";
import { executeSourceRoute, SourceExecutionError } from "@/server/lib/sources/execution-seam";
import { loadSourceUpstream } from "@/server/lib/sources/source-upstream";
import { searchSchema, sourceParamsSchema } from "@/server/lib/validation/api";
import { isPreferenceContentVisible } from "@/shared/sources/content-policy";
import { hasHardCatalogFacets } from "@/shared/utils/genre-filter";
import { signItemCover } from "@/server/lib/sign-proxy-url";

const SEARCH_CACHE_POLICY = { maxAge: 120, sMaxAge: 900, staleWhileRevalidate: 3600 };

function extractSearchFilters(searchParams: URLSearchParams): Record<string, string | string[]> {
  const filters: Record<string, string | string[]> = {};
  searchParams.forEach((value, key) => {
    if (!["q", "page", "hideNsfw", "showNonExplicit", "dataSaver", "languages", "manifestUrl"].includes(key)) {
      const existing = filters[key];
      if (existing) {
        filters[key] = Array.isArray(existing) ? [...existing, value] : [existing, value];
      } else {
        filters[key] = key.endsWith("[]") ? [value] : value;
      }
    }
  });
  return filters;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ sourceId: string }> }
) {
  return executeSourceRoute({
    request,
    params,
    paramsSchema: sourceParamsSchema,
    querySchema: searchSchema,
    extractQuery: (sp) => ({
      q: sp.get("q") || "",
      page: sp.get("page") ?? undefined,
    }),
    stage: "search",
    requiredCapability: "search",
    cachePolicy: SEARCH_CACHE_POLICY,
    cache: {
      operation: "search",
      keyParams: ({ query, source, request: req }) => {
        const filters = extractSearchFilters(req.nextUrl.searchParams);
        // The seam has no pre-cache guard hook; keyParams runs before the cache read,
        // so rejecting here keeps unsupported hard facets out of cache and upstream.
        if (hasHardCatalogFacets(filters) && source.capabilities.filters !== true) {
          throw new SourceExecutionError("Sumber ini tidak mendukung filter yang dipilih.", {
            code: "UNKNOWN",
            statusCode: 422,
            sourceId: source.id,
            stage: "search",
          });
        }
        const facetVersion = source.id === "komikindo" ? "facets-v5" : "facets-v4";
        const filterKey =
          Object.keys(filters).length > 0
            ? `:${facetVersion}:${createHash("md5").update(JSON.stringify(filters)).digest("hex").slice(0, 8)}`
            : "";
        return `v5:${query.q}:${query.page}${filterKey}`;
      },
      ttlSeconds: CACHE_TTL.SEARCH,
    },
    execute: ({ source, params: routeParams, query, readOptions, request: req }) => {
      const filters = extractSearchFilters(req.nextUrl.searchParams);
      return loadSourceUpstream(
        routeParams.sourceId,
        "search",
        null,
        () => source.search(query.q, query.page, filters, readOptions),
        source.cacheFingerprint
      );
    },
    transformResult: (data, { readOptions, source }) => ({
      ...data,
      mangas: data.mangas
        .map(applyLocalCanonicalMetadata)
        .filter((item) => isPreferenceContentVisible(item, readOptions, source.id))
        .map((item) => signItemCover(item)),
    }),
  });
}
