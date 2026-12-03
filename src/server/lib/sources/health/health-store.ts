import { isRedisConfigured, isRedisCommandAllowed, redis } from "@/server/lib/cache/redis";
import { logger } from "@/shared/logger";
import type {
  SourceHealthSnapshot,
  SourceHealthTransition,
  SourceHealthStatus,
  SourceProbeSample,
  SourceRollingStats,
} from "./types";

const SNAPSHOT_KEY_PREFIX = "yomirra:health:snapshot:";
const SNAPSHOT_TTL_SECONDS = 604800; // 7 days
const HISTORY_KEY_PREFIX = "yomirra:health:history:";
const MAX_HISTORY_SAMPLES = 50;
const HISTORY_TTL_SECONDS = 604800; // 7 days (covers 24h rolling window safely)

type TransitionListener = (transition: SourceHealthTransition) => void | Promise<void>;

export class SourceHealthStore {
  private memorySnapshots = new Map<string, SourceHealthSnapshot>();
  private memoryHistory = new Map<string, SourceProbeSample[]>();
  private listeners: TransitionListener[] = [];

  /**
   * Register a listener for source health transitions (e.g. for future Telegram Ops alerts).
   */
  onTransition(listener: TransitionListener): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    };
  }

  /**
   * Records a new health check result, calculates consecutive failure count,
   * detects status transitions (including SOURCE_RECOVERED), and updates the store.
   */
  async recordSnapshot(newSnapshot: SourceHealthSnapshot): Promise<SourceHealthTransition | null> {
    const sourceId = newSnapshot.sourceId.toLowerCase().trim();
    const prev = await this.getSnapshot(sourceId);

    if (prev && newSnapshot.lastCheckedAt < prev.lastCheckedAt) return null;
    const now = new Date().toISOString();
    let consecutiveFailures = 0;
    let lastSuccessAt = prev?.lastSuccessAt ?? null;
    let lastFailureAt = prev?.lastFailureAt ?? null;

    // A failed probe awaiting confirmation is DEGRADED but not successful.
    const isSuccessfulProbe = newSnapshot.status === "HEALTHY"
      || (newSnapshot.status === "DEGRADED" && !newSnapshot.lastFailureCode);
    if (isSuccessfulProbe) {
      consecutiveFailures = 0;
      lastSuccessAt = now;
    } else if (newSnapshot.status === "UNKNOWN" || newSnapshot.status === "RATE_LIMITED") {
      // Neither an inconclusive sample nor a throttle proves an outage.
      consecutiveFailures = 0;
      lastFailureAt = now;
    } else {
      consecutiveFailures = (prev?.consecutiveFailures ?? 0) + 1;
      lastFailureAt = now;
    }

    const updatedSnapshot: SourceHealthSnapshot = {
      ...newSnapshot,
      consecutiveFailures,
      lastSuccessAt,
      lastFailureAt,
    };

    // Save in memory
    this.memorySnapshots.set(sourceId, updatedSnapshot);

    // Record probe sample in rolling history
    const sample: SourceProbeSample = {
      sourceId,
      timestamp: Date.now(),
      latencyMs: newSnapshot.latencyMs,
      status: newSnapshot.status,
      stage: newSnapshot.stage,
      probeType: newSnapshot.metadata?.probeType ?? "lightweight",
      errorCode: newSnapshot.lastFailureCode,
    };

    const existingHistory = this.memoryHistory.get(sourceId) || [];
    const updatedHistory = [sample, ...existingHistory].slice(0, MAX_HISTORY_SAMPLES);
    this.memoryHistory.set(sourceId, updatedHistory);

    // Persist snapshot and rolling sample in one Redis pipeline roundtrip when available
    if (isRedisConfigured && isRedisCommandAllowed()) {
      const snapshotKey = `${SNAPSHOT_KEY_PREFIX}${sourceId}`;
      const historyKey = `${HISTORY_KEY_PREFIX}${sourceId}`;
      const serializedSnapshot = JSON.stringify(updatedSnapshot);
      const serializedSample = JSON.stringify(sample);
      try {
        if (typeof redis.pipeline === "function") {
          const pipeline = redis.pipeline();
          pipeline.setex(snapshotKey, SNAPSHOT_TTL_SECONDS, serializedSnapshot);
          pipeline.lpush(historyKey, serializedSample);
          pipeline.ltrim(historyKey, 0, MAX_HISTORY_SAMPLES - 1);
          pipeline.expire(historyKey, HISTORY_TTL_SECONDS);
          const results = await pipeline.exec();
          const failed = results?.find(([err]) => Boolean(err));
          if (failed?.[0]) throw failed[0];
        } else {
          await redis.setex(snapshotKey, SNAPSHOT_TTL_SECONDS, serializedSnapshot);
          await redis.lpush(historyKey, serializedSample);
          await redis.ltrim(historyKey, 0, MAX_HISTORY_SAMPLES - 1);
          await redis.expire(historyKey, HISTORY_TTL_SECONDS);
        }
      } catch (err) {
        logger.warn("Failed to persist source health snapshot and history to Redis", { sourceId, error: err });
      }
    }


    // Detect state transition
    let transition: SourceHealthTransition | null = null;
    const previousStatus: SourceHealthStatus = prev?.status ?? "UNKNOWN";
    const currentStatus = updatedSnapshot.status;

    if (previousStatus !== currentStatus) {
      let event: SourceHealthTransition["event"] = "STATUS_CHANGED";
      if ((previousStatus === "BROKEN" || previousStatus === "DEGRADED") && currentStatus === "HEALTHY") {
        event = "SOURCE_RECOVERED";
      } else if (currentStatus === "BROKEN") {
        event = "SOURCE_BROKEN";
      } else if (currentStatus === "DEGRADED") {
        event = "SOURCE_DEGRADED";
      }

      transition = {
        sourceId,
        previousStatus,
        currentStatus,
        event,
        snapshot: updatedSnapshot,
        timestamp: now,
      };

      // Notify listeners asynchronously
      for (const listener of this.listeners) {
        try {
          await listener(transition);
        } catch (err) {
          logger.error("Error executing health transition listener", { sourceId, error: err });
        }
      }
    }

    return transition;
  }

  async getSnapshot(sourceId: string): Promise<SourceHealthSnapshot | null> {
    const normalizedId = sourceId.toLowerCase().trim();

    if (isRedisConfigured && isRedisCommandAllowed()) {
      try {
        const raw = await redis.get(`${SNAPSHOT_KEY_PREFIX}${normalizedId}`);
        if (raw) {
          const persisted = (typeof raw === "string" ? JSON.parse(raw) : raw) as SourceHealthSnapshot;
          const memory = this.memorySnapshots.get(normalizedId);
          return memory && memory.lastCheckedAt > persisted.lastCheckedAt ? memory : persisted;
        }
      } catch {
        // fallback to memory
      }
    }

    return this.memorySnapshots.get(normalizedId) || null;
  }

  async getAllSnapshots(knownSourceIds?: string[]): Promise<Record<string, SourceHealthSnapshot>> {
    const result: Record<string, SourceHealthSnapshot> = Object.create(null);
    for (const [id, snap] of this.memorySnapshots.entries()) {
      result[id] = snap;
    }

    const sourceIds = knownSourceIds?.map((id) => id.toLowerCase().trim());
    if (isRedisConfigured && isRedisCommandAllowed() && sourceIds?.length) {
      try {
        const raw = await redis.mget(sourceIds.map((id) => `${SNAPSHOT_KEY_PREFIX}${id}`));
        for (const [index, value] of raw.entries()) {
          if (!value) continue;
          try {
            const snapshot = (typeof value==="string"?JSON.parse(value):value) as SourceHealthSnapshot;
            const id = sourceIds[index];
            if (!result[id] || snapshot.lastCheckedAt > result[id].lastCheckedAt) {
              result[id] = snapshot;
            }
          } catch {
            // A malformed snapshot must not hide the remaining sources.
          }
        }
      } catch {
        // Preserve in-memory snapshots while Redis is unavailable.
      }
    }

    return result;
  }

  private parseSamples(rawItems: unknown): SourceProbeSample[] {
    if (!Array.isArray(rawItems) || rawItems.length === 0) return [];
    const samples: SourceProbeSample[] = [];
    for (const item of rawItems) {
      if (!item) continue;
      try {
        samples.push((typeof item === "string" ? JSON.parse(item) : item) as SourceProbeSample);
      } catch {
        // Ignore malformed probe entries rather than failing stats for the whole source.
      }
    }
    return samples;
  }

  private computeRollingStats(
    normalizedId: string,
    samples: SourceProbeSample[],
    windowHours: number,
  ): SourceRollingStats {
    const now = Date.now();
    const windowStart = now - windowHours * 60 * 60 * 1000;
    const validSamples = samples.filter(
      (s) => s.timestamp >= windowStart && s.timestamp <= now && s.status !== "UNKNOWN" && s.status !== "RATE_LIMITED"
    );

    const totalSamples = validSamples.length;
    const hasSufficientData = totalSamples >= 3;
    const successfulSamples = validSamples.filter((s) =>
      s.status === "HEALTHY" || (s.status === "DEGRADED" && !s.errorCode)
    ).length;

    const successRate =
      hasSufficientData && totalSamples > 0
        ? `${((successfulSamples / totalSamples) * 100).toFixed(1)}%`
        : "-";

    // Calculate p95 latency from valid successful samples
    const successfulLatencies = validSamples
      .filter((s) => (s.status === "HEALTHY" || (s.status === "DEGRADED" && !s.errorCode)) && s.latencyMs > 0)
      .map((s) => s.latencyMs)
      .sort((a, b) => a - b);

    let p95LatencyMs: number | null = null;
    let p95Latency = "-";

    if (hasSufficientData && successfulLatencies.length > 0) {
      const p95Index = Math.ceil(0.95 * successfulLatencies.length) - 1;
      p95LatencyMs = successfulLatencies[Math.max(0, p95Index)];
      p95Latency = `${p95LatencyMs}ms`;
    }

    const lastCheckedAt = validSamples[0] ? new Date(validSamples[0].timestamp).toISOString() : null;

    return {
      sourceId: normalizedId,
      totalSamples,
      successfulSamples,
      successRate,
      p95LatencyMs,
      p95Latency,
      lastCheckedAt,
      hasSufficientData,
    };
  }

  async getRollingStats(sourceId: string, windowHours: number = 24): Promise<SourceRollingStats> {
    const normalizedId = sourceId.toLowerCase().trim();
    let samples: SourceProbeSample[] = [];

    if (isRedisConfigured && isRedisCommandAllowed()) {
      try {
        const rawItems = await redis.lrange(`${HISTORY_KEY_PREFIX}${normalizedId}`, 0, MAX_HISTORY_SAMPLES - 1);
        samples = this.parseSamples(rawItems);
      } catch (err) {
        logger.warn("Failed to read source health history from Redis, falling back to memory", {
          sourceId: normalizedId,
          error: err,
        });
      }
    }

    if (samples.length === 0) {
      samples = this.memoryHistory.get(normalizedId) || [];
    }

    return this.computeRollingStats(normalizedId, samples, windowHours);
  }

  async getAllRollingStats(
    sourceIds: string[],
    windowHours: number = 24,
  ): Promise<Record<string, SourceRollingStats>> {
    const normalizedIds = Array.from(new Set(sourceIds.map((id) => id.toLowerCase().trim()).filter(Boolean)));
    const result: Record<string, SourceRollingStats> = Object.create(null);
    if (normalizedIds.length === 0) return result;

    const samplesBySource = new Map<string, SourceProbeSample[]>();
    if (isRedisConfigured && isRedisCommandAllowed() && typeof redis.pipeline === "function") {
      try {
        const pipeline = redis.pipeline();
        for (const id of normalizedIds) {
          pipeline.lrange(`${HISTORY_KEY_PREFIX}${id}`, 0, MAX_HISTORY_SAMPLES - 1);
        }
        const responses = await pipeline.exec();
        if (Array.isArray(responses)) {
          normalizedIds.forEach((id, index) => {
            const entry = responses[index];
            if (entry && !entry[0]) {
              const parsed = this.parseSamples(entry[1]);
              if (parsed.length > 0) samplesBySource.set(id, parsed);
            }
          });
        }
      } catch (err) {
        logger.warn("Failed to batch-read source health history from Redis, falling back to memory", {
          error: err,
        });
      }
    }

    for (const id of normalizedIds) {
      const samples = samplesBySource.get(id) ?? this.memoryHistory.get(id) ?? [];
      result[id] = this.computeRollingStats(id, samples, windowHours);
    }

    return result;
  }

  async clear(): Promise<void> {
    this.memorySnapshots.clear();
    this.memoryHistory.clear();
  }
}

export const sourceHealthStore = new SourceHealthStore();
