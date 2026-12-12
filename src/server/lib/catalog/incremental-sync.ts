import {
  applyV3Schema,
  computeAsciiCharMasks,
  extractVerifiedSynopsis,
  SCHEMA_V3_VERSION,
  serializeCatalogFlatFields,
  serializeCatalogSearchText,
} from "./schema-v3.mjs";
import { normalizeTitle } from "@/shared/lib/title-matcher";
import type { ComicFormat } from "@/shared/lib/metadata-catalog";
import type { MangaItem } from "@/shared/sources/source-types";

export type SyncTier = 1 | 2 | 3;

export type ContentRating = NonNullable<MangaItem["contentRating"]>;

export interface SqliteStatementLike {
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Array<Record<string, unknown>>;
}

export interface SqliteDatabaseLike {
  exec(sql: string): unknown;
  prepare(sql: string): SqliteStatementLike;
  close(): void;
}

interface BuiltinSqliteModule {
  DatabaseSync: new (
    path: string,
    options?: { readOnly?: boolean }
  ) => SqliteDatabaseLike;
}

export function getBuiltinSqlite(): BuiltinSqliteModule | null {
  const proc = process as NodeJS.Process & {
    getBuiltinModule?: (id: string) => unknown;
  };
  const mod = proc.getBuiltinModule?.("node:sqlite") as
    | BuiltinSqliteModule
    | undefined;
  return mod && typeof mod.DatabaseSync === "function" ? mod : null;
}

export function openCatalogV3Database(
  dbPath: string,
  options: { readOnly?: boolean; createSchema?: boolean } = {}
): SqliteDatabaseLike {
  const sqlite = getBuiltinSqlite();
  if (!sqlite) {
    throw new Error("Builtin node:sqlite module is unavailable in this runtime");
  }
  const readOnly = options.readOnly === true;
  const db = readOnly
    ? new sqlite.DatabaseSync(dbPath, { readOnly: true })
    : new sqlite.DatabaseSync(dbPath);
  if (!readOnly) {
    db.exec("PRAGMA foreign_keys = ON;");
    if (options.createSchema !== false) {
      applyV3Schema(db, { withIndexes: true, foreignKeys: true });
    }
  }
  return db;
}

export interface CatalogWorkSyncInput {
  workId: string;
  provider?: string;
  externalId?: number | null;
  title: string;
  normalizedTitle?: string;
  aliases?: readonly string[];
  authors?: readonly string[];
  format: ComicFormat | "unknown";
  status?: string;
  contentRating: ContentRating;
  verifiedFirstPartyDescription?: boolean;
  synopsisVerified?: string | null;
  description?: string | null;
  coverUrl?: string | null;
  popularScore?: number;
  chapterCount?: number;
  latestChapterNum?: number | null;
  latestChapterAt?: string | null;
  taxonomyKnown?: boolean;
  updatedAt?: string;
  snapshotId?: string;
}

export interface CatalogTaxonomySyncInput {
  termId: string;
  label: string;
  category: string;
  aliases?: readonly string[];
  sourceProvenance?: string;
}

export interface CatalogBindingSyncInput {
  bindingId?: string;
  sourceId: string;
  sourceMangaId: string;
  confidence: string;
  titleMatchScore?: number;
  lastSyncedAt?: string | null;
  isAvailable?: boolean;
}

export interface CatalogChapterSyncInput {
  chapterPk?: string;
  sourceId: string;
  sourceChapterId: string;
  chapterNumber?: number | null;
  chapterLabel?: string | null;
  language?: string;
  publishedAt?: string | null;
  updatedAt?: string;
}

export interface IncrementalSyncCandidate {
  work: CatalogWorkSyncInput;
  bindings?: readonly CatalogBindingSyncInput[];
  chapters?: readonly CatalogChapterSyncInput[];
  taxonomyTerms?: readonly CatalogTaxonomySyncInput[];
  tier?: SyncTier;
  inUserLibrary?: boolean;
  isHot?: boolean;
  hasNewUpdate?: boolean;
  hasActiveBinding?: boolean;
  lastSyncedAt?: string | null;
}

export interface IncrementalSyncBudget {
  maxWorks: number;
  maxRowWrites: number;
  maxChapters: number;
}

export interface PlannedCandidate {
  tier: SyncTier;
  work: CatalogWorkSyncInput;
  bindings: CatalogBindingSyncInput[];
  chapters: CatalogChapterSyncInput[];
  taxonomyTerms: CatalogTaxonomySyncInput[];
  estimatedRowWrites: number;
  truncatedChapters: number;
}

export interface SkippedCandidate {
  workId: string;
  tier: SyncTier;
  reason: "max_works" | "max_row_writes" | "max_chapters";
}

export interface IncrementalSyncPlan {
  budget: IncrementalSyncBudget;
  selected: PlannedCandidate[];
  skipped: SkippedCandidate[];
  totals: {
    works: number;
    bindings: number;
    chapters: number;
    taxonomyLinks: number;
    estimatedRowWrites: number;
    truncatedChapters: number;
    byTier: Record<SyncTier, number>;
  };
}

function assertNonNegativeInt(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Invalid sync budget ${name}: must be a non-negative integer`);
  }
}

export function classifySyncTier(candidate: IncrementalSyncCandidate): SyncTier {
  if (candidate.tier === 1 || candidate.tier === 2 || candidate.tier === 3) {
    return candidate.tier;
  }
  const hasChapters = (candidate.chapters?.length ?? 0) > 0;
  if (
    candidate.inUserLibrary === true ||
    candidate.isHot === true ||
    candidate.hasNewUpdate === true ||
    hasChapters
  ) {
    return 1;
  }
  const hasActive =
    candidate.hasActiveBinding === true ||
    Boolean(candidate.bindings?.some((b) => b.isAvailable !== false));
  if (hasActive) {
    return 2;
  }
  return 3;
}

function parseTimestampMs(value?: string | null): number {
  if (!value) return Number.NaN;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function compareCandidates(
  a: { candidate: IncrementalSyncCandidate; tier: SyncTier },
  b: { candidate: IncrementalSyncCandidate; tier: SyncTier }
): number {
  if (a.tier !== b.tier) return a.tier - b.tier;

  if (a.tier === 1) {
    const updDiff =
      Number(b.candidate.hasNewUpdate === true) -
      Number(a.candidate.hasNewUpdate === true);
    if (updDiff !== 0) return updDiff;

    const libDiff =
      Number(b.candidate.inUserLibrary === true) -
      Number(a.candidate.inUserLibrary === true);
    if (libDiff !== 0) return libDiff;
  }

  if (a.tier === 3) {
    // Oldest stale works first (null/never-synced has highest priority)
    const aSync = parseTimestampMs(a.candidate.lastSyncedAt);
    const bSync = parseTimestampMs(b.candidate.lastSyncedAt);
    const aMissing = Number.isNaN(aSync);
    const bMissing = Number.isNaN(bSync);
    if (aMissing !== bMissing) return aMissing ? -1 : 1;
    if (!aMissing && !bMissing && aSync !== bSync) return aSync - bSync;
  }

  const scoreDiff =
    (b.candidate.work.popularScore ?? 0) - (a.candidate.work.popularScore ?? 0);
  if (scoreDiff !== 0) return scoreDiff;

  const aLatest = parseTimestampMs(
    a.candidate.work.latestChapterAt ?? a.candidate.work.updatedAt
  );
  const bLatest = parseTimestampMs(
    b.candidate.work.latestChapterAt ?? b.candidate.work.updatedAt
  );
  if (!Number.isNaN(aLatest) && !Number.isNaN(bLatest) && aLatest !== bLatest) {
    return bLatest - aLatest;
  }

  return String(a.candidate.work.workId ?? "").localeCompare(
    String(b.candidate.work.workId ?? "")
  );
}

function sortChaptersNewestFirst(
  chapters: readonly CatalogChapterSyncInput[]
): CatalogChapterSyncInput[] {
  return [...chapters].sort((a, b) => {
    const numA = a.chapterNumber ?? -Infinity;
    const numB = b.chapterNumber ?? -Infinity;
    if (numA !== numB) return numB - numA;
    const pubA = parseTimestampMs(a.publishedAt);
    const pubB = parseTimestampMs(b.publishedAt);
    if (!Number.isNaN(pubA) && !Number.isNaN(pubB) && pubA !== pubB) {
      return pubB - pubA;
    }
    return a.sourceChapterId.localeCompare(b.sourceChapterId);
  });
}

/**
 * Q12 priority scheduler: orders Tier 1 (hot/library/updated) -> Tier 2 (active bindings)
 * -> Tier 3 (stale backfill) and enforces hard Rp0 caps (`maxWorks`, `maxRowWrites`, `maxChapters`).
 */
export function planIncrementalSync(
  candidates: readonly IncrementalSyncCandidate[],
  budget: IncrementalSyncBudget
): IncrementalSyncPlan {
  assertNonNegativeInt("maxWorks", budget.maxWorks);
  assertNonNegativeInt("maxRowWrites", budget.maxRowWrites);
  assertNonNegativeInt("maxChapters", budget.maxChapters);

  const ranked = candidates
    .map((candidate) => ({
      candidate,
      tier: classifySyncTier(candidate),
    }))
    .sort(compareCandidates);

  const selected: PlannedCandidate[] = [];
  const skipped: SkippedCandidate[] = [];
  const byTier: Record<SyncTier, number> = { 1: 0, 2: 0, 3: 0 };

  let remainingWorks = budget.maxWorks;
  let remainingWrites = budget.maxRowWrites;
  let remainingChapters = budget.maxChapters;

  let totalBindings = 0;
  let totalChapters = 0;
  let totalTaxonomyLinks = 0;
  let totalRowWrites = 0;
  let totalTruncatedChapters = 0;

  for (const { candidate, tier } of ranked) {
    if (remainingWorks <= 0) {
      skipped.push({
        workId: candidate.work.workId,
        tier,
        reason: "max_works",
      });
      continue;
    }

    const bindings = [...(candidate.bindings ?? [])];
    const taxonomyTerms = [...(candidate.taxonomyTerms ?? [])];
    // Each taxonomy term writes 1 term upsert + 1 work_taxonomy link.
    const baseWrites = 1 + bindings.length + taxonomyTerms.length * 2;

    if (baseWrites > remainingWrites) {
      skipped.push({
        workId: candidate.work.workId,
        tier,
        reason: "max_row_writes",
      });
      continue;
    }

    const sortedChapters = sortChaptersNewestFirst(candidate.chapters ?? []);
    const writesBudgetForChapters = Math.max(0, remainingWrites - baseWrites);
    const maxTakeChapters = Math.min(
      sortedChapters.length,
      remainingChapters,
      writesBudgetForChapters
    );

    const chaptersToTake = sortedChapters.slice(0, maxTakeChapters);
    const truncatedChapters = sortedChapters.length - chaptersToTake.length;
    const estimatedRowWrites = baseWrites + chaptersToTake.length;

    selected.push({
      tier,
      work: candidate.work,
      bindings,
      chapters: chaptersToTake,
      taxonomyTerms,
      estimatedRowWrites,
      truncatedChapters,
    });

    remainingWorks -= 1;
    remainingWrites -= estimatedRowWrites;
    remainingChapters -= chaptersToTake.length;

    byTier[tier] += 1;
    totalBindings += bindings.length;
    totalChapters += chaptersToTake.length;
    totalTaxonomyLinks += taxonomyTerms.length;
    totalRowWrites += estimatedRowWrites;
    totalTruncatedChapters += truncatedChapters;
  }

  return {
    budget: { ...budget },
    selected,
    skipped,
    totals: {
      works: selected.length,
      bindings: totalBindings,
      chapters: totalChapters,
      taxonomyLinks: totalTaxonomyLinks,
      estimatedRowWrites: totalRowWrites,
      truncatedChapters: totalTruncatedChapters,
      byTier,
    },
  };
}

export interface IncrementalSyncApplyOptions {
  snapshotId?: string;
  syncedAt?: string;
  updateManifest?: boolean;
  createManifestOnlyOnChanges?: boolean;
}

export interface IncrementalSyncApplyResult {
  snapshotId: string;
  worksProcessed: number;
  bindingsProcessed: number;
  chaptersProcessed: number;
  taxonomyLinksProcessed: number;
  sqliteChanges: number;
  changesByTable: {
    works: number;
    taxonomyTerms: number;
    workTaxonomy: number;
    sourceBindings: number;
    chapters: number;
    manifest: number;
  };
  estimatedBtreeEntryWrites: number;
  writeAmplificationFactor: number;
  unverifiedDescriptionsBlocked: number;
  durationMs: number;
}

function resolveNormalizedWorkTitle(work: CatalogWorkSyncInput): string {
  if (work.normalizedTitle && work.normalizedTitle.trim()) {
    return work.normalizedTitle.trim();
  }
  const primary = normalizeTitle(work.title);
  if (primary) return primary;
  for (const alias of work.aliases ?? []) {
    const norm = normalizeTitle(alias);
    if (norm) return norm;
  }
  return work.title.trim().toLowerCase();
}

/**
 * Execute a planned incremental sync batch inside a single atomic SQLite transaction.
 * Enforces G-SEC-05 (`synopsis_verified = NULL` unless `verifiedFirstPartyDescription === true`)
 * and uses conditional `ON CONFLICT DO UPDATE ... WHERE ... IS NOT excluded.*` for idempotency.
 */
export function applyIncrementalSyncBatch(
  db: SqliteDatabaseLike,
  plan: IncrementalSyncPlan,
  options: IncrementalSyncApplyOptions = {}
): IncrementalSyncApplyResult {
  const start = performance.now();
  const snapshotId =
    options.snapshotId ??
    plan.selected[0]?.work.snapshotId ??
    "incremental-sync";
  const defaultSyncedAt = options.syncedAt ?? new Date().toISOString();
  const updateManifest = options.updateManifest !== false;

  const workTableCols = new Set(db.prepare("PRAGMA table_info(works)").all().map((column) => String(column.name)));
  const hasSearchProjection = workTableCols.has("search_text_json");
  const hasFlatSearchCols = workTableCols.has("norm_aliases_flat") && workTableCols.has("norm_authors_flat");
  const hasMaskCols = workTableCols.has("ascii_char_mask") && workTableCols.has("exact_1char_mask");
  const upsertWorkStmt = db.prepare(`
    INSERT INTO works (
      work_id, provider, external_id, title, normalized_title,
      ${hasSearchProjection ? "search_text_json," : ""}
      ${hasFlatSearchCols ? "norm_aliases_flat, norm_authors_flat," : ""}
      ${hasMaskCols ? "ascii_char_mask, exact_1char_mask," : ""}
      aliases_json, authors_json, format, status, content_rating,
      is_nsfw, synopsis_verified, cover_url, popular_score,
      chapter_count, latest_chapter_num, latest_chapter_at,
      taxonomy_known, updated_at, snapshot_id
    ) VALUES (?, ?, ?, ?, ?, ${hasSearchProjection ? "?," : ""} ${hasFlatSearchCols ? "?, ?," : ""} ${hasMaskCols ? "?, ?," : ""} ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(work_id) DO UPDATE SET
      provider = excluded.provider,
      external_id = excluded.external_id,
      title = excluded.title,
      normalized_title = excluded.normalized_title,
      ${hasSearchProjection ? "search_text_json = excluded.search_text_json," : ""}
      ${hasFlatSearchCols ? "norm_aliases_flat = excluded.norm_aliases_flat, norm_authors_flat = excluded.norm_authors_flat," : ""}
      ${hasMaskCols ? "ascii_char_mask = excluded.ascii_char_mask, exact_1char_mask = excluded.exact_1char_mask," : ""}
      aliases_json = excluded.aliases_json,
      authors_json = excluded.authors_json,
      format = excluded.format,
      status = excluded.status,
      content_rating = excluded.content_rating,
      is_nsfw = excluded.is_nsfw,
      synopsis_verified = excluded.synopsis_verified,
      cover_url = excluded.cover_url,
      popular_score = excluded.popular_score,
      chapter_count = excluded.chapter_count,
      latest_chapter_num = excluded.latest_chapter_num,
      latest_chapter_at = excluded.latest_chapter_at,
      taxonomy_known = excluded.taxonomy_known,
      updated_at = excluded.updated_at,
      snapshot_id = excluded.snapshot_id
    WHERE
      works.provider IS NOT excluded.provider OR
      works.external_id IS NOT excluded.external_id OR
      works.title IS NOT excluded.title OR
      works.normalized_title IS NOT excluded.normalized_title OR
      ${hasSearchProjection ? "works.search_text_json IS NOT excluded.search_text_json OR" : ""}
      ${hasFlatSearchCols ? "works.norm_aliases_flat IS NOT excluded.norm_aliases_flat OR works.norm_authors_flat IS NOT excluded.norm_authors_flat OR" : ""}
      ${hasMaskCols ? "works.ascii_char_mask IS NOT excluded.ascii_char_mask OR works.exact_1char_mask IS NOT excluded.exact_1char_mask OR" : ""}
      works.aliases_json IS NOT excluded.aliases_json OR
      works.authors_json IS NOT excluded.authors_json OR
      works.format IS NOT excluded.format OR
      works.status IS NOT excluded.status OR
      works.content_rating IS NOT excluded.content_rating OR
      works.is_nsfw IS NOT excluded.is_nsfw OR
      works.synopsis_verified IS NOT excluded.synopsis_verified OR
      works.cover_url IS NOT excluded.cover_url OR
      works.popular_score IS NOT excluded.popular_score OR
      works.chapter_count IS NOT excluded.chapter_count OR
      works.latest_chapter_num IS NOT excluded.latest_chapter_num OR
      works.latest_chapter_at IS NOT excluded.latest_chapter_at OR
      works.taxonomy_known IS NOT excluded.taxonomy_known OR
      works.updated_at IS NOT excluded.updated_at OR
      works.snapshot_id IS NOT excluded.snapshot_id
  `);

  const upsertTermStmt = db.prepare(`
    INSERT INTO taxonomy_terms (term_id, label, category, aliases_json)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(term_id) DO UPDATE SET
      label = excluded.label,
      category = excluded.category,
      aliases_json = excluded.aliases_json
    WHERE
      taxonomy_terms.label IS NOT excluded.label OR
      taxonomy_terms.category IS NOT excluded.category OR
      taxonomy_terms.aliases_json IS NOT excluded.aliases_json
  `);

  const upsertWorkTaxonomyStmt = db.prepare(`
    INSERT INTO work_taxonomy (work_id, term_id, source_provenance)
    VALUES (?, ?, ?)
    ON CONFLICT(work_id, term_id) DO UPDATE SET
      source_provenance = excluded.source_provenance
    WHERE
      work_taxonomy.source_provenance IS NOT excluded.source_provenance
  `);

  const existingBindingStmt = db.prepare(
    `SELECT b.work_id, w.provider AS owner_provider
     FROM source_bindings b
     LEFT JOIN works w ON w.work_id = b.work_id
     WHERE b.source_id = ? AND b.source_manga_id = ?`
  );
  const migrateTaxonomyStmt = db.prepare(
    `INSERT OR IGNORE INTO work_taxonomy (work_id, term_id, source_provenance)
     SELECT ?, term_id, source_provenance FROM work_taxonomy WHERE work_id = ?`
  );
  const markPromotedTaxonomyStmt = db.prepare(
    `UPDATE works SET taxonomy_known = 1
     WHERE work_id = ? AND taxonomy_known = 0
       AND EXISTS (SELECT 1 FROM works ow WHERE ow.work_id = ? AND ow.taxonomy_known = 1)
       AND EXISTS (SELECT 1 FROM work_taxonomy wt WHERE wt.work_id = ?)`
  );
  const migrateChaptersStmt = db.prepare(
    `UPDATE chapters SET work_id = ?
     WHERE work_id = ? AND NOT EXISTS (
       SELECT 1 FROM chapters c2
       WHERE c2.work_id = ? AND c2.source_id = chapters.source_id AND c2.source_chapter_id = chapters.source_chapter_id
     )`
  );
  const cleanupOrphanSourceWorkStmt = db.prepare(
    `DELETE FROM works
     WHERE work_id = ? AND provider != 'mangabaka'
       AND NOT EXISTS (SELECT 1 FROM source_bindings b WHERE b.work_id = ?)`
  );
  const upsertBindingStmt = db.prepare(`
    INSERT INTO source_bindings (
      binding_id, work_id, source_id, source_manga_id,
      confidence, title_match_score, last_synced_at, is_available
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(source_id, source_manga_id) DO UPDATE SET
      work_id = excluded.work_id,
      confidence = excluded.confidence,
      title_match_score = excluded.title_match_score,
      last_synced_at = excluded.last_synced_at,
      is_available = excluded.is_available
    WHERE
      source_bindings.work_id IS NOT excluded.work_id OR
      source_bindings.confidence IS NOT excluded.confidence OR
      source_bindings.title_match_score IS NOT excluded.title_match_score OR
      source_bindings.last_synced_at IS NOT excluded.last_synced_at OR
      source_bindings.is_available IS NOT excluded.is_available
  `);

  const upsertChapterStmt = db.prepare(`
    INSERT INTO chapters (
      chapter_pk, work_id, source_id, source_chapter_id,
      chapter_number, chapter_label, language, published_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(chapter_pk) DO UPDATE SET
      work_id = excluded.work_id,
      source_id = excluded.source_id,
      source_chapter_id = excluded.source_chapter_id,
      chapter_number = excluded.chapter_number,
      chapter_label = excluded.chapter_label,
      language = excluded.language,
      published_at = excluded.published_at,
      updated_at = excluded.updated_at
    WHERE
      chapters.work_id IS NOT excluded.work_id OR
      chapters.source_id IS NOT excluded.source_id OR
      chapters.source_chapter_id IS NOT excluded.source_chapter_id OR
      chapters.chapter_number IS NOT excluded.chapter_number OR
      chapters.chapter_label IS NOT excluded.chapter_label OR
      chapters.language IS NOT excluded.language OR
      chapters.published_at IS NOT excluded.published_at OR
      chapters.updated_at IS NOT excluded.updated_at
  `);

  const beforeTotalChanges = Number(
    db.prepare("SELECT total_changes() AS tc").get()?.tc ?? 0
  );

  let worksChanges = 0;
  let termsChanges = 0;
  let workTaxChanges = 0;
  let bindingsChanges = 0;
  let chaptersChanges = 0;
  let manifestChanges = 0;
  let unverifiedDescriptionsBlocked = 0;

  let worksProcessed = 0;
  let bindingsProcessed = 0;
  let chaptersProcessed = 0;
  let taxonomyLinksProcessed = 0;

  db.exec("BEGIN IMMEDIATE");
  try {
    for (const item of plan.selected) {
      const w = item.work;
      const synopsisVerified = extractVerifiedSynopsis(w);
      if (
        synopsisVerified === null &&
        typeof w.description === "string" &&
        w.description.trim().length > 0
      ) {
        unverifiedDescriptionsBlocked += 1;
      }

      const workSnapshotId = w.snapshotId ?? snapshotId;
      const workUpdatedAt = w.updatedAt ?? defaultSyncedAt;
      const aliasesJson = JSON.stringify(w.aliases ?? [w.title]);
      const authorsJson = JSON.stringify(w.authors ?? []);
      const isNsfw = w.contentRating === "safe" ? 0 : 1;
      const taxonomyKnown =
        w.taxonomyKnown !== undefined
          ? w.taxonomyKnown
            ? 1
            : 0
          : 0;

      const flatFields = hasFlatSearchCols ? serializeCatalogFlatFields(w.aliases ?? [], w.authors ?? []) : null;
      const charMasks = hasMaskCols ? computeAsciiCharMasks(w.title, w.aliases ?? [], w.authors ?? []) : null;
      const workRes = upsertWorkStmt.run(
        w.workId,
        w.provider ?? "mangabaka",
        w.externalId ?? null,
        w.title,
        resolveNormalizedWorkTitle(w),
        ...(hasSearchProjection ? [serializeCatalogSearchText(w.title, w.aliases ?? [], w.authors ?? [])] : []),
        ...(flatFields ? [flatFields.normAliasesFlat, flatFields.normAuthorsFlat] : []),
        ...(charMasks ? [charMasks.asciiCharMask, charMasks.exact1CharMask] : []),
        aliasesJson,
        authorsJson,
        w.format,
        w.status ?? "unknown",
        w.contentRating,
        isNsfw,
        synopsisVerified,
        w.coverUrl ?? null,
        w.popularScore ?? 0,
        w.chapterCount ?? item.chapters.length,
        w.latestChapterNum ?? null,
        w.latestChapterAt ?? null,
        taxonomyKnown,
        workUpdatedAt,
        workSnapshotId
      );
      worksChanges += Number(workRes.changes);
      worksProcessed += 1;

      for (const term of item.taxonomyTerms) {
        const termRes = upsertTermStmt.run(
          term.termId,
          term.label,
          term.category,
          JSON.stringify(term.aliases ?? [])
        );
        termsChanges += Number(termRes.changes);

        const linkRes = upsertWorkTaxonomyStmt.run(
          w.workId,
          term.termId,
          term.sourceProvenance ?? "canonical"
        );
        workTaxChanges += Number(linkRes.changes);
        taxonomyLinksProcessed += 1;
      }

      const targetProvider = w.provider ?? "mangabaka";
      const promotedFromWorkIds = new Set<string>();
      for (const binding of item.bindings) {
        const existing = existingBindingStmt.get(binding.sourceId, binding.sourceMangaId) as
          | { work_id?: unknown; owner_provider?: unknown }
          | undefined;
        const existingWorkId = typeof existing?.work_id === "string" ? existing.work_id : null;
        const ownerProvider = typeof existing?.owner_provider === "string" ? existing.owner_provider : null;
        if (existingWorkId && existingWorkId !== w.workId) {
          const canPromoteSourceNative =
            targetProvider === "mangabaka" &&
            ownerProvider !== null &&
            ownerProvider !== "mangabaka";
          if (!canPromoteSourceNative) {
            throw new Error("Source binding already belongs to another work");
          }
          promotedFromWorkIds.add(existingWorkId);
        }
        const bindingId =
          binding.bindingId ?? `${binding.sourceId}:${binding.sourceMangaId}`;
        const bindRes = upsertBindingStmt.run(
          bindingId,
          w.workId,
          binding.sourceId,
          binding.sourceMangaId,
          binding.confidence,
          binding.titleMatchScore ?? 0,
          binding.lastSyncedAt === undefined ? workUpdatedAt : binding.lastSyncedAt,
          binding.isAvailable === false ? 0 : 1
        );
        bindingsChanges += Number(bindRes.changes);
        bindingsProcessed += 1;
      }
      for (const oldWorkId of promotedFromWorkIds) {
        workTaxChanges += Number(migrateTaxonomyStmt.run(w.workId, oldWorkId).changes);
        worksChanges += Number(markPromotedTaxonomyStmt.run(w.workId, oldWorkId, w.workId).changes);
        chaptersChanges += Number(migrateChaptersStmt.run(w.workId, oldWorkId, w.workId).changes);
        worksChanges += Number(cleanupOrphanSourceWorkStmt.run(oldWorkId, oldWorkId).changes);
      }

      for (const chapter of item.chapters) {
        const chapterPk =
          chapter.chapterPk ??
          `${chapter.sourceId}:${w.workId}:${chapter.sourceChapterId}`;
        const chapRes = upsertChapterStmt.run(
          chapterPk,
          w.workId,
          chapter.sourceId,
          chapter.sourceChapterId,
          chapter.chapterNumber ?? null,
          chapter.chapterLabel ?? null,
          chapter.language ?? "en",
          chapter.publishedAt ?? null,
          chapter.updatedAt ?? workUpdatedAt
        );
        chaptersChanges += Number(chapRes.changes);
        chaptersProcessed += 1;
      }
    }

    if (updateManifest && worksProcessed > 0 && (!options.createManifestOnlyOnChanges ||
        worksChanges + termsChanges + workTaxChanges + bindingsChanges + chaptersChanges > 0)) {
      const previousManifest = db.prepare("SELECT source_sha256, license, provider FROM coverage_manifest ORDER BY created_at DESC, snapshot_id DESC LIMIT 1").get();
      const counts = db
        .prepare(
          `SELECT
            (SELECT COUNT(*) FROM works) AS works_count,
            (SELECT COUNT(*) FROM source_bindings) AS bindings_count,
            (SELECT COUNT(*) FROM chapters) AS chapters_count,
            (SELECT COUNT(*) FROM works WHERE taxonomy_known = 1) AS taxonomy_known_count,
            (SELECT COUNT(*) FROM works WHERE synopsis_verified IS NOT NULL) AS verified_synopsis_count`
        )
        .get() as Record<string, unknown>;

      const manifestRes = db
        .prepare(
          `INSERT INTO coverage_manifest (
            snapshot_id, schema_version, created_at, source_sha256,
            license, provider, works_count, bindings_count, chapters_count,
            taxonomy_known_count, verified_synopsis_count, notes
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(snapshot_id) DO UPDATE SET
            works_count = excluded.works_count,
            bindings_count = excluded.bindings_count,
            chapters_count = excluded.chapters_count,
            taxonomy_known_count = excluded.taxonomy_known_count,
            verified_synopsis_count = excluded.verified_synopsis_count
          WHERE
            coverage_manifest.works_count IS NOT excluded.works_count OR
            coverage_manifest.bindings_count IS NOT excluded.bindings_count OR
            coverage_manifest.chapters_count IS NOT excluded.chapters_count OR
            coverage_manifest.taxonomy_known_count IS NOT excluded.taxonomy_known_count OR
            coverage_manifest.verified_synopsis_count IS NOT excluded.verified_synopsis_count`
        )
        .run(
          snapshotId,
          SCHEMA_V3_VERSION,
          defaultSyncedAt,
          previousManifest?.source_sha256 ?? null,
          previousManifest?.license ?? "CC-BY-NC-SA-4.0",
          previousManifest?.provider ?? "mangabaka",
          Number(counts.works_count ?? 0),
          Number(counts.bindings_count ?? 0),
          Number(counts.chapters_count ?? 0),
          Number(counts.taxonomy_known_count ?? 0),
          Number(counts.verified_synopsis_count ?? 0),
          "Updated via Q12 incremental sync"
        );
      manifestChanges += Number(manifestRes.changes);
    }

    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore rollback failure if transaction was already aborted
    }
    throw err;
  }

  const afterTotalChanges = Number(
    db.prepare("SELECT total_changes() AS tc").get()?.tc ?? beforeTotalChanges
  );
  const sqliteChanges = afterTotalChanges - beforeTotalChanges;

  const indexes = new Map(db.prepare("SELECT tbl_name, COUNT(*) AS count FROM sqlite_master WHERE type = 'index' GROUP BY tbl_name")
    .all().map((row) => [row.tbl_name, Number(row.count)]));
  const btrees = (table: string) => 1 + (indexes.get(table) ?? 0);
  // Each changed row can touch its table and indexes. Provider billing uses separate counters.
  const estimatedBtreeEntryWrites =
    worksChanges * btrees("works") +
    termsChanges * btrees("taxonomy_terms") +
    workTaxChanges * btrees("work_taxonomy") +
    bindingsChanges * btrees("source_bindings") +
    chaptersChanges * btrees("chapters") +
    manifestChanges * btrees("coverage_manifest");

  const writeAmplificationFactor =
    sqliteChanges > 0
      ? Number((estimatedBtreeEntryWrites / sqliteChanges).toFixed(3))
      : 0;

  return {
    snapshotId,
    worksProcessed,
    bindingsProcessed,
    chaptersProcessed,
    taxonomyLinksProcessed,
    sqliteChanges,
    changesByTable: {
      works: worksChanges,
      taxonomyTerms: termsChanges,
      workTaxonomy: workTaxChanges,
      sourceBindings: bindingsChanges,
      chapters: chaptersChanges,
      manifest: manifestChanges,
    },
    estimatedBtreeEntryWrites,
    writeAmplificationFactor,
    unverifiedDescriptionsBlocked,
    durationMs: Number((performance.now() - start).toFixed(3)),
  };
}

// =============================================================================
// Atomic Slot State Machine (A/B Staging, Commit Switch, & Rollback)
// =============================================================================

export type CatalogSlotId = "A" | "B";

export type CatalogSlotErrorCode =
  | "INVALID_SNAPSHOT_ID"
  | "NO_STAGING_SLOT"
  | "EMPTY_OR_CORRUPT_SLOT"
  | "SNAPSHOT_MISMATCH"
  | "ROLLBACK_UNAVAILABLE";

export class CatalogSlotError extends Error {
  readonly code: CatalogSlotErrorCode;
  constructor(code: CatalogSlotErrorCode, message: string) {
    super(message);
    this.name = "CatalogSlotError";
    this.code = code;
  }
}

export interface CatalogSlotInfo {
  slotId: CatalogSlotId;
  snapshotId: string | null;
  status: "empty" | "staging" | "active" | "standby" | "corrupt";
  schemaVersion: number | null;
  worksCount: number;
  bindingsCount: number;
  chaptersCount: number;
  taxonomyKnownCount: number;
  verifiedSynopsisCount: number;
  verifiedAt: string | null;
}

export interface SlotSwitchEvent {
  action: "commit" | "rollback";
  fromSlot: CatalogSlotId;
  toSlot: CatalogSlotId;
  snapshotId: string;
  switchedAt: string;
}

export interface CatalogSlotState {
  activeSlot: CatalogSlotId;
  stagingSlot: CatalogSlotId | null;
  previousActiveSlot: CatalogSlotId | null;
  slots: {
    A: CatalogSlotInfo;
    B: CatalogSlotInfo;
  };
  switchHistory: SlotSwitchEvent[];
}

export interface SlotSnapshotValidationResult {
  valid: boolean;
  reason?: string;
  snapshotId?: string;
  schemaVersion?: number;
  worksCount?: number;
  bindingsCount?: number;
  chaptersCount?: number;
  taxonomyKnownCount?: number;
  verifiedSynopsisCount?: number;
}

function emptySlotInfo(slotId: CatalogSlotId): CatalogSlotInfo {
  return {
    slotId,
    snapshotId: null,
    status: "empty",
    schemaVersion: null,
    worksCount: 0,
    bindingsCount: 0,
    chaptersCount: 0,
    taxonomyKnownCount: 0,
    verifiedSynopsisCount: 0,
    verifiedAt: null,
  };
}

export function createCatalogSlotState(options?: {
  activeSlot?: CatalogSlotId;
  activeSnapshot?: Partial<CatalogSlotInfo>;
  standbySnapshot?: Partial<CatalogSlotInfo>;
}): CatalogSlotState {
  const activeSlot: CatalogSlotId = options?.activeSlot ?? "A";
  const standbySlot: CatalogSlotId = activeSlot === "A" ? "B" : "A";

  const activeInfo: CatalogSlotInfo = {
    ...emptySlotInfo(activeSlot),
    ...options?.activeSnapshot,
    slotId: activeSlot,
    status: options?.activeSnapshot?.snapshotId ? "active" : "empty",
  };

  const standbyInfo: CatalogSlotInfo = {
    ...emptySlotInfo(standbySlot),
    ...options?.standbySnapshot,
    slotId: standbySlot,
    status: options?.standbySnapshot?.snapshotId ? "standby" : "empty",
  };

  return {
    activeSlot,
    stagingSlot: null,
    previousActiveSlot: null,
    slots: {
      A: activeSlot === "A" ? activeInfo : standbyInfo,
      B: activeSlot === "B" ? activeInfo : standbyInfo,
    },
    switchHistory: [],
  };
}

export function validateSlotSnapshot(
  db: SqliteDatabaseLike | null | undefined,
  options: {
    expectedSnapshotId?: string | null;
    integrityCheck?: "full" | "quick" | "none";
  } = {}
): SlotSnapshotValidationResult {
  if (!db) {
    return { valid: false, reason: "Database handle missing" };
  }

  try {
    const checkMode = options.integrityCheck ?? "full";
    if (checkMode === "full") {
      const ic = db.prepare("PRAGMA integrity_check").get();
      if (ic?.integrity_check !== "ok") {
        return { valid: false, reason: "SQLite PRAGMA integrity_check failed" };
      }
    } else if (checkMode === "quick") {
      const qc = db.prepare("PRAGMA quick_check").get();
      if (qc?.quick_check !== "ok") {
        return { valid: false, reason: "SQLite PRAGMA quick_check failed" };
      }
    }

    const fk = db.prepare("PRAGMA foreign_key_check").get();
    if (fk !== undefined) {
      return { valid: false, reason: "SQLite PRAGMA foreign_key_check failed" };
    }

    const manifest = (
      options.expectedSnapshotId
        ? db
            .prepare(
              `SELECT snapshot_id, schema_version, works_count, bindings_count,
                chapters_count, taxonomy_known_count, verified_synopsis_count
              FROM coverage_manifest WHERE snapshot_id = ? LIMIT 1`
            )
            .get(options.expectedSnapshotId)
        : db
            .prepare(
              `SELECT snapshot_id, schema_version, works_count, bindings_count,
                chapters_count, taxonomy_known_count, verified_synopsis_count
              FROM coverage_manifest ORDER BY created_at DESC LIMIT 1`
            )
            .get()
    ) as Record<string, unknown> | undefined;

    if (!manifest || typeof manifest.snapshot_id !== "string" || !manifest.snapshot_id) {
      return { valid: false, reason: "Missing coverage_manifest record" };
    }

    if (
      options.expectedSnapshotId &&
      manifest.snapshot_id !== options.expectedSnapshotId
    ) {
      return { valid: false, reason: "Snapshot ID mismatch in coverage_manifest" };
    }

    const schemaVersion = Number(manifest.schema_version);
    if (schemaVersion !== SCHEMA_V3_VERSION) {
      return {
        valid: false,
        reason: `Unexpected schema_version ${String(manifest.schema_version)}`,
      };
    }

    const actualCounts = db
      .prepare(
        `SELECT
          (SELECT COUNT(*) FROM works) AS works_count,
          (SELECT COUNT(*) FROM source_bindings) AS bindings_count,
          (SELECT COUNT(*) FROM chapters) AS chapters_count,
          (SELECT COUNT(*) FROM works WHERE taxonomy_known = 1) AS taxonomy_known_count,
          (SELECT COUNT(*) FROM works WHERE synopsis_verified IS NOT NULL) AS verified_synopsis_count`
      )
      .get() as Record<string, unknown>;

    const worksCount = Number(actualCounts.works_count ?? 0);
    const manifestWorks = Number(manifest.works_count ?? 0);
    if (!Number.isSafeInteger(worksCount) || worksCount <= 0) {
      return { valid: false, reason: "Staging works table is empty" };
    }
    if (worksCount !== manifestWorks) {
      return {
        valid: false,
        reason: `Manifest works_count (${manifestWorks}) differs from actual (${worksCount})`,
      };
    }

    for (const key of ["bindings_count", "chapters_count", "taxonomy_known_count", "verified_synopsis_count"]) {
      if (actualCounts[key] !== manifest[key]) {
        return { valid: false, reason: `Manifest ${key} differs from actual count` };
      }
    }

    return {
      valid: true,
      snapshotId: manifest.snapshot_id,
      schemaVersion,
      worksCount,
      bindingsCount: Number(actualCounts.bindings_count ?? 0),
      chaptersCount: Number(actualCounts.chapters_count ?? 0),
      taxonomyKnownCount: Number(actualCounts.taxonomy_known_count ?? 0),
      verifiedSynopsisCount: Number(actualCounts.verified_synopsis_count ?? 0),
    };
  } catch (err) {
    return {
      valid: false,
      reason: err instanceof Error ? err.message : "Corrupt or unreadable SQLite database",
    };
  }
}

export function prepareStagingSlot(
  state: CatalogSlotState,
  targetSnapshotId: string
): CatalogSlotState {
  const snapshotId = typeof targetSnapshotId === "string" ? targetSnapshotId.trim() : "";
  if (!snapshotId) {
    throw new CatalogSlotError(
      "INVALID_SNAPSHOT_ID",
      "Staging target snapshotId must be a non-empty string"
    );
  }

  const targetSlot: CatalogSlotId = state.activeSlot === "A" ? "B" : "A";
  const nextSlots = {
    A: { ...state.slots.A },
    B: { ...state.slots.B },
  };

  nextSlots[targetSlot] = {
    ...emptySlotInfo(targetSlot),
    snapshotId,
    status: "staging",
  };

  return {
    ...state,
    stagingSlot: targetSlot,
    slots: nextSlots,
    switchHistory: [...state.switchHistory],
  };
}

export function commitSlotSwitch(
  state: CatalogSlotState,
  stagingDb: SqliteDatabaseLike | null | undefined,
  options: {
    now?: string;
    integrityCheck?: "full" | "quick" | "none";
  } = {}
): CatalogSlotState {
  if (!state.stagingSlot || state.stagingSlot === state.activeSlot) {
    throw new CatalogSlotError(
      "NO_STAGING_SLOT",
      "No inactive staging slot is prepared for switch"
    );
  }

  const stagingInfo = state.slots[state.stagingSlot];
  const validation = validateSlotSnapshot(stagingDb, {
    expectedSnapshotId: stagingInfo.snapshotId,
    integrityCheck: options.integrityCheck ?? "full",
  });

  if (!validation.valid || !validation.snapshotId) {
    throw new CatalogSlotError(
      validation.reason?.includes("mismatch")
        ? "SNAPSHOT_MISMATCH"
        : "EMPTY_OR_CORRUPT_SLOT",
      `Fail-closed slot switch rejected: ${validation.reason ?? "invalid staging slot"}`
    );
  }

  const switchedAt = options.now ?? new Date().toISOString();
  const prevSlot = state.activeSlot;
  const nextSlot = state.stagingSlot;

  const nextSlots = {
    A: { ...state.slots.A },
    B: { ...state.slots.B },
  };

  if (nextSlots[prevSlot].snapshotId) {
    nextSlots[prevSlot] = {
      ...nextSlots[prevSlot],
      status: "standby",
    };
  }

  nextSlots[nextSlot] = {
    slotId: nextSlot,
    snapshotId: validation.snapshotId,
    status: "active",
    schemaVersion: validation.schemaVersion ?? SCHEMA_V3_VERSION,
    worksCount: validation.worksCount ?? 0,
    bindingsCount: validation.bindingsCount ?? 0,
    chaptersCount: validation.chaptersCount ?? 0,
    taxonomyKnownCount: validation.taxonomyKnownCount ?? 0,
    verifiedSynopsisCount: validation.verifiedSynopsisCount ?? 0,
    verifiedAt: switchedAt,
  };

  return {
    activeSlot: nextSlot,
    stagingSlot: null,
    previousActiveSlot: prevSlot,
    slots: nextSlots,
    switchHistory: [
      ...state.switchHistory,
      {
        action: "commit",
        fromSlot: prevSlot,
        toSlot: nextSlot,
        snapshotId: validation.snapshotId,
        switchedAt,
      },
    ],
  };
}

export function rollbackSlot(
  state: CatalogSlotState,
  standbyDb?: SqliteDatabaseLike | null,
  options: {
    now?: string;
    integrityCheck?: "full" | "quick" | "none";
    markFailedActiveCorrupt?: boolean;
  } = {}
): CatalogSlotState {
  const targetSlot: CatalogSlotId =
    state.previousActiveSlot ?? (state.activeSlot === "A" ? "B" : "A");
  if (targetSlot === state.activeSlot) {
    throw new CatalogSlotError(
      "ROLLBACK_UNAVAILABLE",
      "No distinct standby slot available for rollback"
    );
  }

  const targetInfo = state.slots[targetSlot];
  if (
    !targetInfo.snapshotId ||
    targetInfo.worksCount <= 0 ||
    targetInfo.status === "empty" ||
    targetInfo.status === "corrupt"
  ) {
    throw new CatalogSlotError(
      "ROLLBACK_UNAVAILABLE",
      `Rollback target slot ${targetSlot} is ${targetInfo.status}`
    );
  }

  if (standbyDb !== undefined) {
    const validation = validateSlotSnapshot(standbyDb, {
      expectedSnapshotId: targetInfo.snapshotId,
      integrityCheck: options.integrityCheck ?? "quick",
    });
    if (!validation.valid) {
      throw new CatalogSlotError(
        "EMPTY_OR_CORRUPT_SLOT",
        `Rollback target slot ${targetSlot} failed validation: ${validation.reason ?? "invalid"}`
      );
    }
  }

  const switchedAt = options.now ?? new Date().toISOString();
  const prevSlot = state.activeSlot;

  const nextSlots = {
    A: { ...state.slots.A },
    B: { ...state.slots.B },
  };

  nextSlots[prevSlot] = {
    ...nextSlots[prevSlot],
    status: options.markFailedActiveCorrupt ? "corrupt" : "standby",
  };

  nextSlots[targetSlot] = {
    ...nextSlots[targetSlot],
    status: "active",
    verifiedAt: switchedAt,
  };

  return {
    activeSlot: targetSlot,
    stagingSlot: null,
    previousActiveSlot: prevSlot,
    slots: nextSlots,
    switchHistory: [
      ...state.switchHistory,
      {
        action: "rollback",
        fromSlot: prevSlot,
        toSlot: targetSlot,
        snapshotId: targetInfo.snapshotId,
        switchedAt,
      },
    ],
  };
}
