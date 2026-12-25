import { z } from "zod";
import { microShelvesSchema } from "@/server/lib/ai/schemas";
import { isRedisConfigured, redis } from "@/server/lib/cache/redis";
import { createTursoWriteClientFromEnv, type TursoPipelineClient } from "@/server/lib/metadata/turso-write";
import { logger } from "@/server/config/logger";

export const EDITORIAL_SHELVES_TABLE_SQL = `CREATE TABLE IF NOT EXISTS editorial_shelves (
  shelf_id TEXT PRIMARY KEY, slug TEXT UNIQUE NOT NULL, title TEXT NOT NULL,
  subtitle TEXT NOT NULL, canonical_ids TEXT NOT NULL, display_order INTEGER NOT NULL DEFAULT 0,
  active_from TEXT NOT NULL, active_until TEXT NOT NULL
)`;

export const EDITORIAL_SHELVES_KEY = "yomirra:editorial_shelves:v1";
const editionSchema = microShelvesSchema.extend({
  activeFrom: z.iso.datetime(), activeUntil: z.iso.datetime(),
}).refine(({ activeFrom, activeUntil, shelves }) =>
  activeFrom < activeUntil && new Set(shelves.map((s) => s.slug)).size === shelves.length);

export type ShelfEdition = z.infer<typeof editionSchema>;

// Different editorial focuses can give the same selection different slugs.
// Compare unordered membership, but keep the first shelf's reading order.
export function distinctShelves(shelves: ShelfEdition["shelves"]) {
  const slugs = new Set<string>();
  const titles = new Set<string>();
  const selections = new Set<string>();
  const result: ShelfEdition["shelves"] = [];
  for (const shelf of shelves) {
    const canonicalIds = [...new Set(shelf.canonicalIds)];
    if (!canonicalIds.length) continue;
    const title = shelf.title.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
    const selection = JSON.stringify([...canonicalIds].sort());
    if (slugs.has(shelf.slug) || titles.has(title) || selections.has(selection)) continue;
    slugs.add(shelf.slug);
    titles.add(title);
    selections.add(selection);
    result.push({ ...shelf, canonicalIds });
  }
  return result;
}

export interface EditorialStore {
  active(at: string): Promise<ShelfEdition | null>;
  publish(edition: ShelfEdition): Promise<void>;
}

function isActive(edition: ShelfEdition | null, at: string): edition is ShelfEdition {
  return !!edition && edition.activeFrom <= at && at < edition.activeUntil;
}

export class TursoEditorialStore implements EditorialStore {
  private cached: ShelfEdition | null = null;
  constructor(private readonly client: Pick<TursoPipelineClient, "query">) {}

  async active(at: string) {
    if (isActive(this.cached, at)) return this.cached;
    const rows = await this.client.query(
      `SELECT slug, title, subtitle, canonical_ids, active_from, active_until
       FROM editorial_shelves WHERE active_from <= ? AND active_until > ?
       ORDER BY display_order`, [at, at],
    );
    if (!rows.length) return null;
    this.cached = editionSchema.parse({
      activeFrom: rows[0][4], activeUntil: rows[0][5],
      shelves: rows.map(([slug, title, description, ids]) => ({
        slug, title, description, canonicalIds: JSON.parse(String(ids)),
      })),
    });
    return this.cached;
  }

  async publish(input: ShelfEdition) {
    const edition = editionSchema.parse(input);
    // A pipeline of independent writes can publish half an edition. Recheck every ID
    // inside the same SQLite statement as the upsert, including concurrent removals.
    const rows = await this.client.query(
      `WITH incoming AS (SELECT key AS position, value AS shelf FROM json_each(?))
       INSERT INTO editorial_shelves
         (shelf_id, slug, title, subtitle, canonical_ids, display_order, active_from, active_until)
       SELECT json_extract(shelf, '$.slug'), json_extract(shelf, '$.slug'),
         json_extract(shelf, '$.title'), coalesce(json_extract(shelf, '$.description'), ''),
         json_extract(shelf, '$.canonicalIds'), position, ?, ?
       FROM incoming
       WHERE NOT EXISTS (
         SELECT 1 FROM incoming i, json_each(i.shelf, '$.canonicalIds') id
         WHERE NOT EXISTS (SELECT 1 FROM canonical_series c
           WHERE c.canonical_id = id.value AND c.enrichment_version > 0)
       ) AND NOT EXISTS (SELECT 1 FROM editorial_shelves WHERE active_until > ?)
       ON CONFLICT(slug) DO UPDATE SET title=excluded.title, subtitle=excluded.subtitle,
         canonical_ids=excluded.canonical_ids, display_order=excluded.display_order,
         active_from=excluded.active_from, active_until=excluded.active_until
       RETURNING slug`,
      [JSON.stringify(edition.shelves), edition.activeFrom, edition.activeUntil, edition.activeFrom],
    );
    if (rows.length !== edition.shelves.length) throw new Error("Editorial edition rejected");
    this.cached = edition;
  }
}

interface ShelfRedis {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: "EX", seconds: number): Promise<unknown>;
}

export class LocalEditorialStore implements EditorialStore {
  private cached: ShelfEdition | null = null;
  constructor(private readonly kv?: ShelfRedis | null) {}

  async active(at: string) {
    if (isActive(this.cached, at)) return this.cached;
    const raw = await this.kv?.get(EDITORIAL_SHELVES_KEY);
    if (!raw) return null;
    const edition = editionSchema.parse(JSON.parse(raw));
    if (!isActive(edition, at)) return null;
    this.cached = edition;
    return edition;
  }

  async publish(input: ShelfEdition) {
    const edition = editionSchema.parse(input);
    const seconds = Math.ceil((Date.parse(edition.activeUntil) - Date.parse(edition.activeFrom)) / 1000);
    if (this.kv) {
      try {
        await this.kv.set(EDITORIAL_SHELVES_KEY, JSON.stringify(edition), "EX", seconds);
      } catch {
        logger.warn("Editorial Redis write unavailable, retaining local edition");
      }
    }
    this.cached = edition;
  }
}

export function createEditorialStore(
  env: Record<string, string | undefined> = process.env,
  kv: ShelfRedis | null = isRedisConfigured ? redis : null,
): EditorialStore {
  const client = createTursoWriteClientFromEnv(env);
  return client ? new TursoEditorialStore(client) : new LocalEditorialStore(kv);
}

let store: EditorialStore | undefined;
export function getEditorialStore() {
  return store ??= createEditorialStore();
}
