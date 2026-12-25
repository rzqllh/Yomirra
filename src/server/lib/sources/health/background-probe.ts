import { ensureRedisReady, isRedisConfigured, isRedisCircuitOpen, isRedisCommandAllowed, redis } from "@/server/lib/cache/redis";
import { probeAllSourcesHealth } from "./probe";
import { sourceHealthStore } from "./health-store";
import { toPublicSourceHealth, type PublicSourceHealth } from "./public-health";
import type { SourceRollingStats } from "./types";
import { logger } from "@/server/config/logger";
import { isRecentEvidence, LISTING_FRESHNESS_MS } from "./health-evidence";

export const SOURCE_HEALTH_CACHE_KEY = "yomirra:sources:health:v8";
const PROBE_RETRY_DELAY_MS = 120_000;
const TTL_SECONDS = LISTING_FRESHNESS_MS / 1000;
const PROBE_LOCK_KEY = "yomirra:lock:sources:health:probe";
const PROBE_LOCK_TTL_SECONDS = 120; // 2 minutes max
const RELEASE_LOCK_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

export interface HealthResponseMeta {
  cached: boolean;
  stale?: boolean;
  checkedAt: string;
  probeType: "functional";
}

export interface CachedHealthPayload {
  data: Record<string, PublicSourceHealth>;
  meta: HealthResponseMeta;
}

let nextProbeAttemptAt = 0;
let inMemoryLockToken: string | null = null;
let inMemoryCachedPayload: CachedHealthPayload | null = null;
let inMemoryPayloadExpiresAt = 0;

export function getInMemoryCachedPayload(): CachedHealthPayload | null {
  return inMemoryCachedPayload;
}

export function setInMemoryCachedPayload(payload: CachedHealthPayload | null): void {
  inMemoryCachedPayload = payload;
  inMemoryPayloadExpiresAt = payload ? Date.now() + TTL_SECONDS * 1000 : 0;
}

/** Cache insertion cannot make an expired upstream observation fresh again. */
export function hasStaleListingEvidence(payload: CachedHealthPayload): boolean {
  return Object.values(payload.data).some(item => {
    const evidence = item.evidence;
    return evidence?.origin === "upstream-probe" &&
      evidence.status !== "Disabled" && evidence.status !== "Not configured" &&
      (!evidence.listingFresh || !isRecentEvidence(evidence.checkedAt ?? item.checkedAt, LISTING_FRESHNESS_MS));
  });
}

export function isInMemoryHealthPayloadFresh(): boolean {
  return inMemoryCachedPayload !== null && Date.now() < inMemoryPayloadExpiresAt &&
    !hasStaleListingEvidence(inMemoryCachedPayload);
}

/**
 * Triggers functional source health probe in the background if atomic mutex is available.
 * Protected against thundering herd by atomic Redis SET NX with TTL and token ownership.
 */
export async function triggerBackgroundProbe(
  registerTask: (task: Promise<void>) => void = () => {},
): Promise<boolean> {
  const now = Date.now();
  if (isInMemoryHealthPayloadFresh() || now < nextProbeAttemptAt) return false;
  nextProbeAttemptAt = now + PROBE_RETRY_DELAY_MS;

  const token =
    typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random()}`;

  if (isRedisConfigured) {
    if (!isRedisCommandAllowed()) {
      return false;
    }
    try {
      await ensureRedisReady?.();
      const acquired = await redis.set(PROBE_LOCK_KEY, token, "EX", PROBE_LOCK_TTL_SECONDS, "NX");
      if (acquired !== "OK") {
        return false;
      }
    } catch (err) {
      if (!isRedisCircuitOpen()) {
        logger.warn("Redis error acquiring probe lock", { error: err });
      }
      return false;
    }
  } else {
    if (inMemoryLockToken) return false;
    inMemoryLockToken = token;
  }

  // Keep the running Promise attached to the request lifetime (via Next.js after)
  // when invoked from the route. Callers outside route handlers may omit it in tests.
  const work = (async () => {
    try {
      const snapshots = await probeAllSourcesHealth({ deep: false });
      const data: Record<string, PublicSourceHealth> = {};
      const sourceIds = Object.keys(snapshots);
      let allStats: Record<string, SourceRollingStats> = Object.create(null);

      if (sourceIds.length > 0 && (!isRedisConfigured || isRedisCommandAllowed())) {
        if (typeof sourceHealthStore.getAllRollingStats === "function") {
          allStats = await sourceHealthStore.getAllRollingStats(sourceIds);
        } else {
          for (const sourceId of sourceIds) {
            allStats[sourceId.toLowerCase().trim()] = await sourceHealthStore.getRollingStats(sourceId);
          }
        }
      }

      for (const [sourceId, snapshot] of Object.entries(snapshots)) {
        const stats = allStats[sourceId.toLowerCase().trim()];
        data[sourceId] = toPublicSourceHealth(snapshot, stats);
      }

      const checkedAt =
        Object.values(snapshots)
          .map((s) => s.lastCheckedAt)
          .sort()
          .at(-1) ?? new Date().toISOString();

      const freshPayload: CachedHealthPayload = {
        data,
        meta: {
          cached: true,
          stale: false,
          checkedAt,
          probeType: "functional",
        },
      };

      setInMemoryCachedPayload(freshPayload);

      if (isRedisConfigured && isRedisCommandAllowed()) {
        try {
          await redis.setex(SOURCE_HEALTH_CACHE_KEY, TTL_SECONDS, JSON.stringify(freshPayload));
        } catch (error) {
          logger.warn("Redis setex failed in background probe", { error });
        }
      }
    } catch (error) {
      logger.error("Background functional source health check failed", { error });
    } finally {
      if (isRedisConfigured && isRedisCommandAllowed()) {
        try {
          await redis.eval(RELEASE_LOCK_LUA, 1, PROBE_LOCK_KEY, token);
        } catch (err) {
          logger.warn("Failed to release Redis probe lock", { error: err });
        }
      } else if (!isRedisConfigured) {
        if (inMemoryLockToken === token) {
          inMemoryLockToken = null;
        }
      }
    }
  })().catch((err) => {
    logger.error("Unhandled error in background probe executor", { error: err });
  });
  registerTask(work);

  return true;
}
