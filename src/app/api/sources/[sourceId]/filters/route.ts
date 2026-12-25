export const dynamic = "force-dynamic";
import { NextRequest } from "next/server";
import { CACHE_TTL } from "@/server/lib/cache/redis-cache";
import { executeSourceRoute } from "@/server/lib/sources/execution-seam";
import { sourceParamsSchema } from "@/server/common/validation/source-route.schema";
import { classifySensitiveGenreTag, normalizeProviderTagKey } from "@/shared/sources/content-genre-policy";

const FILTERS_CACHE_POLICY = { maxAge: 300, sMaxAge: 3600, staleWhileRevalidate: 86400 };

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ sourceId: string }> }
) {
  return executeSourceRoute({
    request,
    params,
    paramsSchema: sourceParamsSchema,
    stage: "search",
    cachePolicy: FILTERS_CACHE_POLICY,
    cache: {
      operation: "filters",
      keyParams: () => "v1",
      ttlSeconds: CACHE_TTL.DETAIL,
      enabled: ({ capabilities }) => capabilities.filters,
    },
    execute: async ({ source, capabilities }) => {
      if (!capabilities.filters) {
        return { genres: [], formats: [], statuses: [], sorts: [] };
      }
      return source.getFilters();
    },
    transformResult: (data, { readOptions }) => readOptions.hideNsfw !== false
      ? { ...data, genres: data.genres.filter(genre => [genre.id, genre.name].every(tag =>
          classifySensitiveGenreTag(tag) === null ||
          (readOptions.showNonExplicit === true && normalizeProviderTagKey(tag) === "ecchi")
        )) }
      : data,
  });
}
