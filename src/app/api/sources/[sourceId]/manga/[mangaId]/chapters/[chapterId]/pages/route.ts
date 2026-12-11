export const dynamic = "force-dynamic";
import { NextRequest } from "next/server";
import { ADULT_SESSION_COOKIE } from "@/server/lib/auth/admin-auth";
import { signChapterImages } from "@/server/lib/sign-proxy-url";
import { loadReadableSourcePages } from "@/server/lib/sources/content-access";
import { executeSourceRoute } from "@/server/lib/sources/execution-seam";
import { chapterParamsSchema } from "@/server/lib/validation/api";

const PAGES_CACHE_POLICY = { maxAge: 300, sMaxAge: 3600, staleWhileRevalidate: 86400 };

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ sourceId: string; mangaId: string; chapterId: string }> }
) {
  const response = await executeSourceRoute({
    request,
    params,
    paramsSchema: chapterParamsSchema,
    stage: "pages",
    requiredCapability: "pages",
    cachePolicy: PAGES_CACHE_POLICY,
    ephemeral: ({ capabilities }) => capabilities.ephemeralPageUrls,
    execute: async ({ source, params: routeParams, readOptions }) => {
      const data = await loadReadableSourcePages(
        source,
        routeParams.mangaId,
        routeParams.chapterId,
        readOptions
      );

      return signChapterImages(data, source.id, routeParams.mangaId, source.baseUrl,
        readOptions, request.cookies?.get(ADULT_SESSION_COOKIE)?.value);
    },
  });
  if ((await params).sourceId.toLowerCase() === "mangadex") {
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.delete("CDN-Cache-Control");
  }
  return response;
}
