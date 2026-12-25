import { readRuntimeEnv } from "@/server/config/runtime-env.schema";
import { statSync } from "node:fs";
import { resolve } from "node:path";
import { reserveCatalogRequest } from "@/server/lib/metadata/catalog-budget";
import { currentTursoCatalog } from "@/server/lib/metadata/catalog-pointer";
import { VALID_TURSO_NAMESPACE_RE, type CatalogSlot } from "@/server/lib/metadata/catalog-slots.mjs";
import {
  canonicalizeCatalogToken,
  runCatalogQuery,
  type BindingConfidence,
  type CatalogContentRating,
  type CatalogQueryRequest,
  type CatalogQueryResult,
  type CatalogSnapshot,
  type CatalogSourceBinding,
  type CatalogSourceStatus,
  type CatalogWorkRecord,
} from "@/shared/catalog/catalog-query-engine";
import type { CatalogCoverageSummary } from "@/shared/catalog/project-catalog-item";
import {
  executeIndexedCatalogQuery,
  inspectIndexedCatalogStatus,
  readableCatalogAccess,
  type CatalogSqlExecutor,
  type SqlQuerySpec,
} from "@/server/lib/catalog/indexed-query";
import { normalizeExternalWorkIds } from "@/shared/lib/external-work-ids";
import { normalizeTitle } from "@/shared/lib/title-matcher";
import { isUnifiedCatalogActive } from "@/server/lib/catalog/shadow-comparator";

interface SqliteStatement {
  all(...params: (string | number | null)[]): Record<string, unknown>[];
  get(...params: (string | number | null)[]): Record<string, unknown> | undefined;
}

interface ReadOnlySqliteDb {
  prepare(sql: string): SqliteStatement;
  close(): void;
}

type BuiltinSqlite = {
  DatabaseSync: new (path: string, opts: { readOnly: boolean }) => ReadOnlySqliteDb;
};

type BuiltinZlib = {
  inflateRawSync: (buf: Uint8Array, opts?: { maxOutputLength?: number }) => Buffer;
};

export type CatalogUnavailableReason =
  | "not-configured"
  | "sqlite-unavailable"
  | "missing-file"
  | "invalid-file"
  | "unsupported-schema-version"
  | "unverified-snapshot"
  | "corrupt-database"
  | "provider-error";

export type CatalogIndexSource = "sqlite-v3" | "snapshot-provider" | "turso-v3";

export interface CatalogIndexOptions {
  dbPath?: string;
  snapshot?: CatalogSnapshot;
  snapshotProvider?: () => CatalogSnapshot | null | Promise<CatalogSnapshot | null>;
  maxScanWorks?: number;
  tursoSlot?: CatalogSlot | null;
  useConfiguredTurso?: boolean;
}

export interface CatalogIndexLoadResultAvailable {
  available: true;
  source: CatalogIndexSource;
  snapshot: CatalogSnapshotWithProvenance;
}

export type CatalogIndexLoadResult =
  | CatalogIndexLoadResultAvailable
  | {
      available: false;
      reason: CatalogUnavailableReason;
    };

export type CatalogIndexResponse =
  | {
      available: true;
      source: CatalogIndexSource;
      snapshotId: string;
      sourceSha256?: string;
      result: CatalogQueryResult;
      coverage?: CatalogCoverageSummary;
    }
  | {
      available: false;
      reason: CatalogUnavailableReason;
    };

type CatalogSnapshotWithProvenance = CatalogSnapshot & { sourceSha256?: string };

const SOURCE_SHA256_CACHE_TTL_MS = 60_000;
const SOURCE_SHA256_CACHE_MAX = 32;
const sourceSha256Cache = new Map<string, { expiresAt: number; sourceSha256?: string }>();

function getCachedSourceSha256(cacheKey: string | undefined): { hit: boolean; sourceSha256?: string } {
  if (!cacheKey) return { hit: false };
  const entry = sourceSha256Cache.get(cacheKey);
  if (!entry) return { hit: false };
  if (Date.now() > entry.expiresAt) {
    sourceSha256Cache.delete(cacheKey);
    return { hit: false };
  }
  sourceSha256Cache.delete(cacheKey);
  sourceSha256Cache.set(cacheKey, entry);
  return { hit: true, sourceSha256: entry.sourceSha256 };
}

function setCachedSourceSha256(cacheKey: string | undefined, sourceSha256: string | undefined): void {
  if (!cacheKey) return;
  if (sourceSha256Cache.has(cacheKey)) {
    sourceSha256Cache.delete(cacheKey);
  } else if (sourceSha256Cache.size >= SOURCE_SHA256_CACHE_MAX) {
    const oldest = sourceSha256Cache.keys().next().value;
    if (oldest !== undefined) sourceSha256Cache.delete(oldest);
  }
  sourceSha256Cache.set(cacheKey, {
    expiresAt: Date.now() + SOURCE_SHA256_CACHE_TTL_MS,
    sourceSha256,
  });
}

const DEFAULT_MAX_SCAN_WORKS = 5000;
const TURSO_DEFAULT_MAX_SCAN_WORKS = 250;
const TURSO_MAX_SCAN_WORKS = 500;
const TURSO_TIMEOUT_MS = 4500;
const MAX_TURSO_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_DB_FILE_BYTES = 512 * 1024 * 1024;
const MAX_PAYLOAD_BYTES = 128 * 1024;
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

function getBuiltinModule<T>(id: string): T | undefined {
  const proc = process as NodeJS.Process & {
    getBuiltinModule?: (moduleId: string) => unknown;
  };
  return proc.getBuiltinModule?.(id) as T | undefined;
}

function getBuiltinSqlite(): BuiltinSqlite | null {
  const mod = getBuiltinModule<BuiltinSqlite>("node:sqlite");
  return mod?.DatabaseSync ? mod : null;
}

function quoteIdent(name: string): string {
  if (!SAFE_SQL_IDENT.test(name)) {
    throw new Error(`Unsafe SQL identifier: ${name}`);
  }
  return `"${name}"`;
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
    // Fallback for delimiter-separated text only when not JSON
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

function decodePayloadObject(raw: unknown): Record<string, unknown> | undefined {
  if (raw === null || raw === undefined) return undefined;
  let text: string | undefined;
  if (typeof raw === "string" && Buffer.byteLength(raw, "utf8") <= MAX_PAYLOAD_BYTES) {
    text = raw;
  } else if (
    (Buffer.isBuffer(raw) || raw instanceof Uint8Array) &&
    raw.byteLength > 0 &&
    raw.byteLength <= MAX_PAYLOAD_BYTES
  ) {
    const zlib = getBuiltinModule<BuiltinZlib>("node:zlib");
    if (!zlib?.inflateRawSync) return undefined;
    try {
      text = zlib.inflateRawSync(raw, { maxOutputLength: MAX_PAYLOAD_BYTES }).toString("utf8");
    } catch {
      return undefined;
    }
  }
  if (!text) return undefined;
  return parseJsonObject(text);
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

/**
 * Explicitly strips unverified `description` and constructs a clean `CatalogWorkRecord`.
 */
function sanitizeWorkRow(raw: Record<string, unknown>): CatalogWorkRecord | null {
  const payload = decodePayloadObject(raw.payload);
  const workIdRaw = raw.work_id ?? raw.workId ?? raw.id ?? payload?.workId ?? payload?.externalId;
  const workId =
    typeof workIdRaw === "string"
      ? workIdRaw.trim()
      : typeof workIdRaw === "number" && Number.isSafeInteger(workIdRaw)
        ? String(workIdRaw)
        : "";
  const titleRaw = raw.title ?? payload?.title;
  const title = typeof titleRaw === "string" ? titleRaw.trim() : "";
  if (!workId || !title) return null;

  const aliases =
    parseJsonStringArray(raw.aliases_json ?? raw.aliases ?? raw.alternative_titles ?? payload?.aliases) ??
    [];
  const authors =
    parseJsonStringArray(raw.authors_json ?? raw.authors ?? payload?.authors) ??
    (typeof raw.author === "string" && raw.author.trim() ? [raw.author.trim()] : []);

  const formatRaw = raw.format ?? raw.type ?? payload?.format;
  const statusRaw = raw.status ?? payload?.status;

  const isNsfw =
    raw.is_nsfw === 1 ||
    raw.is_nsfw === true ||
    raw.isNsfw === true ||
    payload?.isNsfw === true;
  const contentRating = sanitizeRating(
    raw.content_rating ?? raw.contentRating ?? payload?.contentRating,
    isNsfw,
  );
  const effectiveIsNsfw =
    isNsfw || ["suggestive", "erotica", "pornographic"].includes(contentRating);

  // Preserve `undefined` for unknown genres (Q13). Never convert NULL into `[]`.
  const genresRaw = raw.genres_json ?? raw.genres ?? payload?.genres;
  const genres = parseJsonStringArray(genresRaw);

  // Verified synopsis ONLY — never read or expose raw unverified `description`.
  const synopsisCandidate =
    raw.synopsis_verified ??
    raw.synopsisVerified ??
    payload?.synopsisVerified ??
    (payload?.verifiedFirstPartyDescription === true ? payload.description : undefined);
  const synopsisVerified =
    typeof synopsisCandidate === "string" && synopsisCandidate.trim()
      ? synopsisCandidate.trim()
      : undefined;

  const popRaw = raw.popular_score ?? raw.popularScore ?? payload?.popularScore;
  const popularScore =
    typeof popRaw === "number" && Number.isFinite(popRaw) ? popRaw : undefined;

  const latestRaw = raw.latest_chapter_at ?? raw.latestChapterAt ?? payload?.latestChapterAt;
  const latestChapterAt =
    typeof latestRaw === "string" || typeof latestRaw === "number" ? latestRaw : undefined;

  const countRaw = raw.chapter_count ?? raw.chapterCount ?? payload?.chapterCount;
  const chapterCount =
    typeof countRaw === "number" && Number.isFinite(countRaw) ? countRaw : undefined;

  const externalWorkIds = normalizeExternalWorkIds(
    parseJsonObject(raw.external_work_ids ?? raw.externalWorkIds) ?? payload?.externalWorkIds,
  );

  return {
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
  };
}

function sanitizeSnapshot(snapshot: CatalogSnapshot): CatalogSnapshotWithProvenance {
  const works: CatalogWorkRecord[] = [];
  for (const work of snapshot.works) {
    const cleaned = sanitizeWorkRow(work as unknown as Record<string, unknown>);
    if (cleaned) works.push(cleaned);
  }
  const bindings: CatalogSourceBinding[] = snapshot.bindings.map((b) => ({
    bindingId: b.bindingId,
    workId: b.workId,
    sourceId: b.sourceId,
    sourceMangaId: b.sourceMangaId,
    confidence: sanitizeConfidence(b.confidence),
    ...(b.language ? { language: b.language } : {}),
    isAvailable: Boolean(b.isAvailable),
    ...(b.coverUrl ? { coverUrl: b.coverUrl } : {}),
    ...(b.latestChapterLabel ? { latestChapterLabel: b.latestChapterLabel } : {}),
    ...(b.updatedAt !== undefined ? { updatedAt: b.updatedAt } : {}),
    ...(b.isNsfw !== undefined ? { isNsfw: b.isNsfw } : {}),
    ...(b.contentRating !== undefined ? { contentRating: b.contentRating } : {}),
  }));
  const rawSourceSha256 = (snapshot as CatalogSnapshotWithProvenance).sourceSha256;
  const sourceSha256 =
    typeof rawSourceSha256 === "string" && rawSourceSha256.trim() ? rawSourceSha256.trim() : undefined;
  return {
    snapshotId: snapshot.snapshotId || "snapshot-provider",
    ...(sourceSha256 ? { sourceSha256 } : {}),
    works,
    bindings,
    ...(snapshot.sourceStatus ? { sourceStatus: snapshot.sourceStatus } : {}),
  };
}

function getTableColumns(db: ReadOnlySqliteDb, tableName: string): Set<string> {
  return extractColumnSet(db.prepare(`PRAGMA table_info(${quoteIdent(tableName)})`).all());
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

function pickTable(tables: Set<string>, candidates: readonly string[]): string | null {
  for (const name of candidates) {
    if (tables.has(name) && SAFE_SQL_IDENT.test(name)) return name;
  }
  return null;
}

function pickWorkIdColumn(workCols: Set<string>): string | null {
  if (workCols.has("work_id")) return "work_id";
  if (workCols.has("workId")) return "workId";
  if (workCols.has("id")) return "id";
  return null;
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

function buildGenresByWorkMap(
  rows: readonly Record<string, unknown>[],
  mode: "normalized" | "legacy",
  hasLegacyCategory: boolean,
): Map<string, string[]> {
  const genresByWork = new Map<string, string[]>();
  if (mode === "normalized") {
    for (const r of rows) {
      const cat = typeof r.category === "string" ? r.category.toLowerCase() : "genre";
      if (cat !== "genre" && cat !== "theme" && cat !== "demographic") continue;
      const wid = r.wid !== undefined && r.wid !== null ? String(r.wid) : "";
      const label = typeof r.label === "string" ? r.label.trim() : "";
      if (!wid || !label) continue;
      const list = genresByWork.get(wid) ?? [];
      list.push(label);
      genresByWork.set(wid, list);
    }
    return genresByWork;
  }

  for (const r of rows) {
    if (hasLegacyCategory && typeof r.category === "string" && r.category !== "genre") continue;
    const wid = r.wid !== undefined && r.wid !== null ? String(r.wid) : "";
    const gval = typeof r.gval === "string" ? r.gval.trim() : "";
    if (!wid || !gval) continue;
    const list = genresByWork.get(wid) ?? [];
    list.push(gval);
    genresByWork.set(wid, list);
  }
  return genresByWork;
}

function assembleV3Snapshot(input: {
  manifest: Record<string, unknown>;
  verifiedSources?: readonly string[];
  fallbackSnapshotId: string;
  workRows: readonly Record<string, unknown>[];
  genresByWork: ReadonlyMap<string, string[]>;
  bindingRows: readonly Record<string, unknown>[];
  sourceStatusRows: readonly Record<string, unknown>[];
}): CatalogSnapshotWithProvenance {
  const workCoverFallback = new Map<string, string>();
  const workChapterFallback = new Map<string, string>();
  const works: CatalogWorkRecord[] = [];
  const loadedWorkIds = new Set<string>();

  for (const row of input.workRows) {
    const sanitized = sanitizeWorkRow(row);
    if (!sanitized) continue;
    if (sanitized.genres === undefined) {
      const taxonomyKnown =
        row.taxonomy_known === 1 ||
        row.taxonomy_known === true ||
        row.genres_known === 1 ||
        row.genres_known === true;
      if (row.taxonomy_known === 0 || row.genres_known === 0) {
        // Explicitly unknown taxonomy (Q13)
        sanitized.genres = undefined;
      } else if (input.genresByWork.has(sanitized.workId)) {
        sanitized.genres = input.genresByWork.get(sanitized.workId);
      } else if (taxonomyKnown) {
        sanitized.genres = [];
      }
    }
    if (typeof row.cover_url === "string" && row.cover_url.trim()) {
      workCoverFallback.set(sanitized.workId, row.cover_url.trim());
    }
    if (typeof row.latest_chapter_num === "number" && Number.isFinite(row.latest_chapter_num)) {
      workChapterFallback.set(sanitized.workId, `Ch. ${row.latest_chapter_num}`);
    }
    works.push(sanitized);
    loadedWorkIds.add(sanitized.workId);
  }

  const bindings: CatalogSourceBinding[] = [];
  for (const row of input.bindingRows) {
    const workIdRaw = row.work_id ?? row.workId;
    const workId = workIdRaw !== undefined && workIdRaw !== null ? String(workIdRaw).trim() : "";
    if (!workId || !loadedWorkIds.has(workId)) continue;
    const sourceId =
      typeof (row.source_id ?? row.sourceId) === "string"
        ? String(row.source_id ?? row.sourceId).trim()
        : "";
    const sourceMangaId =
      row.source_manga_id ?? row.sourceMangaId ?? row.manga_id ?? row.mangaId;
    if (!sourceId || sourceMangaId === undefined || sourceMangaId === null) continue;
    if (input.verifiedSources && !input.verifiedSources.includes(sourceId)) continue;
    const bindingIdRaw = row.binding_id ?? row.bindingId ?? row.id;
    const bindingId =
      bindingIdRaw !== undefined && bindingIdRaw !== null
        ? String(bindingIdRaw)
        : `${sourceId}:${String(sourceMangaId)}`;
    const isAvailableRaw = row.is_available ?? row.isAvailable;
    const isAvailable =
      isAvailableRaw === undefined ? true : isAvailableRaw === 1 || isAvailableRaw === true;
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
    const updatedRaw = row.updated_at ?? row.updatedAt ?? row.last_synced_at;
    const coverRaw = row.cover_url ?? row.coverUrl ?? workCoverFallback.get(workId);
    const chapterRaw =
      row.latest_chapter_label ??
      row.latestChapterLabel ??
      row.latest_chapter ??
      workChapterFallback.get(workId);
    const langRaw = row.language;

    bindings.push({
      bindingId,
      workId,
      sourceId,
      sourceMangaId: String(sourceMangaId),
      confidence: sanitizeConfidence(row.confidence ?? row.binding_confidence),
      ...(typeof langRaw === "string" && langRaw.trim() ? { language: langRaw.trim() } : {}),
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
    });
  }

  const sourceStatus: Record<string, CatalogSourceStatus> = {};
  for (const row of input.sourceStatusRows) {
    const sid =
      typeof (row.source_id ?? row.id) === "string" ? String(row.source_id ?? row.id).trim() : "";
    if (!sid) continue;
    const status = typeof row.status === "string" ? row.status : "unknown";
    const degraded = row.degraded === 1 || row.degraded === true;
    sourceStatus[sid] = { status, degraded };
  }

  const snapshotId =
    (typeof input.manifest.snapshot_id === "string" && input.manifest.snapshot_id) ||
    (typeof input.manifest.source_sha256 === "string" && input.manifest.source_sha256) ||
    (typeof input.manifest.created_at === "string" && `v3:${input.manifest.created_at}`) ||
    input.fallbackSnapshotId;
  const sourceSha256 =
    typeof input.manifest.source_sha256 === "string" && input.manifest.source_sha256.trim()
      ? input.manifest.source_sha256.trim()
      : undefined;

  const verifiedWorks = input.verifiedSources && new Set(bindings.map(binding => binding.workId));
  return {
    snapshotId,
    ...(sourceSha256 ? { sourceSha256 } : {}),
    works: verifiedWorks ? works.filter(work => verifiedWorks.has(work.workId)) : works,
    bindings,
    ...(Object.keys(sourceStatus).length > 0 ? { sourceStatus } : {}),
  };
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
    "payload",
  ];
  // Never select unverified `description` column!
  return allowed.filter((col) => cols.has(col) && col.toLowerCase() !== "description");
}

async function readV3SqliteSnapshot(
  dbPath: string,
  maxScanWorks: number,
  queryHint?: CatalogQueryRequest,
  requireReadableManifest = false,
): Promise<CatalogIndexLoadResult> {
  const sqlite = getBuiltinSqlite();
  if (!sqlite) {
    return { available: false, reason: "sqlite-unavailable" };
  }

  let resolvedPath: string;
  try {
    resolvedPath = resolve(dbPath);
    const stat = statSync(resolvedPath);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_DB_FILE_BYTES) {
      return { available: false, reason: "invalid-file" };
    }
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    return {
      available: false,
      reason: code === "ENOENT" ? "missing-file" : "invalid-file",
    };
  }

  let db: ReadOnlySqliteDb | undefined;
  try {
    db = new sqlite.DatabaseSync(resolvedPath, { readOnly: true });

    const tableRows = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all();
    const tables = new Set(
      tableRows
        .map((row) => row.name)
        .filter((name): name is string => typeof name === "string" && SAFE_SQL_IDENT.test(name)),
    );

    const manifestTable = pickTable(tables, ["coverage_manifest", "manifest"]);
    if (!manifestTable) {
      return { available: false, reason: "unsupported-schema-version" };
    }
    const manifestCols = getTableColumns(db, manifestTable);
    const manifestOrder = manifestCols.has("created_at") ? " ORDER BY created_at DESC" : "";
    const manifest = db.prepare(`SELECT * FROM ${quoteIdent(manifestTable)}${manifestOrder} LIMIT 1`).get();
    if (!manifest || Number(manifest.schema_version) !== 3) {
      return { available: false, reason: "unsupported-schema-version" };
    }
    const access = requireReadableManifest ? await readableCatalogAccess(manifest) : null;
    if (requireReadableManifest && !access) {
      return { available: false, reason: "unverified-snapshot" };
    }

    const worksTable = pickTable(tables, ["works", "catalog_works"]);
    if (!worksTable) {
      return { available: false, reason: "corrupt-database" };
    }

    const workCols = getTableColumns(db, worksTable);
    const safeWorkCols = selectSafeWorkColumns(workCols);
    if (safeWorkCols.length === 0) {
      return { available: false, reason: "corrupt-database" };
    }
    const workIdCol = pickWorkIdColumn(workCols);
    if (!workIdCol) {
      return { available: false, reason: "corrupt-database" };
    }

    const selectSql = safeWorkCols.map(quoteIdent).join(", ");
    const lookupTable = pickTable(tables, ["lookup", "work_lookup"]);
    const normalizedQ = queryHint?.q ? normalizeTitle(queryHint.q) : "";
    const totalRow = db
      .prepare(`SELECT COUNT(*) AS cnt FROM ${quoteIdent(worksTable)}`)
      .get();
    const totalWorks = Number(totalRow?.cnt ?? 0);
    let workRows: Record<string, unknown>[] = [];
    let usedIndexedLookup = false;

    // Use indexed lookup when catalog exceeds maxScanWorks and a prefix/title query is present.
    if (totalWorks > maxScanWorks && normalizedQ.length >= 2) {
      if (lookupTable) {
        const lookupCols = getTableColumns(db, lookupTable);
        if (lookupCols.has("key") && lookupCols.has("work_id")) {
          usedIndexedLookup = true;
          const candidateRows = db
            .prepare(
              `SELECT DISTINCT work_id FROM ${quoteIdent(lookupTable)} WHERE (key >= ? AND key < ?) OR (key >= ? AND key < ?) LIMIT ?`,
            )
            .all(
              `title:${normalizedQ}`,
              `title:${normalizedQ}\uffff`,
              `author:${normalizedQ}`,
              `author:${normalizedQ}\uffff`,
              maxScanWorks,
            );
          const candidateIds = candidateRows
            .map((r) => r.work_id)
            .filter((id): id is string | number => typeof id === "string" || typeof id === "number");
          if (candidateIds.length > 0) {
            const placeholders = candidateIds.map(() => "?").join(", ");
            workRows = db
              .prepare(
                `SELECT ${selectSql} FROM ${quoteIdent(worksTable)} WHERE ${quoteIdent(workIdCol)} IN (${placeholders}) LIMIT ?`,
              )
              .all(...candidateIds, maxScanWorks);
          }
        }
      } else if (workCols.has("normalized_title")) {
        usedIndexedLookup = true;
        workRows = db
          .prepare(
            `SELECT ${selectSql} FROM ${quoteIdent(worksTable)} WHERE normalized_title >= ? AND normalized_title < ? LIMIT ?`,
          )
          .all(normalizedQ, `${normalizedQ}\uffff`, maxScanWorks);
      }
    }

    if (!usedIndexedLookup) {
      workRows = db
        .prepare(`SELECT ${selectSql} FROM ${quoteIdent(worksTable)} LIMIT ?`)
        .all(maxScanWorks);
    }

    const rowIds = workRows
      .map((r) => r[workIdCol])
      .filter((id): id is string | number => typeof id === "string" || typeof id === "number")
      .map((id) => String(id));

    // Load normalized v3 taxonomy (`work_taxonomy` JOIN `taxonomy_terms`) or legacy `work_genres`
    let genresByWork = new Map<string, string[]>();
    if (tables.has("work_taxonomy") && tables.has("taxonomy_terms") && rowIds.length > 0) {
      const wtCols = getTableColumns(db, "work_taxonomy");
      const ttCols = getTableColumns(db, "taxonomy_terms");
      if (wtCols.has("work_id") && wtCols.has("term_id") && ttCols.has("term_id")) {
        const labelExpr = ttCols.has("label") ? "tt.label" : "tt.term_id";
        const catExpr = ttCols.has("category") ? "tt.category" : "'genre'";
        const taxRows =
          rowIds.length <= 500
            ? db
                .prepare(
                  `SELECT wt.work_id AS wid, ${labelExpr} AS label, ${catExpr} AS category FROM work_taxonomy wt JOIN taxonomy_terms tt ON tt.term_id = wt.term_id WHERE wt.work_id IN (${rowIds.map(() => "?").join(", ")}) LIMIT ?`,
                )
                .all(...rowIds, maxScanWorks * 25)
            : db
                .prepare(
                  `SELECT wt.work_id AS wid, ${labelExpr} AS label, ${catExpr} AS category FROM work_taxonomy wt JOIN taxonomy_terms tt ON tt.term_id = wt.term_id LIMIT ?`,
                )
                .all(maxScanWorks * 25);
        genresByWork = buildGenresByWorkMap(taxRows, "normalized", false);
      }
    } else {
      const genresTable = pickTable(tables, ["work_genres", "work_taxonomy"]);
      if (genresTable) {
        const gCols = getTableColumns(db, genresTable);
        const gWorkCol = gCols.has("work_id") ? "work_id" : gCols.has("workId") ? "workId" : null;
        const gValCol = gCols.has("genre")
          ? "genre"
          : gCols.has("tag")
            ? "tag"
            : gCols.has("label")
              ? "label"
              : gCols.has("name")
                ? "name"
                : gCols.has("slug")
                  ? "slug"
                  : null;
        if (gWorkCol && gValCol) {
          const hasCat = gCols.has("category");
          const gRows = db
            .prepare(
              `SELECT ${quoteIdent(gWorkCol)} AS wid, ${quoteIdent(gValCol)} AS gval${hasCat ? ", category" : ""} FROM ${quoteIdent(genresTable)} LIMIT ?`,
            )
            .all(maxScanWorks * 25);
          genresByWork = buildGenresByWorkMap(gRows, "legacy", hasCat);
        }
      }
    }

    let bindingRows: Record<string, unknown>[] = [];
    const bindingsTable = pickTable(tables, ["source_bindings", "bindings"]);
    if (bindingsTable && rowIds.length > 0) {
      const bCols = getTableColumns(db, bindingsTable);
      const bWorkCol = bCols.has("work_id") ? "work_id" : bCols.has("workId") ? "workId" : null;
      bindingRows =
        bWorkCol && rowIds.length <= 500
          ? db
              .prepare(
                `SELECT * FROM ${quoteIdent(bindingsTable)} WHERE ${quoteIdent(bWorkCol)} IN (${rowIds.map(() => "?").join(", ")}) LIMIT ?`,
              )
              .all(...rowIds, maxScanWorks * 12)
          : db
              .prepare(`SELECT * FROM ${quoteIdent(bindingsTable)} LIMIT ?`)
              .all(maxScanWorks * 12);
    }

    let sourceStatusRows: Record<string, unknown>[] = [];
    const statusTable = pickTable(tables, ["source_status", "sources"]);
    if (statusTable) {
      sourceStatusRows = db
        .prepare(`SELECT * FROM ${quoteIdent(statusTable)} LIMIT 256`)
        .all();
    }

    return {
      available: true,
      source: "sqlite-v3",
      snapshot: assembleV3Snapshot({
        manifest,
        verifiedSources: access?.scope?.verifiedSources,
        fallbackSnapshotId: "sqlite-v3",
        workRows,
        genresByWork,
        bindingRows,
        sourceStatusRows,
      }),
    };
  } catch {
    return { available: false, reason: "corrupt-database" };
  } finally {
    try {
      db?.close();
    } catch {
      // ignore close errors
    }
  }
}

type HranaScalar = string | number | null;

interface HranaQuerySpec {
  sql: string;
  args?: readonly HranaScalar[];
  maxRows: number;
  expectedCols?: readonly string[];
}

interface HranaWireCell {
  type?: string;
  value?: unknown;
  base64?: unknown;
}

function resolveTursoPipelineEndpoint(rawOrigin: string): string | null {
  try {
    const url = new URL(rawOrigin.replace(/^(?:libsql|turso):\/\//, "https://"));
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (url.pathname !== "/" && url.pathname !== "")
    ) {
      return null;
    }
    const isLoopback =
      url.hostname === "127.0.0.1" ||
      url.hostname === "localhost" ||
      url.hostname === "[::1]";
    if (url.protocol === "https:") {
      return `${url.origin}/v2/pipeline`;
    }
    if (url.protocol === "http:" && isLoopback) {
      return `${url.origin}/v2/pipeline`;
    }
    return null;
  } catch {
    return null;
  }
}

function encodeHranaArg(value: HranaScalar): Record<string, unknown> {
  if (value === null) {
    return { type: "null" };
  }
  if (typeof value === "number") {
    return Number.isSafeInteger(value)
      ? { type: "integer", value: String(value) }
      : { type: "float", value };
  }
  return { type: "text", value };
}

function decodeHranaCell(cell: HranaWireCell | undefined): unknown {
  if (!cell || cell.type === "null") return null;
  if (cell.type === "text") {
    return typeof cell.value === "string" ? cell.value : String(cell.value ?? "");
  }
  if (cell.type === "integer") {
    const num = Number(cell.value);
    if (Number.isSafeInteger(num)) return num;
    return typeof cell.value === "string" ? cell.value : num;
  }
  if (cell.type === "float") {
    return Number(cell.value);
  }
  if (cell.type === "blob" && typeof cell.base64 === "string") {
    if (cell.base64.length > MAX_PAYLOAD_BYTES * 2) return undefined;
    return Buffer.from(cell.base64, "base64");
  }
  return undefined;
}

async function executeTursoPipeline(
  endpoint: string,
  token: string,
  queries: readonly HranaQuerySpec[],
  signal = AbortSignal.timeout(TURSO_TIMEOUT_MS),
): Promise<Record<string, unknown>[][]> {
  const response = await fetch(endpoint, {
    method: "POST",
    redirect: "error",
    cache: "no-store",
    signal,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      requests: [
        ...queries.map((q) => ({
          type: "execute",
          stmt: {
            sql: q.sql,
            args: (q.args ?? []).map(encodeHranaArg),
          },
        })),
        { type: "close" },
      ],
    }),
  });

  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw new Error("Catalog service unavailable");
  }

  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const declaredBytes = Number(contentLengthHeader);
    if (Number.isFinite(declaredBytes) && declaredBytes > MAX_TURSO_RESPONSE_BYTES) {
      await response.body.cancel().catch(() => {});
      throw new Error("Catalog response exceeds limit");
    }
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let totalBytes = 0;
  let bodyText = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_TURSO_RESPONSE_BYTES) {
        throw new Error("Catalog response exceeds limit");
      }
      bodyText += decoder.decode(value, { stream: true });
    }
    bodyText += decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }

  const parsed = JSON.parse(bodyText) as {
    results?: Array<{
      type?: string;
      response?: {
        type?: string;
        result?: {
          cols?: Array<{ name?: unknown }>;
          rows?: unknown[];
        };
      };
    }>;
  };
  const results = parsed?.results;
  if (
    !Array.isArray(results) ||
    results.length !== queries.length + 1 ||
    results.at(-1)?.type !== "ok" ||
    results.at(-1)?.response?.type !== "close"
  ) {
    throw new Error("Catalog protocol mismatch");
  }

  return queries.map((q, idx) => {
    const entry = results[idx];
    const result = entry?.response?.result;
    const rows = result?.rows;
    if (
      entry?.type !== "ok" ||
      entry?.response?.type !== "execute" ||
      !Array.isArray(rows) ||
      rows.length > q.maxRows ||
      rows.some((r) => !Array.isArray(r))
    ) {
      throw new Error("Catalog query failed");
    }
    const cols = Array.isArray(result?.cols) ? result.cols : undefined;
    return rows.map((rawRow) => {
      const cells = rawRow as HranaWireCell[];
      const rowObj: Record<string, unknown> = {};
      for (let c = 0; c < cells.length; c++) {
        const rawName = cols?.[c]?.name ?? q.expectedCols?.[c];
        if (
          typeof rawName !== "string" ||
          !SAFE_SQL_IDENT.test(rawName) ||
          rawName.toLowerCase() === "description"
        ) {
          continue;
        }
        rowObj[rawName] = decodeHranaCell(cells[c]);
      }
      return rowObj;
    });
  });
}

async function loadTursoV3Snapshot(
  slot: CatalogSlot,
  maxScanWorks: number,
  queryHint: CatalogQueryRequest | undefined,
  options: { reserveBudget: boolean; requireReadableManifest?: boolean },
): Promise<CatalogIndexLoadResult> {
  if (slot.namespace) return { available: false, reason: "not-configured" };
  if (!slot.origin || typeof slot.token !== "string" || !slot.token.trim()) {
    return { available: false, reason: "not-configured" };
  }
  const endpoint = resolveTursoPipelineEndpoint(slot.origin);
  if (!endpoint) {
    return { available: false, reason: "provider-error" };
  }
  const token = slot.token.trim();

  if (options.reserveBudget) {
    const admitted = await reserveCatalogRequest();
    if (!admitted) {
      return { available: false, reason: "provider-error" };
    }
  }

  try {
    // 1. Discover tables (fails closed immediately on 0-table or missing-manifest DBs)
    const [tableRows] = await executeTursoPipeline(endpoint, token, [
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
      return { available: false, reason: "unsupported-schema-version" };
    }
    const worksTable = pickTable(tables, ["works", "catalog_works"]);

    // 2. Introspect schema, verify schema_version=3, and read small reference tables
    const lookupTable = pickTable(tables, ["lookup", "work_lookup"]);
    const hasNormalizedTaxonomy = tables.has("work_taxonomy") && tables.has("taxonomy_terms");
    const legacyGenresTable = hasNormalizedTaxonomy
      ? null
      : pickTable(tables, ["work_genres", "work_taxonomy"]);
    const bindingsTable = pickTable(tables, ["source_bindings", "bindings"]);
    const statusTable = pickTable(tables, ["source_status", "sources"]);

    const metaSpecs: HranaQuerySpec[] = [
      {
        sql: `PRAGMA table_info(${quoteIdent(manifestTable)})`,
        maxRows: 128,
      },
      {
        sql: `SELECT * FROM ${quoteIdent(manifestTable)} LIMIT 10`,
        maxRows: 10,
      },
    ];
    const worksColsIdx = worksTable ? metaSpecs.length : -1;
    if (worksTable) {
      metaSpecs.push({
        sql: `PRAGMA table_info(${quoteIdent(worksTable)})`,
        maxRows: 128,
      });
    }
    const lookupColsIdx = lookupTable ? metaSpecs.length : -1;
    if (lookupTable) {
      metaSpecs.push({
        sql: `PRAGMA table_info(${quoteIdent(lookupTable)})`,
        maxRows: 64,
      });
    }
    const wtColsIdx = hasNormalizedTaxonomy ? metaSpecs.length : -1;
    const ttColsIdx = hasNormalizedTaxonomy ? metaSpecs.length + 1 : -1;
    const ttRowsIdx = hasNormalizedTaxonomy ? metaSpecs.length + 2 : -1;
    if (hasNormalizedTaxonomy) {
      metaSpecs.push(
        { sql: `PRAGMA table_info("work_taxonomy")`, maxRows: 64 },
        { sql: `PRAGMA table_info("taxonomy_terms")`, maxRows: 64 },
        { sql: `SELECT * FROM "taxonomy_terms" LIMIT 500`, maxRows: 500 },
      );
    }
    const legacyColsIdx = legacyGenresTable ? metaSpecs.length : -1;
    if (legacyGenresTable) {
      metaSpecs.push({
        sql: `PRAGMA table_info(${quoteIdent(legacyGenresTable)})`,
        maxRows: 64,
      });
    }
    const bColsIdx = bindingsTable ? metaSpecs.length : -1;
    if (bindingsTable) {
      metaSpecs.push({
        sql: `PRAGMA table_info(${quoteIdent(bindingsTable)})`,
        maxRows: 64,
      });
    }
    const statusRowsIdx = statusTable ? metaSpecs.length : -1;
    if (statusTable) {
      metaSpecs.push({
        sql: `SELECT * FROM ${quoteIdent(statusTable)} LIMIT 256`,
        maxRows: 256,
      });
    }

    const metaResults = await executeTursoPipeline(endpoint, token, metaSpecs);
    const manifestCols = extractColumnSet(metaResults[0]);
    const manifestRows = metaResults[1];
    let manifest = pickLatestManifestRow(manifestRows, manifestCols.has("created_at"));
    if (manifestCols.has("created_at") && manifestRows.length === 10) {
      const [latestRows] = await executeTursoPipeline(endpoint, token, [
        {
          sql: `SELECT * FROM ${quoteIdent(manifestTable)} ORDER BY created_at DESC LIMIT 1`,
          maxRows: 1,
        },
      ]);
      manifest = latestRows[0] ?? manifest;
    }
    if (!manifest || Number(manifest.schema_version) !== 3) {
      return { available: false, reason: "unsupported-schema-version" };
    }
    const access = options.requireReadableManifest ? await readableCatalogAccess(manifest, slot.snapshot) : null;
    if (options.requireReadableManifest && !access) {
      return { available: false, reason: "unverified-snapshot" };
    }
    if (!worksTable || worksColsIdx < 0) {
      return { available: false, reason: "corrupt-database" };
    }

    const workCols = extractColumnSet(metaResults[worksColsIdx]);
    const safeWorkCols = selectSafeWorkColumns(workCols);
    const workIdCol = pickWorkIdColumn(workCols);
    if (safeWorkCols.length === 0 || !workIdCol) {
      return { available: false, reason: "corrupt-database" };
    }

    const lookupCols = lookupColsIdx >= 0 ? extractColumnSet(metaResults[lookupColsIdx]) : null;
    const wtCols = wtColsIdx >= 0 ? extractColumnSet(metaResults[wtColsIdx]) : null;
    const ttCols = ttColsIdx >= 0 ? extractColumnSet(metaResults[ttColsIdx]) : null;
    const taxonomyTermRows = ttRowsIdx >= 0 ? metaResults[ttRowsIdx] : [];
    const legacyGenreCols = legacyColsIdx >= 0 ? extractColumnSet(metaResults[legacyColsIdx]) : null;
    const bCols = bColsIdx >= 0 ? extractColumnSet(metaResults[bColsIdx]) : null;
    const sourceStatusRows = statusRowsIdx >= 0 ? metaResults[statusRowsIdx] : [];

    // Prefer coverage_manifest.works_count (1 row read) to avoid scanning 240k+ works with COUNT(*).
    let totalWorks: number;
    const manifestWorksCount = manifest.works_count;
    if (
      manifestWorksCount !== undefined &&
      manifestWorksCount !== null &&
      Number.isSafeInteger(Number(manifestWorksCount)) &&
      Number(manifestWorksCount) >= 0
    ) {
      totalWorks = Number(manifestWorksCount);
    } else {
      const [cntRows] = await executeTursoPipeline(endpoint, token, [
        {
          sql: `SELECT COUNT(*) AS cnt FROM ${quoteIdent(worksTable)}`,
          maxRows: 1,
          expectedCols: ["cnt"],
        },
      ]);
      totalWorks = Number(cntRows[0]?.cnt ?? 0);
    }

    const selectSql = safeWorkCols.map(quoteIdent).join(", ");
    const normalizedQ = queryHint?.q ? normalizeTitle(queryHint.q) : "";
    let workRows: Record<string, unknown>[] = [];
    let resolvedWorks = false;

    const fetchWorksByIds = async (ids: readonly (string | number)[], limit: number) => {
      if (ids.length === 0) return [];
      const placeholders = ids.map(() => "?").join(", ");
      const [rows] = await executeTursoPipeline(endpoint, token, [
        {
          sql: `SELECT ${selectSql} FROM ${quoteIdent(worksTable)} WHERE ${quoteIdent(workIdCol)} IN (${placeholders}) LIMIT ?`,
          args: [...ids, limit],
          maxRows: limit,
          expectedCols: safeWorkCols,
        },
      ]);
      return rows;
    };

    const canUseNormalizedTaxonomy = Boolean(
      hasNormalizedTaxonomy && wtCols?.has("work_id") && wtCols.has("term_id") && ttCols?.has("term_id"),
    );
    const bWorkCol = bCols
      ? bCols.has("work_id")
        ? "work_id"
        : bCols.has("workId")
          ? "workId"
          : null
      : null;

    if (totalWorks > maxScanWorks) {
      if (normalizedQ.length >= 2) {
        if (lookupTable && lookupCols?.has("key") && lookupCols.has("work_id")) {
          resolvedWorks = true;
          const [candidateRows] = await executeTursoPipeline(endpoint, token, [
            {
              sql: `SELECT DISTINCT work_id FROM ${quoteIdent(lookupTable)} WHERE (key >= ? AND key < ?) OR (key >= ? AND key < ?) LIMIT ?`,
              args: [
                `title:${normalizedQ}`,
                `title:${normalizedQ}\uffff`,
                `author:${normalizedQ}`,
                `author:${normalizedQ}\uffff`,
                maxScanWorks,
              ],
              maxRows: maxScanWorks,
              expectedCols: ["work_id"],
            },
          ]);
          const candidateIds = candidateRows
            .map((r) => r.work_id)
            .filter((id): id is string | number => typeof id === "string" || typeof id === "number");
          workRows = await fetchWorksByIds(candidateIds, maxScanWorks);
        } else if (workCols.has("normalized_title")) {
          resolvedWorks = true;
          const [rows] = await executeTursoPipeline(endpoint, token, [
            {
              sql: `SELECT ${selectSql} FROM ${quoteIdent(worksTable)} WHERE normalized_title >= ? AND normalized_title < ? LIMIT ?`,
              args: [normalizedQ, `${normalizedQ}\uffff`, maxScanWorks],
              maxRows: maxScanWorks,
              expectedCols: safeWorkCols,
            },
          ]);
          workRows = rows;
        }
      }

      if (!resolvedWorks && queryHint?.genres?.length && canUseNormalizedTaxonomy) {
        const includeIds = new Set<string>();
        for (const raw of queryHint.genres) {
          if (typeof raw !== "string") continue;
          const trimmed = raw.trim();
          if (!trimmed || trimmed.startsWith("-") || trimmed.startsWith("!")) continue;
          const canonical = canonicalizeCatalogToken("genre", trimmed);
          if (canonical) includeIds.add(canonical.id);
        }
        if (includeIds.size > 0) {
          resolvedWorks = true;
          const matchingTermIds: string[] = [];
          for (const row of taxonomyTermRows) {
            const termId = typeof row.term_id === "string" ? row.term_id.trim() : "";
            if (!termId) continue;
            const bare = termId.includes(":") ? termId.slice(termId.indexOf(":") + 1) : termId;
            const idToken =
              canonicalizeCatalogToken("genre", bare)?.id ??
              canonicalizeCatalogToken("genre", termId)?.id;
            const labelToken =
              typeof row.label === "string" ? canonicalizeCatalogToken("genre", row.label)?.id : undefined;
            if ((idToken && includeIds.has(idToken)) || (labelToken && includeIds.has(labelToken))) {
              matchingTermIds.push(termId);
            }
          }
          if (matchingTermIds.length > 0) {
            const termPlaceholders = matchingTermIds.map(() => "?").join(", ");
            const [candidateRows] = await executeTursoPipeline(endpoint, token, [
              {
                sql: `SELECT DISTINCT work_id FROM "work_taxonomy" WHERE term_id IN (${termPlaceholders}) LIMIT ?`,
                args: [...matchingTermIds, maxScanWorks],
                maxRows: maxScanWorks,
                expectedCols: ["work_id"],
              },
            ]);
            const candidateIds = candidateRows
              .map((r) => r.work_id)
              .filter((id): id is string | number => typeof id === "string" || typeof id === "number");
            if (candidateIds.length > 0) {
              workRows = await fetchWorksByIds(candidateIds, maxScanWorks);
            }
          }
          if (workRows.length === 0) {
            // Keep a minimal canonical sample so Q13 unknown-taxonomy-excluded detection remains accurate.
            const sampleLimit = Math.min(maxScanWorks, 24);
            const [sampleRows] = await executeTursoPipeline(endpoint, token, [
              {
                sql: `SELECT ${selectSql} FROM ${quoteIdent(worksTable)} LIMIT ?`,
                args: [sampleLimit],
                maxRows: sampleLimit,
                expectedCols: safeWorkCols,
              },
            ]);
            workRows = sampleRows;
          }
        }
      }

      if (!resolvedWorks && queryHint?.sources?.length && bindingsTable && bWorkCol && bCols?.has("source_id")) {
        const reqSources = Array.from(
          new Set(
            queryHint.sources
              .filter((s): s is string => typeof s === "string" && Boolean(s.trim()))
              .map((s) => s.trim().toLowerCase()),
          ),
        );
        if (reqSources.length > 0) {
          resolvedWorks = true;
          const placeholders = reqSources.map(() => "?").join(", ");
          const [candidateRows] = await executeTursoPipeline(endpoint, token, [
            {
              sql: `SELECT DISTINCT ${quoteIdent(bWorkCol)} AS work_id FROM ${quoteIdent(bindingsTable)} WHERE LOWER(source_id) IN (${placeholders}) LIMIT ?`,
              args: [...reqSources, maxScanWorks],
              maxRows: maxScanWorks,
              expectedCols: ["work_id"],
            },
          ]);
          const candidateIds = candidateRows
            .map((r) => r.work_id)
            .filter((id): id is string | number => typeof id === "string" || typeof id === "number");
          workRows = await fetchWorksByIds(candidateIds, maxScanWorks);
        }
      }

      if (
        !resolvedWorks &&
        queryHint?.formats?.length === 1 &&
        queryHint?.statuses?.length === 1 &&
        !queryHint?.excludedGenres?.length &&
        workCols.has("format") &&
        workCols.has("status") &&
        workCols.has("is_nsfw") &&
        workCols.has("popular_score")
      ) {
        const fmt = canonicalizeCatalogToken("format", queryHint.formats[0]);
        const st = canonicalizeCatalogToken("status", queryHint.statuses[0]);
        if (fmt && st) {
          resolvedWorks = true;
          const hideNsfw = queryHint.hideNsfw !== false;
          const [rows] = await executeTursoPipeline(endpoint, token, [
            {
              sql: `SELECT ${selectSql} FROM ${quoteIdent(worksTable)} WHERE format = ? AND status = ?${hideNsfw ? " AND is_nsfw = 0" : ""} ORDER BY popular_score DESC LIMIT ?`,
              args: [fmt.id, st.id, maxScanWorks],
              maxRows: maxScanWorks,
              expectedCols: safeWorkCols,
            },
          ]);
          workRows = rows;
        }
      }

      if (!resolvedWorks && ((bindingsTable && bWorkCol) || canUseNormalizedTaxonomy)) {
        resolvedWorks = true;
        const candidateSpecs: HranaQuerySpec[] = [];
        const halfLimit = Math.max(1, Math.ceil(maxScanWorks / 2));
        if (bindingsTable && bWorkCol) {
          candidateSpecs.push({
            sql: `SELECT DISTINCT ${quoteIdent(bWorkCol)} AS work_id FROM ${quoteIdent(bindingsTable)} LIMIT ?`,
            args: [halfLimit],
            maxRows: halfLimit,
            expectedCols: ["work_id"],
          });
        }
        if (canUseNormalizedTaxonomy) {
          candidateSpecs.push({
            sql: `SELECT DISTINCT work_id FROM "work_taxonomy" LIMIT ?`,
            args: [halfLimit],
            maxRows: halfLimit,
            expectedCols: ["work_id"],
          });
        }
        const candidateResults = await executeTursoPipeline(endpoint, token, candidateSpecs);
        const enrichedIds: (string | number)[] = [];
        const seenIds = new Set<string>();
        for (const list of candidateResults) {
          for (const row of list) {
            const id = row.work_id;
            if (typeof id !== "string" && typeof id !== "number") continue;
            const key = String(id);
            if (seenIds.has(key)) continue;
            seenIds.add(key);
            enrichedIds.push(id);
            if (enrichedIds.length >= maxScanWorks) break;
          }
          if (enrichedIds.length >= maxScanWorks) break;
        }

        const remaining = maxScanWorks - enrichedIds.length;
        const workFetchSpecs: HranaQuerySpec[] = [];
        if (enrichedIds.length > 0) {
          const placeholders = enrichedIds.map(() => "?").join(", ");
          workFetchSpecs.push({
            sql: `SELECT ${selectSql} FROM ${quoteIdent(worksTable)} WHERE ${quoteIdent(workIdCol)} IN (${placeholders}) LIMIT ?`,
            args: [...enrichedIds, enrichedIds.length],
            maxRows: enrichedIds.length,
            expectedCols: safeWorkCols,
          });
        }
        if (remaining > 0) {
          workFetchSpecs.push({
            sql: `SELECT ${selectSql} FROM ${quoteIdent(worksTable)} LIMIT ?`,
            args: [remaining],
            maxRows: remaining,
            expectedCols: safeWorkCols,
          });
        }
        const fetchedSets = await executeTursoPipeline(endpoint, token, workFetchSpecs);
        const seenWorkKeys = new Set<string>();
        for (const set of fetchedSets) {
          for (const row of set) {
            const id = row[workIdCol];
            if (id === undefined || id === null) continue;
            const key = String(id);
            if (seenWorkKeys.has(key)) continue;
            seenWorkKeys.add(key);
            workRows.push(row);
          }
        }
      }
    }

    if (!resolvedWorks) {
      const [rows] = await executeTursoPipeline(endpoint, token, [
        {
          sql: `SELECT ${selectSql} FROM ${quoteIdent(worksTable)} LIMIT ?`,
          args: [maxScanWorks],
          maxRows: maxScanWorks,
          expectedCols: safeWorkCols,
        },
      ]);
      workRows = rows;
    }

    const rowIds = workRows
      .map((r) => r[workIdCol])
      .filter((id): id is string | number => typeof id === "string" || typeof id === "number")
      .map((id) => String(id));

    // 4. Fetch bounded taxonomy & source_bindings for loaded works
    let genresByWork = new Map<string, string[]>();
    let bindingRows: Record<string, unknown>[] = [];
    if (rowIds.length > 0) {
      const detailSpecs: HranaQuerySpec[] = [];
      let taxMode: "normalized" | "legacy" | null = null;
      let taxResultIdx = -1;
      let legacyHasCat = false;

      if (canUseNormalizedTaxonomy && ttCols) {
        const labelExpr = ttCols.has("label") ? "tt.label" : "tt.term_id";
        const catExpr = ttCols.has("category") ? "tt.category" : "'genre'";
        const taxLimit = rowIds.length * 25;
        taxMode = "normalized";
        taxResultIdx = detailSpecs.length;
        detailSpecs.push({
          sql: `SELECT wt.work_id AS wid, ${labelExpr} AS label, ${catExpr} AS category FROM work_taxonomy wt JOIN taxonomy_terms tt ON tt.term_id = wt.term_id WHERE wt.work_id IN (${rowIds.map(() => "?").join(", ")}) LIMIT ?`,
          args: [...rowIds, taxLimit],
          maxRows: taxLimit,
          expectedCols: ["wid", "label", "category"],
        });
      } else if (legacyGenresTable && legacyGenreCols) {
        const gWorkCol = legacyGenreCols.has("work_id")
          ? "work_id"
          : legacyGenreCols.has("workId")
            ? "workId"
            : null;
        const gValCol = legacyGenreCols.has("genre")
          ? "genre"
          : legacyGenreCols.has("tag")
            ? "tag"
            : legacyGenreCols.has("label")
              ? "label"
              : legacyGenreCols.has("name")
                ? "name"
                : legacyGenreCols.has("slug")
                  ? "slug"
                  : null;
        if (gWorkCol && gValCol) {
          legacyHasCat = legacyGenreCols.has("category");
          const taxLimit = rowIds.length * 25;
          taxMode = "legacy";
          taxResultIdx = detailSpecs.length;
          detailSpecs.push({
            sql: `SELECT ${quoteIdent(gWorkCol)} AS wid, ${quoteIdent(gValCol)} AS gval${legacyHasCat ? ", category" : ""} FROM ${quoteIdent(legacyGenresTable)} WHERE ${quoteIdent(gWorkCol)} IN (${rowIds.map(() => "?").join(", ")}) LIMIT ?`,
            args: [...rowIds, taxLimit],
            maxRows: taxLimit,
            expectedCols: legacyHasCat ? ["wid", "gval", "category"] : ["wid", "gval"],
          });
        }
      }

      let bindingsResultIdx = -1;
      if (bindingsTable) {
        const bindLimit = Math.max(rowIds.length, maxScanWorks) * 12;
        bindingsResultIdx = detailSpecs.length;
        if (bWorkCol) {
          detailSpecs.push({
            sql: `SELECT * FROM ${quoteIdent(bindingsTable)} WHERE ${quoteIdent(bWorkCol)} IN (${rowIds.map(() => "?").join(", ")}) LIMIT ?`,
            args: [...rowIds, bindLimit],
            maxRows: bindLimit,
          });
        } else {
          detailSpecs.push({
            sql: `SELECT * FROM ${quoteIdent(bindingsTable)} LIMIT ?`,
            args: [bindLimit],
            maxRows: bindLimit,
          });
        }
      }

      if (detailSpecs.length > 0) {
        const detailResults = await executeTursoPipeline(endpoint, token, detailSpecs);
        if (taxMode && taxResultIdx >= 0) {
          genresByWork = buildGenresByWorkMap(detailResults[taxResultIdx], taxMode, legacyHasCat);
        }
        if (bindingsResultIdx >= 0) {
          bindingRows = detailResults[bindingsResultIdx];
        }
      }
    }

    return {
      available: true,
      source: "turso-v3",
      snapshot: assembleV3Snapshot({
        manifest,
        verifiedSources: access?.scope?.verifiedSources,
        fallbackSnapshotId: slot.snapshot || "turso-v3",
        workRows,
        genresByWork,
        bindingRows,
        sourceStatusRows,
      }),
    };
  } catch {
    return { available: false, reason: "provider-error" };
  }
}

function createSqliteExecutor(db: ReadOnlySqliteDb): CatalogSqlExecutor {
  return {
    async executeBatch(queries: readonly SqlQuerySpec[]): Promise<Record<string, unknown>[][]> {
      return queries.map((q) => {
        const rawRows = db.prepare(q.sql).all(...(q.args ?? []));
        if (rawRows.length > q.maxRows) {
          throw new Error("Catalog query exceeded row cap");
        }
        return rawRows.map((rawRow) => {
          const clean: Record<string, unknown> = {};
          for (const [key, val] of Object.entries(rawRow)) {
            if (!SAFE_SQL_IDENT.test(key) || key.toLowerCase() === "description") {
              continue;
            }
            clean[key] = val;
          }
          return clean;
        });
      });
    },
  };
}

function createTursoHranaExecutor(endpoint: string, token: string, namespace?: string): CatalogSqlExecutor {
  const deadline = AbortSignal.timeout(TURSO_TIMEOUT_MS);
  if (namespace && !VALID_TURSO_NAMESPACE_RE.test(namespace)) {
    throw new Error("Invalid catalog namespace");
  }
  const tables = ["works", "works_fts", "chapters", "work_taxonomy", "taxonomy_terms", "source_bindings", "coverage_manifest"];
  const tablePattern = new RegExp(`"(${tables.join("|")})"`, "g");
  return {
    executeBatch(queries: readonly SqlQuerySpec[]): Promise<Record<string, unknown>[][]> {
      const scoped = namespace ? queries.map((query) => {
        if (query.sql === "SELECT name FROM sqlite_master WHERE type='table' LIMIT 512") {
          return { ...query, sql: `SELECT substr(name, ${namespace.length + 1}) AS name FROM sqlite_master
            WHERE type='table' AND name IN (${tables.map(() => "?").join(", ")}) LIMIT 512`,
            args: tables.map((table) => namespace + table) };
        }
        return { ...query, sql: query.sql.replace(tablePattern, (_, table) => `"${namespace}${table}"`) };
      }) : queries;
      return executeTursoPipeline(endpoint, token, scoped, deadline);
    },
  };
}

function openValidatedReadOnlySqlite(
  dbPath: string,
): { ok: true; db: ReadOnlySqliteDb; versionKey: string } | { ok: false; reason: CatalogUnavailableReason } {
  const sqlite = getBuiltinSqlite();
  if (!sqlite) {
    return { ok: false, reason: "sqlite-unavailable" };
  }

  let resolvedPath: string;
  let versionKey: string;
  try {
    resolvedPath = resolve(dbPath);
    const stat = statSync(resolvedPath);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_DB_FILE_BYTES) {
      return { ok: false, reason: "invalid-file" };
    }
    versionKey = `sqlite:${resolvedPath}:${stat.size}:${stat.mtimeMs}`;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    return {
      ok: false,
      reason: code === "ENOENT" ? "missing-file" : "invalid-file",
    };
  }

  try {
    return { ok: true, db: new sqlite.DatabaseSync(resolvedPath, { readOnly: true }), versionKey };
  } catch {
    return { ok: false, reason: "corrupt-database" };
  }
}

const MANIFEST_QUERY_RE = /^SELECT \* FROM "(?:coverage_manifest|manifest)"(?:\s+ORDER BY created_at DESC)?\s+LIMIT (?:10|1)$/i;

function observeManifestSourceSha256(
  executor: CatalogSqlExecutor,
  cacheKey: string | undefined,
  onObserved?: (sha256: string | undefined) => void,
): CatalogSqlExecutor {
  return {
    async executeBatch(queries: readonly SqlQuerySpec[]): Promise<Record<string, unknown>[][]> {
      const results = await executor.executeBatch(queries);
      for (let i = 0; i < queries.length; i += 1) {
        if (!MANIFEST_QUERY_RE.test(queries[i].sql.trim())) continue;
        const rows = results[i] ?? [];
        const hasCreatedAt = rows.some((row) => typeof row.created_at === "string");
        const latest = pickLatestManifestRow(rows, hasCreatedAt);
        const sha =
          typeof latest?.source_sha256 === "string" && latest.source_sha256.trim()
            ? latest.source_sha256.trim()
            : undefined;
        setCachedSourceSha256(cacheKey, sha);
        onObserved?.(sha);
      }
      return results;
    },
  };
}

function readSqliteSourceSha256Fallback(
  db: ReadOnlySqliteDb,
  cacheKey: string,
): string | undefined {
  try {
    const tableRows = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('coverage_manifest', 'manifest') LIMIT 2")
      .all();
    const tables = new Set(
      tableRows.map((row) => row.name).filter((n): n is string => typeof n === "string"),
    );
    const manifestTable = pickTable(tables, ["coverage_manifest", "manifest"]);
    if (!manifestTable) return undefined;
    const cols = getTableColumns(db, manifestTable);
    if (!cols.has("source_sha256")) {
      setCachedSourceSha256(cacheKey, undefined);
      return undefined;
    }
    const sql = cols.has("created_at")
      ? `SELECT "source_sha256" FROM ${quoteIdent(manifestTable)} ORDER BY created_at DESC LIMIT 1`
      : `SELECT "source_sha256" FROM ${quoteIdent(manifestTable)} LIMIT 1`;
    const row = db.prepare(sql).get();
    const sha =
      typeof row?.source_sha256 === "string" && row.source_sha256.trim()
        ? row.source_sha256.trim()
        : undefined;
    setCachedSourceSha256(cacheKey, sha);
    return sha;
  } catch {
    return undefined;
  }
}

async function queryV3SqliteIndexed(
  dbPath: string,
  request: CatalogQueryRequest,
  requireReadableManifest: boolean,
): Promise<CatalogIndexResponse> {
  const opened = openValidatedReadOnlySqlite(dbPath);
  if (!opened.ok) {
    return { available: false, reason: opened.reason };
  }
  const { db } = opened;
  const versionKey = requireReadableManifest ? `${opened.versionKey}:readable` : opened.versionKey;
  let observedSha: { seen: boolean; value?: string } = { seen: false };
  try {
    const response = await executeIndexedCatalogQuery(
      {
        source: "sqlite-v3",
        requireReadableManifest,
        fallbackSnapshotId: "sqlite-v3",
        cacheKey: versionKey,
        executor: observeManifestSourceSha256(createSqliteExecutor(db), versionKey, (sha) => {
          observedSha = { seen: true, value: sha };
        }),
      },
      request,
    );
    if (!response.available) return response;
    let sourceSha256 = observedSha.seen ? observedSha.value : undefined;
    if (!observedSha.seen) {
      const cached = getCachedSourceSha256(versionKey);
      sourceSha256 = cached.hit ? cached.sourceSha256 : readSqliteSourceSha256Fallback(db, versionKey);
    }
    return {
      ...response,
      ...(sourceSha256 ? { sourceSha256 } : {}),
    };
  } catch {
    return { available: false, reason: "corrupt-database" };
  } finally {
    try {
      db.close();
    } catch {
      // ignore close errors
    }
  }
}

async function inspectV3SqliteStatus(
  dbPath: string,
  requireReadableManifest: boolean,
): Promise<
  | { available: true; source: "sqlite-v3"; snapshotId: string }
  | { available: false; reason: CatalogUnavailableReason }
> {
  const opened = openValidatedReadOnlySqlite(dbPath);
  if (!opened.ok) {
    return { available: false, reason: opened.reason };
  }
  const { db } = opened;
  const versionKey = requireReadableManifest ? `${opened.versionKey}:readable` : opened.versionKey;
  try {
    const status = await inspectIndexedCatalogStatus({
      source: "sqlite-v3",
      requireReadableManifest,
      fallbackSnapshotId: "sqlite-v3",
      cacheKey: versionKey,
      executor: observeManifestSourceSha256(createSqliteExecutor(db), versionKey),
    });
    if (!status.available) return status;
    return { available: true, source: "sqlite-v3", snapshotId: status.snapshotId };
  } catch {
    return { available: false, reason: "corrupt-database" };
  } finally {
    try {
      db.close();
    } catch {
      // ignore close errors
    }
  }
}

function buildTursoSchemaCacheKey(endpoint: string, slot: CatalogSlot, requireReadableManifest = false): string | undefined {
  // Only cache schemas for TLS remote Turso slots pinned by an explicit snapshot or host-level caching env.
  if (!endpoint.startsWith("https://")) return undefined;
  return `turso:${endpoint}:${slot.namespace ?? "default"}:${slot.snapshot ?? "latest"}:${requireReadableManifest ? "readable" : "legacy"}`;
}

async function queryTursoV3Indexed(
  slot: CatalogSlot,
  request: CatalogQueryRequest,
  options: { reserveBudget: boolean; requireReadableManifest: boolean },
): Promise<CatalogIndexResponse> {
  if (!slot.origin || typeof slot.token !== "string" || !slot.token.trim()) {
    return { available: false, reason: "not-configured" };
  }
  const endpoint = resolveTursoPipelineEndpoint(slot.origin);
  if (!endpoint) {
    return { available: false, reason: "provider-error" };
  }
  const token = slot.token.trim();

  if (options.reserveBudget) {
    const admitted = await reserveCatalogRequest();
    if (!admitted) {
      return { available: false, reason: "provider-error" };
    }
  }

  const cacheKey = buildTursoSchemaCacheKey(endpoint, slot, options.requireReadableManifest);
  let observedSha: { seen: boolean; value?: string } = { seen: false };
  try {
    const response = await executeIndexedCatalogQuery(
      {
        source: "turso-v3",
        requireReadableManifest: options.requireReadableManifest,
        fallbackSnapshotId: slot.snapshot || "turso-v3",
        expectedSnapshotId: slot.snapshot,
        cacheKey,
        executor: observeManifestSourceSha256(
          createTursoHranaExecutor(endpoint, token, slot.namespace),
          cacheKey,
          (sha) => {
            observedSha = { seen: true, value: sha };
          },
        ),
      },
      request,
    );
    if (!response.available) return response;
    const sourceSha256 = observedSha.seen
      ? observedSha.value
      : getCachedSourceSha256(cacheKey).sourceSha256;
    return {
      ...response,
      ...(sourceSha256 ? { sourceSha256 } : {}),
    };
  } catch {
    return { available: false, reason: "provider-error" };
  }
}

async function inspectTursoV3Status(
  slot: CatalogSlot,
  options: { reserveBudget: boolean; requireReadableManifest: boolean },
): Promise<
  | { available: true; source: "turso-v3"; snapshotId: string }
  | { available: false; reason: CatalogUnavailableReason }
> {
  if (!slot.origin || typeof slot.token !== "string" || !slot.token.trim()) {
    return { available: false, reason: "not-configured" };
  }
  const endpoint = resolveTursoPipelineEndpoint(slot.origin);
  if (!endpoint) {
    return { available: false, reason: "provider-error" };
  }
  const token = slot.token.trim();

  if (options.reserveBudget) {
    const admitted = await reserveCatalogRequest();
    if (!admitted) {
      return { available: false, reason: "provider-error" };
    }
  }

  const cacheKey = buildTursoSchemaCacheKey(endpoint, slot, options.requireReadableManifest);
  try {
    const status = await inspectIndexedCatalogStatus({
      source: "turso-v3",
      requireReadableManifest: options.requireReadableManifest,
      fallbackSnapshotId: slot.snapshot || "turso-v3",
      expectedSnapshotId: slot.snapshot,
      cacheKey,
      executor: observeManifestSourceSha256(
        createTursoHranaExecutor(endpoint, token, slot.namespace),
        cacheKey,
      ),
    });
    if (!status.available) return status;
    return { available: true, source: "turso-v3", snapshotId: status.snapshotId };
  } catch {
    return { available: false, reason: "provider-error" };
  }
}

/**
 * Server seam for reading the Unified Catalog v3 SQLite index, Turso v3 `/v2/pipeline`,
 * or an injected snapshot provider.
 */
export class CatalogIndex {
  private readonly options: CatalogIndexOptions;

  constructor(options: CatalogIndexOptions = {}) {
    this.options = options;
  }

  async loadSnapshot(queryHint?: CatalogQueryRequest): Promise<CatalogIndexLoadResult> {
    if (this.options.snapshot) {
      return {
        available: true,
        source: "snapshot-provider",
        snapshot: sanitizeSnapshot(this.options.snapshot),
      };
    }

    if (this.options.snapshotProvider) {
      try {
        const provided = await this.options.snapshotProvider();
        if (!provided) {
          return { available: false, reason: "not-configured" };
        }
        return {
          available: true,
          source: "snapshot-provider",
          snapshot: sanitizeSnapshot(provided),
        };
      } catch {
        return { available: false, reason: "provider-error" };
      }
    }

    if (this.options.tursoSlot) {
      const tursoMaxScan =
        typeof this.options.maxScanWorks === "number" && this.options.maxScanWorks > 0
          ? Math.min(Math.floor(this.options.maxScanWorks), TURSO_MAX_SCAN_WORKS)
          : TURSO_DEFAULT_MAX_SCAN_WORKS;
      return loadTursoV3Snapshot(this.options.tursoSlot, tursoMaxScan, queryHint, {
        reserveBudget: false,
        requireReadableManifest: isUnifiedCatalogActive(),
      });
    }

    const configuredPath = this.options.dbPath ?? readRuntimeEnv("YOMIRRA_CATALOG_V3_PATH", process.env.YOMIRRA_CATALOG_V3_PATH);
    const hasLocalDb = Boolean(configuredPath && configuredPath.trim());
    const shouldUseConfiguredTurso =
      this.options.useConfiguredTurso === true ||
      (!hasLocalDb && this.options.useConfiguredTurso !== false);

    if (shouldUseConfiguredTurso) {
      const configuredSlot = await currentTursoCatalog();
      if (configuredSlot) {
        const tursoMaxScan =
          typeof this.options.maxScanWorks === "number" && this.options.maxScanWorks > 0
            ? Math.min(Math.floor(this.options.maxScanWorks), TURSO_MAX_SCAN_WORKS)
            : TURSO_DEFAULT_MAX_SCAN_WORKS;
        return loadTursoV3Snapshot(configuredSlot, tursoMaxScan, queryHint, {
          reserveBudget: true,
          requireReadableManifest: isUnifiedCatalogActive(),
        });
      }
    }

    if (!hasLocalDb || !configuredPath) {
      return { available: false, reason: "not-configured" };
    }

    const maxScanWorks =
      typeof this.options.maxScanWorks === "number" && this.options.maxScanWorks > 0
        ? Math.floor(this.options.maxScanWorks)
        : DEFAULT_MAX_SCAN_WORKS;

    return readV3SqliteSnapshot(configuredPath.trim(), maxScanWorks, queryHint, isUnifiedCatalogActive());
  }

  async loadAsync(queryHint?: CatalogQueryRequest): Promise<CatalogIndexLoadResult> {
    return this.loadSnapshot(queryHint);
  }

  async getStatus(): Promise<{
    available: boolean;
    reason: string;
    source?: CatalogIndexSource;
    snapshotId?: string;
  }> {
    if (this.options.snapshot || this.options.snapshotProvider) {
      const loaded = await this.loadSnapshot();
      if (!loaded.available) {
        return { available: false, reason: loaded.reason };
      }
      return {
        available: true,
        reason: "ok",
        source: loaded.source,
        snapshotId: loaded.snapshot.snapshotId,
      };
    }

    if (this.options.tursoSlot) {
      const status = await inspectTursoV3Status(this.options.tursoSlot, { reserveBudget: false, requireReadableManifest: isUnifiedCatalogActive() });
      return status.available
        ? { available: true, reason: "ok", source: status.source, snapshotId: status.snapshotId }
        : { available: false, reason: status.reason };
    }

    const configuredPath = this.options.dbPath ?? readRuntimeEnv("YOMIRRA_CATALOG_V3_PATH", process.env.YOMIRRA_CATALOG_V3_PATH);
    const hasLocalDb = Boolean(configuredPath && configuredPath.trim());
    const shouldUseConfiguredTurso =
      this.options.useConfiguredTurso === true ||
      (!hasLocalDb && this.options.useConfiguredTurso !== false);

    if (shouldUseConfiguredTurso) {
      const configuredSlot = await currentTursoCatalog();
      if (configuredSlot) {
        const status = await inspectTursoV3Status(configuredSlot, { reserveBudget: true, requireReadableManifest: isUnifiedCatalogActive() });
        return status.available
          ? { available: true, reason: "ok", source: status.source, snapshotId: status.snapshotId }
          : { available: false, reason: status.reason };
      }
    }

    if (!hasLocalDb || !configuredPath) {
      return { available: false, reason: "not-configured" };
    }

    const status = await inspectV3SqliteStatus(configuredPath.trim(), isUnifiedCatalogActive());
    return status.available
      ? { available: true, reason: "ok", source: status.source, snapshotId: status.snapshotId }
      : { available: false, reason: status.reason };
  }

  async query(request: CatalogQueryRequest = {}): Promise<CatalogIndexResponse> {
    if (this.options.snapshot || this.options.snapshotProvider) {
      const loaded = await this.loadSnapshot(request);
      if (!loaded.available) {
        return loaded;
      }
      const result = runCatalogQuery(loaded.snapshot, request);
      return {
        available: true,
        source: loaded.source,
        snapshotId: loaded.snapshot.snapshotId,
        ...(loaded.snapshot.sourceSha256 ? { sourceSha256: loaded.snapshot.sourceSha256 } : {}),
        result,
      };
    }

    if (this.options.tursoSlot) {
      return queryTursoV3Indexed(this.options.tursoSlot, request, { reserveBudget: false, requireReadableManifest: isUnifiedCatalogActive() });
    }

    const configuredPath = this.options.dbPath ?? readRuntimeEnv("YOMIRRA_CATALOG_V3_PATH", process.env.YOMIRRA_CATALOG_V3_PATH);
    const hasLocalDb = Boolean(configuredPath && configuredPath.trim());
    const shouldUseConfiguredTurso =
      this.options.useConfiguredTurso === true ||
      (!hasLocalDb && this.options.useConfiguredTurso !== false);

    if (shouldUseConfiguredTurso) {
      const configuredSlot = await currentTursoCatalog();
      if (configuredSlot) {
        return queryTursoV3Indexed(configuredSlot, request, { reserveBudget: true, requireReadableManifest: isUnifiedCatalogActive() });
      }
    }

    if (!hasLocalDb || !configuredPath) {
      return { available: false, reason: "not-configured" };
    }

    return queryV3SqliteIndexed(configuredPath.trim(), request, isUnifiedCatalogActive());
  }

  async queryAsync(request: CatalogQueryRequest = {}): Promise<CatalogIndexResponse> {
    return this.query(request);
  }

  close(): void {
    // Connections are scoped per read to avoid file-handle lock contention.
  }
}

export async function queryCatalogIndex(
  request: CatalogQueryRequest = {},
  options: CatalogIndexOptions = {},
): Promise<CatalogIndexResponse> {
  const index = new CatalogIndex(options);
  return index.query(request);
}
