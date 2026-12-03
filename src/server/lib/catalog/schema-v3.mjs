/**
 * Unified Catalog Schema v3 DDL and strict field-provenance helpers.
 * Safe for both standalone Node CLI scripts and runtime SQLite/Turso layers.
 */

import { normalizeTitle } from "../../../shared/lib/normalize-title.mjs";

export function serializeCatalogSearchText(title, aliases, authors) {
  return JSON.stringify({
    title: [normalizeTitle(title)],
    aliases: aliases.map(normalizeTitle),
    authors: authors.map(normalizeTitle),
  });
}

function readSearchArray(raw) {
  if (typeof raw !== "string") return [];
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((entry) => typeof entry === "string") : [];
  } catch {
    return raw.startsWith("[") ? [] : raw.split(",");
  }
}

export function backfillCatalogSearchText(db) {
  const select = db.prepare(`SELECT work_id, title, aliases_json, authors_json
    FROM works WHERE work_id > ? AND CASE WHEN json_valid(search_text_json)
      THEN json_type(search_text_json, '$.title') IS NOT 'array'
        OR json_type(search_text_json, '$.aliases') IS NOT 'array'
        OR json_type(search_text_json, '$.authors') IS NOT 'array' ELSE 1 END
    ORDER BY work_id LIMIT 500`);
  const update = db.prepare("UPDATE works SET search_text_json = ? WHERE work_id = ?");
  let after = "";
  db.exec("BEGIN");
  try {
    while (true) {
      const rows = select.all(after);
      if (!rows.length) break;
      for (const row of rows) {
        update.run(serializeCatalogSearchText(row.title, readSearchArray(row.aliases_json), readSearchArray(row.authors_json)), row.work_id);
      }
      after = rows.at(-1).work_id;
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export const SCHEMA_V3_VERSION = 3;

export const V3_TABLE_STATEMENTS = Object.freeze([
  `CREATE TABLE IF NOT EXISTS works (
    work_id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    external_id INTEGER,
    title TEXT NOT NULL,
    normalized_title TEXT NOT NULL,
    search_text_json TEXT,
    aliases_json TEXT NOT NULL,
    authors_json TEXT NOT NULL,
    format TEXT NOT NULL,
    status TEXT NOT NULL,
    content_rating TEXT NOT NULL,
    is_nsfw INTEGER NOT NULL,
    synopsis_verified TEXT,
    cover_url TEXT,
    popular_score REAL NOT NULL DEFAULT 0,
    chapter_count INTEGER NOT NULL DEFAULT 0,
    latest_chapter_num REAL,
    latest_chapter_at TEXT,
    taxonomy_known INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    snapshot_id TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS taxonomy_terms (
    term_id TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    category TEXT NOT NULL,
    aliases_json TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS work_taxonomy (
    work_id TEXT NOT NULL REFERENCES works(work_id) ON DELETE CASCADE,
    term_id TEXT NOT NULL REFERENCES taxonomy_terms(term_id) ON DELETE CASCADE,
    source_provenance TEXT NOT NULL DEFAULT 'canonical',
    PRIMARY KEY(work_id, term_id)
  ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS source_bindings (
    binding_id TEXT PRIMARY KEY,
    work_id TEXT NOT NULL REFERENCES works(work_id) ON DELETE CASCADE,
    source_id TEXT NOT NULL,
    source_manga_id TEXT NOT NULL,
    confidence TEXT NOT NULL,
    title_match_score REAL NOT NULL DEFAULT 0,
    last_synced_at TEXT,
    is_available INTEGER NOT NULL DEFAULT 1,
    UNIQUE(source_id, source_manga_id)
  )`,
  `CREATE TABLE IF NOT EXISTS chapters (
    chapter_pk TEXT PRIMARY KEY,
    work_id TEXT NOT NULL REFERENCES works(work_id) ON DELETE CASCADE,
    source_id TEXT NOT NULL,
    source_chapter_id TEXT NOT NULL,
    chapter_number REAL,
    chapter_label TEXT,
    language TEXT NOT NULL DEFAULT 'en',
    published_at TEXT,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS coverage_manifest (
    snapshot_id TEXT PRIMARY KEY,
    schema_version INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    source_sha256 TEXT,
    license TEXT NOT NULL,
    provider TEXT NOT NULL,
    works_count INTEGER NOT NULL,
    bindings_count INTEGER NOT NULL,
    chapters_count INTEGER NOT NULL,
    taxonomy_known_count INTEGER NOT NULL,
    verified_synopsis_count INTEGER NOT NULL,
    notes TEXT
  )`,
]);

export const V3_INDEX_STATEMENTS = Object.freeze([
  `CREATE INDEX IF NOT EXISTS idx_work_taxonomy_term_work ON work_taxonomy(term_id, work_id)`,
  `CREATE INDEX IF NOT EXISTS idx_works_browse ON works(format, status, is_nsfw, popular_score DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_works_normalized_title ON works(normalized_title)`,
  `CREATE INDEX IF NOT EXISTS idx_works_safe_popular ON works(is_nsfw, content_rating COLLATE NOCASE, popular_score DESC, work_id ASC)`,
  `CREATE INDEX IF NOT EXISTS idx_works_safe_latest ON works(is_nsfw, content_rating COLLATE NOCASE, latest_chapter_at DESC, popular_score DESC, work_id ASC)`,
  `CREATE INDEX IF NOT EXISTS idx_works_safe_title ON works(is_nsfw, content_rating COLLATE NOCASE, title COLLATE NOCASE ASC, popular_score DESC, work_id ASC)`,
  `CREATE INDEX IF NOT EXISTS idx_works_safe_facets ON works(is_nsfw, content_rating COLLATE NOCASE, taxonomy_known, format, status)`,
  `CREATE INDEX IF NOT EXISTS idx_source_bindings_work ON source_bindings(work_id)`,
  `CREATE INDEX IF NOT EXISTS idx_source_bindings_source_avail_work ON source_bindings(source_id COLLATE NOCASE, is_available, work_id)`,
  `CREATE INDEX IF NOT EXISTS idx_source_bindings_work_avail_conf ON source_bindings(work_id, is_available, confidence)`,
  `CREATE INDEX IF NOT EXISTS idx_chapters_work_num ON chapters(work_id, chapter_number DESC)`,
]);

export const V3_TABLES_SQL = `${V3_TABLE_STATEMENTS.join(";\n")};`;
export const V3_INDEXES_SQL = `${V3_INDEX_STATEMENTS.join(";\n")};`;
export const V3_SCHEMA_SQL = `${V3_TABLES_SQL}\n${V3_INDEXES_SQL}`;

const V3_ADDITIVE_WORK_COLUMNS = Object.freeze([
  { name: "search_text_json", ddl: "TEXT" },
  { name: "normalized_title", ddl: "TEXT NOT NULL DEFAULT ''" },
  { name: "aliases_json", ddl: "TEXT NOT NULL DEFAULT '[]'" },
  { name: "authors_json", ddl: "TEXT NOT NULL DEFAULT '[]'" },
  { name: "format", ddl: "TEXT NOT NULL DEFAULT 'unknown'" },
  { name: "status", ddl: "TEXT NOT NULL DEFAULT 'unknown'" },
  { name: "content_rating", ddl: "TEXT NOT NULL DEFAULT 'unknown'" },
  { name: "is_nsfw", ddl: "INTEGER NOT NULL DEFAULT 0" },
  { name: "popular_score", ddl: "REAL NOT NULL DEFAULT 0" },
  { name: "latest_chapter_at", ddl: "TEXT" },
  { name: "taxonomy_known", ddl: "INTEGER NOT NULL DEFAULT 0" },
]);

const V3_INDEX_SPECS = Object.freeze([
  {
    name: "idx_work_taxonomy_term_work",
    table: "work_taxonomy",
    requiredCols: ["term_id", "work_id"],
    sql: V3_INDEX_STATEMENTS[0],
  },
  {
    name: "idx_works_browse",
    table: "works",
    requiredCols: ["format", "status", "is_nsfw", "popular_score"],
    sql: V3_INDEX_STATEMENTS[1],
  },
  {
    name: "idx_works_normalized_title",
    table: "works",
    requiredCols: ["normalized_title"],
    sql: V3_INDEX_STATEMENTS[2],
  },
  {
    name: "idx_works_safe_popular",
    table: "works",
    requiredCols: ["is_nsfw", "content_rating", "popular_score", "work_id"],
    sql: V3_INDEX_STATEMENTS[3],
  },
  {
    name: "idx_works_safe_latest",
    table: "works",
    requiredCols: ["is_nsfw", "content_rating", "latest_chapter_at", "popular_score", "work_id"],
    sql: V3_INDEX_STATEMENTS[4],
  },
  {
    name: "idx_works_safe_title",
    table: "works",
    requiredCols: ["is_nsfw", "content_rating", "title", "popular_score", "work_id"],
    sql: V3_INDEX_STATEMENTS[5],
  },
  {
    name: "idx_works_safe_facets",
    table: "works",
    requiredCols: ["is_nsfw", "content_rating", "taxonomy_known", "format", "status"],
    sql: V3_INDEX_STATEMENTS[6],
  },
  {
    name: "idx_source_bindings_work",
    table: "source_bindings",
    requiredCols: ["work_id"],
    sql: V3_INDEX_STATEMENTS[7],
  },
  {
    name: "idx_source_bindings_source_avail_work",
    table: "source_bindings",
    requiredCols: ["source_id", "is_available", "work_id"],
    sql: V3_INDEX_STATEMENTS[8],
  },
  {
    name: "idx_source_bindings_work_avail_conf",
    table: "source_bindings",
    requiredCols: ["work_id", "is_available", "confidence"],
    sql: V3_INDEX_STATEMENTS[9],
  },
  {
    name: "idx_chapters_work_num",
    table: "chapters",
    requiredCols: ["work_id", "chapter_number"],
    sql: V3_INDEX_STATEMENTS[10],
  },
]);

/**
 * Compatible, idempotent additive migration for historical v3 SQLite databases.
 * Adds any missing indexed columns on `works` (using fail-closed defaults such as
 * `content_rating='unknown'` and `taxonomy_known=0`), backfills `normalized_title`
 * where empty, and ensures all applicable covering v3 indexes exist.
 */
export function migrateV3Schema(db, options = {}) {
  const { backfillNormalizedTitle = true } = options;
  const tables = new Set(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all()
      .map((r) => String(r.name)),
  );
  const existingIndexes = new Set(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type='index'")
      .all()
      .map((r) => String(r.name)),
  );

  const tableColumns = new Map();
  const readCols = (tableName) => {
    if (!tables.has(tableName)) return new Set();
    const cols = new Set(
      db
        .prepare(`PRAGMA table_info("${tableName}")`)
        .all()
        .map((r) => String(r.name)),
    );
    tableColumns.set(tableName, cols);
    return cols;
  };

  const addedColumns = [];
  let backfilledTitles = 0;
  const createdIndexes = [];

  if (tables.has("works")) {
    const workCols = readCols("works");
    for (const col of V3_ADDITIVE_WORK_COLUMNS) {
      if (!workCols.has(col.name)) {
        db.exec(`ALTER TABLE works ADD COLUMN "${col.name}" ${col.ddl};`);
        workCols.add(col.name);
        addedColumns.push(`works.${col.name}`);
      }
    }

    if (
      backfillNormalizedTitle &&
      workCols.has("normalized_title") &&
      workCols.has("title") &&
      workCols.has("work_id")
    ) {
      const missingRows = db
        .prepare(
          `SELECT work_id, title FROM works WHERE normalized_title IS NULL OR TRIM(normalized_title) = ''`,
        )
        .all();
      if (missingRows.length > 0) {
        const updateStmt = db.prepare(
          `UPDATE works SET normalized_title = ? WHERE work_id = ?`,
        );
        db.exec("BEGIN");
        try {
          for (const row of missingRows) {
            const wid = String(row.work_id ?? "");
            const title = typeof row.title === "string" ? row.title : "";
            const norm = normalizeTitle(title) || title.trim().toLowerCase();
            if (wid && norm) {
              updateStmt.run(norm, wid);
              backfilledTitles += 1;
            }
          }
          db.exec("COMMIT");
        } catch (err) {
          try {
            db.exec("ROLLBACK");
          } catch {
            // ignore rollback error
          }
          throw err;
        }
      }
    }
  }

  for (const table of ["work_taxonomy", "source_bindings", "chapters"]) {
    if (tables.has(table) && !tableColumns.has(table)) {
      readCols(table);
    }
  }

  for (const spec of V3_INDEX_SPECS) {
    if (existingIndexes.has(spec.name)) continue;
    const cols = tableColumns.get(spec.table);
    if (!cols) continue;
    if (!spec.requiredCols.every((c) => cols.has(c))) continue;
    db.exec(`${spec.sql};`);
    createdIndexes.push(spec.name);
  }

  return {
    addedColumns,
    backfilledTitles,
    createdIndexes,
  };
}

/**
 * Create all 6 v3 tables (without secondary indexes) on the provided SQLite executor.
 */
export function applyV3Tables(db, options = {}) {
  const { foreignKeys = true } = options;
  if (foreignKeys) {
    db.exec("PRAGMA foreign_keys = ON;");
  }
  db.exec(V3_TABLES_SQL);
}

/**
 * Create all covering v3 indexes on the provided SQLite executor.
 */
export function applyV3Indexes(db) {
  db.exec(V3_INDEXES_SQL);
}

/**
 * Apply the full Unified Catalog v3 DDL (tables + covering indexes).
 */
export function applyV3Schema(db, options = {}) {
  const { withIndexes = true, foreignKeys = true } = options;
  applyV3Tables(db, { foreignKeys });
  if (withIndexes) {
    applyV3Indexes(db);
  }
}

/**
 * G-SEC-05 & Q13 guard: never ingest unproven third-party `row.description`.
 * Only accepts synopsis text when `verifiedFirstPartyDescription === true`.
 */
export function extractVerifiedSynopsis(record) {
  if (!record || record.verifiedFirstPartyDescription !== true) {
    return null;
  }
  const raw =
    typeof record.synopsis_verified === "string"
      ? record.synopsis_verified
      : typeof record.synopsisVerified === "string"
        ? record.synopsisVerified
        : typeof record.description === "string"
          ? record.description
          : null;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}
