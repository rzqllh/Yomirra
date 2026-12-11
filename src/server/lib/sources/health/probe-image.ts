import sharp from "sharp";
import { rasterImageContentType } from "@/shared/lib/raster-image";
import type { PageItem } from "@/shared/sources/source-types";
import { safeFetch } from "@/server/lib/security/outbound-policy";
import { SourceError } from "../error";

export async function decodeProbeImage(
  page: PageItem,
  sourceId: string,
  batchSignal?: AbortSignal,
): Promise<void> {
  const signal = AbortSignal.any([AbortSignal.timeout(6000), ...(batchSignal ? [batchSignal] : [])]);
  const headers: Record<string, string> = { Accept: "image/avif,image/webp,image/*" };
  if (page.referer) {
    const referer = new URL(page.referer);
    if (referer.protocol === "https:" && !referer.username && !referer.password) {
      headers.Referer = referer.href;
      headers.Origin = referer.origin;
    }
  }
  const response = await safeFetch(page.url.trim(), {
    headers,
    signal,
    maxSize: 15 * 1024 * 1024,
    maxRedirects: 2,
  });
  if (!response.ok || !rasterImageContentType(response)) {
    await response.body?.cancel();
    if (!response.ok) {
      throw SourceError.classify({ status: response.status, message: `HTTP ${response.status}` }, sourceId, "pages");
    }
    throw new SourceError("Reader response is not a supported raster image", { code: "SCHEMA_CHANGED", sourceId, stage: "pages" });
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  signal.throwIfAborted();
  try {
    const decoder = sharp(bytes, { limitInputPixels: 32_000_000, failOn: "warning" }).timeout({ seconds: 4 });
    const info = await decoder.metadata();
    if (!info.width || !info.height || !["jpeg", "png", "gif", "webp", "heif"].includes(info.format ?? "")) {
      throw new Error("Unsupported image");
    }
    await decoder.resize({ width: 128, withoutEnlargement: true }).png().toBuffer();
  } catch {
    throw new SourceError("Reader image could not be decoded", { code: "PARSER_BROKEN", sourceId, stage: "pages" });
  }
  signal.throwIfAborted();
}
