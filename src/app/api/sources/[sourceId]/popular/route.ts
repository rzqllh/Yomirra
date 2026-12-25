export const dynamic = "force-dynamic";
import { NextRequest } from "next/server";
import { loadSourceCatalog } from "@/server/lib/sources/content-access";
import { executeSourceRoute } from "@/server/lib/sources/execution-seam";
import { paginationSchema, sourceParamsSchema } from "@/server/common/validation/source-route.schema";

const CATALOG_CACHE_POLICY = { maxAge: 120, sMaxAge: 900, staleWhileRevalidate: 3600 };

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ sourceId: string }> }
) {
  return executeSourceRoute({
    request,
    params,
    paramsSchema: sourceParamsSchema,
    querySchema: paginationSchema,
    extractQuery: (sp) => ({ page: sp.get("page") ?? undefined }),
    stage: "search",
    requiredCapability: "popular",
    cachePolicy: CATALOG_CACHE_POLICY,
    execute: ({ source, query, readOptions }) =>
      loadSourceCatalog(source, "popular", query.page, readOptions),
  });
}
