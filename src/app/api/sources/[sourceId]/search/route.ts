import { providerFilterSchema, providerFiltersFromQuery } from "@/server/common/validation/catalog-input.schema";
export const dynamic = "force-dynamic";
import { createHash } from "crypto";
import { NextRequest } from "next/server";
import { CACHE_TTL } from "@/server/lib/cache/redis-cache";
import { applyLocalCanonicalMetadata } from "@/server/lib/metadata/local-catalog-index";
import { executeSourceRoute, SourceExecutionError } from "@/server/lib/sources/execution-seam";
import { loadSourceUpstream } from "@/server/lib/sources/source-upstream";
import { searchSchema, sourceParamsSchema } from "@/server/common/validation/source-route.schema";
import { isPreferenceContentVisible } from "@/shared/sources/content-policy";
import { hasHardCatalogFacets } from "@/shared/utils/genre-filter";
import { signItemCover } from "@/server/lib/sign-proxy-url";

const SEARCH_CACHE_POLICY = { maxAge: 120, sMaxAge: 900, staleWhileRevalidate: 3600 };

const singleSourceSearchSchema = searchSchema.extend({ filters: providerFilterSchema });
const reservedQuery = ["q", "page", "hideNsfw", "showNonExplicit", "dataSaver", "languages", "manifestUrl"] as const;

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ sourceId: string }> }
) {
  return executeSourceRoute({
    request,
    params,
    paramsSchema: sourceParamsSchema,
    querySchema: singleSourceSearchSchema,
    extractQuery: (sp) => {
      const parsed = providerFiltersFromQuery(sp, reservedQuery);
      return {
        q: sp.get("q") || "",
        page: sp.get("page") ?? undefined,
        filters: parsed.success ? parsed.data : null,
      };
    },
    stage: "search",
    requiredCapability: "search",
    cachePolicy: SEARCH_CACHE_POLICY,
    cache: {
      operation: "search",
      keyParams: ({ query, source }) => {
        const filters = query.filters;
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
    execute: ({ source, params: routeParams, query, readOptions }) => {
      const filters = query.filters;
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
