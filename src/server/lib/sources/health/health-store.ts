import { ensureRedisReady, isRedisConfigured, isRedisCommandAllowed, redis } from "@/server/lib/cache/redis";
import { logger } from "@/server/config/logger";
import { hasReaderImageEvidence } from "./probe-coverage";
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
const RECORD_SNAPSHOT_LUA = `
local raw = redis.call("GET", KEYS[1])
if raw then
  local ok, previous = pcall(cjson.decode, raw)
  if ok and type(previous) == "table" and
    (previous.revision or previous.lastCheckedAt or "") ~= ARGV[1] then return 0 end
elseif ARGV[1] ~= "" then return 0 end
redis.call("SETEX", KEYS[1], ARGV[3], ARGV[2])
redis.call("LPUSH", KEYS[2], ARGV[4])
redis.call("LTRIM", KEYS[2], 0, ARGV[5])
redis.call("EXPIRE", KEYS[2], ARGV[6])
return 1
`;

type TransitionListener = (transition: SourceHealthTransition) => void | Promise<void>;

function isReaderStage(stage?: SourceHealthSnapshot["stage"]): boolean {
  return stage === "detail" || stage === "chapters" || stage === "pages";
}

export class SourceHealthStore {
  private memorySnapshots = new Map<string, SourceHealthSnapshot>();
  private memoryHistory = new Map<string, SourceProbeSample[]>();
  private listeners: TransitionListener[] = [];

  async recordProbe(snapshot: SourceHealthSnapshot, onTransition?: TransitionListener): Promise<SourceHealthSnapshot> {
    const transition = await this.recordSnapshot(snapshot);
    if (transition) await onTransition?.(transition);
    return this.memorySnapshots.get(snapshot.sourceId.toLowerCase().trim()) ??
      await this.getSnapshot(snapshot.sourceId) ?? snapshot;
  }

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
  async recordSnapshot(newSnapshot: SourceHealthSnapshot, attempt = 0): Promise<SourceHealthTransition | null> {
    const sourceId = newSnapshot.sourceId.toLowerCase().trim();
    let prev = await this.getSnapshot(sourceId, true);
    const atomicRedis = isRedisConfigured && isRedisCommandAllowed() && typeof redis.eval === "function";
    if (!atomicRedis) prev = this.memorySnapshots.get(sourceId) ?? prev;

    if (prev && newSnapshot.lastCheckedAt < prev.lastCheckedAt) return null;
    const now = new Date().toISOString();
    let consecutiveFailures = 0;
    let lastSuccessAt = prev?.lastSuccessAt ?? null;
    let lastFailureAt = prev?.lastFailureAt ?? null;

    // A failed probe awaiting confirmation is DEGRADED but not successful.
    const isSuccessfulProbe = newSnapshot.status === "HEALTHY"
      || (newSnapshot.status === "DEGRADED" && !newSnapshot.lastFailureCode);
    const decodedReader = hasReaderImageEvidence(newSnapshot);
    const readerFailurePending = Boolean(prev?.lastFailureCode && isReaderStage(prev.stage) &&
      (prev.status === "BROKEN" || prev.status === "DEGRADED" || prev.status === "DOMAIN_CHANGED"));
    const evidenceNotComparable = !isReaderStage(newSnapshot.stage) ||
      isSuccessfulProbe || newSnapshot.status === "RATE_LIMITED" || newSnapshot.status === "UNKNOWN";
    const retainReaderFailure = Boolean(prev && readerFailurePending && !decodedReader && evidenceNotComparable);
    if (retainReaderFailure) {
      consecutiveFailures = prev?.consecutiveFailures ?? 0;
    } else if (isSuccessfulProbe) {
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
      ...(retainReaderFailure && prev ? {
        status: prev.status,
        stage: prev.stage,
        lastFailureCode: prev.lastFailureCode,
        lastFailureHttpStatus: prev.lastFailureHttpStatus,
        errorMessage: prev.errorMessage,
      } : {}),
      consecutiveFailures,
      lastSuccessAt,
      lastFailureAt,
      lastReaderImageDecodedAt: decodedReader ? newSnapshot.lastCheckedAt : prev?.lastReaderImageDecodedAt,
      lastReaderProbeAt: newSnapshot.lastReaderProbeAt ?? prev?.lastReaderProbeAt,
      revision: crypto.randomUUID(),
    };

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

    // Compare and update together so overlapping serverless probes cannot drop an incident.
    if (isRedisConfigured && isRedisCommandAllowed()) {
      const snapshotKey = `${SNAPSHOT_KEY_PREFIX}${sourceId}`;
      const historyKey = `${HISTORY_KEY_PREFIX}${sourceId}`;
      const serializedSnapshot = JSON.stringify(updatedSnapshot);
      const serializedSample = JSON.stringify(sample);
      try {
        await ensureRedisReady?.();
        if (atomicRedis) {
          const saved = await redis.eval(
            RECORD_SNAPSHOT_LUA, 2, snapshotKey, historyKey,
            prev?.revision ?? prev?.lastCheckedAt ?? "",
            serializedSnapshot, SNAPSHOT_TTL_SECONDS,
            serializedSample, MAX_HISTORY_SAMPLES - 1, HISTORY_TTL_SECONDS,
          );
          if (Number(saved) !== 1) {
            if (attempt < 2) return this.recordSnapshot(newSnapshot, attempt + 1);
            return null;
          }
        } else if (typeof redis.pipeline === "function") {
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
        // Avoid emitting a recovery from state that could not be serialized
        // with another worker's update.
        if (atomicRedis) return null;
      }
    }

    this.memorySnapshots.set(sourceId, updatedSnapshot);
    const existingHistory = this.memoryHistory.get(sourceId) || [];
    this.memoryHistory.set(sourceId, [sample, ...existingHistory].slice(0, MAX_HISTORY_SAMPLES));

    // Detect state transition
    let transition: SourceHealthTransition | null = null;
    const previousStatus: SourceHealthStatus = prev?.status ?? "UNKNOWN";
    const currentStatus = updatedSnapshot.status;

    if (previousStatus !== currentStatus) {
      let event: SourceHealthTransition["event"] = "STATUS_CHANGED";
      if ((previousStatus === "BROKEN" || previousStatus === "DOMAIN_CHANGED") && isSuccessfulProbe && !retainReaderFailure) {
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

  async getSnapshot(sourceId: string, preferPersisted = false): Promise<SourceHealthSnapshot | null> {
    const normalizedId = sourceId.toLowerCase().trim();

    if (isRedisConfigured && isRedisCommandAllowed()) {
      try {
        await ensureRedisReady?.();
        const raw = await redis.get(`${SNAPSHOT_KEY_PREFIX}${normalizedId}`);
        if (raw) {
          const persisted = (typeof raw === "string" ? JSON.parse(raw) : raw) as SourceHealthSnapshot;
          const memory = this.memorySnapshots.get(normalizedId);
          return !preferPersisted && memory && memory.lastCheckedAt > persisted.lastCheckedAt ? memory : persisted;
        }
        if (preferPersisted) return null;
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
        await ensureRedisReady?.();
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
        await ensureRedisReady?.();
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
        await ensureRedisReady?.();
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
