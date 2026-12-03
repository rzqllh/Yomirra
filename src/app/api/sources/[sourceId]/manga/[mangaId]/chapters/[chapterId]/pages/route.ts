export const dynamic = "force-dynamic";
import { NextRequest } from "next/server";
import { loadReadableSourcePages } from "@/server/lib/sources/content-access";
import { executeSourceRoute } from "@/server/lib/sources/execution-seam";
import { chapterParamsSchema } from "@/server/lib/validation/api";

const PAGES_CACHE_POLICY = { maxAge: 300, sMaxAge: 3600, staleWhileRevalidate: 86400 };

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ sourceId: string; mangaId: string; chapterId: string }> }
) {
  return executeSourceRoute({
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

      // Sign URLs for the proxy
      const { signImageUrl } = await import("@/server/lib/sign-proxy-url");
      return {
        ...data,
        pages: data.pages.map((p) => ({
          ...p,
          url: signImageUrl(p.url, p.referer || source.baseUrl),
        })),
      };
    },
  });
}
