import { hasSensitiveGenre } from "@/shared/sources/content-genre-policy";
import {
  areAllScopedSourcesUnavailable,
  canonicalizeCatalogToken,
  compareBindings,
  computeLexicalRelevance,
  normalizeQueryTaxonomy,
  type BindingConfidence,
  type CatalogContentRating,
  type CatalogEmptyReason,
  type CatalogFacetOption,
  type CatalogFacets,
  type CatalogQueryItem,
  type CatalogQueryRequest,
  type CatalogQueryResult,
  type CatalogSort,
  type CatalogSourceBinding,
  type CatalogSourceStatus,
  type CatalogWorkRecord,
} from "@/shared/catalog/catalog-query-engine";
import type { CatalogCoverageSummary } from "@/shared/catalog/project-catalog-item";
import { normalizeExternalWorkIds } from "@/shared/lib/external-work-ids";
import { normalizeTitle } from "@/shared/lib/title-matcher";
import { isSnapshot, MAX_CATALOG_FRESHNESS_MS, type ReadableSourceScope } from "@/server/lib/metadata/catalog-slots.mjs";
import { resolveReadableCatalogEvidence } from "@/server/lib/metadata/catalog-freshness";

export type SqlScalar = string | number | null;

export interface SqlQuerySpec {
  sql: string;
  args?: readonly SqlScalar[];
  maxRows: number;
  expectedCols?: readonly string[];
}

export interface CatalogSqlExecutor {
  executeBatch(queries: readonly SqlQuerySpec[]): Promise<Record<string, unknown>[][]>;
}

export type IndexedCatalogUnavailableReason =
  | "unsupported-schema-version"
  | "unverified-snapshot"
  | "corrupt-database"
  | "provider-error";

export interface IndexedCatalogQueryContext {
  source: "sqlite-v3" | "turso-v3";
  fallbackSnapshotId: string;
  expectedSnapshotId?: string;
  requireReadableManifest?: boolean;
  cacheKey?: string;
  executor: CatalogSqlExecutor;
}

export type IndexedCatalogQueryResponse =
  | {
      available: true;
      source: "sqlite-v3" | "turso-v3";
      snapshotId: string;
      result: CatalogQueryResult;
      coverage?: CatalogCoverageSummary;
    }
  | {
      available: false;
      reason: IndexedCatalogUnavailableReason;
    };

export type IndexedCatalogStatusResponse =
  | {
      available: true;
      source: "sqlite-v3" | "turso-v3";
      snapshotId: string;
    }
  | {
      available: false;
      reason: IndexedCatalogUnavailableReason;
    };

const DEFAULT_PAGE_SIZE = 24;
const MAX_PAGE_SIZE = 100;
const MAX_TAXONOMY_TERMS = 2000;
const MAX_SOURCE_STATUS_ROWS = 512;
const MAX_FACET_RAW_ROWS = 256;
const MAX_GENRE_FACET_RAW_ROWS = 2000;
const SAFE_SQL_IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

const VALID_RATINGS = new Set<CatalogContentRating>([
  "safe",
  "suggestive",
  "erotica",
  "pornographic",
  "unknown",
]);
const VALID_CONFIDENCES = new Set<BindingConfidence>([
  "CONFIRMED",
  "HIGH_CONFIDENCE",
  "UNVERIFIED",
]);
const UNAVAILABLE_SOURCE_STATUSES = new Set(["unavailable", "offline", "disabled", "down"]);
const DEGRADED_SOURCE_STATUSES = new Set([
  "degraded",
  "slow",
  "partial",
  "unavailable",
  "offline",
  "disabled",
  "down",
  "error",
]);

const KNOWN_FORMAT_ALIASES: Record<string, readonly string[]> = {
  manga: ["manga"],
  manhwa: ["manhwa"],
  manhua: ["manhua"],
  webtoon: ["webtoon", "webcomic"],
  comic: ["comic", "komik"],
};

const KNOWN_STATUS_ALIASES: Record<string, readonly string[]> = {
  ongoing: ["ongoing", "berjalan", "lanjut"],
  completed: ["completed", "complete", "tamat", "selesai"],
  hiatus: ["hiatus", "jeda"],
  cancelled: ["cancelled", "canceled", "dibatalkan"],
};

const KNOWN_GENRE_ALIASES: Record<string, readonly string[]> = {
  action: ["action", "aksi"],
  adventure: ["adventure", "petualangan"],
  comedy: ["comedy", "komedi"],
  drama: ["drama"],
  fantasy: ["fantasy", "fantasi"],
  historical: ["historical", "history", "sejarah"],
  horror: ["horror", "horor"],
  isekai: ["isekai"],
  "martial-arts": ["martial arts", "martial-arts", "martialarts", "beladiri", "bela diri", "bela-diri"],
  mystery: ["mystery", "misteri"],
  psychological: ["psychological", "psikologis"],
  romance: ["romance", "romansa"],
  school: ["school", "school life", "school-life", "schoollife", "sekolah"],
  "sci-fi": ["sci-fi", "scifi", "science fiction", "sciencefiction", "fiksi ilmiah", "fiksiilmiah"],
  "slice-of-life": ["slice of life", "slice-of-life", "sliceoflife", "sol", "kehidupan sehari-hari"],
  sports: ["sports", "sport", "olahraga"],
  supernatural: ["supernatural", "supranatural"],
  thriller: ["thriller"],
  webtoon: ["webtoon", "webtoons", "webcomic", "webcomics"],
};

interface SqlFragment {
  sql: string;
  args: SqlScalar[];
}

interface DiscoveredSchema {
  snapshotId: string;
  manifestNotes?: string;
  manifestWorksCount?: number;
  readableExpiresAt: number;
  readableScope?: ReadableSourceScope;
  verifiedExpectedSnapshotIds: Set<string>;
  worksTable: string;
  workCols: Set<string>;
  workNotNullCols: Set<string>;
  safeWorkCols: string[];
  workIdCol: string;
  workIdIsSolePrimaryKey: boolean;
  workIdHasNoNulls: boolean;
  titleCol: string;
  normalizedTitleCol: string | null;
  aliasesCol: string | null;
  authorsCol: string | null;
  singleAuthorCol: string | null;
  formatCol: string | null;
  statusCol: string | null;
  contentRatingCol: string | null;
  isNsfwCol: string | null;
  genresJsonCol: string | null;
  taxonomyKnownCol: string | null;
  popularScoreCol: string | null;
  latestChapterAtCol: string | null;
  hasPayloadCol: boolean;
  hasFlatSearchCols: boolean;
  hasCompleteFlatSearch: boolean;
  hasCharMaskCols: boolean;
  hasCompleteCharMasks: boolean;
  hasWorksFts: boolean;
  lookupTable: string | null;
  lookupHasKeyAndWorkId: boolean;
  taxonomyMode: "normalized" | "inline-json" | "legacy-table" | "none";
  taxonomyTermLabelCol: string;
  taxonomyTermCatCol: string;
  taxonomyTermsMap: Map<string, { id: string; label: string; rawLabel: string }>;
  hydrationTermsMap: Map<string, { label: string; category: string }>;
  canonicalToTermIds: Map<string, string[]>;
  validGenreTermIds: string[];
  invalidGenreTermIds: string[];
  sensitiveGenreTermIds: string[];
  hasTermCanonicalCollision: boolean;
  legacyGenresTable: string | null;
  legacyGenreWorkCol: string | null;
  legacyGenreValCol: string | null;
  legacyGenreHasCat: boolean;
  bindingsTable: string | null;
  bCols: Set<string>;
  bNotNullCols: Set<string>;
  bWorkCol: string | null;
  bSourceCol: string | null;
  bMangaCol: string | null;
  bIdCol: string | null;
  bConfCol: string | null;
  bAvailCol: string | null;
  bLangCol: string | null;
  hasAttestedChapterLanguage: boolean;
  bUpdatedCol: string | null;
  bIsNsfwCol: string | null;
  bContentRatingCol: string | null;
  hasAnyBindings: boolean;
  boundWorkCount: number;
  hasUnboundSafeLatest: boolean;
  sourceStatus: Record<string, CatalogSourceStatus>;
  downSourceIds: string[];
  knownSourceIds: string[];
  hasKnownTaxonomyTerms: boolean;
}

function quoteIdent(name: string): string {
  if (!SAFE_SQL_IDENT.test(name)) {
    throw new Error(`Unsafe SQL identifier: ${name}`);
  }
  return `"${name}"`;
}

function extractColumnSet(rows: readonly Record<string, unknown>[]): Set<string> {
  const cols = new Set<string>();
  for (const row of rows) {
    if (typeof row.name === "string" && SAFE_SQL_IDENT.test(row.name)) {
      cols.add(row.name);
    }
  }
  return cols;
}

function extractNotNullColumnSet(rows: readonly Record<string, unknown>[]): Set<string> {
  const cols = new Set<string>();
  for (const row of rows) {
    if (
      typeof row.name === "string" &&
      SAFE_SQL_IDENT.test(row.name) &&
      (row.notnull === 1 || row.notnull === true)
    ) {
      cols.add(row.name);
    }
  }
  return cols;
}

function pickTable(tables: Set<string>, candidates: readonly string[]): string | null {
  for (const name of candidates) {
    if (tables.has(name) && SAFE_SQL_IDENT.test(name)) return name;
  }
  return null;
}

function pickCol(cols: Set<string>, candidates: readonly string[]): string | null {
  for (const name of candidates) {
    if (cols.has(name) && SAFE_SQL_IDENT.test(name)) return name;
  }
  return null;
}

function selectSafeWorkColumns(cols: Set<string>): string[] {
  const allowed = [
    "work_id",
    "workId",
    "id",
    "title",
    "normalized_title",
    "aliases",
    "aliases_json",
    "alternative_titles",
    "authors",
    "authors_json",
    "author",
    "format",
    "type",
    "status",
    "content_rating",
    "contentRating",
    "is_nsfw",
    "isNsfw",
    "genres",
    "genres_json",
    "genres_known",
    "taxonomy_known",
    "synopsis_verified",
    "synopsisVerified",
    "cover_url",
    "popular_score",
    "popularScore",
    "latest_chapter_num",
    "latest_chapter_at",
    "latestChapterAt",
    "chapter_count",
    "chapterCount",
    "external_work_ids",
    "externalWorkIds",
    "snapshot_id",
    "updated_at",
  ];
  // Never select unverified `description` column or opaque `payload` blobs during indexed reads.
  return allowed.filter((col) => cols.has(col) && col.toLowerCase() !== "description");
}

function pickLatestManifestRow(
  rows: readonly Record<string, unknown>[],
  hasCreatedAt: boolean,
): Record<string, unknown> | undefined {
  if (rows.length === 0) return undefined;
  if (!hasCreatedAt || rows.length === 1) return rows[0];
  return [...rows].sort((a, b) =>
    String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")),
  )[0];
}

function dedupeStrings(values: readonly string[] | undefined): string[] {
  if (!values?.length) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function parseJsonStringArray(raw: unknown): string[] | undefined {
  if (raw === null || raw === undefined) return undefined;
  if (Array.isArray(raw)) {
    return raw.filter((v): v is string => typeof v === "string" && Boolean(v.trim()));
  }
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return parsed.filter((v): v is string => typeof v === "string" && Boolean(v.trim()));
    }
  } catch {
    if (!trimmed.startsWith("[")) {
      return trimmed
        .split(",")
        .map((v) => v.trim())
        .filter(Boolean);
    }
  }
  return undefined;
}

function parseJsonObject(raw: unknown): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function sanitizeConfidence(raw: unknown): BindingConfidence {
  if (typeof raw === "string") {
    const upper = raw.trim().toUpperCase();
    if (VALID_CONFIDENCES.has(upper as BindingConfidence)) {
      return upper as BindingConfidence;
    }
  }
  return "UNVERIFIED";
}

function sanitizeRating(raw: unknown, isNsfw: boolean): CatalogContentRating {
  if (typeof raw === "string") {
    const lower = raw.trim().toLowerCase();
    if (VALID_RATINGS.has(lower as CatalogContentRating)) {
      return lower as CatalogContentRating;
    }
  }
  return isNsfw ? "suggestive" : "unknown";
}

function isSourceDown(statusEntry: CatalogSourceStatus | undefined): boolean {
  if (!statusEntry) return false;
  return UNAVAILABLE_SOURCE_STATUSES.has(statusEntry.status.trim().toLowerCase());
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

function andFragments(fragments: readonly (SqlFragment | null | undefined)[]): SqlFragment {
  const parts: string[] = [];
  const args: SqlScalar[] = [];
  for (const frag of fragments) {
    if (!frag || !frag.sql || frag.sql === "1 = 1") continue;
    parts.push(`(${frag.sql})`);
    args.push(...frag.args);
  }
  if (parts.length === 0) return { sql: "1 = 1", args: [] };
  return { sql: parts.join(" AND "), args };
}

function orFragments(fragments: readonly (SqlFragment | null | undefined)[]): SqlFragment {
  const parts: string[] = [];
  const args: SqlScalar[] = [];
  for (const frag of fragments) {
    if (!frag || !frag.sql || frag.sql === "0 = 1") continue;
    parts.push(`(${frag.sql})`);
    args.push(...frag.args);
  }
  if (parts.length === 0) return { sql: "0 = 1", args: [] };
  return { sql: parts.join(" OR "), args };
}

function sqlTimestampMs(colExpr: string): string {
  return `CASE
    WHEN typeof(${colExpr}) IN ('integer', 'real') THEN CAST(${colExpr} AS REAL)
    WHEN typeof(${colExpr}) = 'text' AND TRIM(${colExpr}) != '' AND TRIM(${colExpr}) GLOB '[0-9]*' AND TRIM(${colExpr}) NOT GLOB '*[^0-9]*' THEN CAST(TRIM(${colExpr}) AS REAL)
    WHEN typeof(${colExpr}) = 'text' AND julianday(TRIM(${colExpr})) IS NOT NULL THEN (julianday(TRIM(${colExpr})) - 2440587.5) * 86400000.0
    ELSE NULL
  END`;
}

function expandKnownAliases(
  ids: readonly string[],
  table: Record<string, readonly string[]>,
): string[] {
  const expanded = new Set<string>();
  for (const id of ids) {
    const lower = id.toLowerCase();
    expanded.add(lower);
    expanded.add(lower.replace(/-/g, " "));
    const aliases = table[lower];
    if (aliases) {
      for (const a of aliases) expanded.add(a.toLowerCase());
    }
  }
  return Array.from(expanded);
}

const DISCOVERED_SCHEMA_CACHE_TTL_MS = 60_000;
const DISCOVERED_SCHEMA_CACHE_MAX = 16;
const discoveredSchemaCache = new Map<string, { expiresAt: number; schema: DiscoveredSchema }>();
type SchemaDiscoveryOutcome =
  | { ok: true; schema: DiscoveredSchema }
  | { ok: false; reason: IndexedCatalogUnavailableReason };
const inFlightSchemaDiscovery = new Map<string, Promise<SchemaDiscoveryOutcome>>();

interface BaseFacetsCacheEntry {
  expiresAt: number;
  rawFormatRows: Record<string, unknown>[];
  rawStatusRows: Record<string, unknown>[];
  rawGenreRows: Record<string, unknown>[];
}
const BASE_FACETS_CACHE_MAX = 64;
const baseFacetsCache = new Map<string, BaseFacetsCacheEntry>();

export function clearDiscoveredSchemaCacheForTests(): void {
  discoveredSchemaCache.clear();
  inFlightSchemaDiscovery.clear();
  baseFacetsCache.clear();
}

function getCachedBaseFacets(cacheKey: string | undefined): BaseFacetsCacheEntry | null {
  if (!cacheKey) return null;
  const entry = baseFacetsCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    baseFacetsCache.delete(cacheKey);
    return null;
  }
  baseFacetsCache.delete(cacheKey);
  baseFacetsCache.set(cacheKey, entry);
  return entry;
}

function setCachedBaseFacets(
  cacheKey: string | undefined,
  data: Omit<BaseFacetsCacheEntry, "expiresAt">,
): void {
  if (!cacheKey) return;
  if (baseFacetsCache.has(cacheKey)) {
    baseFacetsCache.delete(cacheKey);
  } else if (baseFacetsCache.size >= BASE_FACETS_CACHE_MAX) {
    const oldestKey = baseFacetsCache.keys().next().value;
    if (oldestKey !== undefined) baseFacetsCache.delete(oldestKey);
  }
  baseFacetsCache.set(cacheKey, {
    expiresAt: Date.now() + DISCOVERED_SCHEMA_CACHE_TTL_MS,
    ...data,
  });
}

function getCachedDiscoveredSchema(cacheKey: string | undefined): DiscoveredSchema | null {
  if (!cacheKey) return null;
  const entry = discoveredSchemaCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    discoveredSchemaCache.delete(cacheKey);
    return null;
  }
  // Refresh LRU order on hit
  discoveredSchemaCache.delete(cacheKey);
  discoveredSchemaCache.set(cacheKey, entry);
  return entry.schema;
}

function setCachedDiscoveredSchema(cacheKey: string | undefined, schema: DiscoveredSchema): void {
  if (!cacheKey) return;
  if (discoveredSchemaCache.has(cacheKey)) {
    discoveredSchemaCache.delete(cacheKey);
  } else if (discoveredSchemaCache.size >= DISCOVERED_SCHEMA_CACHE_MAX) {
    const oldestKey = discoveredSchemaCache.keys().next().value;
    if (oldestKey !== undefined) discoveredSchemaCache.delete(oldestKey);
  }
  discoveredSchemaCache.set(cacheKey, {
    expiresAt: Date.now() + DISCOVERED_SCHEMA_CACHE_TTL_MS,
    schema,
  });
}

export async function readableCatalogAccess(
  manifest: Record<string, unknown>,
  expectedSnapshotId?: string,
): Promise<{ expiresAt: number; scope?: ReadableSourceScope } | null> {
  if (manifest.notes !== "readable-only-v1" || manifest.provider !== "yomirra" ||
      !isSnapshot(manifest.snapshot_id) || !isSnapshot(manifest.source_sha256) ||
      (expectedSnapshotId && manifest.snapshot_id !== expectedSnapshotId) ||
      !Number.isSafeInteger(manifest.works_count) || Number(manifest.works_count) < 1 ||
      !Number.isSafeInteger(manifest.bindings_count) ||
      Number(manifest.bindings_count) < Number(manifest.works_count) ||
      manifest.chapters_count !== manifest.bindings_count ||
      typeof manifest.created_at !== "string") return null;
  const created = Date.parse(manifest.created_at);
  const now = Date.now();
  if (!Number.isFinite(created) || created > now) return null;
  // A partial renewal may already restrict an otherwise unexpired manifest.
  const evidence = await resolveReadableCatalogEvidence({
    snapshot: manifest.snapshot_id, digest: manifest.source_sha256, createdAt: manifest.created_at, now,
  });
  const expiresAt = (evidence?.verifiedAt ?? created) + MAX_CATALOG_FRESHNESS_MS;
  if (expiresAt <= now || (evidence?.scope && evidence.scope.worksCount > Number(manifest.works_count))) return null;
  return { expiresAt, scope: evidence?.scope };
}

async function discoverSchema(
  ctx: IndexedCatalogQueryContext,
): Promise<SchemaDiscoveryOutcome> {
  const cached = getCachedDiscoveredSchema(ctx.cacheKey);
  if (cached) {
    if (
      ctx.expectedSnapshotId &&
      cached.snapshotId !== ctx.expectedSnapshotId &&
      !cached.verifiedExpectedSnapshotIds.has(ctx.expectedSnapshotId)
    ) {
      discoveredSchemaCache.delete(ctx.cacheKey!);
    } else if (ctx.requireReadableManifest && cached.readableExpiresAt <= Date.now()) {
      discoveredSchemaCache.delete(ctx.cacheKey!);
    } else {
      return { ok: true, schema: cached };
    }
  }

  if (ctx.cacheKey) {
    const pending = inFlightSchemaDiscovery.get(ctx.cacheKey);
    if (pending) return pending;
    const promise = discoverSchemaUncached(ctx).finally(() => {
      if (inFlightSchemaDiscovery.get(ctx.cacheKey!) === promise) {
        inFlightSchemaDiscovery.delete(ctx.cacheKey!);
      }
    });
    inFlightSchemaDiscovery.set(ctx.cacheKey, promise);
    return promise;
  }

  return discoverSchemaUncached(ctx);
}

async function discoverSchemaUncached(
  ctx: IndexedCatalogQueryContext,
): Promise<SchemaDiscoveryOutcome> {

  // Roundtrip 1: discover tables
  const [tableRows] = await ctx.executor.executeBatch([
    {
      sql: "SELECT name FROM sqlite_master WHERE type='table' LIMIT 512",
      maxRows: 512,
      expectedCols: ["name"],
    },
  ]);

  const tables = new Set(
    tableRows
      .map((row) => row.name)
      .filter((name): name is string => typeof name === "string" && SAFE_SQL_IDENT.test(name)),
  );

  const manifestTable = pickTable(tables, ["coverage_manifest", "manifest"]);
  if (!manifestTable) {
    return { ok: false, reason: "unsupported-schema-version" };
  }

  const worksTable = pickTable(tables, ["works", "catalog_works"]);
  const lookupTable = pickTable(tables, ["lookup", "work_lookup"]);
  const hasNormalizedTaxonomy = tables.has("work_taxonomy") && tables.has("taxonomy_terms");
  const legacyGenresTable = hasNormalizedTaxonomy
    ? null
    : pickTable(tables, ["work_genres", "work_taxonomy"]);
  const bindingsTable = pickTable(tables, ["source_bindings", "bindings"]);
  const statusTable = pickTable(tables, ["source_status", "sources"]);

  // Roundtrip 2: schema introspection + manifest + small dictionaries
  const metaSpecs: SqlQuerySpec[] = [
    { sql: `PRAGMA table_info(${quoteIdent(manifestTable)})`, maxRows: 128 },
    { sql: `SELECT * FROM ${quoteIdent(manifestTable)} LIMIT 10`, maxRows: 10 },
  ];

  const worksColsIdx = worksTable ? metaSpecs.length : -1;
  if (worksTable) {
    metaSpecs.push({ sql: `PRAGMA table_info(${quoteIdent(worksTable)})`, maxRows: 128 });
  }

  const lookupColsIdx = lookupTable ? metaSpecs.length : -1;
  if (lookupTable) {
    metaSpecs.push({ sql: `PRAGMA table_info(${quoteIdent(lookupTable)})`, maxRows: 64 });
  }

  const wtColsIdx = hasNormalizedTaxonomy ? metaSpecs.length : -1;
  const ttColsIdx = hasNormalizedTaxonomy ? metaSpecs.length + 1 : -1;
  const ttRowsIdx = hasNormalizedTaxonomy ? metaSpecs.length + 2 : -1;
  if (hasNormalizedTaxonomy) {
    metaSpecs.push(
      { sql: `PRAGMA table_info("work_taxonomy")`, maxRows: 64 },
      { sql: `PRAGMA table_info("taxonomy_terms")`, maxRows: 64 },
      {
        sql: `SELECT * FROM "taxonomy_terms" LIMIT ${MAX_TAXONOMY_TERMS + 1}`,
        maxRows: MAX_TAXONOMY_TERMS + 1,
      },
    );
  }

  const legacyColsIdx = legacyGenresTable ? metaSpecs.length : -1;
  if (legacyGenresTable) {
    metaSpecs.push({ sql: `PRAGMA table_info(${quoteIdent(legacyGenresTable)})`, maxRows: 64 });
  }

  const bColsIdx = bindingsTable ? metaSpecs.length : -1;
  const bProbeIdx = bindingsTable ? metaSpecs.length + 1 : -1;
  if (bindingsTable) {
    metaSpecs.push(
      { sql: `PRAGMA table_info(${quoteIdent(bindingsTable)})`, maxRows: 64 },
      {
        sql: `SELECT 1 AS has_any FROM ${quoteIdent(bindingsTable)} LIMIT 1`,
        maxRows: 1,
        expectedCols: ["has_any"],
      },
    );
  }
  const chapterColsIdx = tables.has("chapters") && ctx.requireReadableManifest ? metaSpecs.length : -1;
  if (chapterColsIdx >= 0) {
    metaSpecs.push({ sql: `PRAGMA table_info("chapters")`, maxRows: 64 });
  }

  const statusRowsIdx = statusTable ? metaSpecs.length : -1;
  if (statusTable) {
    metaSpecs.push({
      sql: `SELECT * FROM ${quoteIdent(statusTable)} LIMIT ${MAX_SOURCE_STATUS_ROWS + 1}`,
      maxRows: MAX_SOURCE_STATUS_ROWS + 1,
    });
  }

  const metaResults = await ctx.executor.executeBatch(metaSpecs);
  const manifestCols = extractColumnSet(metaResults[0]);
  const manifestRows = metaResults[1];
  let manifest = pickLatestManifestRow(manifestRows, manifestCols.has("created_at"));
  if (manifestCols.has("created_at") && manifestRows.length === 10) {
    const [latestRows] = await ctx.executor.executeBatch([
      {
        sql: `SELECT * FROM ${quoteIdent(manifestTable)} ORDER BY created_at DESC LIMIT 1`,
        maxRows: 1,
      },
    ]);
    manifest = latestRows[0] ?? manifest;
  }

  if (!manifest || Number(manifest.schema_version) !== 3) {
    return { ok: false, reason: "unsupported-schema-version" };
  }
  const access = ctx.requireReadableManifest ? await readableCatalogAccess(manifest, ctx.expectedSnapshotId) : null;
  if (ctx.requireReadableManifest && !access) {
    return { ok: false, reason: "unverified-snapshot" };
  }
  const latestSourceSha256 =
    typeof manifest.source_sha256 === "string" && manifest.source_sha256.trim()
      ? manifest.source_sha256.trim()
      : null;
  const verifiedExpectedSnapshotIds = new Set<string>();
  if (typeof manifest.snapshot_id === "string" && manifest.snapshot_id.trim()) {
    verifiedExpectedSnapshotIds.add(manifest.snapshot_id.trim());
  }
  if (ctx.expectedSnapshotId && manifest.snapshot_id !== ctx.expectedSnapshotId) {
    // Allow pinned slot snapshot IDs when incremental Q12 sync appended newer v3 manifest
    // rows under the same immutable `source_sha256` provenance.
    let ancestorVerified = false;
    if (latestSourceSha256 && manifestCols.has("source_sha256") && manifestCols.has("snapshot_id")) {
      const inLoaded = manifestRows.some(
        (row) =>
          row.snapshot_id === ctx.expectedSnapshotId &&
          Number(row.schema_version) === 3 &&
          typeof row.source_sha256 === "string" &&
          row.source_sha256.trim() === latestSourceSha256,
      );
      if (inLoaded) {
        ancestorVerified = true;
      } else if (manifestRows.length === 10) {
        const [ancestorRows] = await ctx.executor.executeBatch([
          {
            sql: `SELECT 1 AS hit FROM ${quoteIdent(manifestTable)} WHERE "snapshot_id" = ? AND "schema_version" = 3 AND "source_sha256" = ? LIMIT 1`,
            args: [ctx.expectedSnapshotId, latestSourceSha256],
            maxRows: 1,
            expectedCols: ["hit"],
          },
        ]);
        ancestorVerified = ancestorRows.length > 0;
      }
    }
    if (!ancestorVerified) {
      return { ok: false, reason: "provider-error" };
    }
    verifiedExpectedSnapshotIds.add(ctx.expectedSnapshotId);
  }
  if (!worksTable || worksColsIdx < 0) {
    return { ok: false, reason: "corrupt-database" };
  }

  const workCols = extractColumnSet(metaResults[worksColsIdx]);
  const workNotNullCols = extractNotNullColumnSet(metaResults[worksColsIdx]);
  const safeWorkCols = selectSafeWorkColumns(workCols);
  const workIdCol = pickCol(workCols, ["work_id", "workId", "id"]);
  const titleCol = pickCol(workCols, ["title"]);
  if (safeWorkCols.length === 0 || !workIdCol || !titleCol) {
    return { ok: false, reason: "corrupt-database" };
  }
  const workPrimaryKey = metaResults[worksColsIdx].filter((row) => Number(row.pk) > 0);

  const taxonomyTermRows = ttRowsIdx >= 0 ? metaResults[ttRowsIdx] : [];
  if (taxonomyTermRows.length > MAX_TAXONOMY_TERMS) {
    // Fail closed rather than operating on a truncated taxonomy dictionary.
    return { ok: false, reason: "provider-error" };
  }

  const sourceStatusRows = statusRowsIdx >= 0 ? metaResults[statusRowsIdx] : [];
  if (sourceStatusRows.length > MAX_SOURCE_STATUS_ROWS) {
    return { ok: false, reason: "provider-error" };
  }

  const lookupCols = lookupColsIdx >= 0 ? extractColumnSet(metaResults[lookupColsIdx]) : null;
  const wtCols = wtColsIdx >= 0 ? extractColumnSet(metaResults[wtColsIdx]) : null;
  const ttCols = ttColsIdx >= 0 ? extractColumnSet(metaResults[ttColsIdx]) : null;
  const legacyGenreCols =
    legacyColsIdx >= 0 ? extractColumnSet(metaResults[legacyColsIdx]) : null;
  const bCols = bColsIdx >= 0 ? extractColumnSet(metaResults[bColsIdx]) : new Set<string>();
  const bNotNullCols =
    bColsIdx >= 0 ? extractNotNullColumnSet(metaResults[bColsIdx]) : new Set<string>();
  const hasAnyBindings = bProbeIdx >= 0 && metaResults[bProbeIdx].length > 0;

  const canUseNormalizedTaxonomy = Boolean(
    hasNormalizedTaxonomy &&
      wtCols?.has("work_id") &&
      wtCols.has("term_id") &&
      ttCols?.has("term_id"),
  );

  const genresJsonCol = pickCol(workCols, ["genres_json", "genres"]);
  const legacyGenreWorkCol = legacyGenreCols
    ? pickCol(legacyGenreCols, ["work_id", "workId"])
    : null;
  const legacyGenreValCol = legacyGenreCols
    ? pickCol(legacyGenreCols, ["genre", "tag", "label", "name", "slug"])
    : null;
  const canUseLegacyGenres = Boolean(legacyGenresTable && legacyGenreWorkCol && legacyGenreValCol);

  let taxonomyMode: DiscoveredSchema["taxonomyMode"] = "none";
  if (genresJsonCol) {
    taxonomyMode = "inline-json";
  } else if (canUseNormalizedTaxonomy) {
    taxonomyMode = "normalized";
  } else if (canUseLegacyGenres) {
    taxonomyMode = "legacy-table";
  }

  const taxonomyTermsMap = new Map<string, { id: string; label: string; rawLabel: string }>();
  const hydrationTermsMap = new Map<string, { label: string; category: string }>();
  const canonicalToTermIds = new Map<string, string[]>();
  const validGenreTermIds: string[] = [];
  const invalidGenreTermIds: string[] = [];
  const sensitiveGenreTermIds: string[] = [];
  if (canUseNormalizedTaxonomy) {
    for (const row of taxonomyTermRows) {
      const termId = typeof row.term_id === "string" ? row.term_id.trim() : "";
      if (!termId) continue;
      // Restrictive evidence may also be stored as a raw observed term.
      if (hasSensitiveGenre([typeof row.label === "string" ? row.label : "", termId.split(":").pop() ?? ""])) {
        sensitiveGenreTermIds.push(termId);
      }
      const cat =
        typeof row.category === "string" ? row.category.trim().toLowerCase() : "genre";
      if (cat !== "genre" && cat !== "theme" && cat !== "demographic") continue;
      const rawLabel =
        typeof row.label === "string" && row.label.trim() ? row.label.trim() : termId;
      hydrationTermsMap.set(termId, { label: rawLabel, category: cat });
      const bare = termId.includes(":") ? termId.slice(termId.indexOf(":") + 1) : termId;
      const canonical =
        canonicalizeCatalogToken("genre", rawLabel) ??
        canonicalizeCatalogToken("genre", bare) ??
        canonicalizeCatalogToken("genre", termId);
      if (!canonical) {
        invalidGenreTermIds.push(termId);
        continue;
      }
      validGenreTermIds.push(termId);
      taxonomyTermsMap.set(termId, {
        id: canonical.id,
        label: canonical.label,
        rawLabel,
      });
      const list = canonicalToTermIds.get(canonical.id) ?? [];
      list.push(termId);
      canonicalToTermIds.set(canonical.id, list);
    }
  }
  const hasTermCanonicalCollision = Array.from(canonicalToTermIds.values()).some(
    (list) => list.length > 1,
  );

  const sourceStatus: Record<string, CatalogSourceStatus> = {};
  const downSourceIds: string[] = [];
  for (const row of sourceStatusRows) {
    const sid =
      typeof (row.source_id ?? row.id) === "string"
        ? String(row.source_id ?? row.id)
            .trim()
            .toLowerCase()
        : "";
    if (!sid) continue;
    const status = typeof row.status === "string" ? row.status : "unknown";
    const degraded = row.degraded === 1 || row.degraded === true;
    sourceStatus[sid] = { status, degraded };
    if (isSourceDown(sourceStatus[sid])) {
      downSourceIds.push(sid);
    }
  }

  const hasFlatSearchCols = workCols.has("norm_aliases_flat") && workCols.has("norm_authors_flat");
  const hasCharMaskCols = workCols.has("ascii_char_mask") && workCols.has("exact_1char_mask");
  const bWorkCol = pickCol(bCols, ["work_id", "workId"]);
  const isNsfwCol = pickCol(workCols, ["is_nsfw", "isNsfw"]);
  const contentRatingCol = pickCol(workCols, ["content_rating", "contentRating"]);
  const latestChapterAtCol = pickCol(workCols, ["latest_chapter_at", "latestChapterAt"]);
  let hasCompleteFlatSearch = false;
  let hasCompleteCharMasks = false;
  let boundWorkCount = 0;
  let hasUnboundSafeLatest = Boolean(latestChapterAtCol);
  let workIdHasNoNulls = workNotNullCols.has(workIdCol);

  const postSpecs: SqlQuerySpec[] = [];
  const workIdNullPostIdx = !workIdHasNoNulls ? postSpecs.length : -1;
  if (!workIdHasNoNulls) {
    postSpecs.push({
      sql: `SELECT 1 AS missing FROM ${quoteIdent(worksTable)} WHERE ${quoteIdent(workIdCol)} IS NULL LIMIT 1`,
      maxRows: 1,
      expectedCols: ["missing"],
    });
  }
  const flatPostIdx = hasFlatSearchCols ? postSpecs.length : -1;
  if (hasFlatSearchCols && hasCharMaskCols) {
    postSpecs.push({
      sql: `SELECT 1 AS missing FROM ${quoteIdent(worksTable)} WHERE "norm_aliases_flat" IS NULL OR "norm_authors_flat" IS NULL OR "ascii_char_mask" IS NULL OR "exact_1char_mask" IS NULL LIMIT 1`,
      maxRows: 1,
      expectedCols: ["missing"],
    });
  } else if (hasFlatSearchCols) {
    postSpecs.push({
      sql: `SELECT 1 AS missing FROM ${quoteIdent(worksTable)} WHERE "norm_aliases_flat" IS NULL OR "norm_authors_flat" IS NULL LIMIT 1`,
      maxRows: 1,
      expectedCols: ["missing"],
    });
  }
  const boundCountPostIdx = hasAnyBindings && bindingsTable && bWorkCol ? postSpecs.length : -1;
  if (boundCountPostIdx >= 0 && bindingsTable && bWorkCol) {
    postSpecs.push({
      sql: `SELECT COUNT(*) AS cnt FROM (SELECT DISTINCT ${quoteIdent(bWorkCol)} FROM ${quoteIdent(bindingsTable)} WHERE ${quoteIdent(bWorkCol)} IS NOT NULL LIMIT 501)`,
      maxRows: 1,
      expectedCols: ["cnt"],
    });
  }
  const unboundLatestPostIdx =
    latestChapterAtCol && isNsfwCol && contentRatingCol ? postSpecs.length : -1;
  if (unboundLatestPostIdx >= 0 && latestChapterAtCol && isNsfwCol && contentRatingCol) {
    const boundExclusion =
      hasAnyBindings && bindingsTable && bWorkCol
        ? ` AND w.${quoteIdent(workIdCol)} NOT IN (SELECT DISTINCT b.${quoteIdent(bWorkCol)} FROM ${quoteIdent(bindingsTable)} b WHERE b.${quoteIdent(bWorkCol)} IS NOT NULL)`
        : "";
    postSpecs.push({
      sql: `SELECT 1 AS hit FROM ${quoteIdent(worksTable)} w WHERE w.${quoteIdent(isNsfwCol)} = 0 AND w.${quoteIdent(contentRatingCol)} COLLATE NOCASE = 'safe' AND w.${quoteIdent(latestChapterAtCol)} IS NOT NULL${boundExclusion} LIMIT 1`,
      maxRows: 1,
      expectedCols: ["hit"],
    });
  }
  if (postSpecs.length > 0) {
    const postResults = await ctx.executor.executeBatch(postSpecs);
    if (workIdNullPostIdx >= 0) {
      workIdHasNoNulls = postResults[workIdNullPostIdx].length === 0;
    }
    if (flatPostIdx >= 0) {
      const complete = postResults[flatPostIdx].length === 0;
      hasCompleteFlatSearch = complete;
      hasCompleteCharMasks = hasCharMaskCols && complete;
    }
    if (boundCountPostIdx >= 0) {
      boundWorkCount = Number(postResults[boundCountPostIdx]?.[0]?.cnt ?? 0);
    }
    if (unboundLatestPostIdx >= 0) {
      hasUnboundSafeLatest = postResults[unboundLatestPostIdx].length > 0;
    }
  }
  const hasWorksFts = tables.has("works_fts") && hasCompleteFlatSearch;

  const snapshotId =
    (typeof manifest.snapshot_id === "string" && manifest.snapshot_id) ||
    (typeof manifest.source_sha256 === "string" && manifest.source_sha256) ||
    (typeof manifest.created_at === "string" && `v3:${manifest.created_at}`) ||
    ctx.fallbackSnapshotId;

  const schema: DiscoveredSchema = {
      snapshotId,
      manifestNotes: typeof manifest.notes === "string" ? manifest.notes.trim() : undefined,
      manifestWorksCount: access?.scope?.worksCount ?? (Number.isSafeInteger(Number(manifest.works_count))
        ? Number(manifest.works_count)
        : undefined),
      readableExpiresAt: access?.expiresAt ?? 0,
      readableScope: access?.scope,
      verifiedExpectedSnapshotIds,
      worksTable,
      workCols,
      workNotNullCols,
      safeWorkCols,
      workIdCol,
      workIdIsSolePrimaryKey: workPrimaryKey.length === 1 && workPrimaryKey[0].name === workIdCol,
      workIdHasNoNulls,
      titleCol,
      normalizedTitleCol: pickCol(workCols, ["normalized_title"]),
      aliasesCol: pickCol(workCols, ["aliases_json", "aliases", "alternative_titles"]),
      authorsCol: pickCol(workCols, ["authors_json", "authors"]),
      singleAuthorCol: pickCol(workCols, ["author"]),
      formatCol: pickCol(workCols, ["format", "type"]),
      statusCol: pickCol(workCols, ["status"]),
      contentRatingCol,
      isNsfwCol,
      genresJsonCol,
      taxonomyKnownCol: pickCol(workCols, ["taxonomy_known", "genres_known"]),
      popularScoreCol: pickCol(workCols, ["popular_score", "popularScore"]),
      latestChapterAtCol,
      hasPayloadCol: workCols.has("payload"),
      hasFlatSearchCols,
      hasCompleteFlatSearch,
      hasCharMaskCols,
      hasCompleteCharMasks,
      hasWorksFts,
      lookupTable,
      lookupHasKeyAndWorkId: Boolean(
        lookupTable && lookupCols?.has("key") && lookupCols.has("work_id"),
      ),
      taxonomyMode,
      taxonomyTermLabelCol: ttCols?.has("label") ? "tt.label" : "tt.term_id",
      taxonomyTermCatCol: ttCols?.has("category") ? "tt.category" : "'genre'",
      taxonomyTermsMap,
      hydrationTermsMap,
      canonicalToTermIds,
      validGenreTermIds,
      invalidGenreTermIds,
      sensitiveGenreTermIds,
      hasTermCanonicalCollision,
      legacyGenresTable,
      legacyGenreWorkCol,
      legacyGenreValCol,
      legacyGenreHasCat: Boolean(legacyGenreCols?.has("category")),
      bindingsTable,
      bCols,
      bNotNullCols,
      bWorkCol,
      bSourceCol: pickCol(bCols, ["source_id", "sourceId"]),
      bMangaCol: pickCol(bCols, ["source_manga_id", "sourceMangaId", "manga_id", "mangaId"]),
      bIdCol: pickCol(bCols, ["binding_id", "bindingId", "id"]),
      bConfCol: pickCol(bCols, ["confidence", "binding_confidence"]),
      bAvailCol: pickCol(bCols, ["is_available", "isAvailable"]),
      bLangCol: pickCol(bCols, ["language"]),
      hasAttestedChapterLanguage: chapterColsIdx >= 0 && ["work_id", "source_id", "language"].every(
        (column) => extractColumnSet(metaResults[chapterColsIdx]).has(column),
      ),
      bUpdatedCol: pickCol(bCols, ["updated_at", "updatedAt", "last_synced_at"]),
      bIsNsfwCol: pickCol(bCols, ["is_nsfw", "isNsfw"]),
      bContentRatingCol: pickCol(bCols, ["content_rating", "contentRating"]),
      hasAnyBindings,
      boundWorkCount,
      hasUnboundSafeLatest,
      sourceStatus,
      downSourceIds,
      knownSourceIds: access?.scope?.verifiedSources ?? Object.keys(sourceStatus),
      hasKnownTaxonomyTerms:
        taxonomyMode === "normalized" ? taxonomyTermsMap.size > 0 : taxonomyMode !== "none",
  };
  setCachedDiscoveredSchema(ctx.cacheKey, schema);
  return { ok: true, schema };
}

function validateSchemaCapabilities(
  schema: DiscoveredSchema,
  params: {
    hideNsfw: boolean;
    q: string;
    requestedSources: readonly string[];
    requestedLanguages: readonly string[];
    onlyAvailable: boolean;
    includeGenreIds: readonly string[];
    excludeGenreIds: readonly string[];
    formatIds: readonly string[];
    statusIds: readonly string[];
  },
): IndexedCatalogUnavailableReason | null {
  // Fail closed when safe-mode content policy cannot be evaluated on indexed columns.
  if (params.hideNsfw && !schema.contentRatingCol && !schema.isNsfwCol) {
    return "unsupported-schema-version";
  }

  // Historical blob-only payload schemas that lack extracted indexed columns must fail closed
  // instead of silently returning unsafe, truncated, or empty results.
  if (schema.hasPayloadCol) {
    if (!schema.contentRatingCol) {
      return "unsupported-schema-version";
    }
    if (params.formatIds.length > 0 && !schema.formatCol) {
      return "unsupported-schema-version";
    }
    if (params.statusIds.length > 0 && !schema.statusCol) {
      return "unsupported-schema-version";
    }
    if (
      (params.includeGenreIds.length > 0 || params.excludeGenreIds.length > 0) &&
      schema.taxonomyMode === "none"
    ) {
      return "unsupported-schema-version";
    }
    if (params.q && !schema.normalizedTitleCol && !schema.aliasesCol) {
      return "unsupported-schema-version";
    }
  }

  if (
    schema.bindingsTable &&
    (params.requestedSources.length > 0 ||
      params.requestedLanguages.length > 0 ||
      params.onlyAvailable) &&
    (!schema.bWorkCol || !schema.bSourceCol)
  ) {
    return "corrupt-database";
  }

  return null;
}

function buildWorkSafeFragment(schema: DiscoveredSchema): SqlFragment {
  const parts: string[] = [];
  const args: SqlScalar[] = [];
  if (schema.isNsfwCol) {
    const col = `w.${quoteIdent(schema.isNsfwCol)}`;
    parts.push(
      schema.workNotNullCols.has(schema.isNsfwCol) ? `${col} = 0` : `(${col} = 0 OR ${col} IS NULL)`,
    );
  }
  if (schema.contentRatingCol) {
    parts.push(`w.${quoteIdent(schema.contentRatingCol)} COLLATE NOCASE = 'safe'`);
  } else {
    // Without content_rating, sanitizeRating returns 'unknown' -> never safe.
    return { sql: "0 = 1", args: [] };
  }
  if (schema.taxonomyMode === "normalized" && schema.sensitiveGenreTermIds.length > 0) {
    parts.push(`NOT EXISTS (SELECT 1 FROM "work_taxonomy" wt WHERE wt.work_id = w.${quoteIdent(schema.workIdCol)} AND wt.term_id IN (${placeholders(schema.sensitiveGenreTermIds.length)}))`);
    args.push(...schema.sensitiveGenreTermIds);
  }
  return { sql: parts.join(" AND "), args };
}

function bindingLanguageExpr(schema: DiscoveredSchema, alias: string): string | null {
  if (!schema.hasAttestedChapterLanguage) {
    return schema.bLangCol ? `${alias}.${quoteIdent(schema.bLangCol)}` : null;
  }
  if (!schema.bindingsTable || !schema.bWorkCol || !schema.bSourceCol) return null;
  const work = `${alias}.${quoteIdent(schema.bWorkCol)}`;
  const source = `${alias}.${quoteIdent(schema.bSourceCol)}`;
  return `(SELECT CASE WHEN COUNT(*) = 1 THEN MIN(c.language) END FROM "chapters" c
    WHERE c.work_id = ${work} AND c.source_id = ${source} AND
      (SELECT COUNT(*) FROM ${quoteIdent(schema.bindingsTable)} peers
        WHERE peers.${quoteIdent(schema.bWorkCol)} = ${work} AND peers.${quoteIdent(schema.bSourceCol)} = ${source}) = 1)`;
}

function buildBindingLanguageMatch(
  schema: DiscoveredSchema,
  alias: string,
  requestedLanguages: readonly string[],
): SqlFragment {
  if (requestedLanguages.length === 0) {
    return { sql: "1 = 1", args: [] };
  }
  const colExpr = bindingLanguageExpr(schema, alias);
  if (!colExpr) {
    return { sql: "0 = 1", args: [] };
  }
  const normExpr = `LOWER(TRIM(COALESCE(${colExpr}, '')))`;
  const baseExpr = `CASE WHEN INSTR(${normExpr}, '-') > 0 THEN SUBSTR(${normExpr}, 1, INSTR(${normExpr}, '-') - 1) ELSE ${normExpr} END`;
  const exactAndBaseTargets = Array.from(
    new Set(
      requestedLanguages.flatMap((lang) => {
        const lower = lang.toLowerCase();
        const base = lower.split("-")[0];
        return base && base !== lower ? [lower, base] : [lower];
      }),
    ),
  );
  const rawTargets = requestedLanguages.map((l) => l.toLowerCase());
  return {
    sql: `${normExpr} != '' AND ${normExpr} != 'unknown' AND (${normExpr} IN (${placeholders(exactAndBaseTargets.length)}) OR ${baseExpr} IN (${placeholders(rawTargets.length)}))`,
    args: [...exactAndBaseTargets, ...rawTargets],
  };
}

function buildScopedBindingFragment(
  schema: DiscoveredSchema,
  alias: string,
  params: {
    requestedSources: readonly string[];
    requestedLanguages: readonly string[];
    hideNsfw: boolean;
  },
): SqlFragment {
  const frags: SqlFragment[] = [];

  if (params.requestedSources.length > 0) {
    if (!schema.bSourceCol) {
      return { sql: "0 = 1", args: [] };
    }
    frags.push({
      sql: `${alias}.${quoteIdent(schema.bSourceCol)} COLLATE NOCASE IN (${placeholders(params.requestedSources.length)})`,
      args: [...params.requestedSources],
    });
  }

  if (params.requestedLanguages.length > 0) {
    frags.push(buildBindingLanguageMatch(schema, alias, params.requestedLanguages));
  }

  if (params.hideNsfw) {
    if (schema.bIsNsfwCol) {
      frags.push({
        sql: `COALESCE(${alias}.${quoteIdent(schema.bIsNsfwCol)}, 0) = 0`,
        args: [],
      });
    }
    if (schema.bContentRatingCol) {
      const col = `${alias}.${quoteIdent(schema.bContentRatingCol)}`;
      frags.push({
        sql: `(${col} IS NULL OR TRIM(${col}) = '' OR ${col} COLLATE NOCASE = 'safe')`,
        args: [],
      });
    }
  }

  return andFragments(frags);
}

function buildBindingAvailableFragment(schema: DiscoveredSchema, alias: string): SqlFragment {
  const frags: SqlFragment[] = [];
  if (schema.bAvailCol) {
    const col = `${alias}.${quoteIdent(schema.bAvailCol)}`;
    frags.push({
      sql: schema.bNotNullCols.has(schema.bAvailCol) ? `${col} = 1` : `COALESCE(${col}, 1) = 1`,
      args: [],
    });
  }
  if (schema.downSourceIds.length > 0 && schema.bSourceCol) {
    frags.push({
      sql: `${alias}.${quoteIdent(schema.bSourceCol)} COLLATE NOCASE NOT IN (${placeholders(schema.downSourceIds.length)})`,
      args: [...schema.downSourceIds],
    });
  }
  return andFragments(frags);
}

function buildWorkHasBindingFragment(
  schema: DiscoveredSchema,
  bindingFilter: SqlFragment,
): SqlFragment {
  if (!schema.bindingsTable || !schema.bWorkCol || !schema.hasAnyBindings) {
    return { sql: "0 = 1", args: [] };
  }
  const where = andFragments([
    {
      sql: `b.${quoteIdent(schema.bWorkCol)} IS NOT NULL`,
      args: [],
    },
    bindingFilter,
  ]);
  return {
    sql: `w.${quoteIdent(schema.workIdCol)} IN (SELECT DISTINCT b.${quoteIdent(schema.bWorkCol)} FROM ${quoteIdent(schema.bindingsTable)} b WHERE ${where.sql})`,
    args: where.args,
  };
}

const MAX_LEXICAL_CANDIDATES = 8_000;

const projectedTextShape = `CASE WHEN json_valid(w."search_text_json") THEN
  json_type(w."search_text_json", '$.title') IS 'array' AND
  json_type(w."search_text_json", '$.aliases') IS 'array' AND
  json_type(w."search_text_json", '$.authors') IS 'array'
  ELSE 0 END`;

function projectionContains(term: string): string {
  const projection = 'w."search_text_json"';
  const withoutKeys = ["title", "aliases", "authors"].reduce((sql, key) =>
    key.includes(term) ? `REPLACE(${sql}, '"${key}":', '')` : sql, projection);
  return `(INSTR(${withoutKeys}, ?) > 0 OR INSTR(${projection}, CHAR(92)) > 0)`;
}

function buildFlatTitleExpr(schema: DiscoveredSchema, ntCol: string): string {
  return schema.workCols.has("search_text_json")
    ? `(CASE WHEN SUBSTR(w."search_text_json", 1, 13) = '{"title":[""]' THEN '' ELSE ${ntCol} END)`
    : ntCol;
}

function quoteFtsTrigramTerm(token: string): string {
  return `"${token.replaceAll('"', '""')}"`;
}

/**
 * Builds an exact FTS5 trigram prefilter for `k`-edit Levenshtein matching (zero false negatives).
 * For `k = 1` and `L >= 6`, every single-edit mutation leaves either a `L-3` edge substring
 * or an `(prefix AND suffix)` pair of `>= 3`-char substrings intact.
 */
export function buildFtsFuzzyMatchExpr(
  codePoints: readonly string[],
  normalizedLength: number,
  maxEdits: number,
): string | null {
  const len = codePoints.length;
  if (maxEdits <= 0 || len < 5) return null;

  if (len === normalizedLength) {
    if (maxEdits === 1 && len >= 6) {
      const clauses = [
        quoteFtsTrigramTerm(codePoints.slice(3).join("")),
      ];
      for (let p = 3; p <= len - 4; p += 1) {
        clauses.push(
          `(${quoteFtsTrigramTerm(codePoints.slice(0, p).join(""))} AND ${quoteFtsTrigramTerm(codePoints.slice(p + 1).join(""))})`,
        );
      }
      clauses.push(quoteFtsTrigramTerm(codePoints.slice(0, len - 3).join("")));
      return [...new Set(clauses)].join(" OR ");
    }

    if (maxEdits >= 2 && maxEdits <= 14 && len >= 3 * (maxEdits + 2)) {
      const partsCount = maxEdits + 2;
      const chunks: string[] = [];
      for (let i = 0; i < partsCount; i += 1) {
        const chunk = codePoints
          .slice(Math.floor((i * len) / partsCount), Math.floor(((i + 1) * len) / partsCount))
          .join("");
        if (chunk.length < 3) {
          chunks.length = 0;
          break;
        }
        chunks.push(chunk);
      }
      if (chunks.length === partsCount) {
        const pairs: string[] = [];
        for (let i = 0; i < chunks.length; i += 1) {
          for (let j = i + 1; j < chunks.length; j += 1) {
            pairs.push(`(${quoteFtsTrigramTerm(chunks[i])} AND ${quoteFtsTrigramTerm(chunks[j])})`);
          }
        }
        return pairs.join(" OR ");
      }
    }
  }

  const segments = maxEdits + 1;
  const fallbackPieces: string[] = [];
  for (let i = 0; i < segments; i += 1) {
    const piece = codePoints
      .slice(Math.floor((i * len) / segments), Math.floor(((i + 1) * len) / segments))
      .join("");
    if (!piece || Array.from(piece).length < 3) return null;
    fallbackPieces.push(piece);
  }
  return fallbackPieces.map(quoteFtsTrigramTerm).join(" OR ");
}

function buildFtsLexicalPrefilter(schema: DiscoveredSchema, normalized: string): SqlFragment | null {
  if (!schema.hasWorksFts || !normalized) return null;
  const longTokens = normalized.split(" ").filter((tok) => Array.from(tok).length >= 3);
  if (longTokens.length === 0) return null;
  return {
    sql: `w.rowid IN (SELECT rowid FROM "works_fts" WHERE "works_fts" MATCH ?)`,
    args: [longTokens.map(quoteFtsTrigramTerm).join(" AND ")],
  };
}

function asciiCharBit(ch: string): number | null {
  if (ch.length !== 1) return null;
  const code = ch.charCodeAt(0);
  if (code >= 97 && code <= 122) return Number(BigInt(1) << BigInt(code - 97));
  if (code >= 48 && code <= 57) return Number(BigInt(1) << BigInt(26 + (code - 48)));
  return null;
}

function buildProjectedLexicalMatch(schema: DiscoveredSchema, query: string): SqlFragment {
  const normalized = normalizeTitle(query);
  if (!normalized || (!schema.workCols.has("search_text_json") && !schema.hasFlatSearchCols)) {
    return { sql: "0", args: [] };
  }
  const tokens = normalized.split(" ");
  const longestToken = tokens.reduce((a, b) => a.length >= b.length ? a : b);
  const legacyMatchSql = `CASE WHEN ${projectionContains(longestToken)} AND (${projectedTextShape})
      THEN EXISTS (SELECT 1 FROM json_tree(w."search_text_json") term
        WHERE term.type = 'text' AND term.path IN ('$.title', '$.aliases', '$.authors')
          AND ${tokens.map(() => "INSTR(term.value, ?) > 0").join(" AND ")})
      ELSE 0 END`;

  if (!schema.hasFlatSearchCols || !schema.normalizedTitleCol) {
    return { sql: legacyMatchSql, args: [longestToken, ...tokens] };
  }

  const ftsPre = buildFtsLexicalPrefilter(schema, normalized);
  const ntCol = buildFlatTitleExpr(schema, `w.${quoteIdent(schema.normalizedTitleCol)}`);
  if (tokens.length === 1) {
    const tok = tokens[0];
    if (schema.hasCompleteCharMasks && Array.from(tok).length === 1) {
      const bit = asciiCharBit(tok);
      if (bit !== null) {
        return {
          sql: `(w."ascii_char_mask" & ?) != 0`,
          args: [bit],
        };
      }
    }
    if (schema.hasCompleteFlatSearch) {
      const flatSingle: SqlFragment = {
        sql: `(INSTR(${ntCol}, ?) > 0 OR INSTR(w."norm_aliases_flat", ?) > 0 OR INSTR(w."norm_authors_flat", ?) > 0)`,
        args: [tok, tok, tok],
      };
      return ftsPre ? andFragments([ftsPre, flatSingle]) : flatSingle;
    }
    return {
      sql: `CASE WHEN w."norm_aliases_flat" IS NOT NULL AND w."norm_authors_flat" IS NOT NULL
        THEN (INSTR(${ntCol}, ?) > 0 OR INSTR(w."norm_aliases_flat", ?) > 0 OR INSTR(w."norm_authors_flat", ?) > 0)
        ELSE (${legacyMatchSql}) END`,
      args: [tok, tok, tok, longestToken, ...tokens],
    };
  }

  const titleAnd = tokens.map(() => `INSTR(${ntCol}, ?) > 0`).join(" AND ");
  const aliasesPre = tokens.map(() => `INSTR(w."norm_aliases_flat", ?) > 0`).join(" AND ");
  const authorsPre = tokens.map(() => `INSTR(w."norm_authors_flat", ?) > 0`).join(" AND ");
  const itemAnd = tokens.map(() => "INSTR(term.value, ?) > 0").join(" AND ");
  const flatMultiSql = `(
    (${titleAnd}) OR
    ((${aliasesPre}) AND EXISTS (SELECT 1 FROM json_each(json_extract(w."search_text_json", '$.aliases')) term WHERE term.type = 'text' AND ${itemAnd})) OR
    ((${authorsPre}) AND EXISTS (SELECT 1 FROM json_each(json_extract(w."search_text_json", '$.authors')) term WHERE term.type = 'text' AND ${itemAnd}))
  )`;
  const flatMultiArgs = [...tokens, ...tokens, ...tokens, ...tokens, ...tokens];

  if (schema.hasCompleteFlatSearch) {
    const flatMulti: SqlFragment = { sql: flatMultiSql, args: flatMultiArgs };
    return ftsPre ? andFragments([ftsPre, flatMulti]) : flatMulti;
  }
  return {
    sql: `CASE WHEN w."norm_aliases_flat" IS NOT NULL AND w."norm_authors_flat" IS NOT NULL
      THEN (${flatMultiSql})
      ELSE (${legacyMatchSql}) END`,
    args: [...flatMultiArgs, longestToken, ...tokens],
  };
}

function buildProjectedLexicalScore(schema: DiscoveredSchema, query: string): SqlFragment {
  const normalized = normalizeTitle(query);
  if (!normalized || (!schema.workCols.has("search_text_json") && !schema.hasFlatSearchCols)) {
    return { sql: "0.0", args: [] };
  }
  const tokens = normalized.split(" ");
  const longestToken = tokens.reduce((a, b) => a.length >= b.length ? a : b);
  const weight = (title: number, alias: number, author: number) =>
    `CASE term.path WHEN '$.title' THEN ${title} WHEN '$.aliases' THEN ${alias} ELSE ${author} END`;
  const tokenClause = tokens.length > 1
    ? `CASE WHEN ${tokens.map(() => "INSTR(term.value, ?) > 0").join(" AND ")}
        THEN ${weight(0.78, 0.74, 0.72)} ELSE 0.0 END`
    : "0.0";
  const legacyScoreSql = `CASE WHEN ${projectionContains(longestToken)} AND (${projectedTextShape}) THEN COALESCE((
      SELECT MAX(CASE INSTR(term.value, ?)
        WHEN 1 THEN CASE WHEN term.value = ? THEN ${weight(1, 0.97, 0.94)} ELSE ${weight(0.92, 0.89, 0.87)} END
        WHEN 0 THEN ${tokenClause}
        ELSE ${weight(0.84, 0.8, 0.78)} END)
      FROM json_tree(w."search_text_json") term
      WHERE term.type = 'text' AND term.path IN ('$.title', '$.aliases', '$.authors')
    ), 0.0) ELSE 0.0 END`;
  const legacyArgs = [longestToken, normalized, normalized, ...(tokens.length > 1 ? tokens : [])];

  if (!schema.hasFlatSearchCols || !schema.normalizedTitleCol) {
    return { sql: legacyScoreSql, args: legacyArgs };
  }

  const ntCol = buildFlatTitleExpr(schema, `w.${quoteIdent(schema.normalizedTitleCol)}`);
  const d = `CHAR(31)`;
  const commonPrefixBranches = `
    WHEN ${ntCol} = ? THEN 1.0
    WHEN INSTR(w."norm_aliases_flat", ${d} || ? || ${d}) > 0 THEN 0.97
    WHEN INSTR(w."norm_authors_flat", ${d} || ? || ${d}) > 0 THEN 0.94
    WHEN INSTR(${ntCol}, ?) = 1 THEN 0.92
    WHEN INSTR(w."norm_aliases_flat", ${d} || ?) > 0 THEN 0.89
    WHEN INSTR(w."norm_authors_flat", ${d} || ?) > 0 THEN 0.87
    WHEN INSTR(${ntCol}, ?) > 0 THEN 0.84
    WHEN INSTR(w."norm_aliases_flat", ?) > 0 THEN 0.8
    WHEN INSTR(w."norm_authors_flat", ?) > 0 THEN 0.78`;
  const commonPrefixArgs = [
    normalized, normalized, normalized,
    normalized, normalized, normalized,
    normalized, normalized, normalized,
  ];

  let flatScoreSql: string;
  let flatScoreArgs: SqlScalar[];
  if (tokens.length === 1) {
    flatScoreSql = `CASE ${commonPrefixBranches} ELSE 0.0 END`;
    flatScoreArgs = commonPrefixArgs;
  } else {
    const titleAnd = tokens.map(() => `INSTR(${ntCol}, ?) > 0`).join(" AND ");
    const aliasesPre = tokens.map(() => `INSTR(w."norm_aliases_flat", ?) > 0`).join(" AND ");
    const authorsPre = tokens.map(() => `INSTR(w."norm_authors_flat", ?) > 0`).join(" AND ");
    const itemAnd = tokens.map(() => "INSTR(term.value, ?) > 0").join(" AND ");
    flatScoreSql = `CASE ${commonPrefixBranches}
      WHEN ${titleAnd} THEN 0.78
      WHEN (${aliasesPre}) AND EXISTS (SELECT 1 FROM json_each(json_extract(w."search_text_json", '$.aliases')) term WHERE term.type = 'text' AND ${itemAnd}) THEN 0.74
      WHEN (${authorsPre}) AND EXISTS (SELECT 1 FROM json_each(json_extract(w."search_text_json", '$.authors')) term WHERE term.type = 'text' AND ${itemAnd}) THEN 0.72
      ELSE 0.0 END`;
    flatScoreArgs = [...commonPrefixArgs, ...tokens, ...tokens, ...tokens, ...tokens, ...tokens];
  }

  if (schema.hasCompleteFlatSearch) {
    return { sql: flatScoreSql, args: flatScoreArgs };
  }
  return {
    sql: `CASE WHEN w."norm_aliases_flat" IS NOT NULL AND w."norm_authors_flat" IS NOT NULL
      THEN (${flatScoreSql})
      ELSE (${legacyScoreSql}) END`,
    args: [...flatScoreArgs, ...legacyArgs],
  };
}

async function scoreLexicalMatches(
  ctx: IndexedCatalogQueryContext,
  schema: DiscoveredSchema,
  query: string,
  scope: SqlFragment,
  projectedMatch: SqlFragment,
): Promise<string | null> {
  const normalized = normalizeTitle(query);
  if (!normalized) return "{}";
  const codePoints = Array.from(normalized);
  const terms = new Set([normalized.split(" ").reduce((a, b) => a.length >= b.length ? a : b)]);
  const maxComparableLength = Math.floor((normalized.length * 100) / 84);
  const maxEdits = Math.floor((maxComparableLength * 16) / 100);
  const canMatchFuzzy = normalized.length >= 5 && maxEdits > 0;
  if (!canMatchFuzzy && schema.hasCompleteFlatSearch && !(schema.lookupTable && schema.lookupHasKeyAndWorkId)) {
    return "{}";
  }
  if (canMatchFuzzy) {
    // At least one of k + 1 disjoint query segments survives k UTF-16 edits.
    const segments = maxEdits + 1;
    for (let i = 0; i < segments; i += 1) {
      const segment = codePoints.slice(
        Math.floor(i * codePoints.length / segments),
        Math.floor((i + 1) * codePoints.length / segments),
      ).join("");
      if (!segment) { terms.clear(); break; }
      terms.add(segment);
    }
  }
  const clauses: SqlFragment[] = [];
  if (schema.workCols.has("search_text_json") && terms.size > 0) {
    const projection = 'w."search_text_json"';
    const pieces = [...terms];
    const ntCol = schema.normalizedTitleCol
      ? buildFlatTitleExpr(schema, `w.${quoteIdent(schema.normalizedTitleCol)}`)
      : null;
    const minComparableLength = Math.ceil((normalized.length * 84) / 100);

    if (schema.hasCompleteFlatSearch && ntCol) {
      if (!canMatchFuzzy) {
        clauses.push({ sql: "0", args: [] });
      } else {
        const ftsFuzzyMatch = schema.hasWorksFts
          ? buildFtsFuzzyMatchExpr(codePoints, normalized.length, maxEdits)
          : null;
        const ftsFuzzyPrefix = ftsFuzzyMatch
          ? `w.rowid IN (SELECT rowid FROM "works_fts" WHERE "works_fts" MATCH ?) AND `
          : "";
        const ftsFuzzyArgs = ftsFuzzyMatch ? [ftsFuzzyMatch] : [];
        const piecesNt = pieces.map(() => `INSTR(${ntCol}, ?) > 0`).join(" OR ");
        const piecesAl = pieces.map(() => `INSTR(w."norm_aliases_flat", ?) > 0`).join(" OR ");
        const piecesAu = pieces.map(() => `INSTR(w."norm_authors_flat", ?) > 0`).join(" OR ");
        const piecesTerm = pieces.map(() => "INSTR(term.value, ?) > 0").join(" OR ");
        const lenGuard = (expr: string) =>
          `LENGTH(${expr}) <= ? AND CASE WHEN LENGTH(CAST(${expr} AS BLOB)) = LENGTH(${expr}) THEN LENGTH(${expr}) ELSE 2 * LENGTH(${expr}) END >= ?`;
        clauses.push({
          sql: `(${ftsFuzzyPrefix}(
            (${ntCol} <> '' AND ${lenGuard(ntCol)} AND (${piecesNt})) OR
            (w."norm_aliases_flat" <> '' AND (${piecesAl}) AND EXISTS (
              SELECT 1 FROM json_each(json_extract(${projection}, '$.aliases')) term
              WHERE term.type = 'text' AND ${lenGuard("term.value")} AND (${piecesTerm})
            )) OR
            (w."norm_authors_flat" <> '' AND (${piecesAu}) AND EXISTS (
              SELECT 1 FROM json_each(json_extract(${projection}, '$.authors')) term
              WHERE term.type = 'text' AND ${lenGuard("term.value")} AND (${piecesTerm})
            ))
          ) AND (${projectedMatch.sql}) = 0)`,
          args: [
            ...ftsFuzzyArgs,
            maxComparableLength, minComparableLength, ...pieces,
            ...pieces, maxComparableLength, minComparableLength, ...pieces,
            ...pieces, maxComparableLength, minComparableLength, ...pieces,
            ...projectedMatch.args,
          ],
        });
      }
    } else {
      clauses.push({
        sql: `CASE WHEN NOT (${projectedTextShape}) THEN 1
          ${!canMatchFuzzy ? "ELSE 0" : `ELSE (${pieces.map(projectionContains).join(" OR ")})
          AND EXISTS (
            SELECT 1 FROM json_each(${projection}) field
            JOIN json_each(CASE WHEN field.type = 'array' THEN field.value ELSE '[]' END) term
            WHERE field.key IN ('title', 'aliases', 'authors') AND term.type = 'text'
              AND LENGTH(term.value) <= ?
              AND CASE WHEN LENGTH(CAST(term.value AS BLOB)) = LENGTH(term.value)
                THEN LENGTH(term.value) ELSE 2 * LENGTH(term.value) END >= ?
              AND (${pieces.map(() => "INSTR(term.value, ?) > 0").join(" OR ")})
          ) AND (${projectedMatch.sql}) = 0`}
          END`,
        args: !canMatchFuzzy ? [] : [
          ...pieces,
          maxComparableLength,
          minComparableLength,
          ...pieces,
          ...projectedMatch.args,
        ],
      });
    }
  }
  const col = (name: string | null) => name ? `w.${quoteIdent(name)}` : "NULL";
  if (clauses.length > 0 && schema.lookupTable && schema.lookupHasKeyAndWorkId) {
    clauses[0] = orFragments([clauses[0], {
      sql: `w."search_text_json" IS NULL AND w.${quoteIdent(schema.workIdCol)} IN (SELECT work_id FROM ${quoteIdent(schema.lookupTable)} WHERE (key >= ? AND key < ?) OR (key >= ? AND key < ?))`,
      args: [`title:${normalized}`, `title:${normalized}\uffff`, `author:${normalized}`, `author:${normalized}\uffff`],
    }]);
  }
  const where = andFragments([scope, ...clauses]);
  const [candidates] = await ctx.executor.executeBatch([{
    sql: `SELECT ${col(schema.workIdCol)} AS id, ${col(schema.titleCol)} AS title,
      ${col(schema.aliasesCol)} AS aliases, ${col(schema.authorsCol)} AS authors,
      ${col(schema.singleAuthorCol)} AS author FROM ${quoteIdent(schema.worksTable)} w
      WHERE ${where.sql} LIMIT ${MAX_LEXICAL_CANDIDATES + 1}`,
    args: where.args,
    maxRows: MAX_LEXICAL_CANDIDATES + 1,
    expectedCols: ["id", "title", "aliases", "authors", "author"],
  }]);
  if (candidates.length > MAX_LEXICAL_CANDIDATES) return null;
  const scores: Record<string, number> = Object.create(null);
  for (const row of candidates) {
    if (typeof row.title !== "string") continue;
    const score = computeLexicalRelevance(query, {
      title: row.title,
      aliases: parseJsonStringArray(row.aliases) ?? [],
      authors: parseJsonStringArray(row.authors) ?? (typeof row.author === "string" ? [row.author] : []),
    });
    if (score > 0) scores[String(row.id)] = score;
  }
  return JSON.stringify(scores);
}

function buildGenresKnownFragment(
  schema: DiscoveredSchema,
  validRawInlineGenres?: readonly string[],
): SqlFragment {
  const taxCol = schema.taxonomyKnownCol ? `w.${quoteIdent(schema.taxonomyKnownCol)}` : null;

  if (schema.taxonomyMode === "normalized") {
    const validTermsCheck: SqlFragment =
      schema.validGenreTermIds.length > 0
        ? {
            sql: `EXISTS (SELECT 1 FROM "work_taxonomy" wt WHERE wt.work_id = w.${quoteIdent(schema.workIdCol)} AND wt.term_id IN (${placeholders(schema.validGenreTermIds.length)}))`,
            args: [...schema.validGenreTermIds],
          }
        : { sql: "0 = 1", args: [] };

    const invalidOnlyGuard: SqlFragment | null =
      schema.invalidGenreTermIds.length > 0
        ? {
            sql: `NOT EXISTS (SELECT 1 FROM "work_taxonomy" wt WHERE wt.work_id = w.${quoteIdent(schema.workIdCol)} AND wt.term_id IN (${placeholders(schema.invalidGenreTermIds.length)})) OR (${validTermsCheck.sql})`,
            args: [...schema.invalidGenreTermIds, ...validTermsCheck.args],
          }
        : null;

    if (taxCol && schema.taxonomyKnownCol) {
      const knownByFlagOrNull: SqlFragment = schema.workNotNullCols.has(schema.taxonomyKnownCol)
        ? { sql: `${taxCol} = 1`, args: [] }
        : {
            sql: `(${taxCol} = 1 OR (${taxCol} IS NULL AND (${validTermsCheck.sql})))`,
            args: [...validTermsCheck.args],
          };
      return invalidOnlyGuard ? andFragments([knownByFlagOrNull, invalidOnlyGuard]) : knownByFlagOrNull;
    }

    return validTermsCheck;
  }

  if (schema.taxonomyMode === "inline-json" && schema.genresJsonCol) {
    const gCol = `w.${quoteIdent(schema.genresJsonCol)}`;
    const validRawCheck: SqlFragment =
      validRawInlineGenres && validRawInlineGenres.length > 0
        ? {
            sql: `EXISTS (SELECT 1 FROM json_each(${gCol}) je WHERE je.type = 'text' AND je.value IN (${placeholders(validRawInlineGenres.length)}))`,
            args: [...validRawInlineGenres],
          }
        : {
            sql: `EXISTS (SELECT 1 FROM json_each(${gCol}) je WHERE je.type = 'text' AND TRIM(je.value) != '' AND LOWER(TRIM(je.value)) != 'unknown')`,
            args: [],
          };

    const jsonArrayKnown: SqlFragment = {
      sql: `(${gCol} IS NOT NULL AND json_valid(${gCol}) AND json_type(${gCol}) = 'array' AND (NOT EXISTS (SELECT 1 FROM json_each(${gCol}) je WHERE je.type = 'text' AND TRIM(je.value) != '') OR (${validRawCheck.sql})))`,
      args: validRawCheck.args,
    };

    if (taxCol) {
      return {
        sql: `(${jsonArrayKnown.sql}) OR (${gCol} IS NULL AND ${taxCol} = 1)`,
        args: jsonArrayKnown.args,
      };
    }
    return jsonArrayKnown;
  }

  if (
    schema.taxonomyMode === "legacy-table" &&
    schema.legacyGenresTable &&
    schema.legacyGenreWorkCol &&
    schema.legacyGenreValCol
  ) {
    const catFilter = schema.legacyGenreHasCat ? ` AND (g.category IS NULL OR g.category = 'genre')` : "";
    const hasRows: SqlFragment = {
      sql: `EXISTS (SELECT 1 FROM ${quoteIdent(schema.legacyGenresTable)} g WHERE g.${quoteIdent(schema.legacyGenreWorkCol)} = w.${quoteIdent(schema.workIdCol)}${catFilter} AND TRIM(COALESCE(g.${quoteIdent(schema.legacyGenreValCol)}, '')) != '' AND LOWER(TRIM(g.${quoteIdent(schema.legacyGenreValCol)})) != 'unknown')`,
      args: [],
    };
    if (taxCol) {
      return {
        sql: `(${taxCol} = 1 OR (${taxCol} IS NULL AND (${hasRows.sql})))`,
        args: hasRows.args,
      };
    }
    return hasRows;
  }

  if (taxCol) {
    return { sql: `${taxCol} = 1`, args: [] };
  }
  return { sql: "0 = 1", args: [] };
}

function buildWorkHasCanonicalGenreFragment(
  schema: DiscoveredSchema,
  canonicalGenreId: string,
  canonicalToRawValues?: ReadonlyMap<string, string[]>,
): SqlFragment {
  if (schema.taxonomyMode === "normalized") {
    const termIds = schema.canonicalToTermIds.get(canonicalGenreId) ?? [];
    if (termIds.length === 0) return { sql: "0 = 1", args: [] };
    return {
      sql: `EXISTS (SELECT 1 FROM "work_taxonomy" wt WHERE wt.work_id = w.${quoteIdent(schema.workIdCol)} AND wt.term_id IN (${placeholders(termIds.length)}))`,
      args: [...termIds],
    };
  }

  if (schema.taxonomyMode === "inline-json" && schema.genresJsonCol) {
    const gCol = `w.${quoteIdent(schema.genresJsonCol)}`;
    const rawValues = canonicalToRawValues?.get(canonicalGenreId);
    if (rawValues !== undefined) {
      if (rawValues.length === 0) return { sql: "0 = 1", args: [] };
      return {
        sql: `(${gCol} IS NOT NULL AND json_valid(${gCol}) AND json_type(${gCol}) = 'array' AND EXISTS (SELECT 1 FROM json_each(${gCol}) je WHERE je.type = 'text' AND je.value IN (${placeholders(rawValues.length)})))`,
        args: [...rawValues],
      };
    }
    const aliases = expandKnownAliases([canonicalGenreId], KNOWN_GENRE_ALIASES);
    return {
      sql: `(${gCol} IS NOT NULL AND json_valid(${gCol}) AND json_type(${gCol}) = 'array' AND EXISTS (SELECT 1 FROM json_each(${gCol}) je WHERE je.type = 'text' AND LOWER(TRIM(je.value)) IN (${placeholders(aliases.length)})))`,
      args: aliases,
    };
  }

  if (
    schema.taxonomyMode === "legacy-table" &&
    schema.legacyGenresTable &&
    schema.legacyGenreWorkCol &&
    schema.legacyGenreValCol
  ) {
    const catFilter = schema.legacyGenreHasCat ? ` AND (g.category IS NULL OR g.category = 'genre')` : "";
    const rawValues = canonicalToRawValues?.get(canonicalGenreId);
    if (rawValues !== undefined) {
      if (rawValues.length === 0) return { sql: "0 = 1", args: [] };
      return {
        sql: `EXISTS (SELECT 1 FROM ${quoteIdent(schema.legacyGenresTable)} g WHERE g.${quoteIdent(schema.legacyGenreWorkCol)} = w.${quoteIdent(schema.workIdCol)}${catFilter} AND g.${quoteIdent(schema.legacyGenreValCol)} IN (${placeholders(rawValues.length)}))`,
        args: [...rawValues],
      };
    }
    const aliases = expandKnownAliases([canonicalGenreId], KNOWN_GENRE_ALIASES);
    return {
      sql: `EXISTS (SELECT 1 FROM ${quoteIdent(schema.legacyGenresTable)} g WHERE g.${quoteIdent(schema.legacyGenreWorkCol)} = w.${quoteIdent(schema.workIdCol)}${catFilter} AND LOWER(TRIM(g.${quoteIdent(schema.legacyGenreValCol)})) IN (${placeholders(aliases.length)}))`,
      args: aliases,
    };
  }

  return { sql: "0 = 1", args: [] };
}

interface TaxonomyPredicateSet {
  matched: SqlFragment;
  excludedSolelyForUnknown: SqlFragment;
}

function buildTaxonomyPredicates(
  schema: DiscoveredSchema,
  params: {
    includeGenreIds: readonly string[];
    genreMode: "and" | "or";
    genreExcludeMode: "and" | "or";
    excludeGenreIds: readonly string[];
    formatIds: readonly string[];
    statusIds: readonly string[];
    matchingRawFormats?: readonly string[];
    unknownRawFormats?: readonly string[];
    matchingRawStatuses?: readonly string[];
    unknownRawStatuses?: readonly string[];
    canonicalToRawGenres?: ReadonlyMap<string, string[]>;
    validRawInlineGenres?: readonly string[];
  },
): TaxonomyPredicateSet {
  const matchedFrags: SqlFragment[] = [];
  const unknownFailBranches: SqlFragment[] = [];
  const knownMismatchBranches: SqlFragment[] = [];

  // 1. Genre include & exclude (Q9 + Q13)
  const hasGenreFilter = params.includeGenreIds.length > 0 || params.excludeGenreIds.length > 0;
  if (hasGenreFilter) {
    const genresKnown = buildGenresKnownFragment(schema, params.validRawInlineGenres);
    matchedFrags.push(genresKnown);
    unknownFailBranches.push({
      sql: `NOT (${genresKnown.sql})`,
      args: [...genresKnown.args],
    });

    const genreMismatchParts: SqlFragment[] = [];

    if (params.includeGenreIds.length > 0) {
      if (params.genreMode === "or") {
        const anyInc = orFragments(
          params.includeGenreIds.map((id) =>
            buildWorkHasCanonicalGenreFragment(schema, id, params.canonicalToRawGenres),
          ),
        );
        matchedFrags.push(anyInc);
        genreMismatchParts.push({ sql: `NOT (${anyInc.sql})`, args: [...anyInc.args] });
      } else {
        const allIncFrags = params.includeGenreIds.map((id) =>
          buildWorkHasCanonicalGenreFragment(schema, id, params.canonicalToRawGenres),
        );
        const allInc = andFragments(allIncFrags);
        matchedFrags.push(allInc);
        genreMismatchParts.push({ sql: `NOT (${allInc.sql})`, args: [...allInc.args] });
      }
    }

    if (params.excludeGenreIds.length > 0) {
      const combine = params.genreExcludeMode === "and" ? andFragments : orFragments;
      const anyExcl = combine(
        params.excludeGenreIds.map((id) =>
          buildWorkHasCanonicalGenreFragment(schema, id, params.canonicalToRawGenres),
        ),
      );
      if (anyExcl.sql !== "0 = 1") {
        matchedFrags.push({ sql: `NOT (${anyExcl.sql})`, args: [...anyExcl.args] });
        genreMismatchParts.push(anyExcl);
      }
    }

    if (genreMismatchParts.length > 0) {
      knownMismatchBranches.push(andFragments([genresKnown, orFragments(genreMismatchParts)]));
    }
  }

  // 2. Format filter (OR within formats, Q13 unknown rejected)
  if (params.formatIds.length > 0) {
    if (!schema.formatCol) {
      matchedFrags.push({ sql: "0 = 1", args: [] });
      unknownFailBranches.push({ sql: "1 = 1", args: [] });
    } else {
      const fCol = `w.${quoteIdent(schema.formatCol)}`;
      let fmtMatch: SqlFragment;
      let fmtUnknown: SqlFragment;
      if (params.matchingRawFormats !== undefined && params.unknownRawFormats !== undefined) {
        fmtMatch =
          params.matchingRawFormats.length > 0
            ? {
                sql: `${fCol} IN (${placeholders(params.matchingRawFormats.length)})`,
                args: [...params.matchingRawFormats],
              }
            : { sql: "0 = 1", args: [] };
        fmtUnknown =
          params.unknownRawFormats.length > 0
            ? {
                sql: `(${fCol} IS NULL OR ${fCol} IN (${placeholders(params.unknownRawFormats.length)}))`,
                args: [...params.unknownRawFormats],
              }
            : { sql: `${fCol} IS NULL`, args: [] };
      } else {
        const aliases = expandKnownAliases(params.formatIds, KNOWN_FORMAT_ALIASES);
        fmtMatch = {
          sql: `LOWER(TRIM(COALESCE(${fCol}, ''))) IN (${placeholders(aliases.length)})`,
          args: aliases,
        };
        fmtUnknown = {
          sql: `(${fCol} IS NULL OR LOWER(TRIM(${fCol})) IN ('', 'unknown'))`,
          args: [],
        };
      }
      matchedFrags.push(fmtMatch);
      unknownFailBranches.push(fmtUnknown);
      knownMismatchBranches.push({
        sql: `NOT (${fmtUnknown.sql}) AND NOT (${fmtMatch.sql})`,
        args: [...fmtUnknown.args, ...fmtMatch.args],
      });
    }
  }

  // 3. Status filter (OR within statuses, Q13 unknown rejected)
  if (params.statusIds.length > 0) {
    if (!schema.statusCol) {
      matchedFrags.push({ sql: "0 = 1", args: [] });
      unknownFailBranches.push({ sql: "1 = 1", args: [] });
    } else {
      const sCol = `w.${quoteIdent(schema.statusCol)}`;
      let stMatch: SqlFragment;
      let stUnknown: SqlFragment;
      if (params.matchingRawStatuses !== undefined && params.unknownRawStatuses !== undefined) {
        stMatch =
          params.matchingRawStatuses.length > 0
            ? {
                sql: `${sCol} IN (${placeholders(params.matchingRawStatuses.length)})`,
                args: [...params.matchingRawStatuses],
              }
            : { sql: "0 = 1", args: [] };
        stUnknown =
          params.unknownRawStatuses.length > 0
            ? {
                sql: `(${sCol} IS NULL OR ${sCol} IN (${placeholders(params.unknownRawStatuses.length)}))`,
                args: [...params.unknownRawStatuses],
              }
            : { sql: `${sCol} IS NULL`, args: [] };
      } else {
        const aliases = expandKnownAliases(params.statusIds, KNOWN_STATUS_ALIASES);
        stMatch = {
          sql: `LOWER(TRIM(COALESCE(${sCol}, ''))) IN (${placeholders(aliases.length)})`,
          args: aliases,
        };
        stUnknown = {
          sql: `(${sCol} IS NULL OR LOWER(TRIM(${sCol})) IN ('', 'unknown'))`,
          args: [],
        };
      }
      matchedFrags.push(stMatch);
      unknownFailBranches.push(stUnknown);
      knownMismatchBranches.push({
        sql: `NOT (${stUnknown.sql}) AND NOT (${stMatch.sql})`,
        args: [...stUnknown.args, ...stMatch.args],
      });
    }
  }

  const anyUnknown = orFragments(unknownFailBranches);
  const anyKnownMismatch = orFragments(knownMismatchBranches);
  const excludedSolelyForUnknown =
    unknownFailBranches.length === 0
      ? { sql: "0 = 1", args: [] }
      : knownMismatchBranches.length === 0
        ? anyUnknown
        : {
            sql: `(${anyUnknown.sql}) AND NOT (${anyKnownMismatch.sql})`,
            args: [...anyUnknown.args, ...anyKnownMismatch.args],
          };

  return {
    matched: andFragments(matchedFrags),
    excludedSolelyForUnknown,
  };
}

function buildLangPreferenceExpr(
  schema: DiscoveredSchema,
  alias: string,
  preferredLanguages: readonly string[],
): SqlFragment | null {
  const colExpr = bindingLanguageExpr(schema, alias);
  if (preferredLanguages.length === 0 || !colExpr) {
    return null;
  }
  const normExpr = `LOWER(TRIM(COALESCE(${colExpr}, '')))`;
  const baseExpr = `CASE WHEN INSTR(${normExpr}, '-') > 0 THEN SUBSTR(${normExpr}, 1, INSTR(${normExpr}, '-') - 1) ELSE ${normExpr} END`;
  const cases: string[] = [];
  const args: SqlScalar[] = [];
  for (let i = 0; i < preferredLanguages.length; i++) {
    const pref = preferredLanguages[i].toLowerCase();
    const basePref = pref.split("-")[0];
    cases.push(`WHEN ${normExpr} = ? OR ${baseExpr} = ? OR ${baseExpr} = ? THEN ${i}`);
    args.push(pref, pref, basePref);
  }
  return {
    sql: `CASE WHEN ${normExpr} = '' THEN 999999 ${cases.join(" ")} ELSE 999999 END`,
    args,
  };
}

function buildLatestChapterMsExpr(
  schema: DiscoveredSchema,
  scopedBindingFilter: SqlFragment,
): SqlFragment {
  const workLatestSql = schema.latestChapterAtCol
    ? sqlTimestampMs(`w.${quoteIdent(schema.latestChapterAtCol)}`)
    : "NULL";

  if (
    !schema.bindingsTable ||
    !schema.bWorkCol ||
    !schema.bUpdatedCol ||
    !schema.hasAnyBindings ||
    schema.boundWorkCount === 0
  ) {
    return { sql: workLatestSql, args: [] };
  }

  const where = andFragments([
    {
      sql: `b.${quoteIdent(schema.bWorkCol)} = w.${quoteIdent(schema.workIdCol)}`,
      args: [],
    },
    scopedBindingFilter,
  ]);
  const fallbackSubquery = `(SELECT MAX(${sqlTimestampMs(`b.${quoteIdent(schema.bUpdatedCol)}`)}) FROM ${quoteIdent(schema.bindingsTable)} b WHERE ${where.sql})`;
  if (schema.boundWorkCount <= 500) {
    const bWorkIdent = quoteIdent(schema.bWorkCol);
    const bTableIdent = quoteIdent(schema.bindingsTable);
    return {
      sql: `COALESCE(${workLatestSql}, CASE WHEN w.${quoteIdent(schema.workIdCol)} IN (SELECT DISTINCT b2.${bWorkIdent} FROM ${bTableIdent} b2 WHERE b2.${bWorkIdent} IS NOT NULL) THEN ${fallbackSubquery} ELSE NULL END)`,
      args: [...where.args],
    };
  }

  return {
    sql: `COALESCE(${workLatestSql}, ${fallbackSubquery})`,
    args: where.args,
  };
}

function buildBindingQualityExpr(
  schema: DiscoveredSchema,
  scopedBindingFilter: SqlFragment,
  preferredLanguages: readonly string[],
): SqlFragment {
  if (!schema.bindingsTable || !schema.bWorkCol || !schema.hasAnyBindings) {
    return { sql: "0", args: [] };
  }

  const whereScoped = andFragments([
    {
      sql: `b.${quoteIdent(schema.bWorkCol)} = w.${quoteIdent(schema.workIdCol)}`,
      args: [],
    },
    scopedBindingFilter,
  ]);

  const confWeightSql = schema.bConfCol
    ? `CASE UPPER(TRIM(COALESCE(b.${quoteIdent(schema.bConfCol)}, ''))) WHEN 'CONFIRMED' THEN 3 WHEN 'HIGH_CONFIDENCE' THEN 2 ELSE 1 END`
    : "1";
  const rawAvailSql = schema.bAvailCol ? `COALESCE(b.${quoteIdent(schema.bAvailCol)}, 1) = 1` : "1 = 1";
  const availFilter = buildBindingAvailableFragment(schema, "b");
  const langPref = buildLangPreferenceExpr(schema, "b", preferredLanguages);
  const updatedMsSql = schema.bUpdatedCol
    ? sqlTimestampMs(`b.${quoteIdent(schema.bUpdatedCol)}`)
    : "NULL";
  const sourceOrderSql = schema.bSourceCol
    ? `LOWER(TRIM(COALESCE(b.${quoteIdent(schema.bSourceCol)}, '')))`
    : "''";
  const idOrderSql = schema.bIdCol
    ? `CAST(COALESCE(b.${quoteIdent(schema.bIdCol)}, '') AS TEXT)`
    : "''";

  const whereAvail = andFragments([whereScoped, availFilter]);
  const distinctKeySql =
    schema.bSourceCol && schema.bMangaCol
      ? `DISTINCT LOWER(TRIM(COALESCE(b.${quoteIdent(schema.bSourceCol)}, ''))) || char(31) || CAST(COALESCE(b.${quoteIdent(schema.bMangaCol)}, '') AS TEXT)`
      : "*";

  const subOrderClauses: string[] = [];
  if (schema.bConfCol) {
    subOrderClauses.push(`(${confWeightSql}) DESC`);
  }
  subOrderClauses.push(`(CASE WHEN ${availFilter.sql} THEN 1 ELSE 0 END) DESC`);
  const subOrderArgs: SqlScalar[] = [...availFilter.args];
  if (langPref) {
    subOrderClauses.push(`(${langPref.sql}) ASC`);
    subOrderArgs.push(...langPref.args);
  }
  if (schema.bUpdatedCol) {
    subOrderClauses.push(`(CASE WHEN ${updatedMsSql} IS NULL THEN 0 ELSE 1 END) DESC`);
    subOrderClauses.push(`(${updatedMsSql}) DESC`);
  }
  subOrderClauses.push(`${sourceOrderSql} ASC`, `${idOrderSql} ASC`);

  const sql = `(
    COALESCE((
      SELECT (${confWeightSql}) * 100 + (CASE WHEN ${rawAvailSql} THEN 10 ELSE 0 END)
      FROM ${quoteIdent(schema.bindingsTable)} b
      WHERE ${whereScoped.sql}
      ORDER BY ${subOrderClauses.join(", ")}
      LIMIT 1
    ), 0)
    + MIN(9, (
      SELECT COUNT(${distinctKeySql})
      FROM ${quoteIdent(schema.bindingsTable)} b
      WHERE ${whereAvail.sql}
    ))
  )`;

  return {
    sql,
    args: [...whereScoped.args, ...subOrderArgs, ...whereAvail.args],
  };
}

function buildOrderByFragment(
  schema: DiscoveredSchema,
  params: {
    sort: CatalogSort;
    lexicalScores: string | null;
    projectedScore: SqlFragment;
    materializedRank?: boolean;
    preferAvailable: boolean;
    onlyAvailable: boolean;
    scopedBindingFilter: SqlFragment;
    workIsAvailableFrag: SqlFragment;
    preferredLanguages: readonly string[];
  },
): SqlFragment {
  const clauses: string[] = [];
  const args: SqlScalar[] = [];

  if (
    params.preferAvailable &&
    !params.onlyAvailable &&
    schema.hasAnyBindings &&
    schema.boundWorkCount > 0
  ) {
    clauses.push(`(CASE WHEN ${params.workIsAvailableFrag.sql} THEN 1 ELSE 0 END) DESC`);
    args.push(...params.workIsAvailableFrag.args);
  }

  const latestExpr = buildLatestChapterMsExpr(schema, params.scopedBindingFilter);

  if (params.materializedRank) {
    clauses.push("w.score DESC");
  } else if (params.sort === "relevance" && params.lexicalScores) {
    const projected = params.projectedScore;
    args.push(...projected.args);
    if (params.lexicalScores === "{}") {
      clauses.push(`(${projected.sql}) DESC`);
    } else {
      clauses.push(`MAX((${projected.sql}), COALESCE(json_extract(?, '$.' || json_quote(CAST(w.${quoteIdent(schema.workIdCol)} AS TEXT))), 0.0)) DESC`);
      args.push(params.lexicalScores);
    }
  } else if (params.sort === "latest") {
    clauses.push(`(${latestExpr.sql}) DESC`);
    args.push(...latestExpr.args);
  } else if (params.sort === "title") {
    clauses.push(`w.${quoteIdent(schema.titleCol)} COLLATE NOCASE ASC`);
  }

  if (schema.popularScoreCol) {
    const popCol = `w.${quoteIdent(schema.popularScoreCol)}`;
    if (!schema.workNotNullCols.has(schema.popularScoreCol)) {
      clauses.push(`(CASE WHEN ${popCol} IS NULL THEN 0 ELSE 1 END) DESC`);
    }
    clauses.push(`${popCol} DESC`);
  }

  if (schema.hasAnyBindings && schema.boundWorkCount > 0) {
    const bqExpr = buildBindingQualityExpr(
      schema,
      params.scopedBindingFilter,
      params.preferredLanguages,
    );
    if (schema.bindingsTable && schema.bWorkCol && schema.boundWorkCount <= 500) {
      const bWorkIdent = quoteIdent(schema.bWorkCol);
      const bTableIdent = quoteIdent(schema.bindingsTable);
      clauses.push(
        `(CASE WHEN w.${quoteIdent(schema.workIdCol)} IN (SELECT DISTINCT b2.${bWorkIdent} FROM ${bTableIdent} b2 WHERE b2.${bWorkIdent} IS NOT NULL) THEN (${bqExpr.sql}) ELSE 0 END) DESC`,
      );
      args.push(...bqExpr.args);
    } else {
      clauses.push(`(${bqExpr.sql}) DESC`);
      args.push(...bqExpr.args);
    }
  }

  if (params.sort !== "latest" && (schema.latestChapterAtCol || (schema.hasAnyBindings && schema.bUpdatedCol))) {
    clauses.push(`(${latestExpr.sql}) DESC`);
    args.push(...latestExpr.args);
  }

  clauses.push(`w.${quoteIdent(schema.workIdCol)} ASC`);

  return {
    sql: clauses.join(", "),
    args,
  };
}

function sortFacetOptions(
  map: Map<string, { label: string; count: number }>,
): CatalogFacetOption[] {
  return Array.from(map.entries(), ([id, value]) => ({
    id,
    label: value.label,
    count: value.count,
  })).sort(
    (a, b) =>
      b.count - a.count || a.label.localeCompare(b.label, "en") || a.id.localeCompare(b.id),
  );
}

function sanitizeWorkRowForPage(
  raw: Record<string, unknown>,
  genresByWork: ReadonlyMap<string, string[]>,
): {
  work: CatalogWorkRecord;
  coverFallback?: string;
  chapterFallback?: string;
} | null {
  const workIdRaw = raw.work_id ?? raw.workId ?? raw.id;
  const workId =
    typeof workIdRaw === "string"
      ? workIdRaw.trim()
      : typeof workIdRaw === "number" && Number.isSafeInteger(workIdRaw)
        ? String(workIdRaw)
        : "";
  const title = typeof raw.title === "string" ? raw.title.trim() : "";
  if (!workId || !title) return null;

  const aliases = dedupeStrings(
    parseJsonStringArray(raw.aliases_json ?? raw.aliases ?? raw.alternative_titles),
  );
  const authors = dedupeStrings(
    parseJsonStringArray(raw.authors_json ?? raw.authors) ??
      (typeof raw.author === "string" && raw.author.trim() ? [raw.author.trim()] : []),
  );

  const formatRaw = raw.format ?? raw.type;
  const statusRaw = raw.status;
  const isNsfw = raw.is_nsfw === 1 || raw.is_nsfw === true || raw.isNsfw === true;
  const contentRating = sanitizeRating(raw.content_rating ?? raw.contentRating, isNsfw);
  const effectiveIsNsfw =
    isNsfw || ["suggestive", "erotica", "pornographic"].includes(contentRating);

  let genres = parseJsonStringArray(raw.genres_json ?? raw.genres);
  if (genres !== undefined) {
    genres = dedupeStrings(genres);
  } else {
    const taxonomyKnown =
      raw.taxonomy_known === 1 ||
      raw.taxonomy_known === true ||
      raw.genres_known === 1 ||
      raw.genres_known === true;
    if (raw.taxonomy_known === 0 || raw.genres_known === 0) {
      genres = undefined;
    } else if (genresByWork.has(workId)) {
      genres = dedupeStrings(genresByWork.get(workId));
    } else if (taxonomyKnown) {
      genres = [];
    }
  }

  const synopsisCandidate = raw.synopsis_verified ?? raw.synopsisVerified;
  const synopsisVerified =
    typeof synopsisCandidate === "string" && synopsisCandidate.trim()
      ? synopsisCandidate.trim()
      : undefined;

  const popRaw = raw.popular_score ?? raw.popularScore;
  const popularScore =
    typeof popRaw === "number" && Number.isFinite(popRaw) ? popRaw : undefined;

  const latestRaw = raw.latest_chapter_at ?? raw.latestChapterAt;
  const latestChapterAt =
    typeof latestRaw === "string" || typeof latestRaw === "number" ? latestRaw : undefined;

  const countRaw = raw.chapter_count ?? raw.chapterCount;
  const chapterCount =
    typeof countRaw === "number" && Number.isFinite(countRaw) ? countRaw : undefined;

  const externalWorkIds = normalizeExternalWorkIds(
    parseJsonObject(raw.external_work_ids ?? raw.externalWorkIds),
  );

  const coverFallback =
    typeof raw.cover_url === "string" && raw.cover_url.trim() ? raw.cover_url.trim() : undefined;
  const chapterFallback =
    typeof raw.latest_chapter_num === "number" && Number.isFinite(raw.latest_chapter_num)
      ? `Ch. ${raw.latest_chapter_num}`
      : undefined;

  return {
    work: {
      workId,
      title,
      aliases,
      authors,
      ...(typeof formatRaw === "string" && formatRaw.trim() ? { format: formatRaw.trim() } : {}),
      ...(typeof statusRaw === "string" && statusRaw.trim() ? { status: statusRaw.trim() } : {}),
      contentRating,
      isNsfw: effectiveIsNsfw,
      ...(genres !== undefined ? { genres } : {}),
      ...(synopsisVerified ? { synopsisVerified } : {}),
      ...(popularScore !== undefined ? { popularScore } : {}),
      ...(latestChapterAt !== undefined ? { latestChapterAt } : {}),
      ...(chapterCount !== undefined ? { chapterCount } : {}),
      ...(externalWorkIds ? { externalWorkIds } : {}),
    },
    coverFallback,
    chapterFallback,
  };
}

function hydrateBindingRows(
  rows: readonly Record<string, unknown>[],
  workCoverFallback: ReadonlyMap<string, string>,
  workChapterFallback: ReadonlyMap<string, string>,
  params: {
    requestedSources: readonly string[];
    requestedLanguages: readonly string[];
    preferredLanguages: readonly string[];
    hideNsfw: boolean;
    sourceStatus: Readonly<Record<string, CatalogSourceStatus>>;
  },
): Map<string, CatalogSourceBinding[]> {
  const dedupByWork = new Map<string, Map<string, CatalogSourceBinding>>();

  const matchesLang = (bindingLang: string | undefined): boolean => {
    if (params.requestedLanguages.length === 0) return true;
    const normBinding = typeof bindingLang === "string" ? bindingLang.trim().toLowerCase() : "";
    if (!normBinding || normBinding === "unknown") return false;
    const baseBinding = normBinding.split("-")[0];
    return params.requestedLanguages.some((target) => {
      const normTarget = target.toLowerCase();
      const baseTarget = normTarget.split("-")[0];
      return normBinding === normTarget || baseBinding === normTarget || normBinding === baseTarget;
    });
  };

  for (const row of rows) {
    const workIdRaw = row.work_id ?? row.workId;
    const workId = workIdRaw !== undefined && workIdRaw !== null ? String(workIdRaw).trim() : "";
    const sourceRaw = row.source_id ?? row.sourceId;
    const sourceId = typeof sourceRaw === "string" ? sourceRaw.trim().toLowerCase() : "";
    const sourceMangaId =
      row.source_manga_id ?? row.sourceMangaId ?? row.manga_id ?? row.mangaId;
    if (!workId || !sourceId || sourceMangaId === undefined || sourceMangaId === null) continue;

    if (params.requestedSources.length > 0 && !params.requestedSources.includes(sourceId)) {
      continue;
    }

    const langRaw = typeof row.language === "string" && row.language.trim() ? row.language.trim() : undefined;
    if (!matchesLang(langRaw)) continue;

    const isNsfw =
      row.is_nsfw === 1 || row.is_nsfw === true || row.isNsfw === true
        ? true
        : row.is_nsfw === 0 || row.is_nsfw === false || row.isNsfw === false
          ? false
          : undefined;
    const contentRatingRaw = row.content_rating ?? row.contentRating;
    const contentRating =
      typeof contentRatingRaw === "string" &&
      VALID_RATINGS.has(contentRatingRaw.trim().toLowerCase() as CatalogContentRating)
        ? (contentRatingRaw.trim().toLowerCase() as CatalogContentRating)
        : undefined;

    if (params.hideNsfw) {
      if (isNsfw === true) continue;
      if (contentRating !== undefined && contentRating !== "safe") continue;
    }

    const bindingIdRaw = row.binding_id ?? row.bindingId ?? row.id;
    const bindingId =
      bindingIdRaw !== undefined && bindingIdRaw !== null
        ? String(bindingIdRaw)
        : `${sourceId}:${String(sourceMangaId)}`;
    const isAvailableRaw = row.is_available ?? row.isAvailable;
    const isAvailable =
      isAvailableRaw === undefined ? true : isAvailableRaw === 1 || isAvailableRaw === true;
    const updatedRaw = row.updated_at ?? row.updatedAt ?? row.last_synced_at;
    const coverRaw = row.cover_url ?? row.coverUrl ?? workCoverFallback.get(workId);
    const chapterRaw =
      row.latest_chapter_label ??
      row.latestChapterLabel ??
      row.latest_chapter ??
      workChapterFallback.get(workId);

    const candidate: CatalogSourceBinding = {
      bindingId,
      workId,
      sourceId,
      sourceMangaId: String(sourceMangaId),
      confidence: sanitizeConfidence(row.confidence ?? row.binding_confidence),
      ...(langRaw ? { language: langRaw } : {}),
      isAvailable,
      ...(typeof coverRaw === "string" && coverRaw.trim() ? { coverUrl: coverRaw.trim() } : {}),
      ...(typeof chapterRaw === "string" && chapterRaw.trim()
        ? { latestChapterLabel: chapterRaw.trim() }
        : {}),
      ...(typeof updatedRaw === "string" || typeof updatedRaw === "number"
        ? { updatedAt: updatedRaw }
        : {}),
      ...(isNsfw !== undefined ? { isNsfw } : {}),
      ...(contentRating !== undefined ? { contentRating } : {}),
    };

    const workMap = dedupByWork.get(workId) ?? new Map<string, CatalogSourceBinding>();
    const dedupKey = `${sourceId}::${candidate.sourceMangaId}`;
    const existing = workMap.get(dedupKey);
    if (
      !existing ||
      compareBindings(candidate, existing, params.sourceStatus, params.preferredLanguages) < 0
    ) {
      workMap.set(dedupKey, candidate);
    }
    dedupByWork.set(workId, workMap);
  }

  const out = new Map<string, CatalogSourceBinding[]>();
  for (const [workId, workMap] of dedupByWork.entries()) {
    const sorted = Array.from(workMap.values()).sort((a, b) =>
      compareBindings(a, b, params.sourceStatus, params.preferredLanguages),
    );
    out.set(workId, sorted);
  }
  return out;
}

/**
 * Lightweight manifest-only status probe (avoids transferring work rows).
 */
export async function inspectIndexedCatalogStatus(
  ctx: IndexedCatalogQueryContext,
): Promise<IndexedCatalogStatusResponse> {
  try {
    const discovered = await discoverSchema(ctx);
    if (!discovered.ok) {
      return { available: false, reason: discovered.reason };
    }
    const capabilityError = validateSchemaCapabilities(discovered.schema, {
      hideNsfw: true,
      q: "",
      requestedSources: [],
      requestedLanguages: [],
      onlyAvailable: false,
      includeGenreIds: [],
      excludeGenreIds: [],
      formatIds: [],
      statusIds: [],
    });
    if (capabilityError) {
      return { available: false, reason: capabilityError };
    }
    const schema = discovered.schema;
    if (!schema.hasCompleteFlatSearch) {
      const unsupportedLexicalProjection = schema.workCols.has("search_text_json")
        ? `WHERE NOT (${projectedTextShape})`
        : "";
      const [unprojected] = await ctx.executor.executeBatch([{
        sql: `SELECT 1 AS missing FROM ${quoteIdent(schema.worksTable)} w ${unsupportedLexicalProjection}
          LIMIT 1 OFFSET ${MAX_LEXICAL_CANDIDATES}`,
        maxRows: 1,
        expectedCols: ["missing"],
      }]);
      if (unprojected.length > 0) return { available: false, reason: "unsupported-schema-version" };
    }
    return {
      available: true,
      source: ctx.source,
      snapshotId: discovered.schema.snapshotId,
    };
  } catch (error) {
    const errName = error instanceof Error ? error.name : "";
    if (ctx.cacheKey && errName !== "AbortError" && errName !== "TimeoutError") {
      discoveredSchemaCache.delete(ctx.cacheKey);
      baseFacetsCache.clear();
    }
    throw error;
  }
}

/**
 * Executes a full Unified Catalog query directly against SQLite / Turso Hrana using
 * indexed SQL predicates, full-snapshot counts & base-scoped coverage facets,
 * strict Q9/Q13 taxonomy semantics, and deterministic multi-page pagination.
 */
export async function executeIndexedCatalogQuery(
  ctx: IndexedCatalogQueryContext,
  request: CatalogQueryRequest = {},
): Promise<IndexedCatalogQueryResponse> {
  try {
    return await executeIndexedCatalogQueryUncaught(ctx, request);
  } catch (error) {
    const errName = error instanceof Error ? error.name : "";
    if (ctx.cacheKey && errName !== "AbortError" && errName !== "TimeoutError") {
      discoveredSchemaCache.delete(ctx.cacheKey);
      baseFacetsCache.clear();
    }
    throw error;
  }
}

async function executeIndexedCatalogQueryUncaught(
  ctx: IndexedCatalogQueryContext,
  request: CatalogQueryRequest = {},
): Promise<IndexedCatalogQueryResponse> {
  const hideNsfw = request.hideNsfw !== false;
  const q = typeof request.q === "string" ? request.q.trim() : "";
  const genreMode: "and" | "or" = request.genreMode === "or" ? "or" : "and";
  const genreExcludeMode = request.genreExcludeMode === "and" ? "and" : "or";
  const sort: CatalogSort = request.sort ?? (q ? "relevance" : "popular");
  const page =
    typeof request.page === "number" && Number.isInteger(request.page) && request.page >= 1
      ? request.page
      : 1;
  const pageSize =
    typeof request.pageSize === "number" &&
    Number.isInteger(request.pageSize) &&
    request.pageSize >= 1
      ? Math.min(MAX_PAGE_SIZE, request.pageSize)
      : DEFAULT_PAGE_SIZE;

  const originalSources = dedupeStrings(request.sources).map((s) => s.toLowerCase());
  const requestedLanguages = dedupeStrings(request.languages).map((l) => l.toLowerCase());
  const preferredLanguages = dedupeStrings(
    requestedLanguages.length > 0 ? requestedLanguages : request.preferredLanguages,
  ).map((l) => l.toLowerCase());

  const { includeGenreIds, excludeGenreIds, formatIds, statusIds } =
    normalizeQueryTaxonomy(request);
  const preferAvailable = request.preferAvailable ?? request.surface === "jelajah";
  const onlyAvailable = request.onlyAvailable === true;
  const hasExplicitWorkIds = request.workIds !== undefined;
  const requestedWorkIds = dedupeStrings(request.workIds).slice(0, MAX_PAGE_SIZE);

  const discovered = await discoverSchema(ctx);
  if (!discovered.ok) {
    return { available: false, reason: discovered.reason };
  }
  const schema = discovered.schema;

  // Scope before facet computation, ranking and pagination. Empty source lists
  // normally mean "all", so a disjoint explicit selection must match no rows.
  const scope = schema.readableScope;
  const requestedSources = scope && !originalSources.length ? scope.verifiedSources : originalSources;
  const eligibleSources = scope
    ? requestedSources.filter(id => scope.verifiedSources.includes(id))
    : requestedSources;
  const capabilityError = validateSchemaCapabilities(schema, {
    hideNsfw,
    q,
    requestedSources,
    requestedLanguages,
    onlyAvailable,
    includeGenreIds,
    excludeGenreIds,
    formatIds,
    statusIds,
  });
  if (capabilityError) {
    return { available: false, reason: capabilityError };
  }

  // Track degraded sources in scope
  const degradedSet = new Set(scope?.excludedSources.filter(id => !originalSources.length || originalSources.includes(id)));
  for (const [sourceId, entry] of Object.entries(schema.sourceStatus)) {
    const normSourceId = sourceId.trim().toLowerCase();
    if (requestedSources.length > 0 && !requestedSources.includes(normSourceId)) continue;
    if (
      entry?.degraded === true ||
      (typeof entry?.status === "string" &&
        DEGRADED_SOURCE_STATUSES.has(entry.status.trim().toLowerCase()))
    ) {
      degradedSet.add(normSourceId);
    }
  }
  const degradedSources = Array.from(degradedSet).sort();

  // Build base-scope predicates (hideNsfw, requestedSources, requestedLanguages, onlyAvailable, q)
  const workSafeFrag = buildWorkSafeFragment(schema);
  const scopedBindingFilter = scope && !eligibleSources.length ? { sql: "0", args: [] } : buildScopedBindingFragment(schema, "b", {
    requestedSources: eligibleSources,
    requestedLanguages,
    hideNsfw,
  });
  const availBindingFilter = andFragments([
    scopedBindingFilter,
    buildBindingAvailableFragment(schema, "b"),
  ]);
  const workHasScopedBinding = buildWorkHasBindingFragment(schema, scopedBindingFilter);
  const workIsAvailableFrag = buildWorkHasBindingFragment(schema, availBindingFilter);
  const workScope = andFragments([
    hideNsfw ? workSafeFrag : null,
    hasExplicitWorkIds
      ? requestedWorkIds.length > 0
        ? {
            sql: `w.${quoteIdent(schema.workIdCol)} IN (${placeholders(requestedWorkIds.length)})`,
            args: requestedWorkIds,
          }
        : { sql: "0", args: [] }
      : null,
    requestedSources.length > 0 || requestedLanguages.length > 0 ? workHasScopedBinding : null,
    onlyAvailable ? workIsAvailableFrag : null,
  ]);
  const normalizedQ = q ? normalizeTitle(q) : "";
  const ftsPre = normalizedQ ? buildFtsLexicalPrefilter(schema, normalizedQ) : null;
  const projectedScore = buildProjectedLexicalScore(schema, q);
  const projectedMatch = buildProjectedLexicalMatch(schema, q);
  const matchScores = (scores: string): SqlFragment => {
    if (scores === "{}") return projectedMatch;
    if (ftsPre) {
      return {
        sql: `(w.rowid IN (SELECT rowid FROM "works_fts" WHERE "works_fts" MATCH ? UNION SELECT w2.rowid FROM ${quoteIdent(schema.worksTable)} w2, json_each(?) j WHERE w2.${quoteIdent(schema.workIdCol)} = j.key) AND ((${projectedMatch.sql}) OR w.${quoteIdent(schema.workIdCol)} IN (SELECT key FROM json_each(?))))`,
        args: [...ftsPre.args, scores, ...projectedMatch.args, scores],
      };
    }
    return {
      sql: `((${projectedMatch.sql}) OR w.${quoteIdent(schema.workIdCol)} IN (SELECT key FROM json_each(?)))`,
      args: [...projectedMatch.args, scores],
    };
  };
  const lexicalScores = q ? await scoreLexicalMatches(ctx, schema, q, workScope, projectedMatch) : null;
  if (q && lexicalScores === null) return { available: false, reason: "provider-error" };
  const baseScopeWhere = andFragments([workScope, lexicalScores ? matchScores(lexicalScores) : null]);
  const hasTaxonomyFilters = includeGenreIds.length > 0 || excludeGenreIds.length > 0 ||
    formatIds.length > 0 || statusIds.length > 0;
  const offset = (page - 1) * pageSize;

  // Roundtrip 3: Base-scoped coverage facets (BEFORE taxonomy filters & BEFORE pagination!)
  const selectColsSql = schema.safeWorkCols.map((c) => `w.${quoteIdent(c)}`).join(", ");
  const singleCharBit =
    schema.hasCompleteCharMasks && normalizedQ.length === 1 ? asciiCharBit(normalizedQ) : null;
  const canUseSingleCharUnion =
    !hasExplicitWorkIds &&
    singleCharBit !== null &&
    sort === "relevance" &&
    !hasTaxonomyFilters &&
    requestedSources.length === 0 &&
    requestedLanguages.length === 0 &&
    !onlyAvailable &&
    hideNsfw &&
    lexicalScores === "{}" &&
    Boolean(schema.isNsfwCol && schema.contentRatingCol && schema.popularScoreCol && schema.normalizedTitleCol) &&
    Boolean(schema.popularScoreCol && schema.workNotNullCols.has(schema.popularScoreCol)) &&
    !schema.hasUnboundSafeLatest &&
    schema.boundWorkCount <= 500 &&
    schema.boundWorkCount + offset + pageSize <= 1200;

  const isGlobalBaseCacheable =
    !hasExplicitWorkIds &&
    !q &&
    requestedSources.length === 0 &&
    requestedLanguages.length === 0 &&
    !onlyAvailable &&
    Boolean(ctx.cacheKey) &&
    (schema.taxonomyMode !== "inline-json" && schema.taxonomyMode !== "legacy-table");
  const isSingleCharCacheable =
    !hasExplicitWorkIds &&
    singleCharBit !== null &&
    lexicalScores === "{}" &&
    requestedSources.length === 0 &&
    requestedLanguages.length === 0 &&
    !onlyAvailable &&
    Boolean(ctx.cacheKey) &&
    (schema.taxonomyMode !== "inline-json" && schema.taxonomyMode !== "legacy-table");
  const baseCacheKey = isGlobalBaseCacheable
    ? `${ctx.cacheKey}:${schema.snapshotId}:${hideNsfw ? "safe" : "all"}`
    : isSingleCharCacheable
      ? `${ctx.cacheKey}:${schema.snapshotId}:${hideNsfw ? "safe" : "all"}:ch:${normalizedQ}`
      : undefined;
  const cachedBaseFacets = getCachedBaseFacets(baseCacheKey);

  const facetSpecs: SqlQuerySpec[] = [];
  const combinedFacets = Boolean(q && !canUseSingleCharUnion && !cachedBaseFacets && schema.formatCol && schema.statusCol);
  const combinedNonSearchFacets = Boolean((!q || canUseSingleCharUnion) && !cachedBaseFacets && schema.formatCol && schema.statusCol);
  const formatColumn = schema.formatCol ? quoteIdent(schema.formatCol) : null;
  const statusColumn = schema.statusCol ? quoteIdent(schema.statusCol) : null;

  const canMaterializeRank = sort === "relevance" && lexicalScores === "{}" &&
    !hasTaxonomyFilters && schema.workIdIsSolePrimaryKey &&
    (!schema.hasAnyBindings || schema.boundWorkCount <= 500);
  const canFilterFirstForShare = Boolean(
    q && (ftsPre !== null || normalizedQ.includes(" ") || schema.hasAnyBindings),
  );
  const shareRankWithFacets = combinedFacets && canMaterializeRank &&
    schema.workIdHasNoNulls &&
    (normalizedQ.length === 1 || schema.hasCompleteFlatSearch);

  let formatFacetIdx = -1;
  let statusFacetIdx = -1;
  let combinedFmtStatusIdx = -1;

  if (shareRankWithFacets) {
    formatFacetIdx = facetSpecs.length;
    statusFacetIdx = formatFacetIdx;
    const limit = MAX_FACET_RAW_ROWS + 1;
    const id = quoteIdent(schema.workIdCol);
    const tieColumns = [schema.popularScoreCol, schema.latestChapterAtCol]
      .filter((column): column is string => column !== null).map((column) => `, w.${quoteIdent(column)}`).join("");
    const order = buildOrderByFragment(schema, {
      sort, lexicalScores, projectedScore, materializedRank: true, preferAvailable, onlyAvailable,
      scopedBindingFilter, workIsAvailableFrag, preferredLanguages,
    });
    const scopedFilter = canFilterFirstForShare ? baseScopeWhere : workScope;
    const scoreFilter = canFilterFirstForShare ? "" : "WHERE score > 0 ";
    facetSpecs.push({
      sql: `WITH scoped AS MATERIALIZED (
        SELECT w.${formatColumn} AS format, w.${statusColumn} AS status, w.${id}${tieColumns},
          ${projectedScore.sql} AS score FROM ${quoteIdent(schema.worksTable)} w WHERE ${scopedFilter.sql}
      ), page AS MATERIALIZED (
        SELECT w.* FROM scoped w ${scoreFilter}ORDER BY ${order.sql} LIMIT ? OFFSET ?
      )
      SELECT 'format' AS kind, val, cnt FROM (
        SELECT format AS val, COUNT(*) AS cnt FROM scoped ${scoreFilter}GROUP BY format LIMIT ${limit}
      ) UNION ALL
      SELECT 'status' AS kind, val, cnt FROM (
        SELECT status AS val, COUNT(*) AS cnt FROM scoped ${scoreFilter}GROUP BY status LIMIT ${limit}
      ) UNION ALL
      SELECT 'page' AS kind, w.${id} AS val, ROW_NUMBER() OVER () AS cnt FROM page w`,
      args: [...projectedScore.args, ...scopedFilter.args, ...order.args, pageSize, offset],
      maxRows: limit * 2 + pageSize,
      expectedCols: ["kind", "val", "cnt"],
    });
  } else if (combinedFacets) {
    formatFacetIdx = facetSpecs.length;
    statusFacetIdx = formatFacetIdx;
    const limit = MAX_FACET_RAW_ROWS + 1;
    facetSpecs.push({
      sql: `WITH scoped AS MATERIALIZED (
        SELECT w.${formatColumn} AS format, w.${statusColumn} AS status
        FROM ${quoteIdent(schema.worksTable)} w WHERE ${baseScopeWhere.sql}
      )
      SELECT 'format' AS kind, val, cnt FROM (
        SELECT format AS val, COUNT(*) AS cnt FROM scoped GROUP BY format LIMIT ${limit}
      )
      UNION ALL
      SELECT 'status' AS kind, val, cnt FROM (
        SELECT status AS val, COUNT(*) AS cnt FROM scoped GROUP BY status LIMIT ${limit}
      )`,
      args: baseScopeWhere.args,
      maxRows: limit * 2,
      expectedCols: ["kind", "val", "cnt"],
    });
  } else if (!cachedBaseFacets && combinedNonSearchFacets) {
    combinedFmtStatusIdx = facetSpecs.length;
    const taxKnownGroup = schema.taxonomyKnownCol ? `w.${quoteIdent(schema.taxonomyKnownCol)}, ` : "";
    const pairLimit = MAX_FACET_RAW_ROWS * (schema.taxonomyKnownCol ? 8 : 4) + 1;
    facetSpecs.push({
      sql: `SELECT w.${formatColumn} AS fmt, w.${statusColumn} AS st, COUNT(*) AS cnt FROM ${quoteIdent(schema.worksTable)} w WHERE ${baseScopeWhere.sql} GROUP BY ${taxKnownGroup}w.${formatColumn}, w.${statusColumn} LIMIT ${pairLimit}`,
      args: baseScopeWhere.args,
      maxRows: pairLimit,
      expectedCols: ["fmt", "st", "cnt"],
    });
  } else if (!cachedBaseFacets) {
    if (formatColumn) {
      formatFacetIdx = facetSpecs.length;
      facetSpecs.push({
        sql: `SELECT w.${formatColumn} AS val, COUNT(*) AS cnt FROM ${quoteIdent(schema.worksTable)} w WHERE ${baseScopeWhere.sql} GROUP BY w.${formatColumn} LIMIT ${MAX_FACET_RAW_ROWS + 1}`,
        args: baseScopeWhere.args,
        maxRows: MAX_FACET_RAW_ROWS + 1,
        expectedCols: ["val", "cnt"],
      });
    }
    if (statusColumn) {
      statusFacetIdx = facetSpecs.length;
      facetSpecs.push({
        sql: `SELECT w.${statusColumn} AS val, COUNT(*) AS cnt FROM ${quoteIdent(schema.worksTable)} w WHERE ${baseScopeWhere.sql} GROUP BY w.${statusColumn} LIMIT ${MAX_FACET_RAW_ROWS + 1}`,
        args: baseScopeWhere.args,
        maxRows: MAX_FACET_RAW_ROWS + 1,
        expectedCols: ["val", "cnt"],
      });
    }
  }

  let genreFacetIdx = -1;
  if (!cachedBaseFacets) {
    if (schema.taxonomyMode === "normalized" && schema.validGenreTermIds.length > 0) {
      const genresKnown = buildGenresKnownFragment(schema);
      const genreWhere = andFragments([baseScopeWhere, genresKnown]);
      genreFacetIdx = facetSpecs.length;
      if (!schema.hasTermCanonicalCollision) {
        facetSpecs.push({
          sql: `SELECT wt.term_id AS val, COUNT(*) AS cnt FROM ${quoteIdent(schema.worksTable)} w JOIN "work_taxonomy" wt ON wt.work_id = w.${quoteIdent(schema.workIdCol)} WHERE ${genreWhere.sql} AND wt.term_id IN (${placeholders(schema.validGenreTermIds.length)}) GROUP BY wt.term_id LIMIT ${MAX_GENRE_FACET_RAW_ROWS + 1}`,
          args: [...genreWhere.args, ...schema.validGenreTermIds],
          maxRows: MAX_GENRE_FACET_RAW_ROWS + 1,
          expectedCols: ["val", "cnt"],
        });
      } else {
        const caseParts: string[] = [];
        const caseArgs: SqlScalar[] = [];
        for (const [termId, info] of schema.taxonomyTermsMap.entries()) {
          caseParts.push("WHEN ? THEN ?");
          caseArgs.push(termId, info.id);
        }
        const caseExpr = `CASE wt.term_id ${caseParts.join(" ")} ELSE NULL END`;
        facetSpecs.push({
          sql: `SELECT ${caseExpr} AS val, COUNT(DISTINCT w.${quoteIdent(schema.workIdCol)}) AS cnt FROM ${quoteIdent(schema.worksTable)} w JOIN "work_taxonomy" wt ON wt.work_id = w.${quoteIdent(schema.workIdCol)} WHERE ${genreWhere.sql} AND wt.term_id IN (${placeholders(schema.validGenreTermIds.length)}) GROUP BY val LIMIT ${MAX_GENRE_FACET_RAW_ROWS + 1}`,
          args: [...caseArgs, ...genreWhere.args, ...schema.validGenreTermIds],
          maxRows: MAX_GENRE_FACET_RAW_ROWS + 1,
          expectedCols: ["val", "cnt"],
        });
      }
    } else if (schema.taxonomyMode === "inline-json" && schema.genresJsonCol) {
      const gCol = `w.${quoteIdent(schema.genresJsonCol)}`;
      genreFacetIdx = facetSpecs.length;
      facetSpecs.push({
        sql: `SELECT je.value AS val, COUNT(DISTINCT w.${quoteIdent(schema.workIdCol)}) AS cnt FROM ${quoteIdent(schema.worksTable)} w, json_each(${gCol}) je WHERE ${baseScopeWhere.sql} AND ${gCol} IS NOT NULL AND json_valid(${gCol}) AND json_type(${gCol}) = 'array' AND je.type = 'text' GROUP BY je.value LIMIT ${MAX_GENRE_FACET_RAW_ROWS + 1}`,
        args: baseScopeWhere.args,
        maxRows: MAX_GENRE_FACET_RAW_ROWS + 1,
        expectedCols: ["val", "cnt"],
      });
    } else if (
      schema.taxonomyMode === "legacy-table" &&
      schema.legacyGenresTable &&
      schema.legacyGenreWorkCol &&
      schema.legacyGenreValCol
    ) {
      const catFilter = schema.legacyGenreHasCat ? ` AND (g.category IS NULL OR g.category = 'genre')` : "";
      const genresKnown = buildGenresKnownFragment(schema);
      const genreWhere = andFragments([baseScopeWhere, genresKnown]);
      genreFacetIdx = facetSpecs.length;
      facetSpecs.push({
        sql: `SELECT g.${quoteIdent(schema.legacyGenreValCol)} AS val, COUNT(DISTINCT w.${quoteIdent(schema.workIdCol)}) AS cnt FROM ${quoteIdent(schema.worksTable)} w JOIN ${quoteIdent(schema.legacyGenresTable)} g ON g.${quoteIdent(schema.legacyGenreWorkCol)} = w.${quoteIdent(schema.workIdCol)} WHERE ${genreWhere.sql}${catFilter} GROUP BY g.${quoteIdent(schema.legacyGenreValCol)} LIMIT ${MAX_GENRE_FACET_RAW_ROWS + 1}`,
        args: genreWhere.args,
        maxRows: MAX_GENRE_FACET_RAW_ROWS + 1,
        expectedCols: ["val", "cnt"],
      });
    }
  }

  let singleCharPrefixCountIdx = -1;
  let singleCharPageIdx = -1;
  if (canUseSingleCharUnion && singleCharBit !== null) {
    const nextChar = String.fromCharCode(normalizedQ.charCodeAt(0) + 1);
    const idIdent = quoteIdent(schema.workIdCol);
    const ntIdent = quoteIdent(schema.normalizedTitleCol!);
    const popIdent = quoteIdent(schema.popularScoreCol!);
    const needTop = offset + pageSize;
    const candColsSql = schema.safeWorkCols.map((c) => quoteIdent(c)).join(", ");
    const extraScoreCols = [
      ...(schema.workCols.has("norm_aliases_flat") ? ["norm_aliases_flat"] : []),
      ...(schema.workCols.has("norm_authors_flat") ? ["norm_authors_flat"] : []),
      ...(schema.workCols.has("search_text_json") ? ["search_text_json"] : []),
    ].filter((c) => !schema.safeWorkCols.includes(c));
    const singleSelectColsSql = [
      selectColsSql,
      ...extraScoreCols.map((c) => `w.${quoteIdent(c)}`),
    ].join(", ");
    const singleOrder = buildOrderByFragment(schema, {
      sort,
      lexicalScores: "{}",
      projectedScore,
      materializedRank: false,
      preferAvailable,
      onlyAvailable,
      scopedBindingFilter,
      workIsAvailableFrag,
      preferredLanguages,
    });
    const nonEmptyJsonTitleGuard = schema.workCols.has("search_text_json")
      ? ` AND (w."search_text_json" IS NULL OR SUBSTR(w."search_text_json", 1, 13) != '{"title":[""]')`
      : "";
    const exact1cWhere = `e."exact_1char_mask" IS NOT NULL AND e."exact_1char_mask" != 0 AND (e."exact_1char_mask" & ?) != 0`;
    const notBoundCond =
      schema.boundWorkCount > 0 && schema.bindingsTable && schema.bWorkCol
        ? ` AND w.${idIdent} NOT IN (SELECT wid FROM bound_ids)`
        : "";

    if (schema.boundWorkCount > 0 && schema.bindingsTable && schema.bWorkCol) {
      const bWorkIdent = quoteIdent(schema.bWorkCol);
      const bTableIdent = quoteIdent(schema.bindingsTable);
      singleCharPrefixCountIdx = facetSpecs.length;
      facetSpecs.push({
        sql: `SELECT COUNT(*) AS cnt FROM (
          SELECT 1 FROM ${quoteIdent(schema.worksTable)} w
          WHERE ${workScope.sql}
            AND w.${ntIdent} >= ? AND w.${ntIdent} < ?${nonEmptyJsonTitleGuard}
            AND w.${idIdent} NOT IN (SELECT e.${idIdent} FROM ${quoteIdent(schema.worksTable)} e WHERE ${exact1cWhere})
            AND w.${idIdent} NOT IN (SELECT DISTINCT b.${bWorkIdent} FROM ${bTableIdent} b WHERE b.${bWorkIdent} IS NOT NULL)
          LIMIT ?
        )`,
        args: [...workScope.args, normalizedQ, nextChar, singleCharBit, needTop],
        maxRows: 1,
        expectedCols: ["cnt"],
      });
      singleCharPageIdx = facetSpecs.length;
      facetSpecs.push({
        sql: `WITH bound_ids AS MATERIALIZED (
            SELECT DISTINCT b.${bWorkIdent} AS wid FROM ${bTableIdent} b WHERE b.${bWorkIdent} IS NOT NULL
          ),
          exact_1c AS (
            SELECT ${singleSelectColsSql} FROM ${quoteIdent(schema.worksTable)} w
            WHERE ${workScope.sql}
              AND w.${idIdent} IN (SELECT e.${idIdent} FROM ${quoteIdent(schema.worksTable)} e WHERE ${exact1cWhere})${notBoundCond}
          ),
          bound AS (
            SELECT ${singleSelectColsSql} FROM ${quoteIdent(schema.worksTable)} w
            WHERE ${workScope.sql}
              AND (w."ascii_char_mask" & ?) != 0
              AND w.${idIdent} IN (SELECT wid FROM bound_ids)
          ),
          unbound_prefix AS (
            SELECT ${singleSelectColsSql} FROM ${quoteIdent(schema.worksTable)} w
            WHERE ${workScope.sql}
              AND +w.${ntIdent} >= ? AND +w.${ntIdent} < ?${nonEmptyJsonTitleGuard}
              AND w.${idIdent} NOT IN (SELECT ${idIdent} FROM exact_1c)${notBoundCond}
            ORDER BY w.${popIdent} DESC, w.${idIdent} ASC
            LIMIT ?
          ),
          candidates AS (
            SELECT * FROM bound UNION ALL SELECT * FROM exact_1c UNION ALL SELECT * FROM unbound_prefix
          )
          SELECT ${candColsSql} FROM candidates w ORDER BY ${singleOrder.sql} LIMIT ? OFFSET ?`,
        args: [
          ...workScope.args, singleCharBit,
          ...workScope.args, singleCharBit,
          ...workScope.args, normalizedQ, nextChar, needTop,
          ...singleOrder.args, pageSize, offset,
        ],
        maxRows: pageSize,
        expectedCols: schema.safeWorkCols,
      });
    } else {
      singleCharPrefixCountIdx = facetSpecs.length;
      facetSpecs.push({
        sql: `SELECT COUNT(*) AS cnt FROM (
          SELECT 1 FROM ${quoteIdent(schema.worksTable)} w
          WHERE ${workScope.sql}
            AND w.${ntIdent} >= ? AND w.${ntIdent} < ?${nonEmptyJsonTitleGuard}
            AND w.${idIdent} NOT IN (SELECT e.${idIdent} FROM ${quoteIdent(schema.worksTable)} e WHERE ${exact1cWhere})
          LIMIT ?
        )`,
        args: [...workScope.args, normalizedQ, nextChar, singleCharBit, needTop],
        maxRows: 1,
        expectedCols: ["cnt"],
      });
      singleCharPageIdx = facetSpecs.length;
      facetSpecs.push({
        sql: `WITH exact_1c AS (
            SELECT ${singleSelectColsSql} FROM ${quoteIdent(schema.worksTable)} w
            WHERE ${workScope.sql}
              AND w.${idIdent} IN (SELECT e.${idIdent} FROM ${quoteIdent(schema.worksTable)} e WHERE ${exact1cWhere})
          ),
          unbound_prefix AS (
            SELECT ${singleSelectColsSql} FROM ${quoteIdent(schema.worksTable)} w
            WHERE ${workScope.sql}
              AND +w.${ntIdent} >= ? AND +w.${ntIdent} < ?${nonEmptyJsonTitleGuard}
              AND w.${idIdent} NOT IN (SELECT ${idIdent} FROM exact_1c)
            ORDER BY w.${popIdent} DESC, w.${idIdent} ASC
            LIMIT ?
          ),
          candidates AS (
            SELECT * FROM exact_1c UNION ALL SELECT * FROM unbound_prefix
          )
          SELECT ${candColsSql} FROM candidates w ORDER BY ${singleOrder.sql} LIMIT ? OFFSET ?`,
        args: [
          ...workScope.args, singleCharBit,
          ...workScope.args, normalizedQ, nextChar, needTop,
          ...singleOrder.args, pageSize, offset,
        ],
        maxRows: pageSize,
        expectedCols: schema.safeWorkCols,
      });
    }
  }

  const facetResults = facetSpecs.length > 0 ? await ctx.executor.executeBatch(facetSpecs) : [];

  let rawFormatRows: Record<string, unknown>[] = [];
  let rawStatusRows: Record<string, unknown>[] = [];
  if (cachedBaseFacets) {
    rawFormatRows = cachedBaseFacets.rawFormatRows;
    rawStatusRows = cachedBaseFacets.rawStatusRows;
  } else if (combinedFmtStatusIdx >= 0) {
    const pairRows = facetResults[combinedFmtStatusIdx] ?? [];
    if (pairRows.length > MAX_FACET_RAW_ROWS * (schema.taxonomyKnownCol ? 8 : 4)) {
      return { available: false, reason: "provider-error" };
    }
    const fmtAgg = new Map<string | null, number>();
    const stAgg = new Map<string | null, number>();
    for (const r of pairRows) {
      const fKey = typeof r.fmt === "string" ? r.fmt : null;
      const sKey = typeof r.st === "string" ? r.st : null;
      const cnt = Number(r.cnt ?? 0);
      fmtAgg.set(fKey, (fmtAgg.get(fKey) ?? 0) + cnt);
      stAgg.set(sKey, (stAgg.get(sKey) ?? 0) + cnt);
    }
    rawFormatRows = Array.from(fmtAgg.entries(), ([val, cnt]) => ({ val, cnt }));
    rawStatusRows = Array.from(stAgg.entries(), ([val, cnt]) => ({ val, cnt }));
  } else {
    const rowsForFacet = (index: number, kind: "format" | "status") => {
      const rows = facetResults[index] ?? [];
      return combinedFacets ? rows.filter((row) => row.kind === kind) : rows;
    };
    if (formatFacetIdx >= 0) rawFormatRows = rowsForFacet(formatFacetIdx, "format");
    if (statusFacetIdx >= 0) rawStatusRows = rowsForFacet(statusFacetIdx, "status");
  }

  const hasFormatFacets = Boolean(cachedBaseFacets ? rawFormatRows.length > 0 || schema.formatCol : schema.formatCol);
  const hasStatusFacets = Boolean(cachedBaseFacets ? rawStatusRows.length > 0 || schema.statusCol : schema.statusCol);
  const baseTotal = hasFormatFacets
    ? rawFormatRows.reduce((sum, row) => sum + Number(row.cnt), 0)
    : hasStatusFacets
      ? rawStatusRows.reduce((sum, row) => sum + Number(row.cnt), 0)
      : null;

  // Process format facets & exact raw-value matching sets
  const formatCounts = new Map<string, { label: string; count: number }>();
  const matchingRawFormats: string[] = [];
  const unknownRawFormats: string[] = [];
  if (hasFormatFacets) {
    const rows = rawFormatRows;
    if (rows.length > MAX_FACET_RAW_ROWS) {
      return { available: false, reason: "provider-error" };
    }
    for (const r of rows) {
      const rawVal = typeof r.val === "string" ? r.val : null;
      const cnt = Number(r.cnt ?? 0);
      if (rawVal === null) continue;
      const canonical = canonicalizeCatalogToken("format", rawVal);
      if (!canonical) {
        unknownRawFormats.push(rawVal);
        continue;
      }
      if (formatIds.includes(canonical.id)) {
        matchingRawFormats.push(rawVal);
      }
      const cur = formatCounts.get(canonical.id);
      if (cur) cur.count += cnt;
      else formatCounts.set(canonical.id, { label: canonical.label, count: cnt });
    }
  }

  // Process status facets & exact raw-value matching sets
  const statusCounts = new Map<string, { label: string; count: number }>();
  const matchingRawStatuses: string[] = [];
  const unknownRawStatuses: string[] = [];
  if (hasStatusFacets) {
    const rows = rawStatusRows;
    if (rows.length > MAX_FACET_RAW_ROWS) {
      return { available: false, reason: "provider-error" };
    }
    for (const r of rows) {
      const rawVal = typeof r.val === "string" ? r.val : null;
      const cnt = Number(r.cnt ?? 0);
      if (rawVal === null) continue;
      const canonical = canonicalizeCatalogToken("status", rawVal);
      if (!canonical) {
        unknownRawStatuses.push(rawVal);
        continue;
      }
      if (statusIds.includes(canonical.id)) {
        matchingRawStatuses.push(rawVal);
      }
      const cur = statusCounts.get(canonical.id);
      if (cur) cur.count += cnt;
      else statusCounts.set(canonical.id, { label: canonical.label, count: cnt });
    }
  }

  // Process genre facets & raw-value canonical maps for inline-json / legacy-table
  const genreCounts = new Map<string, { label: string; count: number }>();
  const canonicalToRawGenres = new Map<string, string[]>();
  const validRawInlineGenres: string[] = [];
  const rawGenreRows = cachedBaseFacets
    ? cachedBaseFacets.rawGenreRows
    : genreFacetIdx >= 0
      ? facetResults[genreFacetIdx]
      : [];
  const hasGenreFacets = Boolean(cachedBaseFacets ? rawGenreRows.length > 0 : genreFacetIdx >= 0);
  if (hasGenreFacets) {
    const rows = rawGenreRows;
    if (rows.length > MAX_GENRE_FACET_RAW_ROWS) {
      return { available: false, reason: "provider-error" };
    }
    if (schema.taxonomyMode === "normalized") {
      if (!schema.hasTermCanonicalCollision) {
        for (const r of rows) {
          const termId = typeof r.val === "string" ? r.val : "";
          const cnt = Number(r.cnt ?? 0);
          const info = schema.taxonomyTermsMap.get(termId);
          if (!info || cnt <= 0) continue;
          const cur = genreCounts.get(info.id);
          if (cur) cur.count += cnt;
          else genreCounts.set(info.id, { label: info.label, count: cnt });
        }
      } else {
        for (const r of rows) {
          const cid = typeof r.val === "string" ? r.val : "";
          const cnt = Number(r.cnt ?? 0);
          if (!cid || cnt <= 0) continue;
          const termId = schema.canonicalToTermIds.get(cid)?.[0];
          const label = (termId ? schema.taxonomyTermsMap.get(termId)?.label : undefined) ?? cid;
          genreCounts.set(cid, { label, count: cnt });
        }
      }
    } else {
      for (const r of rows) {
        const rawVal = typeof r.val === "string" ? r.val : "";
        const cnt = Number(r.cnt ?? 0);
        if (!rawVal.trim() || cnt <= 0) continue;
        const canonical = canonicalizeCatalogToken("genre", rawVal);
        if (!canonical) continue;
        validRawInlineGenres.push(rawVal);
        const rawList = canonicalToRawGenres.get(canonical.id) ?? [];
        rawList.push(rawVal);
        canonicalToRawGenres.set(canonical.id, rawList);
        const cur = genreCounts.get(canonical.id);
        if (cur) cur.count += cnt;
        else genreCounts.set(canonical.id, { label: canonical.label, count: cnt });
      }
      // If two distinct raw inline/legacy genre strings map to the same canonical ID,
      // deduplicate per-work facet counts in SQL so one work is never double-counted.
      const colliding = Array.from(canonicalToRawGenres.entries()).filter(
        ([, raws]) => raws.length > 1,
      );
      if (colliding.length > 0 && schema.taxonomyMode === "inline-json" && schema.genresJsonCol) {
        const gCol = `w.${quoteIdent(schema.genresJsonCol)}`;
        const reCountSpecs: SqlQuerySpec[] = colliding.map(([, raws]) => ({
          sql: `SELECT COUNT(DISTINCT w.${quoteIdent(schema.workIdCol)}) AS cnt FROM ${quoteIdent(schema.worksTable)} w, json_each(${gCol}) je WHERE ${baseScopeWhere.sql} AND ${gCol} IS NOT NULL AND json_valid(${gCol}) AND json_type(${gCol}) = 'array' AND je.type = 'text' AND je.value IN (${placeholders(raws.length)})`,
          args: [...baseScopeWhere.args, ...raws],
          maxRows: 1,
          expectedCols: ["cnt"],
        }));
        const reCountResults = await ctx.executor.executeBatch(reCountSpecs);
        colliding.forEach(([cid], idx) => {
          const entry = genreCounts.get(cid);
          if (entry) entry.count = Number(reCountResults[idx]?.[0]?.cnt ?? entry.count);
        });
      }
    }
  }

  if (baseCacheKey && !cachedBaseFacets) {
    setCachedBaseFacets(baseCacheKey, {
      rawFormatRows,
      rawStatusRows,
      rawGenreRows,
    });
  }

  const facets: CatalogFacets = {
    genres: sortFacetOptions(genreCounts),
    formats: sortFacetOptions(formatCounts),
    statuses: sortFacetOptions(statusCounts),
  };

  // Build strict Q9 / Q13 taxonomy predicates
  const taxonomyPreds = buildTaxonomyPredicates(schema, {
    includeGenreIds,
    genreMode,
    genreExcludeMode,
    excludeGenreIds,
    formatIds,
    statusIds,
    ...(schema.formatCol ? { matchingRawFormats, unknownRawFormats } : {}),
    ...(schema.statusCol ? { matchingRawStatuses, unknownRawStatuses } : {}),
    ...(schema.taxonomyMode === "inline-json" || schema.taxonomyMode === "legacy-table"
      ? { canonicalToRawGenres, validRawInlineGenres }
      : {}),
  });

  const fullMatchedWhere = andFragments([baseScopeWhere, taxonomyPreds.matched]);
  const materializedRank =
    !shareRankWithFacets && !canUseSingleCharUnion && canMaterializeRank &&
    schema.workIdHasNoNulls && (baseTotal ?? 0) > 10_000;
  const orderByFrag = buildOrderByFragment(schema, {
    sort,
    lexicalScores,
    projectedScore,
    materializedRank,
    preferAvailable,
    onlyAvailable,
    scopedBindingFilter,
    workIsAvailableFrag,
    preferredLanguages,
  });

  // Resolve filtered counts cleanly (moving Q13 unknown-only existence probe to emptyReason diagnostics).
  const totalFromFacets = hasTaxonomyFilters ? null : baseTotal;
  const countSpec: SqlQuerySpec | null = totalFromFacets === null
    ? {
      sql: `SELECT COUNT(*) AS cnt FROM ${quoteIdent(schema.worksTable)} w WHERE ${fullMatchedWhere.sql}`,
      args: fullMatchedWhere.args,
      maxRows: 1,
      expectedCols: ["cnt"],
    }
    : null;
  const canUseUnboundUnion =
    !hasExplicitWorkIds &&
    !q &&
    !hasTaxonomyFilters &&
    requestedSources.length === 0 &&
    requestedLanguages.length === 0 &&
    !onlyAvailable &&
    hideNsfw &&
    Boolean(schema.isNsfwCol && schema.contentRatingCol && schema.popularScoreCol) &&
    Boolean(schema.popularScoreCol && schema.workNotNullCols.has(schema.popularScoreCol)) &&
    !schema.hasUnboundSafeLatest &&
    schema.boundWorkCount <= 500 &&
    schema.boundWorkCount + offset + pageSize <= 1200 &&
    (sort === "popular" || sort === "title" || (sort === "latest" && Boolean(schema.latestChapterAtCol)));

  let pageSpec: SqlQuerySpec;
  if (canUseUnboundUnion) {
    const idIdent = quoteIdent(schema.workIdCol);
    const popIdent = quoteIdent(schema.popularScoreCol!);
    const idxOrder =
      sort === "title"
        ? `w.${quoteIdent(schema.titleCol)} COLLATE NOCASE ASC, w.${popIdent} DESC, w.${idIdent} ASC`
        : sort === "latest"
          ? `w.${quoteIdent(schema.latestChapterAtCol!)} DESC, w.${popIdent} DESC, w.${idIdent} ASC`
          : `w.${popIdent} DESC, w.${idIdent} ASC`;
    if (schema.boundWorkCount === 0) {
      pageSpec = {
        sql: `SELECT ${selectColsSql} FROM ${quoteIdent(schema.worksTable)} w WHERE ${workScope.sql} ORDER BY ${idxOrder} LIMIT ? OFFSET ?`,
        args: [...workScope.args, pageSize, offset],
        maxRows: pageSize,
        expectedCols: schema.safeWorkCols,
      };
    } else {
      const bWorkIdent = quoteIdent(schema.bWorkCol!);
      const bTableIdent = quoteIdent(schema.bindingsTable!);
      const candColsSql = schema.safeWorkCols.map((c) => quoteIdent(c)).join(", ");
      const needTop = offset + pageSize;
      const bqExpr = buildBindingQualityExpr(schema, scopedBindingFilter, preferredLanguages);
      const latestExpr = buildLatestChapterMsExpr(schema, scopedBindingFilter);
      const workLatestSql = schema.latestChapterAtCol
        ? sqlTimestampMs(`w.${quoteIdent(schema.latestChapterAtCol)}`)
        : "NULL";
      const availSql = preferAvailable ? `(CASE WHEN ${workIsAvailableFrag.sql} THEN 1 ELSE 0 END)` : "0";
      const availArgs = preferAvailable ? workIsAvailableFrag.args : [];
      const outerOrderClauses: string[] = [];
      if (preferAvailable) outerOrderClauses.push(`_av DESC`);
      if (sort === "latest") outerOrderClauses.push(`_lm DESC`);
      else if (sort === "title") outerOrderClauses.push(`w.${quoteIdent(schema.titleCol)} COLLATE NOCASE ASC`);
      outerOrderClauses.push(`w.${popIdent} DESC`, `_bq DESC`);
      if (sort !== "latest" && (schema.latestChapterAtCol || (schema.hasAnyBindings && schema.bUpdatedCol))) {
        outerOrderClauses.push(`_lm DESC`);
      }
      outerOrderClauses.push(`w.${idIdent} ASC`);
      pageSpec = {
        sql: `WITH bound_ids AS MATERIALIZED (
            SELECT DISTINCT b.${bWorkIdent} AS wid FROM ${bTableIdent} b WHERE b.${bWorkIdent} IS NOT NULL
          ),
          bound AS (
            SELECT ${selectColsSql}, (${bqExpr.sql}) AS _bq, (${latestExpr.sql}) AS _lm, ${availSql} AS _av
            FROM ${quoteIdent(schema.worksTable)} w WHERE ${workScope.sql} AND w.${idIdent} IN (SELECT wid FROM bound_ids)
          ),
          unbound_top AS (
            SELECT ${selectColsSql}, 0 AS _bq, ${workLatestSql} AS _lm, 0 AS _av
            FROM ${quoteIdent(schema.worksTable)} w WHERE ${workScope.sql} AND w.${idIdent} NOT IN (SELECT wid FROM bound_ids)
            ORDER BY ${idxOrder} LIMIT ?
          ),
          candidates AS (
            SELECT * FROM bound UNION ALL SELECT * FROM unbound_top
          )
          SELECT ${candColsSql} FROM candidates w ORDER BY ${outerOrderClauses.join(", ")} LIMIT ? OFFSET ?`,
        args: [
          ...bqExpr.args, ...latestExpr.args, ...availArgs, ...workScope.args,
          ...workScope.args, needTop,
          pageSize, offset,
        ],
        maxRows: pageSize,
        expectedCols: schema.safeWorkCols,
      };
    }
  } else if (
    !q &&
    (includeGenreIds.length > 0 || excludeGenreIds.length > 0) &&
    schema.taxonomyMode === "normalized"
  ) {
    const candColsSql = schema.safeWorkCols.map((c) => quoteIdent(c)).join(", ");
    pageSpec = {
      sql: `WITH matched AS MATERIALIZED (
          SELECT ${selectColsSql} FROM ${quoteIdent(schema.worksTable)} w WHERE ${fullMatchedWhere.sql}
        )
        SELECT ${candColsSql} FROM matched w ORDER BY ${orderByFrag.sql} LIMIT ? OFFSET ?`,
      args: [...fullMatchedWhere.args, ...orderByFrag.args, pageSize, offset],
      maxRows: pageSize,
      expectedCols: schema.safeWorkCols,
    };
  } else {
    pageSpec = {
      sql: materializedRank
        ? `WITH ranked AS MATERIALIZED (
            SELECT ${[schema.workIdCol, schema.popularScoreCol, schema.latestChapterAtCol]
              .filter((column): column is string => column !== null).map((column) => `w.${quoteIdent(column)}`).join(", ")},
              ${projectedScore.sql} AS score
            FROM ${quoteIdent(schema.worksTable)} w WHERE ${workScope.sql}
          ), page AS MATERIALIZED (
            SELECT w.* FROM ranked w WHERE w.score > 0 ORDER BY ${orderByFrag.sql} LIMIT ? OFFSET ?
          ) SELECT ${schema.safeWorkCols.map((column) => `hydrated.${quoteIdent(column)}`).join(", ")}
          FROM page w JOIN ${quoteIdent(schema.worksTable)} hydrated USING (${quoteIdent(schema.workIdCol)})
          ORDER BY ${orderByFrag.sql}`
        : `SELECT ${selectColsSql} FROM ${quoteIdent(schema.worksTable)} w WHERE ${fullMatchedWhere.sql} ORDER BY ${orderByFrag.sql} LIMIT ? OFFSET ?`,
      args: [...(materializedRank ? [...projectedScore.args, ...workScope.args] : fullMatchedWhere.args),
        ...orderByFrag.args, pageSize, offset, ...(materializedRank ? orderByFrag.args : [])],
      maxRows: pageSize,
      expectedCols: schema.safeWorkCols,
    };
  }

  let countRows: Record<string, unknown>[] = [];
  let pageWorkRows: Record<string, unknown>[] = [];
  const sharedIds = shareRankWithFacets ? facetResults[formatFacetIdx].filter((row) => row.kind === "page")
    .sort((a, b) => Number(a.cnt) - Number(b.cnt)).map((row) => row.val) : null;
  const singleCharPrefixCount =
    singleCharPrefixCountIdx >= 0
      ? Number(facetResults[singleCharPrefixCountIdx]?.[0]?.cnt ?? 0)
      : 0;
  const canUseSingleCharPageResult =
    canUseSingleCharUnion &&
    singleCharPageIdx >= 0 &&
    offset < (totalFromFacets ?? 0) &&
    singleCharPrefixCount >= offset + pageSize;
  if (canUseSingleCharPageResult) {
    pageWorkRows = facetResults[singleCharPageIdx] ?? [];
  } else if (sharedIds?.every((id): id is string | number => typeof id === "string" || typeof id === "number")) {
    if (sharedIds.length > 0) {
      const [rows] = await ctx.executor.executeBatch([{
        sql: `SELECT ${selectColsSql} FROM ${quoteIdent(schema.worksTable)} w WHERE w.${quoteIdent(schema.workIdCol)} IN (${placeholders(sharedIds.length)})`,
        args: sharedIds,
        maxRows: pageSize,
        expectedCols: schema.safeWorkCols,
      }]);
      const byId = new Map(rows.map((row) => [row[schema.workIdCol], row]));
      pageWorkRows = sharedIds.flatMap((id) => { const row = byId.get(id); return row ? [row] : []; });
      if (pageWorkRows.length !== sharedIds.length) {
        [pageWorkRows] = await ctx.executor.executeBatch([pageSpec]);
      }
    }
  } else if (countSpec && q && hasTaxonomyFilters) {
    [countRows] = await ctx.executor.executeBatch([countSpec]);
    if (offset < Number(countRows[0]?.cnt ?? 0)) {
      [pageWorkRows] = await ctx.executor.executeBatch([pageSpec]);
    }
  } else if (countSpec) {
    [countRows, pageWorkRows] = await ctx.executor.executeBatch([countSpec, pageSpec]);
  } else if (offset < (totalFromFacets ?? 0)) {
    [pageWorkRows] = await ctx.executor.executeBatch([pageSpec]);
  }
  const totalMatched = totalFromFacets ?? Number(countRows[0]?.cnt ?? 0);

  // Roundtrip 5a: Hydrate bindings & taxonomy for ONLY the <= pageSize returned rows
  let items: CatalogQueryItem[] = [];
  if (pageWorkRows.length > 0) {
    const pageWorkIds = pageWorkRows
      .map((r) => r[schema.workIdCol])
      .filter((id): id is string | number => typeof id === "string" || typeof id === "number")
      .map((id) => String(id));

    const hydrateSpecs: SqlQuerySpec[] = [];
    let taxHydrateIdx = -1;
    let bindHydrateIdx = -1;

    if (schema.taxonomyMode === "normalized" && pageWorkIds.length > 0) {
      const taxLimit = Math.max(pageWorkIds.length * 40, 500);
      taxHydrateIdx = hydrateSpecs.length;
      hydrateSpecs.push({
        sql: `SELECT wt.work_id AS wid, wt.term_id AS term_id FROM "work_taxonomy" wt WHERE wt.work_id IN (${placeholders(pageWorkIds.length)}) LIMIT ?`,
        args: [...pageWorkIds, taxLimit],
        maxRows: taxLimit,
        expectedCols: ["wid", "term_id"],
      });
    } else if (
      schema.taxonomyMode === "legacy-table" &&
      schema.legacyGenresTable &&
      schema.legacyGenreWorkCol &&
      schema.legacyGenreValCol &&
      pageWorkIds.length > 0
    ) {
      const taxLimit = Math.max(pageWorkIds.length * 40, 500);
      taxHydrateIdx = hydrateSpecs.length;
      hydrateSpecs.push({
        sql: `SELECT ${quoteIdent(schema.legacyGenreWorkCol)} AS wid, ${quoteIdent(schema.legacyGenreValCol)} AS gval${schema.legacyGenreHasCat ? ", category" : ""} FROM ${quoteIdent(schema.legacyGenresTable)} WHERE ${quoteIdent(schema.legacyGenreWorkCol)} IN (${placeholders(pageWorkIds.length)}) LIMIT ?`,
        args: [...pageWorkIds, taxLimit],
        maxRows: taxLimit,
        expectedCols: schema.legacyGenreHasCat ? ["wid", "gval", "category"] : ["wid", "gval"],
      });
    }

    if (schema.bindingsTable && schema.bWorkCol && schema.hasAnyBindings && pageWorkIds.length > 0) {
      const bindLimit = Math.max(pageWorkIds.length * 25, 500);
      bindHydrateIdx = hydrateSpecs.length;
      const bindingSelectCols = [
        "binding_id", "bindingId", "id",
        "work_id", "workId",
        "source_id", "sourceId",
        "source_manga_id", "sourceMangaId", "manga_id", "mangaId",
        "confidence", "binding_confidence",
        "language",
        "is_available", "isAvailable",
        "cover_url", "coverUrl",
        "latest_chapter_label", "latestChapterLabel", "latest_chapter",
        "updated_at", "updatedAt", "last_synced_at",
        "is_nsfw", "isNsfw",
        "content_rating", "contentRating",
      ].filter((col) => schema.bCols.has(col));
      const selectBinding = bindingSelectCols.filter((col) => col !== "language" || !schema.hasAttestedChapterLanguage).map((col) => `b.${quoteIdent(col)}`);
      const attestedLanguage = schema.hasAttestedChapterLanguage ? bindingLanguageExpr(schema, "b") : null;
      if (attestedLanguage) selectBinding.push(`${attestedLanguage} AS language`);
      const bSelectSql = selectBinding.length > 0 ? selectBinding.join(", ") : "b.*";
      hydrateSpecs.push({
        sql: `SELECT ${bSelectSql} FROM ${quoteIdent(schema.bindingsTable)} b WHERE b.${quoteIdent(schema.bWorkCol)} IN (${placeholders(pageWorkIds.length)}) LIMIT ?`,
        args: [...pageWorkIds, bindLimit],
        maxRows: bindLimit,
        ...(bindingSelectCols.length > 0 ? { expectedCols: [...new Set([...bindingSelectCols, ...(attestedLanguage ? ["language"] : [])])] } : {}),
      });
    }

    const hydrateResults =
      hydrateSpecs.length > 0 ? await ctx.executor.executeBatch(hydrateSpecs) : [];

    const genresByWork = new Map<string, string[]>();
    if (taxHydrateIdx >= 0) {
      const taxRows = hydrateResults[taxHydrateIdx] ?? [];
      if (schema.taxonomyMode === "normalized") {
        for (const r of taxRows) {
          const termId = typeof r.term_id === "string" ? r.term_id.trim() : "";
          const info = termId ? schema.hydrationTermsMap.get(termId) : undefined;
          if (!info) continue;
          const cat = info.category;
          if (cat !== "genre" && cat !== "theme" && cat !== "demographic") continue;
          const wid = r.wid !== undefined && r.wid !== null ? String(r.wid) : "";
          const label = info.label;
          if (!wid || !label) continue;
          const list = genresByWork.get(wid) ?? [];
          list.push(label);
          genresByWork.set(wid, list);
        }
      } else {
        for (const r of taxRows) {
          if (schema.legacyGenreHasCat && typeof r.category === "string" && r.category !== "genre") {
            continue;
          }
          const wid = r.wid !== undefined && r.wid !== null ? String(r.wid) : "";
          const gval = typeof r.gval === "string" ? r.gval.trim() : "";
          if (!wid || !gval) continue;
          const list = genresByWork.get(wid) ?? [];
          list.push(gval);
          genresByWork.set(wid, list);
        }
      }
    }

    const sanitizedPage: Array<{ work: CatalogWorkRecord }> = [];
    const coverFallbacks = new Map<string, string>();
    const chapterFallbacks = new Map<string, string>();
    for (const row of pageWorkRows) {
      const parsed = sanitizeWorkRowForPage(row, genresByWork);
      if (!parsed) continue;
      if (parsed.coverFallback) coverFallbacks.set(parsed.work.workId, parsed.coverFallback);
      if (parsed.chapterFallback) chapterFallbacks.set(parsed.work.workId, parsed.chapterFallback);
      sanitizedPage.push({ work: parsed.work });
    }

    const bindingsByWork =
      bindHydrateIdx >= 0
        ? hydrateBindingRows(hydrateResults[bindHydrateIdx] ?? [], coverFallbacks, chapterFallbacks, {
            requestedSources: eligibleSources,
            requestedLanguages,
            preferredLanguages,
            hideNsfw,
            sourceStatus: schema.sourceStatus,
          })
        : new Map<string, CatalogSourceBinding[]>();

    items = sanitizedPage.map(({ work }) => {
      const bindings = bindingsByWork.get(work.workId) ?? [];
      const primaryBinding = bindings[0] ?? null;
      const isAvailable = bindings.some(
        (b) => b.isAvailable && !isSourceDown(schema.sourceStatus[b.sourceId]),
      );
      return {
        ...work,
        primaryBinding,
        bindingConfidence: primaryBinding?.confidence ?? null,
        bindings,
        isAvailable,
        availability: isAvailable ? "available" : "unavailable",
        ...(q ? { relevanceScore: computeLexicalRelevance(q, work) } : {}),
      };
    });
  }

  // Roundtrip 5b: Empty-reason diagnostics ONLY when totalMatched === 0
  let emptyReason: CatalogEmptyReason | null = null;
  if (totalMatched === 0) {
    if (request.unsupportedFilters && request.unsupportedFilters.length > 0) {
      emptyReason = "unsupported-filters";
    } else {
      const diagSpecs: SqlQuerySpec[] = [];
      let adultDiagIdx = -1;
      let availDiagIdx = -1;
      let unknownTaxDiagIdx = -1;

      if (hasTaxonomyFilters) {
        const unknownTaxWhere = andFragments([baseScopeWhere, taxonomyPreds.excludedSolelyForUnknown]);
        unknownTaxDiagIdx = diagSpecs.length;
        diagSpecs.push({
          sql: `SELECT 1 AS cnt FROM ${quoteIdent(schema.worksTable)} w WHERE ${unknownTaxWhere.sql} LIMIT 1`,
          args: unknownTaxWhere.args,
          maxRows: 1,
          expectedCols: ["cnt"],
        });
      }

      if (hideNsfw) {
        // Adult works are outside safe baseScope, so evaluate taxonomy with canonical alias expansion.
        const adultTaxPreds = buildTaxonomyPredicates(schema, {
          includeGenreIds,
          genreMode,
          genreExcludeMode,
          excludeGenreIds,
          formatIds,
          statusIds,
        });
        const adultBindingFilter = buildScopedBindingFragment(schema, "b", {
          requestedSources,
          requestedLanguages,
          hideNsfw: requestedSources.length === 0,
        });
        const adultHasBinding = buildWorkHasBindingFragment(schema, adultBindingFilter);
        const adultScope = andFragments([
          { sql: `NOT (${workSafeFrag.sql})`, args: workSafeFrag.args },
          requestedSources.length > 0 || requestedLanguages.length > 0 ? adultHasBinding : null,
          adultTaxPreds.matched,
        ]);
        const adultScores = q ? await scoreLexicalMatches(ctx, schema, q, adultScope, projectedMatch) : null;
        if (q && adultScores === null) return { available: false, reason: "provider-error" };
        const adultWhere = andFragments([adultScope, adultScores ? matchScores(adultScores) : null]);
        adultDiagIdx = diagSpecs.length;
        diagSpecs.push({
          sql: `SELECT 1 AS cnt FROM ${quoteIdent(schema.worksTable)} w WHERE ${adultWhere.sql} LIMIT 1`,
          args: adultWhere.args,
          maxRows: 1,
          expectedCols: ["cnt"],
        });
      }

      if (onlyAvailable) {
        const unavailScope = andFragments([
          hideNsfw ? workSafeFrag : null,
          requestedSources.length > 0 || requestedLanguages.length > 0
            ? workHasScopedBinding
            : null,
          taxonomyPreds.matched,
          { sql: `NOT (${workIsAvailableFrag.sql})`, args: workIsAvailableFrag.args },
        ]);
        const unavailableScores = q ? await scoreLexicalMatches(ctx, schema, q, unavailScope, projectedMatch) : null;
        if (q && unavailableScores === null) return { available: false, reason: "provider-error" };
        const unavailWhere = andFragments([unavailScope, unavailableScores ? matchScores(unavailableScores) : null]);
        availDiagIdx = diagSpecs.length;
        diagSpecs.push({
          sql: `SELECT COUNT(*) AS cnt FROM ${quoteIdent(schema.worksTable)} w WHERE ${unavailWhere.sql}`,
          args: unavailWhere.args,
          maxRows: 1,
          expectedCols: ["cnt"],
        });
      }

      const diagResults = diagSpecs.length > 0 ? await ctx.executor.executeBatch(diagSpecs) : [];
      const hiddenByAdultSafeMode =
        adultDiagIdx >= 0 ? Number(diagResults[adultDiagIdx]?.[0]?.cnt ?? 0) : 0;
      const hiddenByAvailability =
        availDiagIdx >= 0 ? Number(diagResults[availDiagIdx]?.[0]?.cnt ?? 0) : 0;
      const unknownTaxonomyExcludedCount =
        unknownTaxDiagIdx >= 0 ? Number(diagResults[unknownTaxDiagIdx]?.[0]?.cnt ?? 0) : 0;

      if (
        hiddenByAdultSafeMode > 0 &&
        (Boolean(q) || includeGenreIds.length > 0 || unknownTaxonomyExcludedCount === 0)
      ) {
        emptyReason = "adult-restricted";
      } else if (
        areAllScopedSourcesUnavailable(schema.sourceStatus, requestedSources, hiddenByAvailability)
      ) {
        emptyReason = "sources-unavailable";
      } else if (hasTaxonomyFilters && unknownTaxonomyExcludedCount > 0) {
        emptyReason = "unknown-taxonomy-excluded";
      } else {
        emptyReason = "no-matches";
      }
    }
  }

  const hasNextPage = offset + items.length < totalMatched;

  const result: CatalogQueryResult = {
    snapshotId: schema.snapshotId,
    items,
    facets,
    page,
    pageSize,
    totalMatched,
    hasNextPage,
    degradedSources,
    emptyReason,
    appliedQuery: {
      q,
      sources: originalSources,
      genres: includeGenreIds,
      genreMode,
      excludedGenres: excludeGenreIds,
      formats: formatIds,
      statuses: statusIds,
      languages: requestedLanguages,
      hideNsfw,
      sort,
    },
  };

  const coveredSourcesSet = new Set<string>(schema.knownSourceIds);
  for (const item of items) {
    for (const binding of item.bindings) {
      if (binding.sourceId) coveredSourcesSet.add(binding.sourceId.trim().toLowerCase());
    }
  }
  const hasCovers = items.some((item) =>
    Boolean(item.primaryBinding?.coverUrl?.trim() || item.bindings.some((b) => Boolean(b.coverUrl?.trim()))),
  );
  const hasFacets =
    facets.genres.length > 0 || facets.formats.length > 0 || facets.statuses.length > 0;
  const hasRichItemMeta = items.some(
    (item) =>
      (Boolean(item.format) && item.format!.trim().toLowerCase() !== "unknown") ||
      (Boolean(item.status) && item.status!.trim().toLowerCase() !== "unknown") ||
      Boolean(item.synopsisVerified) ||
      (typeof item.popularScore === "number" && item.popularScore > 0) ||
      (Array.isArray(item.genres) && item.genres.length > 0),
  );
  const hasRichMetadata = hasFacets || hasRichItemMeta;
  const isEmptyUncoveredSourceRequest =
    !q &&
    includeGenreIds.length === 0 &&
    excludeGenreIds.length === 0 &&
    formatIds.length === 0 &&
    statusIds.length === 0 &&
    requestedSources.length > 0 &&
    totalMatched === 0 &&
    emptyReason === "no-matches" &&
    requestedSources.some((sourceId) => !coveredSourcesSet.has(sourceId.trim().toLowerCase()));
  const isPartialProjection =
    Boolean(scope) ||
    (schema.manifestNotes === "readable-only-v1" &&
      !hasCovers &&
      !hasRichMetadata &&
      !schema.hasKnownTaxonomyTerms) ||
    isEmptyUncoveredSourceRequest;

  const coverage: CatalogCoverageSummary = {
    coveredSources: [...coveredSourcesSet],
    hasCovers,
    hasFacets,
    hasRichMetadata,
    isPartialProjection,
    ...(schema.manifestNotes ? { manifestNotes: schema.manifestNotes } : {}),
    ...(schema.manifestWorksCount !== undefined ? { worksCount: schema.manifestWorksCount } : {}),
  };

  return {
    available: true,
    source: ctx.source,
    snapshotId: schema.snapshotId,
    result,
    coverage,
  };
}
