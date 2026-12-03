export const dynamic = "force-dynamic";
import { NextRequest } from "next/server";
import { loadSourceChapters, loadSourceDetail } from "@/server/lib/sources/content-access";
import { executeSourceRoute } from "@/server/lib/sources/execution-seam";
import { mangaParamsSchema } from "@/server/lib/validation/api";

const CHAPTERS_CACHE_POLICY = { maxAge: 180, sMaxAge: 1800, staleWhileRevalidate: 3600 };

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ sourceId: string; mangaId: string }> }
) {
  return executeSourceRoute({
    request,
    params,
    paramsSchema: mangaParamsSchema,
    stage: "chapters",
    requiredCapability: "chapters",
    cachePolicy: CHAPTERS_CACHE_POLICY,
    execute: async ({ source, params: routeParams, readOptions }) => {
      const [chapters] = await Promise.all([
        loadSourceChapters(source, routeParams.mangaId, readOptions),
        loadSourceDetail(source, routeParams.mangaId, readOptions),
      ]);
      return chapters;
    },
  });
}
