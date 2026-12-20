import { describe, expect, it, vi } from "vitest";
import { getBuiltinSqlite } from "@/server/lib/catalog/incremental-sync";
import {
  CANONICAL_SCHEMA_STATEMENTS,
  CANONICAL_SERIES_TABLE_SQL,
  SOURCE_MAPPINGS_TABLE_SQL,
  canonicalSeriesSchema,
  sourceMappingSchema,
  type CanonicalSeries,
  type SourceMapping,
} from "../canonical-schema";
import {
  FallbackCanonicalStore,
  MemoryCanonicalStore,
  RedisCanonicalStore,
  TursoCanonicalStore,
  createDefaultCanonicalStore,
  type CanonicalRedisLike,
  type CanonicalStore,
} from "../canonical-store";
import {
  TursoPipelineClient,
  createTursoWriteClientFromEnv,
  normalizeTursoOrigin,
  type TursoScalar,
  type TursoStatementResult,
} from "@/server/lib/metadata/turso-write";

const NOW = "2026-12-19T00:00:00.000Z";

function sampleSeries(overrides: Partial<CanonicalSeries> = {}): CanonicalSeries {
  return canonicalSeriesSchema.parse({
    canonicalId: "canon:solo-leveling:abc123",
    primaryTitle: "Solo Leveling",
    altTitles: ["Na Honjaman Level Up"],
    format: "manhwa",
    author: "Chugong",
    status: "completed",
    coverUrl: "https://cdn.example.com/solo-leveling.jpg",
    cleanedSynopsis: null,
    vibeTags: [],
    enrichmentVersion: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  });
}

function sampleMapping(overrides: Partial<SourceMapping> = {}): SourceMapping {
  return sourceMappingSchema.parse({
    id: "shinigami:solo-leveling",
    canonicalId: "canon:solo-leveling:abc123",
    sourceId: "shinigami",
    sourceSlug: "solo-leveling",
    sourceUrl: "https://s1.shinigami.mx/manga/solo-leveling",
    sourceTitle: "Solo Leveling",
    language: "id",
    scanlatorGroup: null,
    latestChapterNum: 200,
    chapterTimestamps: ["200:2026-12-01T00:00:00.000Z"],
    matchConfidence: 1,
    lastVerifiedAt: NOW,
    ...overrides,
  });
}

function pipelineResponse(statements: Array<{ rows?: TursoScalar[][]; rowsAffected?: number }>) {
  const results: Array<{
    type: string;
    response: {
      type: string;
      result?: { rows: unknown[][]; rows_affected: number };
    };
  }> = statements.map((statement) => ({
    type: "ok",
    response: {
      type: "execute",
      result: {
        rows: (statement.rows ?? []).map((row) =>
          row.map((cell) => {
            if (cell === null) return { type: "null" };
            if (typeof cell === "number") {
              return Number.isInteger(cell)
                ? { type: "integer", value: String(cell) }
                : { type: "float", value: cell };
            }
            return { type: "text", value: cell };
          }),
        ),
        rows_affected: statement.rowsAffected ?? 0,
      },
    },
  }));
  results.push({ type: "ok", response: { type: "close" } });
  return new Response(JSON.stringify({ results }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

describe("canonical schema DDL", () => {
  it("defines canonical_series and source_mappings with the uniqueness and index contracts", () => {
    expect(CANONICAL_SERIES_TABLE_SQL).toContain("CREATE TABLE IF NOT EXISTS canonical_series");
    expect(CANONICAL_SERIES_TABLE_SQL).toContain("enrichment_version INTEGER NOT NULL DEFAULT 0");
    expect(SOURCE_MAPPINGS_TABLE_SQL).toContain("UNIQUE (source_id, source_slug)");
    expect(CANONICAL_SCHEMA_STATEMENTS).toHaveLength(5);
    expect(CANONICAL_SCHEMA_STATEMENTS.join("\n")).toContain("idx_source_mappings_canonical");
  });

  it("validates enum fields and strict runtime shapes", () => {
    expect(() => canonicalSeriesSchema.parse({ ...sampleSeries(), format: "webtoon" })).toThrow();
    expect(() => sourceMappingSchema.parse({ ...sampleMapping(), matchConfidence: 1.2 })).toThrow();
    expect(() => sourceMappingSchema.parse({ ...sampleMapping(), unexpected: true })).toThrow();
  });
});

describe("TursoPipelineClient", () => {
  it("normalizes allowed Turso origins and gates env credentials", () => {
    expect(normalizeTursoOrigin("libsql://demo-db.turso.io")).toBe("https://demo-db.turso.io");
    expect(normalizeTursoOrigin("https://demo-db.turso.io/")).toBe("https://demo-db.turso.io");
    expect(normalizeTursoOrigin("http://demo-db.turso.io")).toBeNull();
    expect(normalizeTursoOrigin("https://demo-db.turso.io/path")).toBeNull();
    expect(createTursoWriteClientFromEnv({})).toBeNull();
    expect(createTursoWriteClientFromEnv({
      YOMIRRA_TURSO_URL: "https://demo-db.turso.io",
      YOMIRRA_TURSO_WRITE_TOKEN: "token",
      OTHER_HOST: "https://evil.example.com",
    })).toBeInstanceOf(TursoPipelineClient);
    expect(createTursoWriteClientFromEnv({
      YOMIRRA_TURSO_URL: "https://evil.example.com",
      YOMIRRA_TURSO_WRITE_TOKEN: "token",
    })).toBeNull();
  });

  it("sends parameterized statements in a pipeline and decodes typed rows", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    let capturedBody: { requests?: Array<{ type: string; stmt?: { sql: string; args: Array<Record<string, unknown>> } }> } = {};
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      capturedBody = JSON.parse(String(init?.body ?? "{}"));
      return pipelineResponse([
        { rows: [["alpha", 3, null, 1.5]], rowsAffected: 0 },
        { rows: [], rowsAffected: 1 },
      ]);
    }) as typeof fetch;

    const client = new TursoPipelineClient({
      origin: "libsql://demo-db.turso.io",
      authToken: "secret-token",
      fetchImpl,
    });
    const rows = await client.batch([
      { sql: "SELECT a, b, c, d FROM demo WHERE x = ?", args: ["param"] },
      { sql: "UPDATE demo SET y = ? WHERE z = ?", args: [2, null] },
    ]);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://demo-db.turso.io/v2/pipeline");
    expect(calls[0]?.init.method).toBe("POST");
    expect(calls[0]?.init.redirect).toBe("error");
    expect(calls[0]?.init.cache).toBe("no-store");
    expect(calls[0]?.init.headers).toMatchObject({
      Authorization: "Bearer secret-token",
      "Content-Type": "application/json",
    });
    expect(capturedBody.requests).toHaveLength(3);
    expect(capturedBody.requests?.[2]).toEqual({ type: "close" });
    expect(capturedBody.requests?.[0]?.stmt).toEqual({
      sql: "SELECT a, b, c, d FROM demo WHERE x = ?",
      args: [{ type: "text", value: "param" }],
    });
    expect(capturedBody.requests?.[1]?.stmt?.args).toEqual([
      { type: "integer", value: "2" },
      { type: "null" },
    ]);
    expect(rows[0]?.rows).toEqual([["alpha", 3, null, 1.5]]);
    expect(rows[1]?.rowsAffected).toBe(1);
  });

  it("rejects protocol mismatches and oversized responses", async () => {
    const badProtocol = (async () => new Response(JSON.stringify({ results: [] }), { status: 200 })) as typeof fetch;
    const client = new TursoPipelineClient({
      origin: "https://demo-db.turso.io",
      authToken: "token",
      fetchImpl: badProtocol,
    });
    await expect(client.execute("DELETE FROM demo")).rejects.toThrow(/protocol mismatch/i);

    const huge = (async () => new Response("x".repeat(4096), { status: 200 })) as typeof fetch;
    const smallClient = new TursoPipelineClient({
      origin: "https://demo-db.turso.io",
      authToken: "token",
      fetchImpl: huge,
      maxResponseBytes: 1024,
    });
    await expect(smallClient.execute("DELETE FROM demo")).rejects.toThrow(/exceeds limit/i);
  });
});

describe("canonical stores", () => {
  it("round-trips series and mappings in memory and deduplicates mapping keys", async () => {
    const store = new MemoryCanonicalStore();
    const series = sampleSeries();
    const mapping = sampleMapping();
    await store.upsertSeries(series);
    await store.upsertMapping(mapping);
    await store.upsertMapping({ ...mapping, sourceTitle: "Solo Leveling Revised", matchConfidence: 0.98 });

    expect(await store.getSeries(series.canonicalId)).toEqual(series);
    expect(await store.listSeries()).toEqual([series]);
    const storedMapping = await store.getMapping("shinigami", "solo-leveling");
    expect(storedMapping?.sourceTitle).toBe("Solo Leveling Revised");
    expect(storedMapping?.matchConfidence).toBe(0.98);
    expect(await store.listMappings(series.canonicalId)).toHaveLength(1);
  });

  it("parameterizes Turso writes and parses Turso rows back into validated records", async () => {
    const sqlCalls: Array<{ sql: string; args: TursoScalar[] }> = [];
    const series = sampleSeries();
    const mapping = sampleMapping();
    const seriesRow: TursoScalar[] = [
      series.canonicalId,
      series.primaryTitle,
      JSON.stringify(series.altTitles),
      series.format,
      series.author ?? null,
      series.status ?? null,
      series.coverUrl ?? null,
      null,
      JSON.stringify(series.vibeTags),
      null,
      null,
      null,
      null,
      null,
      null,
      0,
      null,
      series.createdAt,
      series.updatedAt,
    ];
    const mappingRow: TursoScalar[] = [
      mapping.id,
      mapping.canonicalId,
      mapping.sourceId,
      mapping.sourceSlug,
      mapping.sourceUrl,
      mapping.sourceTitle,
      mapping.language,
      null,
      200,
      JSON.stringify(mapping.chapterTimestamps),
      1,
      mapping.lastVerifiedAt,
    ];

    const fakeClient = {
      query: vi.fn(async (sql: string, args: TursoScalar[] = []) => {
        sqlCalls.push({ sql, args });
        if (sql.includes("FROM canonical_series")) return [seriesRow];
        if (sql.includes("FROM source_mappings")) return [mappingRow];
        return [];
      }),
      execute: vi.fn(async (sql: string, args: TursoScalar[] = []) => {
        sqlCalls.push({ sql, args });
        return { rowsAffected: 1 };
      }),
    };
    const store = new TursoCanonicalStore(fakeClient as unknown as Pick<TursoPipelineClient, "query" | "execute">);

    await store.upsertSeries(series);
    await store.upsertMapping(mapping);
    const loadedSeries = await store.getSeries(series.canonicalId);
    const loadedMappings = await store.listMappings(series.canonicalId);

    expect(sqlCalls[0]?.sql).toContain("INSERT INTO canonical_series");
    expect(sqlCalls[0]?.sql).toContain("ON CONFLICT(canonical_id)");
    expect(sqlCalls[0]?.args).toHaveLength(19);
    expect(sqlCalls[0]?.args[2]).toBe(JSON.stringify(series.altTitles));
    expect(sqlCalls[1]?.sql).toContain("INSERT INTO source_mappings");
    expect(sqlCalls[1]?.sql).toContain("ON CONFLICT(source_id, source_slug)");
    expect(sqlCalls[1]?.args).toHaveLength(12);
    expect(loadedSeries).toMatchObject(series);
    expect(loadedSeries?.enrichmentVersion).toBe(0);
    expect(loadedMappings).toEqual([mapping]);
  });

  it("selects only requested mirror groups with one parameterized query, even before enrichment", async () => {
    const db = new (getBuiltinSqlite()!.DatabaseSync)(":memory:");
    try {
      db.exec("CREATE TABLE source_mappings(canonical_id TEXT, source_id TEXT, source_slug TEXT)");
      db.exec("INSERT INTO source_mappings VALUES ('c','a','one'), ('c','b','two'), ('d','b','other')");
      const query = vi.fn(async (sql: string, args: TursoScalar[] = []) =>
        db.prepare(sql).all(...args).map((row) => Object.values(row) as TursoScalar[]));
      const store = new TursoCanonicalStore({ query, execute: vi.fn() });
      expect(await store.lookupMirrors([
        { sourceId: "a", sourceSlug: "one" }, { sourceId: "b", sourceSlug: "two" },
      ])).toEqual([
        { canonicalId: "c", sourceId: "a", sourceSlug: "one" },
        { canonicalId: "c", sourceId: "b", sourceSlug: "two" },
      ]);
      expect(query).toHaveBeenCalledTimes(1);
      expect(await store.lookupMirrors([{ sourceId: "b", sourceSlug: "one" }])).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("keeps the host Turso pipeline aligned with batch result decoding", async () => {
    class FakePipelineClient {
      calls = 0;
      async query(sql: string, args: TursoScalar[] = []): Promise<TursoScalar[][]> {
        this.calls += 1;
        expect(sql).toContain("SELECT");
        expect(args).toEqual(["canon:solo-leveling:abc123"]);
        return [];
      }
      async execute(sql: string, args: TursoScalar[] = []): Promise<{ rowsAffected: number }> {
        this.calls += 1;
        expect(sql).toContain("INSERT");
        expect(args[0]).toBe("canon:solo-leveling:abc123");
        return { rowsAffected: 1 };
      }
      async batch(): Promise<TursoStatementResult[]> {
        return [];
      }
    }
    const client = new FakePipelineClient();
    const store = new TursoCanonicalStore(client);
    await store.upsertSeries(sampleSeries());
    expect(await store.getSeries("canon:solo-leveling:abc123")).toBeNull();
    expect(client.calls).toBe(2);
  });

  it("round-trips in Redis and falls back to memory when the primary store fails", async () => {
    const kv = new Map<string, string>();
    const redisClient: CanonicalRedisLike = {
      async get(key) {
        return kv.get(key) ?? null;
      },
      async set(key, value) {
        kv.set(key, value);
      },
    };
    const redisStore = new RedisCanonicalStore(redisClient);
    const series = sampleSeries();
    const mapping = sampleMapping();
    await redisStore.upsertSeries(series);
    await redisStore.upsertMapping(mapping);
    expect(await redisStore.getSeries(series.canonicalId)).toEqual(series);
    expect(await redisStore.listSeries()).toEqual([series]);
    expect(await redisStore.getMapping("shinigami", "solo-leveling")).toEqual(mapping);
    expect(await redisStore.listMappings(series.canonicalId)).toEqual([mapping]);
    expect([...kv.keys()].every((key) => key.startsWith("yomirra:canonical:v1:"))).toBe(true);

    const failingPrimary: CanonicalStore = {
      lookupMirrors: async () => { throw new Error("offline"); },
      listEnrichedPage: async () => { throw new Error("offline"); },
      takePendingEnrichment: async () => { throw new Error("offline"); },
      saveEnrichment: async () => { throw new Error("offline"); },
      getSeries: async () => {
        throw new Error("offline");
      },
      listSeries: async () => {
        throw new Error("offline");
      },
      upsertSeries: async () => {
        throw new Error("offline");
      },
      getMapping: async () => {
        throw new Error("offline");
      },
      listMappings: async () => {
        throw new Error("offline");
      },
      upsertMapping: async () => {
        throw new Error("offline");
      },
    };
    const fallback = new FallbackCanonicalStore(failingPrimary, new MemoryCanonicalStore());
    await fallback.upsertSeries(series);
    await fallback.upsertMapping(mapping);
    expect(await fallback.getSeries(series.canonicalId)).toEqual(series);
    expect(await fallback.listMappings(series.canonicalId)).toEqual([mapping]);
    expect(await fallback.lookupMirrors([mapping])).toEqual([{
      canonicalId: series.canonicalId, sourceId: mapping.sourceId, sourceSlug: mapping.sourceSlug,
    }]);
  });

  it("uses memory when Turso credentials are unset and Turso when configured", async () => {
    const memoryBacked = createDefaultCanonicalStore({ env: {}, redis: null });
    expect(memoryBacked).toBeInstanceOf(MemoryCanonicalStore);

    const fetchImpl = (async () => pipelineResponse([{ rows: [], rowsAffected: 1 }])) as typeof fetch;
    const tursoBacked = createDefaultCanonicalStore({
      env: {
        YOMIRRA_TURSO_URL: "https://demo-db.turso.io",
        YOMIRRA_TURSO_WRITE_TOKEN: "token",
      },
      fetchImpl,
      redis: null,
    });
    expect(tursoBacked).not.toBeInstanceOf(MemoryCanonicalStore);
    await tursoBacked.upsertSeries(sampleSeries());
    expect(await tursoBacked.getSeries("missing")).toBeNull();
  });
});
