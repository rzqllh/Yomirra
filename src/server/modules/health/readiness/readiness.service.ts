import { logger } from "@/server/config/logger";
import { pingReadyRedis, readRecentSourceObservations, redisCircuitOpen, redisCommandAllowed, redisConfigured, redisReady, type ReadinessSourceObservations } from "./readiness.repository";

// Readiness checks must never initiate upstream provider requests. Source health
// is measured separately by /api/sources/health and stored by scheduled probes.
const MAX_SOURCE_SNAPSHOT_AGE_MS = 10 * 60 * 1000;
const REDIS_PROBE_INTERVAL_MS = 10_000;
type RedisProbeResult = "ok" | "slow" | "down";
let redisHealthCheck: Promise<RedisProbeResult> | undefined;
let lastRedisProbe: { status: RedisProbeResult; expiresAt: number } | undefined;

function checkRedisHealth(): Promise<RedisProbeResult> {
  if (lastRedisProbe && Date.now() < lastRedisProbe.expiresAt) {
    if (!redisReady()) {
      lastRedisProbe.status = "down";
    }
    return Promise.resolve(lastRedisProbe.status);
  }
  redisHealthCheck ??= (async () => {
    const start = Date.now();
    let status: RedisProbeResult;
    try {
      await pingReadyRedis();
      status = Date.now() - start > 1_000 ? "slow" : "ok";
    } catch (error) {
      status = "down";
      if (!redisCircuitOpen()) {
        logger.error("Redis health check failed", { error });
      }
    }
    lastRedisProbe = { status, expiresAt: Date.now() + REDIS_PROBE_INTERVAL_MS };
    return status;
  })().finally(() => { redisHealthCheck = undefined; });
  return redisHealthCheck;
}

export async function getReadiness() {
  let redisStatus: RedisProbeResult | "unconfigured" = "unconfigured";
  if (redisConfigured()) {
    if (redisCommandAllowed()) {
      redisStatus = await checkRedisHealth();
    } else {
      lastRedisProbe = undefined;
      redisStatus = "down";
    }
  }
  const isDegraded = redisStatus === "down" || redisStatus === "unconfigured";

  // Only in-process observations are read. Missing or stale observations are
  // omitted rather than presented as current health or triggering fresh probes.
  let sources: ReadinessSourceObservations = {};
  try {
    sources = await readRecentSourceObservations(MAX_SOURCE_SNAPSHOT_AGE_MS);
  } catch (error) {
    // Optional diagnostic data must not break readiness reporting.
    logger.warn("Recent source snapshots unavailable to readiness check", { error });
  }

  return {
    isDegraded,
    data: {
      status: isDegraded ? "degraded" : "ok",
      redis: redisStatus,
      sources,
      sourceObservations: "recent-snapshots-only",
      timestamp: new Date().toISOString(),
    },
  };
}
