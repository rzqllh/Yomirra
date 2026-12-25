import type { AiTaskType } from "@/server/lib/ai/schemas";
import { logger } from "@/server/config/logger";
import { isRedisCommandAllowed, isRedisConfigured, redis } from "./redis";
import { AI_CACHE_TABLE_NAME } from "./ai-cache-schema.mjs";

export interface AiCacheEntryRecord {
  cacheKey: string;
  taskType: AiTaskType;
  payload: unknown;
  modelUsed: string;
  hitCount: number;
  createdAt: string;
  expiresAt: string;
}

export interface AiCacheStore {
  get(cacheKey: string): Promise<AiCacheEntryRecord | null>;
  set(record: AiCacheEntryRecord, ttlSeconds: number): Promise<void>;
  delete(cacheKey: string): Promise<void>;
}

const REDIS_CACHE_PREFIX = `yomirra:${AI_CACHE_TABLE_NAME}:`;

function isCacheRecord(value: unknown): value is AiCacheEntryRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.cacheKey === "string" &&
    typeof record.taskType === "string" &&
    typeof record.modelUsed === "string" &&
    typeof record.hitCount === "number" &&
    typeof record.createdAt === "string" &&
    typeof record.expiresAt === "string" &&
    "payload" in record
  );
}

/** Persistent shared L2 store backed by the repo's existing Redis KV layer. */
export class RedisAiCacheStore implements AiCacheStore {
  private redisKey(cacheKey: string): string {
    return `${REDIS_CACHE_PREFIX}${cacheKey}`;
  }

  async get(cacheKey: string): Promise<AiCacheEntryRecord | null> {
    if (!isRedisConfigured || !isRedisCommandAllowed()) return null;
    try {
      const raw = await redis.get(this.redisKey(cacheKey));
      if (!raw) return null;
      const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
      return isCacheRecord(parsed) ? parsed : null;
    } catch (error) {
      logger.warn("AI cache L2 read bypassed", {
        errorType: error instanceof Error ? error.name : "Unknown",
      });
      return null;
    }
  }

  async set(record: AiCacheEntryRecord, ttlSeconds: number): Promise<void> {
    if (!isRedisConfigured || !isRedisCommandAllowed()) return;
    try {
      await redis.set(
        this.redisKey(record.cacheKey),
        JSON.stringify(record),
        "EX",
        Math.max(1, Math.floor(ttlSeconds)),
      );
    } catch (error) {
      logger.warn("AI cache L2 write bypassed", {
        errorType: error instanceof Error ? error.name : "Unknown",
      });
    }
  }

  async delete(cacheKey: string): Promise<void> {
    if (!isRedisConfigured || !isRedisCommandAllowed()) return;
    try {
      await redis.del(this.redisKey(cacheKey));
    } catch {
      // Cache eviction must never fail a request.
    }
  }
}

interface MemoryEntry {
  record: AiCacheEntryRecord;
  expiresAtMs: number;
}

/** Isolated in-memory L2 store for tests and single-process fallback. */
export class MemoryAiCacheStore implements AiCacheStore {
  private readonly entries = new Map<string, MemoryEntry>();
  private readonly now: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.now = options.now ?? (() => Date.now());
  }

  async get(cacheKey: string): Promise<AiCacheEntryRecord | null> {
    const entry = this.entries.get(cacheKey);
    if (!entry) return null;
    if (this.now() >= entry.expiresAtMs) {
      this.entries.delete(cacheKey);
      return null;
    }
    return entry.record;
  }

  async set(record: AiCacheEntryRecord, ttlSeconds: number): Promise<void> {
    this.entries.set(record.cacheKey, {
      record,
      expiresAtMs: this.now() + ttlSeconds * 1000,
    });
  }

  async delete(cacheKey: string): Promise<void> {
    this.entries.delete(cacheKey);
  }

  size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
  }
}

export interface CacheManagerOptions {
  store?: AiCacheStore;
  l1MaxEntries?: number;
  l1TtlMs?: number;
  now?: () => number;
}

interface L1Entry {
  value: unknown;
  expiresAt: number;
}

const DEFAULT_L1_MAX_ENTRIES = 1000;
const DEFAULT_L1_TTL_MS = 10 * 60 * 1000;

export function createDefaultAiCacheStore(): AiCacheStore {
  if (process.env.NODE_ENV === "test") return new MemoryAiCacheStore();
  return new RedisAiCacheStore();
}

/**
 * L1 process LRU -> L2 persistent store. Each instance owns its own L1 map so
 * tests never share mutable cache state.
 */
export class CacheManager {
  private readonly l1 = new Map<string, L1Entry>();
  private readonly store: AiCacheStore;
  private readonly l1MaxEntries: number;
  private readonly l1TtlMs: number;
  private readonly now: () => number;

  constructor(options: CacheManagerOptions = {}) {
    this.store = options.store ?? createDefaultAiCacheStore();
    this.l1MaxEntries = Math.max(1, options.l1MaxEntries ?? DEFAULT_L1_MAX_ENTRIES);
    this.l1TtlMs = Math.max(1, options.l1TtlMs ?? DEFAULT_L1_TTL_MS);
    this.now = options.now ?? (() => Date.now());
  }

  private readL1<T>(key: string, parse: (value: unknown) => T | null): T | null {
    const entry = this.l1.get(key);
    if (!entry) return null;
    if (this.now() >= entry.expiresAt) {
      this.l1.delete(key);
      return null;
    }
    this.l1.delete(key);
    this.l1.set(key, entry);
    const parsed = parse(entry.value);
    if (parsed === null) {
      this.l1.delete(key);
      return null;
    }
    return parsed;
  }

  private writeL1(key: string, value: unknown, expiresAt: number): void {
    const boundedExpiry = Math.min(expiresAt, this.now() + this.l1TtlMs);
    this.l1.delete(key);
    this.l1.set(key, { value, expiresAt: boundedExpiry });
    while (this.l1.size > this.l1MaxEntries) {
      const oldest = this.l1.keys().next().value;
      if (oldest === undefined) break;
      this.l1.delete(oldest);
    }
  }

  async get<T>(key: string, parse?: (value: unknown) => T | null): Promise<T | null> {
    const validator = parse ?? ((value: unknown) => value as T);
    const fromL1 = this.readL1(key, validator);
    if (fromL1 !== null) return fromL1;

    let record: AiCacheEntryRecord | null = null;
    try {
      record = await this.store.get(key);
    } catch {
      record = null;
    }
    if (!record) return null;

    const recordExpiry = Date.parse(record.expiresAt);
    if (!Number.isFinite(recordExpiry) || this.now() >= recordExpiry) {
      await this.safeDelete(key);
      return null;
    }

    const parsed = validator(record.payload);
    if (parsed === null) {
      await this.safeDelete(key);
      return null;
    }

    this.writeL1(key, record.payload, recordExpiry);
    return parsed;
  }

  async set<T>(
    key: string,
    taskType: AiTaskType,
    data: T,
    ttlSeconds: number,
    modelUsed = "unknown",
  ): Promise<void> {
    const safeTtl = Math.max(1, Math.floor(ttlSeconds));
    const now = this.now();
    const expiresAtMs = now + safeTtl * 1000;
    this.writeL1(key, data, expiresAtMs);

    const record: AiCacheEntryRecord = {
      cacheKey: key,
      taskType,
      payload: data,
      modelUsed,
      hitCount: 1,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(expiresAtMs).toISOString(),
    };

    try {
      await this.store.set(record, safeTtl);
    } catch (error) {
      logger.warn("AI cache L2 write bypassed", {
        errorType: error instanceof Error ? error.name : "Unknown",
      });
    }
  }

  async delete(key: string): Promise<void> {
    this.l1.delete(key);
    await this.safeDelete(key);
  }

  clearL1(): void {
    this.l1.clear();
  }

  private async safeDelete(key: string): Promise<void> {
    try {
      await this.store.delete(key);
    } catch {
      // Eviction of a bad/expired cache entry is best-effort.
    }
  }
}
