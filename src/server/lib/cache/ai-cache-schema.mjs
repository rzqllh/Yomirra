/**
 * Relational mirror schema for the generic AI response cache (`ai_cache_entries`).
 * Uses the portable SQLite/Turso DDL dialect used by the catalog schema.
 */

export const AI_CACHE_TABLE_NAME = "ai_cache_entries";

export const AI_CACHE_ENTRIES_TABLE_SQL = `CREATE TABLE IF NOT EXISTS ai_cache_entries (
  cache_key TEXT PRIMARY KEY,
  task_type TEXT NOT NULL,
  payload TEXT NOT NULL,
  model_used TEXT NOT NULL,
  hit_count INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
)`;

export const AI_CACHE_ENTRIES_INDEX_SQL = `CREATE INDEX IF NOT EXISTS idx_ai_cache_expires
  ON ai_cache_entries (expires_at)`;

export const AI_CACHE_ENTRIES_SCHEMA_SQL = `${AI_CACHE_ENTRIES_TABLE_SQL};
${AI_CACHE_ENTRIES_INDEX_SQL};`;
