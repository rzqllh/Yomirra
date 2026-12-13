import type { NextRequest } from "next/server";
import { ADULT_SESSION_COOKIE } from "@/server/lib/auth/admin-auth";
import { applyRateLimitHeaders, type RateLimitResult } from "@/server/lib/security/rate-limit";
import {
  CONTENT_PREFERENCE_COOKIE,
  NON_EXPLICIT_PREFERENCE_COOKIE,
  DATA_SAVER_COOKIE,
  LANGUAGE_PREFERENCE_COOKIE,
  shouldHideNsfw,
} from "@/shared/sources/content-policy";
import type { SourceReadOptions } from "@/shared/sources/source-types";

export interface PublicCachePolicy {
  maxAge: number;
  sMaxAge: number;
  staleWhileRevalidate: number;
}

export function isPubliclyCacheableRequest(
  request: NextRequest,
  readOptions: SourceReadOptions,
  extra?: { hasDynamicManifest?: boolean },
): boolean {
  if (readOptions.hideNsfw === false || readOptions.showNonExplicit === true ||
      request.cookies?.get(NON_EXPLICIT_PREFERENCE_COOKIE)?.value === "true" ||
      request.nextUrl.searchParams.get("showNonExplicit") === "true") return false;
  if (request.cookies?.has(ADULT_SESSION_COOKIE)) return false;
  if (!shouldHideNsfw(request.cookies?.get(CONTENT_PREFERENCE_COOKIE)?.value)) return false;
  if (extra?.hasDynamicManifest || Boolean(request.nextUrl.searchParams.get("manifestUrl"))) return false;

  const params = request.nextUrl.searchParams;
  if (params.get("hideNsfw") === "false") return false;
  // Vercel CDN ignores cookies when caching public URLs, so unkeyed cookie preferences must not be cached publicly.
  if (request.cookies?.get(LANGUAGE_PREFERENCE_COOKIE)?.value && !params.has("languages")) return false;
  if (request.cookies?.get(DATA_SAVER_COOKIE)?.value && !params.has("dataSaver")) return false;

  return true;
}

export function applySourceCacheHeaders<T extends Response>(
  response: T,
  request: NextRequest,
  readOptions: SourceReadOptions,
  rateLimit: Pick<RateLimitResult, "headers"> | null,
  policy: PublicCachePolicy,
  extra?: { hasDynamicManifest?: boolean; ephemeral?: boolean },
): T {
  if (!response.ok || extra?.ephemeral || !isPubliclyCacheableRequest(request, readOptions, extra)) {
    const canKeepPrivateEphemeral =
      Boolean(extra?.ephemeral) &&
      response.ok &&
      readOptions.hideNsfw !== false &&
      readOptions.showNonExplicit !== true &&
      request.cookies?.get(NON_EXPLICIT_PREFERENCE_COOKIE)?.value !== "true" &&
      !request.cookies?.has(ADULT_SESSION_COOKIE) &&
      shouldHideNsfw(request.cookies?.get(CONTENT_PREFERENCE_COOKIE)?.value);

    response.headers.set("Cache-Control", canKeepPrivateEphemeral ? "private, max-age=120" : "private, no-store");
    response.headers.delete("CDN-Cache-Control");
    if (rateLimit) {
      applyRateLimitHeaders(response, rateLimit);
    }
    return response;
  }

  response.headers.set(
    "Cache-Control",
    `public, max-age=${policy.maxAge}, s-maxage=${policy.sMaxAge}, stale-while-revalidate=${policy.staleWhileRevalidate}`,
  );
  response.headers.set(
    "CDN-Cache-Control",
    `public, s-maxage=${policy.sMaxAge}, stale-while-revalidate=${policy.staleWhileRevalidate}`,
  );
  return response;
}

export function applyStaticPublicCacheHeaders<T extends Response>(
  response: T,
  policy: PublicCachePolicy,
): T {
  if (!response.ok) {
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.delete("CDN-Cache-Control");
    return response;
  }

  response.headers.set(
    "Cache-Control",
    `public, max-age=${policy.maxAge}, s-maxage=${policy.sMaxAge}, stale-while-revalidate=${policy.staleWhileRevalidate}`,
  );
  response.headers.set(
    "CDN-Cache-Control",
    `public, s-maxage=${policy.sMaxAge}, stale-while-revalidate=${policy.staleWhileRevalidate}`,
  );
  return response;
}
