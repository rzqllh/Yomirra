export const dynamic = "force-dynamic";
import { NextRequest } from "next/server";
import { loadSourceDetail } from "@/server/lib/sources/content-access";
import { executeSourceRoute } from "@/server/lib/sources/execution-seam";
import { signImageUrl } from "@/server/lib/sign-proxy-url";
import { mangaParamsSchema } from "@/server/lib/validation/api";
import { isCurrentImageProxyUrl } from "@/shared/lib/image-proxy-version";
import { getMangaDexOriginalCoverUrl } from "@/shared/lib/mangadex-cover";
import { classifyContent } from "@/shared/sources/content-policy";

const DETAIL_CACHE_POLICY = { maxAge: 300, sMaxAge: 3600, staleWhileRevalidate: 86400 };

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ sourceId: string; mangaId: string }> }
) {
  const withCoverFallback = request.nextUrl.searchParams.get("coverFallback") === "1";
  return executeSourceRoute({
    request,
    params,
    paramsSchema: mangaParamsSchema,
    stage: "detail",
    requiredCapability: "detail",
    cachePolicy: DETAIL_CACHE_POLICY,
    execute: ({ source, params: routeParams, readOptions }) =>
      loadSourceDetail(source, routeParams.mangaId, readOptions),
    ephemeral: ({ source }) => withCoverFallback && source.id === "mangadex",
    transformResult: (detail, { source, params: routeParams }) => {
      if (!withCoverFallback || source.id !== "mangadex" || source.isDynamic ||
          detail.id !== routeParams.mangaId || classifyContent(detail) !== "SAFE") return detail;

      const original = getMangaDexOriginalCoverUrl(detail.coverUrl, detail.id);
      if (!original) return detail;
      const coverProxyUrl = signImageUrl(original);
      return isCurrentImageProxyUrl(coverProxyUrl) ? { ...detail, coverProxyUrl } : detail;
    },
  });
}
