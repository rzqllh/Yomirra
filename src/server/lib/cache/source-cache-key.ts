import { createHash } from "node:crypto";
import type { MangaSource, SourceMetadata } from "../../../shared/sources/source-types";

/**
 * Pure, side-effect-free Redis cache key builder for per-source adapter operations.
 * Safe to import from server runtime, unit tests, and Playwright E2E seeders.
 */
export function getSourceCacheKey(
  source: Pick<SourceMetadata, "id" | "baseUrl" | "version" | "isDynamic"> & Pick<MangaSource, "cacheFingerprint">,
  operation: string,
  params: string,
): string {
  if (source.cacheFingerprint) {
    return `source:dynamic:v2:${source.cacheFingerprint}:${operation}:${params}`;
  }
  if (source.isDynamic) {
    const raw = `${source.id}:${source.version || "0.0.0"}:${source.baseUrl || ""}`;
    const fingerprint = createHash("sha256").update(raw).digest("hex").substring(0, 12);
    return `source:dynamic:${fingerprint}:${source.id}:${operation}:${params}`;
  }
  // Hash origin for every built-in source so domain changes never reuse stale pages/referers across hosts.
  if (source.baseUrl) {
    const normalizedOrigin = source.baseUrl.trim().replace(/\/+$/, "");
    const originKey = createHash("sha256").update(normalizedOrigin).digest("hex").slice(0, 12);
    return `source:${source.id}:${operation}:${originKey}:${params}`;
  }
  return `source:${source.id}:${operation}:${params}`;
}
