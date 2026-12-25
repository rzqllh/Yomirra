import { isRedisConfigured, isRedisCommandAllowed, redis } from "@/server/lib/cache/redis";
import { CACHE_TTL } from "@/server/lib/cache/redis-cache";
import { reserveOptionalService } from "@/server/lib/cache/optional-service-budget";
import { contentCacheKey, assertSourceAccess } from "@/server/lib/sources/content-access";
import { sourceManager } from "@/server/lib/sources/source-manager";
import { getDurableCoreSourceOverrides } from "@/server/lib/sources/admin-source-service";
import { cachedPublicChapterEvidence } from "@/server/lib/sources/cached-public-chapter-evidence";
import type { SourceReadOptions } from "@/shared/sources/source-types";
import type { QualityRefs } from "./quality.schema";

export function isQualityReadAvailable() {
  return isRedisConfigured && isRedisCommandAllowed();
}

export async function prepareQualityCacheRequests(refs: QualityRefs, options: SourceReadOptions) {
  const overrides = await getDurableCoreSourceOverrides();
  const builtin = sourceManager.getAllSources();
  return refs.flatMap(ref => {
    const source = builtin.find(s => s.id === ref.sourceId && !s.isDynamic && !s.isNsfw);
    if (!source || overrides[ref.sourceId]?.isEnabled === false) return [];
    try { assertSourceAccess(source, options); } catch { return []; }
    return [{ ref, keys: [contentCacheKey(source, "manga", ref.mangaId, options), contentCacheKey(source, "chapters", ref.mangaId, options)] }];
  });
}

export function reserveQualityRead() {
  return reserveOptionalService("sqs");
}

export async function readQualityEvidence(requests: Awaited<ReturnType<typeof prepareQualityCacheRequests>>) {
  // One bounded MGET for existing cache entries; no writes, probes or upstream fan-out.
  const rows = await redis.mget(...requests.flatMap(r => r.keys));
  return requests.map(({ ref }, i) => ({
    ref,
    evidence: cachedPublicChapterEvidence(ref.mangaId, rows[i * 2], rows[i * 2 + 1], Date.now(), CACHE_TTL.DETAIL, CACHE_TTL.CHAPTERS),
  }));
}
