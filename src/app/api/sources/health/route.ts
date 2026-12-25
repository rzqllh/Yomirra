import { after, NextResponse } from "next/server";
import { ensureRedisReady, isRedisConfigured, isRedisCommandAllowed, redis } from "@/server/lib/cache/redis";
import { sourceHealthStore } from "@/server/lib/sources/health/health-store";
import {
  toPublicSourceHealth,
  createUnknownPublicSourceHealth,
  type PublicSourceHealth,
} from "@/server/lib/sources/health/public-health";
import {
  triggerBackgroundProbe,
  SOURCE_HEALTH_CACHE_KEY,
  getInMemoryCachedPayload,
  isInMemoryHealthPayloadFresh,
  hasStaleListingEvidence,
  type CachedHealthPayload,
} from "@/server/lib/sources/health/background-probe";
import { getRuntimeSources } from "@/server/lib/sources/runtime-sources";
import { getAllSourceMetadata } from "@/shared/sources/source-registry";
import { logger } from "@/server/config/logger";
import { isRecentEvidence, LISTING_FRESHNESS_MS } from "@/server/lib/sources/health/health-evidence";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const LOCAL_HEALTH_TTL_MS = 10_000;
let lastPayload: { value: CachedHealthPayload; expiresAt: number } | undefined;
let inFlight: Promise<CachedHealthPayload> | undefined;

function withCacheState(
  payload: CachedHealthPayload,
  cached: boolean,
  stale: boolean = false
): CachedHealthPayload {
  return {
    ...payload,
    meta: {
      ...payload.meta,
      cached,
      stale,
    },
  };
}

async function loadHealthPayload(): Promise<CachedHealthPayload> {
  // Fresh process-local data avoids a Redis read on every dashboard request.
  const freshLocal = getInMemoryCachedPayload();
  if (freshLocal && isInMemoryHealthPayloadFresh()) return withCacheState(freshLocal, true, false);

  // 1. Try Redis cache first
  if (isRedisConfigured && isRedisCommandAllowed()) {
    try {
      await ensureRedisReady?.();
      const cached = await redis.get(SOURCE_HEALTH_CACHE_KEY);
      if (cached) {
        const payload = JSON.parse(cached) as CachedHealthPayload;
        // A cached response can contain observations older than its own TTL.
        // Reuse the existing mutex and retry cadence; never run an unlocked probe.
        if (hasStaleListingEvidence(payload)) {
          await triggerBackgroundProbe((task) => after(() => task));
        }
        return withCacheState(payload, true, false);
      }
    } catch (error) {
      logger.warn("Redis get failed in sources health route", { error });
    }
  }

  // 2. Check in-memory cache
  const inMemoryCached = getInMemoryCachedPayload();
  if (inMemoryCached) {
    await triggerBackgroundProbe((task) => after(() => task));
    return withCacheState(inMemoryCached, true, true);
  }

  // 3. Cache miss: Non-blocking response using stored snapshots and rolling stats
  const runtimeSources = await getRuntimeSources().catch(() => getAllSourceMetadata());
  const knownSourceIds = runtimeSources.map((s) => s.id);
  const existingSnapshots = await sourceHealthStore.getAllSnapshots(knownSourceIds);

  const data: Record<string, PublicSourceHealth> = {};
  let latestCheckedAt = "";

  const snapshotSourceIds = runtimeSources
    .filter((source) => Boolean(existingSnapshots[source.id.toLowerCase().trim()]))
    .map((source) => source.id);
  const allStats = snapshotSourceIds.length > 0
    ? await sourceHealthStore.getAllRollingStats(snapshotSourceIds)
    : {};

  for (const source of runtimeSources) {
    const normalizedId = source.id.toLowerCase().trim();
    const snapshot = existingSnapshots[normalizedId];
    if (snapshot) {
      data[source.id] = toPublicSourceHealth(snapshot, allStats[normalizedId]);
      if (!latestCheckedAt || snapshot.lastCheckedAt > latestCheckedAt) {
        latestCheckedAt = snapshot.lastCheckedAt;
      }
    } else {
      data[source.id] = createUnknownPublicSourceHealth(source.id);
    }
  }

  const payload: CachedHealthPayload = {
    data,
    meta: {
      cached: false,
      stale: true,
      checkedAt: latestCheckedAt || new Date().toISOString(),
      probeType: "functional",
    },
  };

  // Trigger background probe asynchronously without blocking
  await triggerBackgroundProbe((task) => after(() => task));

  return payload;
}

function healthJsonResponse(payload: CachedHealthPayload): NextResponse {
  const data: Record<string, PublicSourceHealth> = Object.fromEntries(
    Object.entries(payload.data).map(([id, item]): [string, PublicSourceHealth] => {
    const evidence = item.evidence;
    if (!evidence) return [id, item];
    const listingFresh = evidence.listingFresh && isRecentEvidence(
      evidence.checkedAt ?? item.checkedAt, LISTING_FRESHNESS_MS
    );
    const cacheOnly = evidence.origin !== "none" && payload.meta.cached && (payload.meta.stale || !listingFresh);
    const definitive = evidence.status === "Disabled" || evidence.status === "Not configured";
    return [id, {
      ...item,
      evidence: {
        ...evidence,
        listingFresh: listingFresh && !cacheOnly,
        ...(definitive ? {} : cacheOnly ? { status: "Cache-only" }
          : evidence.origin !== "none" && !listingFresh ? { status: "Stale" } : {}),
        delivery: payload.meta.cached ? "response-cache" : "stored-observation",
      },
    }];
  }));
  const response = NextResponse.json({ ...payload, data });
  const isEmptyUncachedMiss =
    Boolean(payload.meta.stale) &&
    payload.meta.cached === false &&
    Object.keys(payload.data).length === 0;

  if (isEmptyUncachedMiss) {
    response.headers.set("Cache-Control", "private, no-store");
  } else if (payload.meta.stale || Object.values(data).some(item => item.evidence?.origin === "upstream-probe" && !item.evidence.listingFresh)) {
    response.headers.set("Cache-Control", "public, max-age=15, s-maxage=30");
    response.headers.set("CDN-Cache-Control", "public, s-maxage=30");
  } else {
    response.headers.set("Cache-Control", "public, max-age=30, s-maxage=120, stale-while-revalidate=600");
    response.headers.set("CDN-Cache-Control", "public, s-maxage=120, stale-while-revalidate=600");
  }
  return response;
}

export async function GET() {
  if (lastPayload && lastPayload.expiresAt > Date.now()) {
    return healthJsonResponse(lastPayload.value);
  }
  try {
    inFlight ??= loadHealthPayload().then((value) => {
      lastPayload = { value, expiresAt: Date.now() + LOCAL_HEALTH_TTL_MS };
      return value;
    }).finally(() => { inFlight = undefined; });
    return healthJsonResponse(await inFlight);
  } catch (error) {
    logger.error("Failed to build non-blocking source health payload", { error });
    return NextResponse.json(
      { error: "Failed to retrieve source health" },
      { status: 500, headers: { "Cache-Control": "private, no-store" } }
    );
  }
}
