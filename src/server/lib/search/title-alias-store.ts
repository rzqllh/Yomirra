import { createHash } from "node:crypto";
import { z } from "zod";
import { isRedisConfigured, redis } from "@/server/lib/cache/redis";
import { createTursoWriteClientFromEnv, type TursoPipelineClient } from "@/server/lib/metadata/turso-write";
import { logger } from "@/server/config/logger";

export const TITLE_ALIAS_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS title_alias_cache (
    query_hash TEXT PRIMARY KEY, normalized_query TEXT NOT NULL,
    resolved_titles TEXT NOT NULL DEFAULT '[]', canonical_ids TEXT NOT NULL DEFAULT '[]',
    resolution_type TEXT NOT NULL DEFAULT 'alias', hit_count INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL, last_hit_at TEXT NOT NULL, expires_at TEXT
  )`,
  "CREATE INDEX IF NOT EXISTS idx_alias_normalized ON title_alias_cache (normalized_query)",
] as const;

const aliasSchema = z.strictObject({
  queryHash: z.string().regex(/^[a-f0-9]{64}$/),
  normalizedQuery: z.string().min(1).max(1200),
  resolvedTitles: z.array(z.string().trim().min(1).max(300)).min(1).max(8),
  canonicalIds: z.array(z.string().min(1).max(160)).max(64),
  resolutionType: z.enum(["alias", "plot_detective"]),
  hitCount: z.number().int().positive(),
  createdAt: z.iso.datetime(), lastHitAt: z.iso.datetime(), expiresAt: z.iso.datetime().nullable(),
});
export type TitleAliasRecord = z.infer<typeof aliasSchema>;
export interface TitleAliasStore {
  hit(hash: string, at: string): Promise<TitleAliasRecord | null>;
  save(record: TitleAliasRecord): Promise<void>;
}

export function aliasQueryHash(normalizedQuery: string) {
  return createHash("sha256").update(normalizedQuery).digest("hex");
}

export class TursoTitleAliasStore implements TitleAliasStore {
  constructor(private readonly client: Pick<TursoPipelineClient, "query" | "execute">) {}

  async hit(hash: string, at: string) {
    const [row] = await this.client.query(
      `UPDATE title_alias_cache SET hit_count = hit_count + 1, last_hit_at = ?
       WHERE query_hash = ? AND resolution_type = 'alias' AND (expires_at IS NULL OR expires_at > ?)
       RETURNING query_hash, normalized_query, resolved_titles, canonical_ids, resolution_type,
                 hit_count, created_at, last_hit_at, expires_at`, [at, hash, at],
    );
    if (!row) return null;
    return aliasSchema.parse({
      queryHash: row[0], normalizedQuery: row[1], resolvedTitles: JSON.parse(String(row[2])),
      canonicalIds: JSON.parse(String(row[3])), resolutionType: row[4], hitCount: row[5],
      createdAt: row[6], lastHitAt: row[7], expiresAt: row[8],
    });
  }

  async save(record: TitleAliasRecord) {
    const r = aliasSchema.parse(record);
    await this.client.execute(
      `INSERT INTO title_alias_cache (query_hash, normalized_query, resolved_titles, canonical_ids,
        resolution_type, hit_count, created_at, last_hit_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(query_hash) DO UPDATE SET
         resolved_titles = excluded.resolved_titles, canonical_ids = excluded.canonical_ids,
         resolution_type = excluded.resolution_type, last_hit_at = excluded.last_hit_at,
         expires_at = excluded.expires_at, hit_count = title_alias_cache.hit_count + 1`,
      [r.queryHash, r.normalizedQuery, JSON.stringify(r.resolvedTitles), JSON.stringify(r.canonicalIds),
       r.resolutionType, r.hitCount, r.createdAt, r.lastHitAt, r.expiresAt],
    );
  }
}

interface AliasRedis {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<unknown>;
}

export class LocalTitleAliasStore implements TitleAliasStore {
  private readonly memory = new Map<string, TitleAliasRecord>();
  constructor(private readonly kv?: AliasRedis | null) {}

  async hit(hash: string, at: string) {
    let row = this.memory.get(hash);
    if (this.kv) {
      try {
        const raw = await this.kv.get("yomirra:title_alias_cache:" + hash);
        if (raw) row = aliasSchema.parse(JSON.parse(raw));
      } catch {
        logger.warn("Alias cache read unavailable");
      }
    }
    if (!row || row.queryHash !== hash || row.resolutionType !== "alias" || (row.expiresAt && row.expiresAt <= at)) return null;
    const updated = { ...row, hitCount: row.hitCount + 1, lastHitAt: at };
    await this.save(updated);
    return updated;
  }

  async save(record: TitleAliasRecord) {
    const row = aliasSchema.parse(record);
    this.memory.delete(row.queryHash);
    if (this.memory.size >= 1000) this.memory.delete(this.memory.keys().next().value!);
    this.memory.set(row.queryHash, row);
    if (this.kv) {
      try {
        await this.kv.set("yomirra:title_alias_cache:" + row.queryHash, JSON.stringify(row));
      } catch {
        logger.warn("Alias cache write unavailable");
      }
    }
  }
}

export function createTitleAliasStore(
  env: Record<string, string | undefined> = process.env, kv: AliasRedis | null = isRedisConfigured ? redis : null,
): TitleAliasStore {
  const client = createTursoWriteClientFromEnv(env);
  return client ? new TursoTitleAliasStore(client) : new LocalTitleAliasStore(kv);
}

let store: TitleAliasStore | undefined;
export function getTitleAliasStore() {
  return store ??= createTitleAliasStore();
}
