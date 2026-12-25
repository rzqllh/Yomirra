import { logger } from "@/server/config/logger";
import type { AiTaskData } from "@/server/lib/ai/schemas";
import { z } from "zod";
import { isRedisConfigured, redis } from "@/server/lib/cache/redis";
import {
  canonicalSeriesSchema,
  sourceMappingSchema,
  type CanonicalSeries,
  type SourceMapping,
} from "./canonical-schema";
import {
  createTursoWriteClientFromEnv,
  type TursoPipelineClient,
  type TursoScalar,
} from "@/server/lib/metadata/turso-write";

/**
 * Persistence boundary for canonical series + source mappings.
 * Turso is the production writer when credentials exist; local dev and tests
 * use a Redis/in-memory fallback so matching works without DB credentials.
 */

export type EnrichmentCandidate = Pick<CanonicalSeries, "canonicalId" | "primaryTitle">;
const catalogRowSchema = canonicalSeriesSchema.pick({
  canonicalId: true, primaryTitle: true, format: true, author: true, status: true,
  coverUrl: true, cleanedSynopsis: true, vibeTags: true, readerRadar: true,
}).extend({
  bindings: z.array(z.tuple([sourceMappingSchema.shape.sourceId, sourceMappingSchema.shape.sourceSlug])),
  latestChapterNum: sourceMappingSchema.shape.latestChapterNum,
});
export type CanonicalCatalogRow = z.infer<typeof catalogRowSchema>;
const bindingSchema = sourceMappingSchema.pick({ canonicalId: true, sourceId: true, sourceSlug: true });
type Binding = z.infer<typeof bindingSchema>;
type Lookup = Pick<Binding, "sourceId" | "sourceSlug">;
export type SeriesEnrichment = AiTaskData<"metadata_enrichment"> & {
  enrichmentVersion: number;
  enrichedAt: string;
};

export interface CanonicalStore {
  lookupMirrors(refs: Lookup[]): Promise<Binding[]>;
  getSeries(canonicalId: string): Promise<CanonicalSeries | null>;
  listSeries(): Promise<CanonicalSeries[]>;
  listEnrichedPage(after: string, limit: number, ids?: readonly string[]): Promise<CanonicalCatalogRow[]>;
  upsertSeries(series: CanonicalSeries): Promise<void>;
  takePendingEnrichment(version: number, limit: number, at: string): Promise<EnrichmentCandidate[]>;
  saveEnrichment(id: string, patch: SeriesEnrichment): Promise<boolean>;
  getMapping(sourceId: string, sourceSlug: string): Promise<SourceMapping | null>;
  listMappings(canonicalId: string): Promise<SourceMapping[]>;
  upsertMapping(mapping: SourceMapping): Promise<void>;
}

async function localMirrors(store: CanonicalStore, refs: Lookup[]) {
  const matches = await Promise.all(refs.map(({ sourceId, sourceSlug }) => store.getMapping(sourceId, sourceSlug)));
  const ids = new Set(matches.flatMap((match) => match ? [match.canonicalId] : []));
  const groups = await Promise.all([...ids].map((id) => store.listMappings(id)));
  return groups.flat().map(({ canonicalId, sourceId, sourceSlug }) => ({ canonicalId, sourceId, sourceSlug }));
}

async function localCatalogPage(store: CanonicalStore, after: string, limit: number, ids?: readonly string[]) {
  const candidates = ids
    ? (await Promise.all(ids.map((id) => store.getSeries(id)))).filter((row) => row !== null)
    : await store.listSeries();
  const rows = candidates
    .filter((row) => row.enrichmentVersion > 0 && row.canonicalId > after)
    .sort((a, b) => a.canonicalId < b.canonicalId ? -1 : 1)
    .slice(0, limit);
  return Promise.all(rows.map(async (row) => {
    const mappings = await store.listMappings(row.canonicalId);
    return catalogRowSchema.strip().parse({
      ...row, bindings: mappings.map((m) => [m.sourceId, m.sourceSlug]),
      latestChapterNum: mappings.reduce<number | null>((max, m) =>
        m.latestChapterNum != null && (max === null || m.latestChapterNum > max) ? m.latestChapterNum : max, null),
    });
  }));
}

// Rotate attempted rows to the back of the queue. A failed or interrupted
// attempt stays eligible until all enrichment fields have been saved.
async function takeLocalPending(
  store: CanonicalStore, version: number, limit: number, at: string,
): Promise<EnrichmentCandidate[]> {
  const rows = (await store.listSeries())
    .filter((row) => row.enrichmentVersion < version)
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.canonicalId.localeCompare(b.canonicalId))
    .slice(0, limit);
  for (const row of rows) await store.upsertSeries({ ...row, updatedAt: at });
  return rows.map(({ canonicalId, primaryTitle }) => ({ canonicalId, primaryTitle }));
}

async function saveLocalEnrichment(store: CanonicalStore, id: string, patch: SeriesEnrichment) {
  const row = await store.getSeries(id);
  if (!row || row.enrichmentVersion >= patch.enrichmentVersion) return false;
  await store.upsertSeries({ ...row, ...patch, updatedAt: patch.enrichedAt });
  return true;
}

function cloneSeries(series: CanonicalSeries): CanonicalSeries {
  return structuredClone(series);
}

function cloneMapping(mapping: SourceMapping): SourceMapping {
  return structuredClone(mapping);
}

export class MemoryCanonicalStore implements CanonicalStore {
  lookupMirrors(refs: Lookup[]) {
    return localMirrors(this, refs);
  }

  listEnrichedPage(after: string, limit: number, ids?: readonly string[]) {
    return localCatalogPage(this, after, limit, ids);
  }

  takePendingEnrichment(version: number, limit: number, at: string) {
    return takeLocalPending(this, version, limit, at);
  }

  saveEnrichment(id: string, patch: SeriesEnrichment) {
    return saveLocalEnrichment(this, id, patch);
  }

  private readonly series = new Map<string, CanonicalSeries>();
  private readonly mappings = new Map<string, SourceMapping>();

  private static mappingKey(sourceId: string, sourceSlug: string): string {
    return `${sourceId}\0${sourceSlug}`;
  }

  async getSeries(canonicalId: string): Promise<CanonicalSeries | null> {
    const found = this.series.get(canonicalId);
    return found ? cloneSeries(found) : null;
  }

  async listSeries(): Promise<CanonicalSeries[]> {
    return [...this.series.values()].map(cloneSeries);
  }

  async upsertSeries(series: CanonicalSeries): Promise<void> {
    const parsed = canonicalSeriesSchema.parse(series);
    this.series.set(parsed.canonicalId, cloneSeries(parsed));
  }

  async getMapping(sourceId: string, sourceSlug: string): Promise<SourceMapping | null> {
    const found = this.mappings.get(MemoryCanonicalStore.mappingKey(sourceId, sourceSlug));
    return found ? cloneMapping(found) : null;
  }

  async listMappings(canonicalId: string): Promise<SourceMapping[]> {
    return [...this.mappings.values()]
      .filter((mapping) => mapping.canonicalId === canonicalId)
      .sort((a, b) => a.sourceId.localeCompare(b.sourceId) || a.sourceSlug.localeCompare(b.sourceSlug))
      .map(cloneMapping);
  }

  async upsertMapping(mapping: SourceMapping): Promise<void> {
    const parsed = sourceMappingSchema.parse(mapping);
    this.mappings.set(MemoryCanonicalStore.mappingKey(parsed.sourceId, parsed.sourceSlug), cloneMapping(parsed));
  }
}

function parseJsonColumn<T>(raw: TursoScalar, fallback: T, validate: (value: unknown) => T): T {
  if (typeof raw !== "string") return fallback;
  try {
    return validate(JSON.parse(raw));
  } catch {
    throw new Error("Corrupt canonical JSON column");
  }
}

function stringOrNull(raw: TursoScalar): string | null {
  return typeof raw === "string" ? raw : null;
}

function numberOrNull(raw: TursoScalar): number | null {
  return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
}

function arrayOfStrings(raw: TursoScalar): string[] {
  return parseJsonColumn(raw, [], (value) => {
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
      throw new Error("Invalid JSON string array");
    }
    return value as string[];
  });
}

function optionalJson(raw: TursoScalar): unknown {
  return parseJsonColumn(raw, null, (value) => value);
}

export class TursoCanonicalStore implements CanonicalStore {
  constructor(private readonly client: Pick<TursoPipelineClient, "query" | "execute">) {}

  async lookupMirrors(refs: Lookup[]) {
    const rows = await this.client.query(
      `SELECT canonical_id, source_id, source_slug FROM source_mappings WHERE canonical_id IN (
         SELECT m.canonical_id FROM json_each(?) r JOIN source_mappings m
         ON m.source_id = json_extract(r.value, '$.sourceId') AND m.source_slug = json_extract(r.value, '$.sourceSlug')
       ) ORDER BY canonical_id, source_id, source_slug`, [JSON.stringify(refs)],
    );
    return rows.map(([canonicalId, sourceId, sourceSlug]) => bindingSchema.parse({ canonicalId, sourceId, sourceSlug }));
  }

  // Keyset paging keeps the HTTP response bounded and fetches only the fields
  // used by discovery. Reading bindings here avoids a query per title.
  async listEnrichedPage(after: string, limit: number, ids?: readonly string[]): Promise<CanonicalCatalogRow[]> {
    const rows = await this.client.query(
      `SELECT c.canonical_id, c.primary_title, c.format, c.author, c.status, c.cover_url,
              c.cleaned_synopsis, c.vibe_tags, c.reader_radar,
              (SELECT json_group_array(json_array(m.source_id, m.source_slug))
               FROM source_mappings m WHERE m.canonical_id = c.canonical_id),
              (SELECT max(m.latest_chapter_num) FROM source_mappings m WHERE m.canonical_id = c.canonical_id)
       FROM canonical_series c
       WHERE c.enrichment_version > 0 AND c.canonical_id > ?
       ${ids ? "AND c.canonical_id IN (SELECT value FROM json_each(?))" : ""}
       ORDER BY c.canonical_id LIMIT ?`,
      ids ? [after, JSON.stringify(ids), limit] : [after, limit],
    );
    return rows.map(([canonicalId, primaryTitle, format, author, status, coverUrl,
      cleanedSynopsis, tags, radar, bindings, latestChapterNum]) => catalogRowSchema.parse({
      canonicalId, primaryTitle, format, author, status, coverUrl, cleanedSynopsis,
      vibeTags: arrayOfStrings(tags), readerRadar: optionalJson(radar), bindings: optionalJson(bindings), latestChapterNum,
    }));
  }

  async takePendingEnrichment(version: number, limit: number, at: string): Promise<EnrichmentCandidate[]> {
    const rows = await this.client.query(
      `UPDATE canonical_series SET updated_at = ? WHERE canonical_id IN (
        SELECT canonical_id FROM canonical_series WHERE enrichment_version < ?
        ORDER BY enrichment_version, updated_at, canonical_id LIMIT ?
      ) RETURNING canonical_id, primary_title`,
      [at, version, limit],
    );
    return rows.map(([canonicalId, primaryTitle]) =>
      canonicalSeriesSchema.pick({ canonicalId: true, primaryTitle: true }).parse({ canonicalId, primaryTitle }),
    );
  }

  async saveEnrichment(id: string, patch: SeriesEnrichment): Promise<boolean> {
    const rows = await this.client.query(
      `UPDATE canonical_series SET cleaned_synopsis = ?, vibe_tags = ?, reader_radar = ?,
        enrichment_version = ?, enriched_at = ?, updated_at = ?
       WHERE canonical_id = ? AND enrichment_version < ? RETURNING canonical_id`,
      [patch.cleanedSynopsis, JSON.stringify(patch.vibeTags), JSON.stringify(patch.readerRadar),
       patch.enrichmentVersion, patch.enrichedAt, patch.enrichedAt, id, patch.enrichmentVersion],
    );
    return rows.length === 1;
  }

  async getSeries(canonicalId: string): Promise<CanonicalSeries | null> {
    const rows = await this.client.query(
      `SELECT canonical_id, primary_title, alt_titles, format, author, status, cover_url,
              cleaned_synopsis, vibe_tags, reader_radar, pacing_heatmap, novel_bridge,
              anime_adaptation, franchise_id, franchise_order, enrichment_version,
              enriched_at, created_at, updated_at
       FROM canonical_series WHERE canonical_id = ? LIMIT 1`,
      [canonicalId],
    );
    return rows[0] ? this.rowToSeries(rows[0]) : null;
  }

  async listSeries(): Promise<CanonicalSeries[]> {
    const rows = await this.client.query(
      `SELECT canonical_id, primary_title, alt_titles, format, author, status, cover_url,
              cleaned_synopsis, vibe_tags, reader_radar, pacing_heatmap, novel_bridge,
              anime_adaptation, franchise_id, franchise_order, enrichment_version,
              enriched_at, created_at, updated_at
       FROM canonical_series ORDER BY updated_at DESC LIMIT 1000`,
    );
    return rows.map((row) => this.rowToSeries(row));
  }

  async upsertSeries(series: CanonicalSeries): Promise<void> {
    const parsed = canonicalSeriesSchema.parse(series);
    await this.client.execute(
      `INSERT INTO canonical_series (
        canonical_id, primary_title, alt_titles, format, author, status, cover_url,
        cleaned_synopsis, vibe_tags, reader_radar, pacing_heatmap, novel_bridge,
        anime_adaptation, franchise_id, franchise_order, enrichment_version,
        enriched_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(canonical_id) DO UPDATE SET
        primary_title = excluded.primary_title,
        alt_titles = excluded.alt_titles,
        format = excluded.format,
        author = excluded.author,
        status = excluded.status,
        cover_url = excluded.cover_url,
        cleaned_synopsis = excluded.cleaned_synopsis,
        vibe_tags = excluded.vibe_tags,
        reader_radar = excluded.reader_radar,
        pacing_heatmap = excluded.pacing_heatmap,
        novel_bridge = excluded.novel_bridge,
        anime_adaptation = excluded.anime_adaptation,
        franchise_id = excluded.franchise_id,
        franchise_order = excluded.franchise_order,
        enrichment_version = excluded.enrichment_version,
        enriched_at = excluded.enriched_at,
        updated_at = excluded.updated_at`,
      [
        parsed.canonicalId,
        parsed.primaryTitle,
        JSON.stringify(parsed.altTitles),
        parsed.format,
        parsed.author ?? null,
        parsed.status ?? null,
        parsed.coverUrl ?? null,
        parsed.cleanedSynopsis ?? null,
        JSON.stringify(parsed.vibeTags),
        parsed.readerRadar === undefined || parsed.readerRadar === null ? null : JSON.stringify(parsed.readerRadar),
        parsed.pacingHeatmap === undefined || parsed.pacingHeatmap === null ? null : JSON.stringify(parsed.pacingHeatmap),
        parsed.novelBridge === undefined || parsed.novelBridge === null ? null : JSON.stringify(parsed.novelBridge),
        parsed.animeAdaptation === undefined || parsed.animeAdaptation === null ? null : JSON.stringify(parsed.animeAdaptation),
        parsed.franchiseId ?? null,
        parsed.franchiseOrder ?? null,
        parsed.enrichmentVersion,
        parsed.enrichedAt ?? null,
        parsed.createdAt,
        parsed.updatedAt,
      ],
    );
  }

  async getMapping(sourceId: string, sourceSlug: string): Promise<SourceMapping | null> {
    const rows = await this.client.query(
      `SELECT id, canonical_id, source_id, source_slug, source_url, source_title,
              language, scanlator_group, latest_chapter_num, chapter_timestamps,
              match_confidence, last_verified_at
       FROM source_mappings WHERE source_id = ? AND source_slug = ? LIMIT 1`,
      [sourceId, sourceSlug],
    );
    return rows[0] ? this.rowToMapping(rows[0]) : null;
  }

  async listMappings(canonicalId: string): Promise<SourceMapping[]> {
    const rows = await this.client.query(
      `SELECT id, canonical_id, source_id, source_slug, source_url, source_title,
              language, scanlator_group, latest_chapter_num, chapter_timestamps,
              match_confidence, last_verified_at
       FROM source_mappings WHERE canonical_id = ? ORDER BY source_id, source_slug`,
      [canonicalId],
    );
    return rows.map((row) => this.rowToMapping(row));
  }

  async upsertMapping(mapping: SourceMapping): Promise<void> {
    const parsed = sourceMappingSchema.parse(mapping);
    await this.client.execute(
      `INSERT INTO source_mappings (
        id, canonical_id, source_id, source_slug, source_url, source_title,
        language, scanlator_group, latest_chapter_num, chapter_timestamps,
        match_confidence, last_verified_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(source_id, source_slug) DO UPDATE SET
        id = excluded.id,
        canonical_id = excluded.canonical_id,
        source_url = excluded.source_url,
        source_title = excluded.source_title,
        language = excluded.language,
        scanlator_group = excluded.scanlator_group,
        latest_chapter_num = excluded.latest_chapter_num,
        chapter_timestamps = excluded.chapter_timestamps,
        match_confidence = excluded.match_confidence,
        last_verified_at = excluded.last_verified_at`,
      [
        parsed.id,
        parsed.canonicalId,
        parsed.sourceId,
        parsed.sourceSlug,
        parsed.sourceUrl,
        parsed.sourceTitle,
        parsed.language,
        parsed.scanlatorGroup ?? null,
        parsed.latestChapterNum ?? null,
        JSON.stringify(parsed.chapterTimestamps),
        parsed.matchConfidence,
        parsed.lastVerifiedAt,
      ],
    );
  }

  private rowToSeries(row: TursoScalar[]): CanonicalSeries {
    if (row.length !== 19) throw new Error("Invalid canonical_series row");
    return canonicalSeriesSchema.parse({
      canonicalId: row[0],
      primaryTitle: row[1],
      altTitles: arrayOfStrings(row[2]),
      format: row[3],
      author: stringOrNull(row[4]),
      status: stringOrNull(row[5]),
      coverUrl: stringOrNull(row[6]),
      cleanedSynopsis: stringOrNull(row[7]),
      vibeTags: arrayOfStrings(row[8]),
      readerRadar: optionalJson(row[9]),
      pacingHeatmap: optionalJson(row[10]),
      novelBridge: optionalJson(row[11]),
      animeAdaptation: optionalJson(row[12]),
      franchiseId: stringOrNull(row[13]),
      franchiseOrder: numberOrNull(row[14]),
      enrichmentVersion: numberOrNull(row[15]) ?? 0,
      enrichedAt: stringOrNull(row[16]),
      createdAt: row[17],
      updatedAt: row[18],
    });
  }

  private rowToMapping(row: TursoScalar[]): SourceMapping {
    if (row.length !== 12) throw new Error("Invalid source_mappings row");
    return sourceMappingSchema.parse({
      id: row[0],
      canonicalId: row[1],
      sourceId: row[2],
      sourceSlug: row[3],
      sourceUrl: row[4],
      sourceTitle: row[5],
      language: row[6],
      scanlatorGroup: stringOrNull(row[7]),
      latestChapterNum: numberOrNull(row[8]),
      chapterTimestamps: arrayOfStrings(row[9]),
      matchConfidence: row[10],
      lastVerifiedAt: row[11],
    });
  }
}

export interface CanonicalRedisLike {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<unknown>;
}

const REDIS_KEY_PREFIX = "yomirra:canonical:v1:";

function redisKey(kind: "series" | "mapping" | "mapping-index" | "series-index", ...parts: string[]): string {
  return REDIS_KEY_PREFIX + [kind, ...parts.map((part) => encodeURIComponent(part))].join(":");
}

export class RedisCanonicalStore implements CanonicalStore {
  lookupMirrors(refs: Lookup[]) {
    return localMirrors(this, refs);
  }

  constructor(private readonly redis: CanonicalRedisLike) {}

  listEnrichedPage(after: string, limit: number, ids?: readonly string[]) {
    return localCatalogPage(this, after, limit, ids);
  }

  takePendingEnrichment(version: number, limit: number, at: string) {
    return takeLocalPending(this, version, limit, at);
  }

  saveEnrichment(id: string, patch: SeriesEnrichment) {
    return saveLocalEnrichment(this, id, patch);
  }

  private async readJson<T>(key: string, parse: (value: unknown) => T): Promise<T | null> {
    const raw = await this.redis.get(key);
    if (!raw) return null;
    return parse(JSON.parse(raw));
  }

  async getSeries(canonicalId: string): Promise<CanonicalSeries | null> {
    return this.readJson(redisKey("series", canonicalId), (value) => canonicalSeriesSchema.parse(value));
  }

  async listSeries(): Promise<CanonicalSeries[]> {
    const ids = await this.readJson(redisKey("series-index"), (value) => {
      if (!Array.isArray(value) || value.some((id) => typeof id !== "string")) return [];
      return value as string[];
    });
    if (!ids) return [];
    const rows = await Promise.all(ids.slice(0, 1000).map((id) => this.getSeries(id)));
    return rows.filter((row): row is CanonicalSeries => row !== null);
  }

  async upsertSeries(series: CanonicalSeries): Promise<void> {
    const parsed = canonicalSeriesSchema.parse(series);
    await this.redis.set(redisKey("series", parsed.canonicalId), JSON.stringify(parsed));
    const index = (await this.readJson(redisKey("series-index"), (value) =>
      Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [],
    )) ?? [];
    if (!index.includes(parsed.canonicalId)) {
      await this.redis.set(redisKey("series-index"), JSON.stringify([parsed.canonicalId, ...index]));
    }
  }

  async getMapping(sourceId: string, sourceSlug: string): Promise<SourceMapping | null> {
    return this.readJson(redisKey("mapping", sourceId, sourceSlug), (value) => sourceMappingSchema.parse(value));
  }

  async listMappings(canonicalId: string): Promise<SourceMapping[]> {
    const keys = await this.readJson(redisKey("mapping-index", canonicalId), (value) =>
      Array.isArray(value) ? value.filter((key): key is string => typeof key === "string") : [],
    );
    if (!keys) return [];
    const rows = await Promise.all(keys.map(async (key) => {
      const raw = await this.redis.get(key);
      return raw ? sourceMappingSchema.parse(JSON.parse(raw)) : null;
    }));
    return rows
      .filter((row): row is SourceMapping => row !== null)
      .sort((a, b) => a.sourceId.localeCompare(b.sourceId) || a.sourceSlug.localeCompare(b.sourceSlug));
  }

  async upsertMapping(mapping: SourceMapping): Promise<void> {
    const parsed = sourceMappingSchema.parse(mapping);
    const recordKey = redisKey("mapping", parsed.sourceId, parsed.sourceSlug);
    await this.redis.set(recordKey, JSON.stringify(parsed));
    const indexKey = redisKey("mapping-index", parsed.canonicalId);
    const index = (await this.readJson(indexKey, (value) =>
      Array.isArray(value) ? value.filter((key): key is string => typeof key === "string") : [],
    )) ?? [];
    if (!index.includes(recordKey)) {
      await this.redis.set(indexKey, JSON.stringify([...index, recordKey]));
    }
  }
}

export class FallbackCanonicalStore implements CanonicalStore {
  lookupMirrors(refs: Lookup[]) {
    return this.tryPrimary(() => this.primary.lookupMirrors(refs), () => this.fallback.lookupMirrors(refs));
  }

  constructor(
    private readonly primary: CanonicalStore,
    private readonly fallback: CanonicalStore,
  ) {}

  private async tryPrimary<T>(operation: () => Promise<T>, onError: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      logger.warn("Canonical store primary failed, using local fallback", {
        error: error instanceof Error ? error.message : String(error),
      });
      return onError();
    }
  }

  private mirror(task: Promise<void>): void {
    void task.catch(() => {});
  }

  listEnrichedPage(after: string, limit: number, ids?: readonly string[]) {
    return this.tryPrimary(
      () => this.primary.listEnrichedPage(after, limit, ids),
      () => this.fallback.listEnrichedPage(after, limit, ids),
    );
  }

  takePendingEnrichment(version: number, limit: number, at: string) {
    return this.tryPrimary(
      () => this.primary.takePendingEnrichment(version, limit, at),
      () => this.fallback.takePendingEnrichment(version, limit, at),
    );
  }

  saveEnrichment(id: string, patch: SeriesEnrichment) {
    return this.tryPrimary(async () => {
      const updated = await this.primary.saveEnrichment(id, patch);
      if (updated) this.mirror(this.fallback.saveEnrichment(id, patch).then(() => undefined));
      return updated;
    }, () => this.fallback.saveEnrichment(id, patch));
  }

  async getSeries(canonicalId: string): Promise<CanonicalSeries | null> {
    return this.tryPrimary(
      async () => (await this.primary.getSeries(canonicalId)) ?? this.fallback.getSeries(canonicalId),
      () => this.fallback.getSeries(canonicalId),
    );
  }

  async listSeries(): Promise<CanonicalSeries[]> {
    return this.tryPrimary(
      async () => {
        const primaryRows = await this.primary.listSeries();
        if (primaryRows.length > 0) return primaryRows;
        return this.fallback.listSeries();
      },
      () => this.fallback.listSeries(),
    );
  }

  async upsertSeries(series: CanonicalSeries): Promise<void> {
    await this.tryPrimary(
      async () => {
        await this.primary.upsertSeries(series);
        this.mirror(this.fallback.upsertSeries(series));
      },
      () => this.fallback.upsertSeries(series),
    );
  }

  async getMapping(sourceId: string, sourceSlug: string): Promise<SourceMapping | null> {
    return this.tryPrimary(
      async () => (await this.primary.getMapping(sourceId, sourceSlug)) ?? this.fallback.getMapping(sourceId, sourceSlug),
      () => this.fallback.getMapping(sourceId, sourceSlug),
    );
  }

  async listMappings(canonicalId: string): Promise<SourceMapping[]> {
    return this.tryPrimary(
      async () => {
        const primaryRows = await this.primary.listMappings(canonicalId);
        if (primaryRows.length > 0) return primaryRows;
        return this.fallback.listMappings(canonicalId);
      },
      () => this.fallback.listMappings(canonicalId),
    );
  }

  async upsertMapping(mapping: SourceMapping): Promise<void> {
    await this.tryPrimary(
      async () => {
        await this.primary.upsertMapping(mapping);
        this.mirror(this.fallback.upsertMapping(mapping));
      },
      () => this.fallback.upsertMapping(mapping),
    );
  }
}

export interface DefaultCanonicalStoreOptions {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  redis?: CanonicalRedisLike | null;
}

export function createDefaultCanonicalStore(options: DefaultCanonicalStoreOptions = {}): CanonicalStore {
  const env = options.env ?? process.env;
  const client = createTursoWriteClientFromEnv(env, { fetchImpl: options.fetchImpl });
  const redisClient = options.redis !== undefined ? options.redis : (isRedisConfigured ? redis : null);
  const fallback = redisClient
    ? new FallbackCanonicalStore(new RedisCanonicalStore(redisClient), new MemoryCanonicalStore())
    : new MemoryCanonicalStore();
  if (!client) return fallback;
  return new FallbackCanonicalStore(new TursoCanonicalStore(client), fallback);
}

let defaultStore: CanonicalStore | null = null;

export function getCanonicalStore(): CanonicalStore {
  if (!defaultStore) defaultStore = createDefaultCanonicalStore();
  return defaultStore;
}

export function setCanonicalStoreForTesting(store: CanonicalStore | null): void {
  defaultStore = store;
}
