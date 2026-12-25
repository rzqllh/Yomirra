import { createHmac, timingSafeEqual } from "crypto";
import { env } from "@/server/config/env";
import { IMAGE_PROXY_VERSION } from "@/shared/lib/image-proxy-version";
import { encodeMangaDexReadingScope, mangaDexReadingScope } from "./sources/adapters/mangadex/reading-policy";
import type { ChapterPages, SourceReadOptions } from "@/shared/sources/source-types";
import { parseSafeOutboundUrl } from "./security/outbound-policy";
import { SourceError } from "./sources/error";

export function signChapterImages(
  chapter: ChapterPages, sourceId: string, mangaId: string, baseUrl: string | undefined,
  ..._rest: [SourceReadOptions?]
): ChapterPages {
  void _rest;
  const secret = env.IMAGE_PROXY_SECRET;
  if (!secret) throw new Error("SECURITY_CONFIG_ERROR: IMAGE_PROXY_SECRET is required for chapter images");
  const scope = sourceId === "mangadex" ? encodeMangaDexReadingScope(
    mangaDexReadingScope(mangaId, chapter.chapterId, chapter.attribution?.scanlationGroups.map(group => group.id)),
  ) : undefined;
  const pages = chapter.pages.map(({ url, referer, ...page }) => {
    if (!url) return { ...page, url: "" };
    try {
      if (parseSafeOutboundUrl(url).protocol !== "https:") throw new Error("Expected HTTPS");
    } catch {
      throw new SourceError("URL gambar sumber tidak aman", {
        code: "IMAGE_CDN_FAILURE", sourceId, statusCode: 502,
      });
    }

    return {
      ...page,
      url: signImageUrl(url, referer || baseUrl, scope, true),
    };
  });
  return { ...chapter, pages };
}

export function signImageUrl(url: string, referer?: string, scope?: string, chapter = false): string {
  if (!url) return "";
  if (!env.IMAGE_PROXY_SECRET) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("SECURITY_CONFIG_ERROR: IMAGE_PROXY_SECRET is required in production");
    }
    return url;
  }

  const signature = imageSignature(env.IMAGE_PROXY_SECRET, url, referer, scope, chapter).toString("hex");

  const searchParams = new URLSearchParams();
  searchParams.set("v", IMAGE_PROXY_VERSION);
  searchParams.set("url", url);
  searchParams.set("sig", signature);
  if (referer) {
    searchParams.set("ref", referer);
  }
  if (scope) searchParams.set("scope", scope);
  if (chapter) searchParams.set("chapter", "1");

  return `/api/proxy/image?${searchParams.toString()}`;
}

const CORP_BLOCKED_COVER_HOST_RULES: ReadonlyArray<{ suffix: string; referer?: string }> = [
  { suffix: "asurascans.com" },
  { suffix: "cdnkomiku.xyz", referer: "https://01.komiku.asia/" },
];

function matchCoverProxyRule(url: string): { suffix: string; referer?: string } | null {
  if (!url || url.startsWith("/api/proxy/image")) return null;
  let parsed: URL;
  try {
    parsed = parseSafeOutboundUrl(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  const hostname = parsed.hostname.toLowerCase();
  return (
    CORP_BLOCKED_COVER_HOST_RULES.find(
      (rule) => hostname === rule.suffix || hostname.endsWith(`.${rule.suffix}`)
    ) ?? null
  );
}

export function coverRefererForUrl(url: string): string | undefined {
  return matchCoverProxyRule(url)?.referer;
}

export function shouldProxyCoverUrl(url: string): boolean {
  return matchCoverProxyRule(url) !== null;
}

export function signCoverUrlIfNeeded(url: string | undefined, referer?: string): string | undefined {
  if (!url) return url;
  const rule = matchCoverProxyRule(url);
  if (!rule || !env.IMAGE_PROXY_SECRET) return url;
  return signImageUrl(url, referer ?? rule.referer);
}

export function signItemCover<T extends { coverUrl?: string }>(item: T, referer?: string): T {
  const signed = signCoverUrlIfNeeded(item.coverUrl, referer);
  if (signed === item.coverUrl || !signed) return item;
  return { ...item, coverUrl: signed };
}

export function verifyImageUrl(url: string, signature: string, referer?: string, scope?: string, chapter = false): boolean {
  if (!url || signature.length !== 64 || /[^a-f0-9]/.test(signature) || !env.IMAGE_PROXY_SECRET) return false;

  return timingSafeEqual(Buffer.from(signature, "hex"), imageSignature(env.IMAGE_PROXY_SECRET, url, referer, scope, chapter));
}

function imageSignature(secret: string, url: string, referer: string | undefined, scope: string | undefined, chapter: boolean): Buffer {
  const purpose = chapter ? "yomirra-chapter-image" : "yomirra-image";
  return createHmac("sha256", secret)
    .update(JSON.stringify([`${purpose}-v${IMAGE_PROXY_VERSION}`, url, referer || null, scope ?? null]))
    .digest();
}
