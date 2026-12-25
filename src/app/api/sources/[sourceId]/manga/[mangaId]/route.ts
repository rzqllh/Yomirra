import { coverFallbackSchema } from "@/server/common/validation/catalog-input.schema";
export const dynamic = "force-dynamic";
import { NextRequest } from "next/server";
import { loadSourceDetail } from "@/server/lib/sources/content-access";
import { executeSourceRoute } from "@/server/lib/sources/execution-seam";
import { coverRefererForUrl, signImageUrl } from "@/server/lib/sign-proxy-url";
import { mangaParamsSchema } from "@/server/common/validation/source-route.schema";
import { isCurrentImageProxyUrl } from "@/shared/lib/image-proxy-version";
import { getMangaDexOriginalCoverUrl } from "@/shared/lib/mangadex-cover";
import { classifyContent } from "@/shared/sources/content-policy";
import { parseSafeOutboundUrl } from "@/server/lib/security/outbound-policy";

const DETAIL_CACHE_POLICY = { maxAge: 300, sMaxAge: 3600, staleWhileRevalidate: 86400 };

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ sourceId: string; mangaId: string }> }
) {
  const withCoverFallback = coverFallbackSchema.parse(request.nextUrl.searchParams.get("coverFallback"));
  return executeSourceRoute({
    request,
    params,
    paramsSchema: mangaParamsSchema,
    stage: "detail",
    requiredCapability: "detail",
    cachePolicy: DETAIL_CACHE_POLICY,
    execute: ({ source, params: routeParams, readOptions }) =>
      loadSourceDetail(source, routeParams.mangaId, readOptions),
    ephemeral: ({ source }) => withCoverFallback && !source.isDynamic,
    transformResult: (detail, { source, params: routeParams }) => {
      if (!withCoverFallback || source.isDynamic ||
          detail.id !== routeParams.mangaId || classifyContent(detail) !== "SAFE") return detail;

      const original = source.id === "mangadex"
        ? getMangaDexOriginalCoverUrl(detail.coverUrl, detail.id)
        : detail.coverUrl;
      if (!original || original.startsWith("/api/proxy/image")) return detail;
      try {
        if (parseSafeOutboundUrl(original).protocol !== "https:") return detail;
      } catch {
        return detail;
      }
      const coverProxyUrl = signImageUrl(original, coverRefererForUrl(original));
      return isCurrentImageProxyUrl(coverProxyUrl) ? { ...detail, coverProxyUrl } : detail;
    },
  });
}
