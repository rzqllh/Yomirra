export const dynamic = "force-dynamic";
import { NextRequest } from "next/server";
import { loadSourceChapters, loadSourceDetail } from "@/server/lib/sources/content-access";
import { executeSourceRoute } from "@/server/lib/sources/execution-seam";
import { mangaParamsSchema } from "@/server/common/validation/source-route.schema";

const CHAPTERS_CACHE_POLICY = { maxAge: 180, sMaxAge: 1800, staleWhileRevalidate: 3600 };

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ sourceId: string; mangaId: string }> }
) {
  const response = await executeSourceRoute({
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
  if ((await params).sourceId.toLowerCase() === "mangadex") {
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.delete("CDN-Cache-Control");
  }
  return response;
}
