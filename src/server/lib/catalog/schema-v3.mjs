/**
 * Unified Catalog Schema v3 DDL and strict field-provenance helpers.
 * Safe for both standalone Node CLI scripts and runtime SQLite/Turso layers.
 */

import { normalizeTitle } from "../../../shared/lib/normalize-title.mjs";

const FLAT_SEARCH_DELIM = "\x1f";

function asciiCharBitMask(char) {
  const code = char.charCodeAt(0);
  if (code >= 97 && code <= 122) return 1n << BigInt(code - 97);
  if (code >= 48 && code <= 57) return 1n << BigInt(26 + (code - 48));
  return 0n;
}

/**
 * Compute 36-bit ASCII `[a-z0-9]` containment (`asciiCharMask`) and exact single-char
 * (`exact1CharMask`) bitmasks using BigInt arithmetic (never JS 32-bit `<<`).
 */
export function computeAsciiCharMasks(title, aliases = [], authors = []) {
  const normTitle = normalizeTitle(typeof title === "string" ? title : "");
  const normAliases = (Array.isArray(aliases) ? aliases : []).map(normalizeTitle).filter(Boolean);
  const normAuthors = (Array.isArray(authors) ? authors : []).map(normalizeTitle).filter(Boolean);

  let asciiMask = 0n;
  let exactMask = 0n;

  const scan = (str) => {
    for (let i = 0; i < str.length; i += 1) {
      asciiMask |= asciiCharBitMask(str[i]);
    }
    if (str.length === 1) {
      exactMask |= asciiCharBitMask(str);
    }
  };

  if (normTitle) scan(normTitle);
  for (const alias of normAliases) scan(alias);
  for (const author of normAuthors) scan(author);

  return {
    asciiCharMask: Number(asciiMask),
    exact1CharMask: Number(exactMask),
  };
}

export function serializeCatalogSearchText(title, aliases, authors) {
  return JSON.stringify({
    title: [normalizeTitle(title)],
    aliases: aliases.map(normalizeTitle),
    authors: authors.map(normalizeTitle),
  });
}

export function serializeCatalogFlatFields(aliases = [], authors = []) {
  const normAliases = (Array.isArray(aliases) ? aliases : []).map(normalizeTitle).filter(Boolean);
  const normAuthors = (Array.isArray(authors) ? authors : []).map(normalizeTitle).filter(Boolean);
  return {
    normAliasesFlat: normAliases.length ? `${FLAT_SEARCH_DELIM}${normAliases.join(FLAT_SEARCH_DELIM)}${FLAT_SEARCH_DELIM}` : "",
    normAuthorsFlat: normAuthors.length ? `${FLAT_SEARCH_DELIM}${normAuthors.join(FLAT_SEARCH_DELIM)}${FLAT_SEARCH_DELIM}` : "",
  };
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
  const cols = new Set(db.prepare("PRAGMA table_info(works)").all().map((c) => c.name));
  const hasFlatCols = cols.has("norm_aliases_flat") && cols.has("norm_authors_flat");
  const hasMaskCols = cols.has("ascii_char_mask") && cols.has("exact_1char_mask");
  const select = db.prepare(`SELECT work_id, title, aliases_json, authors_json
    FROM works WHERE work_id > ? AND (
      ${hasFlatCols ? "norm_aliases_flat IS NULL OR norm_authors_flat IS NULL OR" : ""}
      ${hasMaskCols ? "ascii_char_mask IS NULL OR exact_1char_mask IS NULL OR" : ""}
      CASE WHEN json_valid(search_text_json)
        THEN json_type(search_text_json, '$.title') IS NOT 'array'
          OR json_type(search_text_json, '$.aliases') IS NOT 'array'
          OR json_type(search_text_json, '$.authors') IS NOT 'array' ELSE 1 END
    )
    ORDER BY work_id LIMIT 500`);
  const assignments = ["search_text_json = ?"];
  if (hasFlatCols) assignments.push("norm_aliases_flat = ?", "norm_authors_flat = ?");
  if (hasMaskCols) assignments.push("ascii_char_mask = ?", "exact_1char_mask = ?");
  const update = db.prepare(`UPDATE works SET ${assignments.join(", ")} WHERE work_id = ?`);
  let after = "";
  db.exec("BEGIN");
  try {
    while (true) {
      const rows = select.all(after);
      if (!rows.length) break;
      for (const row of rows) {
        const aliases = readSearchArray(row.aliases_json);
        const authors = readSearchArray(row.authors_json);
        const searchJson = serializeCatalogSearchText(row.title, aliases, authors);
        const args = [searchJson];
        if (hasFlatCols) {
          const flat = serializeCatalogFlatFields(aliases, authors);
          args.push(flat.normAliasesFlat, flat.normAuthorsFlat);
        }
        if (hasMaskCols) {
          const masks = computeAsciiCharMasks(row.title, aliases, authors);
          args.push(masks.asciiCharMask, masks.exact1CharMask);
        }
        args.push(row.work_id);
        update.run(...args);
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
    norm_aliases_flat TEXT,
    norm_authors_flat TEXT,
    ascii_char_mask INTEGER,
    exact_1char_mask INTEGER,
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
  `CREATE INDEX IF NOT EXISTS idx_works_safe_popular ON works(is_nsfw, content_rating COLLATE NOCASE, popular_score DESC, work_id ASC, normalized_title)`,
  `CREATE INDEX IF NOT EXISTS idx_works_safe_latest ON works(is_nsfw, content_rating COLLATE NOCASE, latest_chapter_at DESC, popular_score DESC, work_id ASC)`,
  `CREATE INDEX IF NOT EXISTS idx_works_safe_title ON works(is_nsfw, content_rating COLLATE NOCASE, title COLLATE NOCASE ASC, popular_score DESC, work_id ASC)`,
  `CREATE INDEX IF NOT EXISTS idx_works_safe_facets ON works(is_nsfw, content_rating COLLATE NOCASE, taxonomy_known, format, status, ascii_char_mask)`,
  `CREATE INDEX IF NOT EXISTS idx_works_missing_search_meta ON works(work_id) WHERE norm_aliases_flat IS NULL OR norm_authors_flat IS NULL OR ascii_char_mask IS NULL OR exact_1char_mask IS NULL`,
  `CREATE INDEX IF NOT EXISTS idx_works_exact_1char ON works(work_id, exact_1char_mask) WHERE exact_1char_mask IS NOT NULL AND exact_1char_mask != 0`,
  `CREATE INDEX IF NOT EXISTS idx_source_bindings_work ON source_bindings(work_id)`,
  `CREATE INDEX IF NOT EXISTS idx_source_bindings_source_avail_work ON source_bindings(source_id COLLATE NOCASE, is_available, work_id)`,
  `CREATE INDEX IF NOT EXISTS idx_source_bindings_work_avail_conf ON source_bindings(work_id, is_available, confidence)`,
  `CREATE INDEX IF NOT EXISTS idx_chapters_work_num ON chapters(work_id, chapter_number DESC)`,
]);

export const V3_TABLES_SQL = `${V3_TABLE_STATEMENTS.join(";\n")};`;
export const V3_INDEXES_SQL = `${V3_INDEX_STATEMENTS.join(";\n")};`;
export const V3_SCHEMA_SQL = `${V3_TABLES_SQL}\n${V3_INDEXES_SQL}`;

/**
 * Opt-in external-content FTS5 trigram virtual table & sync triggers for full-scale lexical
 * and fuzzy prefiltering. Kept outside `V3_TABLE_STATEMENTS` / `applyV3Tables` so fixtures
 * that insert raw rows directly into `works` stay unaffected.
 */
export const V3_FTS_TABLE_SQL = `CREATE VIRTUAL TABLE IF NOT EXISTS works_fts USING fts5(
  normalized_title,
  norm_aliases_flat,
  norm_authors_flat,
  content='works',
  content_rowid='rowid',
  columnsize=0,
  tokenize='trigram'
)`;

export const V3_FTS_TRIGGER_STATEMENTS = Object.freeze([
  `CREATE TRIGGER IF NOT EXISTS trg_works_fts_ai AFTER INSERT ON works BEGIN
    INSERT INTO works_fts(rowid, normalized_title, norm_aliases_flat, norm_authors_flat)
    VALUES (new.rowid, new.normalized_title, new.norm_aliases_flat, new.norm_authors_flat);
  END`,
  `CREATE TRIGGER IF NOT EXISTS trg_works_fts_ad AFTER DELETE ON works BEGIN
    INSERT INTO works_fts(works_fts, rowid, normalized_title, norm_aliases_flat, norm_authors_flat)
    VALUES ('delete', old.rowid, old.normalized_title, old.norm_aliases_flat, old.norm_authors_flat);
  END`,
  `CREATE TRIGGER IF NOT EXISTS trg_works_fts_au AFTER UPDATE OF normalized_title, norm_aliases_flat, norm_authors_flat ON works
  WHEN old.normalized_title IS NOT new.normalized_title
    OR old.norm_aliases_flat IS NOT new.norm_aliases_flat
    OR old.norm_authors_flat IS NOT new.norm_authors_flat
  BEGIN
    INSERT INTO works_fts(works_fts, rowid, normalized_title, norm_aliases_flat, norm_authors_flat)
    VALUES ('delete', old.rowid, old.normalized_title, old.norm_aliases_flat, old.norm_authors_flat);
    INSERT INTO works_fts(rowid, normalized_title, norm_aliases_flat, norm_authors_flat)
    VALUES (new.rowid, new.normalized_title, new.norm_aliases_flat, new.norm_authors_flat);
  END`,
]);

export function prefixFtsDdl(sql, namespace = "") {
  if (!namespace) return sql;
  return sql
    .replace(/\bworks_fts\b/g, `${namespace}works_fts`)
    .replace(/\btrg_works_fts_(ai|ad|au)\b/g, (_, suffix) => `${namespace}trg_works_fts_${suffix}`)
    .replace(/(ON\s+)works\b/g, `$1${namespace}works`)
    .replace(/(content=')works(')/g, `$1${namespace}works$2`);
}

export function applyV3FtsIndex(db) {
  db.exec(`${V3_FTS_TABLE_SQL};`);
  db.exec(`INSERT INTO works_fts(works_fts) VALUES('rebuild');`);
  for (const triggerSql of V3_FTS_TRIGGER_STATEMENTS) {
    db.exec(`${triggerSql};`);
  }
}

const V3_ADDITIVE_WORK_COLUMNS = Object.freeze([
  { name: "search_text_json", ddl: "TEXT" },
  { name: "norm_aliases_flat", ddl: "TEXT" },
  { name: "norm_authors_flat", ddl: "TEXT" },
  { name: "ascii_char_mask", ddl: "INTEGER" },
  { name: "exact_1char_mask", ddl: "INTEGER" },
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
    requiredCols: ["is_nsfw", "content_rating", "popular_score", "work_id", "normalized_title"],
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
    requiredCols: ["is_nsfw", "content_rating", "taxonomy_known", "format", "status", "ascii_char_mask"],
    sql: V3_INDEX_STATEMENTS[6],
  },
  {
    name: "idx_works_missing_search_meta",
    table: "works",
    requiredCols: ["work_id", "norm_aliases_flat", "norm_authors_flat", "ascii_char_mask", "exact_1char_mask"],
    sql: V3_INDEX_STATEMENTS[7],
  },
  {
    name: "idx_works_exact_1char",
    table: "works",
    requiredCols: ["work_id", "exact_1char_mask"],
    sql: V3_INDEX_STATEMENTS[8],
  },
  {
    name: "idx_source_bindings_work",
    table: "source_bindings",
    requiredCols: ["work_id"],
    sql: V3_INDEX_STATEMENTS[9],
  },
  {
    name: "idx_source_bindings_source_avail_work",
    table: "source_bindings",
    requiredCols: ["source_id", "is_available", "work_id"],
    sql: V3_INDEX_STATEMENTS[10],
  },
  {
    name: "idx_source_bindings_work_avail_conf",
    table: "source_bindings",
    requiredCols: ["work_id", "is_available", "confidence"],
    sql: V3_INDEX_STATEMENTS[11],
  },
  {
    name: "idx_chapters_work_num",
    table: "chapters",
    requiredCols: ["work_id", "chapter_number"],
    sql: V3_INDEX_STATEMENTS[12],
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
