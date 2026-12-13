export const dynamic = "force-dynamic";
import { checkRateLimit } from "@/server/lib/security/rate-limit";
import { NextRequest, NextResponse } from "next/server";
import { getDiscoveryRuntimeSources } from "@/server/lib/sources/discovery-runtime-sources";
import { getVerifiedRequestReadOptions } from "@/server/lib/sources/content-access";
import { isSourceContentVisible } from "@/shared/sources/content-policy";
import { applySourceCacheHeaders } from "@/server/lib/http/cache-headers";

const SOURCES_CACHE_POLICY = { maxAge: 120, sMaxAge: 600, staleWhileRevalidate: 3600 };

export async function GET(request: NextRequest) {
  const rateLimit = await checkRateLimit(request);
  if (!rateLimit.success) {
    return NextResponse.json(
      { error: { code: "RATE_LIMITED", message: "Terlalu banyak permintaan. Coba lagi nanti." } },
      { status: 429, headers: { ...rateLimit.headers, "Cache-Control": "private, no-store" } }
    );
  }

  try {
    const [sources, options] = await Promise.all([
      getDiscoveryRuntimeSources(),
      getVerifiedRequestReadOptions(request),
    ]);
    return applySourceCacheHeaders(
      NextResponse.json({
        data: sources.filter((source) => isSourceContentVisible(source, options.hideNsfw !== false) &&
          (source.isNsfw !== true || options.allowRestrictedSources === true)),
      }),
      request,
      options,
      rateLimit,
      SOURCES_CACHE_POLICY
    );
  } catch {
    return NextResponse.json(
      { error: { code: "SOURCE_DOWN", message: "Failed to load sources" } },
      { status: 500, headers: { ...rateLimit.headers, "Cache-Control": "private, no-store" } }
    );
  }
}

