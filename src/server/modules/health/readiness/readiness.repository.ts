import { Command } from "ioredis";
import { ensureRedisReady, isRedisConfigured, isRedisCircuitOpen, isRedisCommandAllowed, isRedisReady, redis } from "@/server/lib/cache/redis";
import { sourceHealthStore } from "@/server/lib/sources/health/health-store";
import { toLivenessSourceHealth, type LivenessSourceHealth } from "@/server/lib/sources/health/public-health";

export type ReadinessSourceObservations = Record<string, LivenessSourceHealth>;

export function redisConfigured() { return isRedisConfigured; }
export function redisReady() { return isRedisReady(); }
export function redisCircuitOpen() { return isRedisCircuitOpen(); }
export function redisCommandAllowed() { return isRedisCommandAllowed(); }

export async function pingReadyRedis() {
  await ensureRedisReady();
  const ping = new Command("ping", [], { replyEncoding: "utf8" });
  ping.setTimeout(1_500);
  if (await redis.sendCommand(ping) !== "PONG") throw new Error("Unexpected Redis PING response");
}

export async function readRecentSourceObservations(maxAgeMs: number): Promise<ReadinessSourceObservations> {
  const snapshots = await sourceHealthStore.getAllSnapshots();
  const now = Date.now();
  return Object.fromEntries(
    Object.entries(snapshots)
      .filter(([, snapshot]) => {
        const checkedAt = Date.parse(snapshot.lastCheckedAt);
        return Number.isFinite(checkedAt) &&
          checkedAt <= now &&
          now - checkedAt <= maxAgeMs;
      })
      .map(([sourceId, snapshot]) => [sourceId, toLivenessSourceHealth(snapshot)])
  );
}
