export const dynamic = "force-dynamic";
import { NextRequest, NextResponse } from "next/server";
import { verifyImageUrl } from "@/server/lib/sign-proxy-url";
import { logger } from "@/shared/logger";
import { safeFetch } from "@/server/lib/security/outbound-policy";
import { MAX_IMAGE_SIZE, readerImageHeaders } from "@/server/lib/reader-image-request";
import { applyRateLimitHeaders, checkRateLimitPolicy, createRateLimitRejection } from "@/server/lib/security/rate-limit";

import { rasterImageContentType } from "@/shared/lib/raster-image";
import { IMAGE_PROXY_VERSION } from "@/shared/lib/image-proxy-version";
import { SAFE_CHAPTER_IMAGE_HEADER, SAFE_CHAPTER_IMAGE_SCOPE } from "@/shared/lib/pwa-cache-policy";
import { assertMangaDexReadingAllowed, decodeMangaDexReadingScope } from "@/server/lib/sources/adapters/mangadex/reading-policy";
import { SourceError } from "@/server/lib/sources/error";

const PUBLIC_QUERY_KEYS = new Set(["v", "url", "sig", "ref", "retry", "scope", "chapter"]);
const PRIVATE_HEADERS = { "Cache-Control": "private, no-store" };
const MAX_ACTIVE_IMAGES = 16;
let activeImages = 0;

export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  const keys = [...searchParams.keys()];
  const queryKeys = PUBLIC_QUERY_KEYS;
  const retry = searchParams.get("retry");
  const chapter = searchParams.get("chapter");
  if (keys.some((key) => !queryKeys.has(key)) || new Set(keys).size !== keys.length ||
      (chapter !== null && chapter !== "1") ||
      (retry !== null && retry !== "1" && retry !== "2" && retry !== "3")) {
    return new NextResponse("Invalid image proxy parameters", { status: 400, headers: PRIVATE_HEADERS });
  }
  if (searchParams.get("v") !== IMAGE_PROXY_VERSION) {
    return new NextResponse("Forbidden: Invalid signature", { status: 403, headers: PRIVATE_HEADERS });
  }
  const signed = {
    url: searchParams.get("url"),
    referer: searchParams.get("ref") || undefined,
    scope: searchParams.get("scope") ?? undefined,
  };
  if (!signed.url || !searchParams.get("sig")) {
    return new NextResponse("Missing url or sig", { status: 400, headers: PRIVATE_HEADERS });
  }
  if (!verifyImageUrl(signed.url, searchParams.get("sig") ?? "", signed.referer, signed.scope, chapter === "1")) {
    return new NextResponse("Forbidden: Invalid signature", { status: 403, headers: PRIVATE_HEADERS });
  }
  const { url, referer, scope } = signed;

  const rateLimit = await checkRateLimitPolicy(request, "imageProxy");
  if (!rateLimit.success) {
    return createRateLimitRejection(rateLimit);
  }

  const limited = <T extends Response>(response: T) =>
    applyRateLimitHeaders(response, rateLimit);

  let parsedImageUrl: URL | null = null;
  try {
    parsedImageUrl = new URL(url);
  } catch {
    parsedImageUrl = null;
  }
  const hostname = parsedImageUrl?.hostname.toLowerCase() ?? "";
  const isEphemeralHost = hostname === "mangadex.network" || hostname.endsWith(".mangadex.network");
  const isMangaDexReader = Boolean(scope) || referer === "https://mangadex.org" || isEphemeralHost ||
    (hostname === "uploads.mangadex.org" && /^\/data(?:-saver)?\//.test(parsedImageUrl?.pathname ?? ""));
  const isMangaDexCover =
    hostname === "uploads.mangadex.org" &&
    /^\/covers\//.test(parsedImageUrl?.pathname ?? "");
  const isPrivateResponse = isMangaDexReader || chapter === "1" || Boolean(referer);
  const restrictOrigin = chapter === "1" || isPrivateResponse || isMangaDexCover || Boolean(referer);
  if (restrictOrigin && parsedImageUrl?.protocol !== "https:") {
    return limited(new NextResponse("Forbidden: Unsafe image URL", { status: 403, headers: PRIVATE_HEADERS }));
  }

  if (isMangaDexReader) {
    const headers = { "Cache-Control": "private, no-store" };
    if (!scope) return limited(new NextResponse("Missing MangaDex reading scope", { status: 403, headers }));
    try {
      await assertMangaDexReadingAllowed(decodeMangaDexReadingScope(scope));
    } catch (error) {
      const status = SourceError.isSourceError(error) ? error.statusCode ?? 503 : 403;
      return limited(new NextResponse("MangaDex image unavailable", { status, headers }));
    }
  }

  if (activeImages >= MAX_ACTIVE_IMAGES) {
    return limited(new NextResponse("Image proxy busy", {
      status: 503,
      headers: { "Retry-After": "2", "Cache-Control": "no-store" },
    }));
  }

  activeImages++;
  const release = () => { activeImages--; };
  let streamOwnsSlot = false;
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15000)]);

  try {
    const response = await safeFetch(url, {
      headers: readerImageHeaders(referer),
      allowedOrigins: restrictOrigin && parsedImageUrl ? [parsedImageUrl.origin] : undefined,
      relay: !isMangaDexReader && !isMangaDexCover ? { enabled: true } : undefined,
      maxSize: MAX_IMAGE_SIZE,
      signal,
    });

    if (!response.ok) {
      await response.body?.cancel();
      const cacheBlockedPublicCover =
        !isPrivateResponse && (response.status === 403 || response.status === 404);
      const failureHeaders: Record<string, string> = cacheBlockedPublicCover
        ? {
            "Cache-Control": "public, max-age=300, s-maxage=300",
            "CDN-Cache-Control": "public, s-maxage=300",
          }
        : { "Cache-Control": "private, no-store" };
      return limited(new NextResponse("Failed to fetch image", {
        status: response.status,
        headers: failureHeaders,
      }));
    }

    const contentType = rasterImageContentType(response);
    if (!contentType) {
      await response.body?.cancel();
      return limited(new NextResponse("Invalid content type", {
        status: isMangaDexCover ? 502 : 400,
        headers: { "Cache-Control": "private, no-store" },
      }));
    }

    const responseHeaders = new Headers({
      "Content-Type": contentType,
      "Content-Security-Policy": "sandbox; default-src 'none'",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": isPrivateResponse
        ? "private, no-store"
        : "public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800",
    });
    if (chapter === "1" && !isMangaDexReader) {
      responseHeaders.set(SAFE_CHAPTER_IMAGE_HEADER, SAFE_CHAPTER_IMAGE_SCOPE);
    }
    if (!isPrivateResponse) {
      responseHeaders.set("CDN-Cache-Control", "public, s-maxage=86400, stale-while-revalidate=604800");
    }

    let body: ReadableStream<Uint8Array> | null = null;
    if (response.body) {
      const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
      void response.body.pipeTo(writable, { signal }).then(release, release);
      streamOwnsSlot = true;
      body = readable;
    }
    const imageResponse = new NextResponse(body, {
      status: 200,
      headers: responseHeaders,
    });
    return isPrivateResponse ? limited(imageResponse) : imageResponse;
  } catch (error) {
    if (error instanceof Error && error.message.includes("SECURITY_REJECTED")) {
      return limited(new NextResponse("Forbidden: Unsafe image URL", {
        status: 403,
        headers: { "Cache-Control": "private, no-store" },
      }));
    }
    logger.error("Image proxy error", { errorType: error instanceof Error ? error.name : "Unknown" });
    return limited(new NextResponse("Internal Server Error", {
      status: 500,
      headers: { "Cache-Control": "private, no-store" },
    }));
  } finally {
    if (!streamOwnsSlot) release();
  }
}

