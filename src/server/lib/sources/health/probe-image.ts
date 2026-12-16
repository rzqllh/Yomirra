import sharp from "sharp";
import { rasterImageContentType } from "@/shared/lib/raster-image";
import type { PageItem } from "@/shared/sources/source-types";
import { safeFetch } from "@/server/lib/security/outbound-policy";
import { MAX_IMAGE_SIZE, readerImageHeaders } from "@/server/lib/reader-image-request";
import { SourceError } from "../error";

export async function decodeProbeImage(
  page: PageItem,
  sourceId: string,
  batchSignal?: AbortSignal,
): Promise<void> {
  const signal = AbortSignal.any([AbortSignal.timeout(6000), ...(batchSignal ? [batchSignal] : [])]);
  const response = await safeFetch(page.url.trim(), {
    headers: readerImageHeaders(page.referer),
    allowedOrigins: [new URL(page.url).origin],
    relay: sourceId !== "mangadex" ? { enabled: true, sourceId } : undefined,
    signal,
    maxSize: MAX_IMAGE_SIZE,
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
