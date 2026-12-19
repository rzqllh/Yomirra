import { z } from "zod";

/**
 * Relational schema for canonical series and their cross-source mappings.
 * SQLite/Turso DDL matches ARCHITECTURE.md Section 4.1 with JSONB columns
 * mapped to TEXT JSON payloads per the plan's portability note.
 */

export const CANONICAL_SERIES_TABLE = "canonical_series";
export const SOURCE_MAPPINGS_TABLE = "source_mappings";

export const CANONICAL_SERIES_TABLE_SQL = `CREATE TABLE IF NOT EXISTS canonical_series (
  canonical_id TEXT PRIMARY KEY,
  primary_title TEXT NOT NULL,
  alt_titles TEXT NOT NULL DEFAULT '[]',
  format TEXT NOT NULL DEFAULT 'manga',
  author TEXT,
  status TEXT,
  cover_url TEXT,
  cleaned_synopsis TEXT,
  vibe_tags TEXT NOT NULL DEFAULT '[]',
  reader_radar TEXT,
  pacing_heatmap TEXT,
  novel_bridge TEXT,
  anime_adaptation TEXT,
  franchise_id TEXT,
  franchise_order INTEGER,
  enrichment_version INTEGER NOT NULL DEFAULT 0,
  enriched_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`;

export const CANONICAL_SERIES_INDEX_SQL = `CREATE INDEX IF NOT EXISTS idx_canonical_franchise
  ON canonical_series (franchise_id) WHERE franchise_id IS NOT NULL`;

export const CANONICAL_SERIES_ENRICHMENT_INDEX_SQL = `CREATE INDEX IF NOT EXISTS idx_canonical_unenriched
  ON canonical_series (enrichment_version, updated_at)`;

export const SOURCE_MAPPINGS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS source_mappings (
  id TEXT PRIMARY KEY,
  canonical_id TEXT NOT NULL REFERENCES canonical_series(canonical_id) ON DELETE CASCADE,
  source_id TEXT NOT NULL,
  source_slug TEXT NOT NULL,
  source_url TEXT NOT NULL,
  source_title TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'id',
  scanlator_group TEXT,
  latest_chapter_num REAL,
  chapter_timestamps TEXT NOT NULL DEFAULT '[]',
  match_confidence REAL NOT NULL DEFAULT 1.0,
  last_verified_at TEXT NOT NULL,
  UNIQUE (source_id, source_slug)
)`;

export const SOURCE_MAPPINGS_INDEX_SQL = `CREATE INDEX IF NOT EXISTS idx_source_mappings_canonical
  ON source_mappings (canonical_id)`;

export const CANONICAL_SCHEMA_SQL = [
  CANONICAL_SERIES_TABLE_SQL,
  CANONICAL_SERIES_INDEX_SQL,
  CANONICAL_SERIES_ENRICHMENT_INDEX_SQL,
  SOURCE_MAPPINGS_TABLE_SQL,
  SOURCE_MAPPINGS_INDEX_SQL,
].join(";\n") + ";";

export const CANONICAL_SCHEMA_STATEMENTS = [
  CANONICAL_SERIES_TABLE_SQL,
  CANONICAL_SERIES_INDEX_SQL,
  CANONICAL_SERIES_ENRICHMENT_INDEX_SQL,
  SOURCE_MAPPINGS_TABLE_SQL,
  SOURCE_MAPPINGS_INDEX_SQL,
] as const;

export const canonicalFormatSchema = z.enum(["manga", "manhwa", "manhua", "comic"]);
export const canonicalStatusSchema = z.enum(["ongoing", "completed", "hiatus"]);
const shortTag = z.string().trim().min(1).max(48);
const titleText = z.string().trim().min(1).max(300);
const isoText = z.string().trim().min(1).max(40);

export const canonicalSeriesSchema = z.strictObject({
  canonicalId: z.string().trim().min(1).max(160),
  primaryTitle: titleText,
  altTitles: z.array(titleText).max(80).default([]),
  format: canonicalFormatSchema.default("manga"),
  author: z.string().trim().max(200).nullable().optional(),
  status: canonicalStatusSchema.nullable().optional(),
  coverUrl: z.string().trim().max(2048).nullable().optional(),
  cleanedSynopsis: z.string().max(4000).nullable().optional(),
  vibeTags: z.array(shortTag).max(30).default([]),
  readerRadar: z.unknown().nullable().optional(),
  pacingHeatmap: z.unknown().nullable().optional(),
  novelBridge: z.unknown().nullable().optional(),
  animeAdaptation: z.unknown().nullable().optional(),
  franchiseId: z.string().trim().max(160).nullable().optional(),
  franchiseOrder: z.number().int().nullable().optional(),
  enrichmentVersion: z.number().int().min(0).default(0),
  enrichedAt: isoText.nullable().optional(),
  createdAt: isoText,
  updatedAt: isoText,
});

export type CanonicalSeries = z.infer<typeof canonicalSeriesSchema>;

export const sourceMappingSchema = z.strictObject({
  id: z.string().trim().min(1).max(200),
  canonicalId: z.string().trim().min(1).max(160),
  sourceId: z.string().trim().min(1).max(64),
  sourceSlug: z.string().trim().min(1).max(300),
  sourceUrl: z.string().trim().max(2048),
  sourceTitle: titleText,
  language: z.string().trim().min(1).max(24).default("id"),
  scanlatorGroup: z.string().trim().max(200).nullable().optional(),
  latestChapterNum: z.number().finite().nullable().optional(),
  chapterTimestamps: z.array(z.string().trim().min(1).max(64)).max(12).default([]),
  matchConfidence: z.number().min(0).max(1),
  lastVerifiedAt: isoText,
});

export type SourceMapping = z.infer<typeof sourceMappingSchema>;
