export const dynamic = "force-dynamic";
import { NextRequest, NextResponse } from "next/server";
import { ADULT_SESSION_COOKIE } from "@/server/lib/auth/admin-auth";
import { verifyImageUrl } from "@/server/lib/sign-proxy-url";
import { logger } from "@/shared/logger";
import { safeFetch } from "@/server/lib/security/outbound-policy";
import { applyRateLimitHeaders, checkRateLimitPolicy, createRateLimitRejection } from "@/server/lib/security/rate-limit";

import { rasterImageContentType } from "@/shared/lib/raster-image";
import { IMAGE_PROXY_VERSION } from "@/shared/lib/image-proxy-version";

const IMAGE_QUERY_KEYS = new Set(["v", "url", "sig", "ref", "retry"]);
const MAX_IMAGE_SIZE = 15 * 1024 * 1024;
const MAX_ACTIVE_IMAGES = 16;
let activeImages = 0;

const ALLOWED_DIRECT_CDN_HOSTS = new Set([
  "content.komiku.me",
  "cdnkomiku.xyz",
  "pic.desu.xxx",
  "amz-ch.desu.pics",
]);

export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  const keys = [...searchParams.keys()];
  const retry = searchParams.get("retry");
  if (keys.some((key) => !IMAGE_QUERY_KEYS.has(key)) || new Set(keys).size !== keys.length ||
      (retry !== null && retry !== "1" && retry !== "2" && retry !== "3")) {
    return new NextResponse("Invalid image proxy parameters", { status: 400 });
  }
  const url = searchParams.get("url");
  const signature = searchParams.get("sig");
  const referer = searchParams.get("ref") || undefined;

  if (!url || !signature) {
    return new NextResponse("Missing url or sig", { status: 400 });
  }

  // Verify HMAC signature to prevent SSRF before spending limiter capacity.
  if (searchParams.get("v") !== IMAGE_PROXY_VERSION || !verifyImageUrl(url, signature, referer)) {
    return new NextResponse("Forbidden: Invalid signature", { status: 403 });
  }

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
  const hasAdultCookie = Boolean(request.cookies?.has(ADULT_SESSION_COOKIE));
  const isPrivateResponse = isEphemeralHost || hasAdultCookie;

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
    const headers: Record<string, string> = {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
    };

    if (referer) {
      headers.Referer = referer;
      headers.Origin = new URL(referer).origin;
    }

    const response = await safeFetch(url, { 
      headers,
      maxSize: MAX_IMAGE_SIZE,
      signal,
    });

    if (!response.ok) {
      await response.body?.cancel();
      // If upstream anti-bot/Cloudflare blocks server-side fetch (403)
      // for verified direct CDN image hosts, redirect the browser directly to the signed CDN URL.
      if (response.status === 403) {
        try {
          const parsed = new URL(url);
          if (parsed.protocol === "https:" && ALLOWED_DIRECT_CDN_HOSTS.has(parsed.hostname)) {
            const redirect = NextResponse.redirect(url, 307);
            if (isPrivateResponse) {
              redirect.headers.set("Cache-Control", hasAdultCookie ? "private, no-store" : "private, max-age=300");
              return limited(redirect);
            }
            redirect.headers.set("Cache-Control", "public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800");
            redirect.headers.set("CDN-Cache-Control", "public, s-maxage=86400, stale-while-revalidate=604800");
            return redirect;
          }
        } catch {
          // ignore parsing error and fall through
        }
      }
      return limited(new NextResponse("Failed to fetch image", {
        status: response.status,
        headers: { "Cache-Control": "private, no-store" },
      }));
    }

    const contentType = rasterImageContentType(response);
    if (!contentType) {
      await response.body?.cancel();
      return limited(new NextResponse("Invalid content type", {
        status: 400,
        headers: { "Cache-Control": "private, no-store" },
      }));
    }

    const responseHeaders = new Headers({
      "Content-Type": contentType,
      "Content-Security-Policy": "sandbox; default-src 'none'",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": isPrivateResponse
        ? (hasAdultCookie ? "private, no-store" : "private, max-age=300")
        : "public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800",
    });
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

