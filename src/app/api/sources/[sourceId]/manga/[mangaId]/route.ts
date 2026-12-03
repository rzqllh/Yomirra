export const dynamic = "force-dynamic";
import { NextRequest } from "next/server";
import { loadSourceDetail } from "@/server/lib/sources/content-access";
import { executeSourceRoute } from "@/server/lib/sources/execution-seam";
import { mangaParamsSchema } from "@/server/lib/validation/api";

const DETAIL_CACHE_POLICY = { maxAge: 300, sMaxAge: 3600, staleWhileRevalidate: 86400 };

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ sourceId: string; mangaId: string }> }
) {
  return executeSourceRoute({
    request,
    params,
    paramsSchema: mangaParamsSchema,
    stage: "detail",
    requiredCapability: "detail",
    cachePolicy: DETAIL_CACHE_POLICY,
    execute: ({ source, params: routeParams, readOptions }) =>
      loadSourceDetail(source, routeParams.mangaId, readOptions),
  });
}
