import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "crypto";
import { env } from "@/env";
import { IMAGE_PROXY_VERSION } from "@/shared/lib/image-proxy-version";
import { encodeMangaDexReadingScope, mangaDexReadingScope } from "./sources/adapters/mangadex/reading-policy";
import type { ChapterPages, SourceReadOptions } from "@/shared/sources/source-types";
import { SourceError } from "./sources/error";
import { parseSafeOutboundUrl } from "./security/outbound-policy";

export function signChapterImages(
  chapter: ChapterPages, sourceId: string, mangaId: string, baseUrl: string | undefined,
  verifiedReadOptions: SourceReadOptions, session: string | undefined,
): ChapterPages {
  const restricted = verifiedReadOptions.hideNsfw === false;
  if (restricted && !session) {
    throw new SourceError("Sesi verifikasi usia diperlukan", { code: "CONTENT_RESTRICTED", sourceId, statusCode: 403 });
  }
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
      url: restricted && session
        ? sealRestrictedImage(secret, session, url, referer || baseUrl, scope)
        : signImageUrl(url, referer || baseUrl, scope, true),
    };
  });
  return { ...chapter, pages };
}

function restrictedImageKey(secret: string, session: string): Buffer {
  return createHmac("sha256", secret).update(`yomirra-restricted-image-v${IMAGE_PROXY_VERSION}:`).update(session).digest();
}

function sealRestrictedImage(secret: string, session: string, url: string, referer?: string, scope?: string): string {
  if (!url) return "";
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", restrictedImageKey(secret, session), nonce);
  const body = Buffer.concat([cipher.update(JSON.stringify([url, referer ?? null, scope ?? null]), "utf8"), cipher.final()]);
  const ticket = Buffer.concat([nonce, cipher.getAuthTag(), body]).toString("base64url");
  return `/api/proxy/image?${new URLSearchParams({ v: IMAGE_PROXY_VERSION, ticket })}`;
}

export function openRestrictedImage(ticket: string, session: string | undefined): { url: string; referer?: string; scope?: string } | null {
  if (!session || !env.IMAGE_PROXY_SECRET || !/^[A-Za-z0-9_-]+$/.test(ticket)) return null;
  try {
    const bytes = Buffer.from(ticket, "base64url");
    if (bytes.length <= 28) return null;
    const decipher = createDecipheriv("aes-256-gcm", restrictedImageKey(env.IMAGE_PROXY_SECRET, session), bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    const payload: unknown = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8"));
    if (!Array.isArray(payload) || payload.length !== 3) return null;
    const [url, referer, scope] = payload;
    if (typeof url !== "string" || !url || (referer !== null && typeof referer !== "string") ||
        (scope !== null && typeof scope !== "string")) return null;
    return { url, referer: referer ?? undefined, scope: scope ?? undefined };
  } catch {
    return null;
  }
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
