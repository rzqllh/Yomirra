// @vitest-environment node
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fixtureTursoJwt } from "../../../../../scripts/__tests__/turso-jwt-fixture.mjs";
import * as catalogBudget from "@/server/lib/metadata/catalog-budget";
import { resetCatalogPointerForTests } from "@/server/lib/metadata/catalog-pointer";
import { CatalogIndex, queryCatalogIndex } from "../catalog-index";
import {
  applyIncrementalSyncBatch,
  openCatalogV3Database,
  planIncrementalSync,
} from "../incremental-sync";

type BuiltinSqlite = {
  DatabaseSync: new (path: string, opts?: { readOnly?: boolean }) => {
    exec(sql: string): void;
    prepare(sql: string): {
      run(...params: unknown[]): void;
      all(...params: unknown[]): Array<Record<string, unknown>>;
    };
    close(): void;
  };
};

function getSqlite(): BuiltinSqlite {
  const mod = (
    process as NodeJS.Process & { getBuiltinModule?: (id: string) => unknown }
  ).getBuiltinModule?.("node:sqlite") as BuiltinSqlite | undefined;
  if (!mod?.DatabaseSync) {
    throw new Error("node:sqlite unavailable in test runtime");
  }
  return mod;
}

function encodeTestHranaCell(val: unknown): Record<string, unknown> {
  if (val === null || val === undefined) return { type: "null" };
  if (typeof val === "number") {
    return Number.isSafeInteger(val)
      ? { type: "integer", value: String(val) }
      : { type: "float", value: val };
  }
  if (val instanceof Uint8Array) {
    return { type: "blob", base64: Buffer.from(val).toString("base64") };
  }
  return { type: "text", value: String(val) };
}

function decodeTestHranaArg(arg: { type?: string; value?: unknown; base64?: string }): unknown {
  if (!arg || arg.type === "null") return null;
  if (arg.type === "integer") return Number(arg.value);
  if (arg.type === "float") return Number(arg.value);
  if (arg.type === "blob" && typeof arg.base64 === "string") {
    return Buffer.from(arg.base64, "base64");
  }
  return typeof arg.value === "string" ? arg.value : String(arg.value ?? "");
}

function createMockHranaFetch(db: {
  prepare(sql: string): { all(...params: unknown[]): Array<Record<string, unknown>> };
}) {
  const capturedSql: string[] = [];
  const capturedCalls: Array<{ url: string; init: RequestInit | undefined }> = [];

  const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    capturedCalls.push({ url, init });
    const parsed = JSON.parse(String(init?.body ?? "{}")) as {
      requests: Array<{
        type: string;
        stmt?: { sql: string; args?: Array<{ type?: string; value?: unknown; base64?: string }> };
      }>;
    };

    const results = parsed.requests.map((req) => {
      if (req.type === "close") {
        return { type: "ok", response: { type: "close" } };
      }
      const sql = req.stmt?.sql ?? "";
      capturedSql.push(sql);
      const args = (req.stmt?.args ?? []).map(decodeTestHranaArg);
      const rawRows = db.prepare(sql).all(...args);
      const colNames = rawRows.length > 0 ? Object.keys(rawRows[0]) : [];
      return {
        type: "ok",
        response: {
          type: "execute",
          result: {
            cols: colNames.map((name) => ({ name, decltype: null })),
            rows: rawRows.map((r) => colNames.map((name) => encodeTestHranaCell(r[name]))),
            rows_read: rawRows.length,
            rows_written: 0,
          },
        },
      };
    });

    return new Response(JSON.stringify({ results }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });

  return { mockFetch, capturedSql, capturedCalls };
}

describe("CatalogIndex (v3 SQLite + snapshot provider)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetCatalogPointerForTests();
  });

  it("returns { available: false, reason } cleanly when not configured or file missing/corrupt/wrong schema", async () => {
    delete process.env.YOMIRRA_CATALOG_V3_PATH;
    const unconfigured = await queryCatalogIndex({});
    expect(unconfigured).toEqual({ available: false, reason: "not-configured" });

    const dir = await mkdtemp(join(tmpdir(), "yomirra-v3-err-"));
    try {
      const missing = await queryCatalogIndex({}, { dbPath: join(dir, "missing.sqlite") });
      expect(missing).toEqual({ available: false, reason: "missing-file" });

      const corruptPath = join(dir, "corrupt.sqlite");
      await writeFile(corruptPath, "not-a-valid-sqlite-database");
      const corrupt = await queryCatalogIndex({}, { dbPath: corruptPath });
      expect(corrupt).toEqual({ available: false, reason: "corrupt-database" });

      // v2 DB must be rejected cleanly as unsupported-schema-version
      const v2Path = join(dir, "v2.sqlite");
      const { DatabaseSync } = getSqlite();
      const v2Db = new DatabaseSync(v2Path);
      v2Db.exec("CREATE TABLE manifest(schema_version INTEGER); INSERT INTO manifest VALUES (2);");
      v2Db.close();

      const v2Res = await queryCatalogIndex({}, { dbPath: v2Path });
      expect(v2Res).toEqual({ available: false, reason: "unsupported-schema-version" });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("retains legacy shadow reads and rejects unchecked or expired active manifests", async () => {
    const dir = await mkdtemp(join(tmpdir(), "yomirra-readable-gate-"));
    const path = join(dir, "catalog.sqlite");
    const db = openCatalogV3Database(path);
    try {
      const plan = planIncrementalSync([{
        work: { workId: "mangabaka:1", title: "Offline metadata", format: "manga", contentRating: "safe" },
      }], { maxWorks: 1, maxRowWrites: 1, maxChapters: 0 });
      applyIncrementalSyncBatch(db, plan, { snapshotId: "c".repeat(64) });
      const index = new CatalogIndex({ dbPath: path });

      vi.stubEnv("YOMIRRA_UNIFIED_CATALOG_MODE", "shadow");
      expect((await index.loadSnapshot()).available).toBe(true);
      vi.stubEnv("YOMIRRA_UNIFIED_CATALOG_MODE", "active");
      const blocked = { available: false, reason: "unverified-snapshot" };
      expect(await index.query()).toEqual(blocked);
      expect(await index.getStatus()).toEqual(blocked);
      expect(await index.loadSnapshot()).toEqual(blocked);

      db.prepare(`UPDATE coverage_manifest SET provider = 'yomirra', notes = 'readable-only-v1',
        source_sha256 = ?, created_at = '2020-01-01T00:00:00.000Z', bindings_count = 1, chapters_count = 1`).run("d".repeat(64));
      expect(await index.query()).toEqual(blocked);
    } finally {
      db.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("loads valid schema_version=3 SQLite read-only, strips unverified description, preserves NULL genres, and computes facets", async () => {
    const dir = await mkdtemp(join(tmpdir(), "yomirra-v3-ok-"));
    try {
      const dbPath = join(dir, "catalog-v3.sqlite");
      const { DatabaseSync } = getSqlite();
      const db = new DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE manifest (
          schema_version INTEGER NOT NULL,
          snapshot_id TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE TABLE works (
          work_id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          aliases_json TEXT NOT NULL,
          authors_json TEXT NOT NULL,
          format TEXT,
          status TEXT,
          content_rating TEXT NOT NULL,
          is_nsfw INTEGER NOT NULL DEFAULT 0,
          genres_json TEXT,
          synopsis_verified TEXT,
          description TEXT,
          popular_score REAL
        );
        CREATE TABLE source_bindings (
          binding_id TEXT PRIMARY KEY,
          work_id TEXT NOT NULL,
          source_id TEXT NOT NULL,
          source_manga_id TEXT NOT NULL,
          confidence TEXT NOT NULL,
          language TEXT,
          is_available INTEGER NOT NULL DEFAULT 1,
          cover_url TEXT,
          latest_chapter_label TEXT,
          updated_at TEXT
        );
        CREATE TABLE source_status (
          source_id TEXT PRIMARY KEY,
          status TEXT NOT NULL,
          degraded INTEGER NOT NULL DEFAULT 0
        );
      `);
      db.prepare("INSERT INTO manifest VALUES (?, ?, ?)").run(
        3,
        "snap-v3-20261202",
        "2026-12-02T00:00:00Z",
      );
      const insertWork = db.prepare(
        "INSERT INTO works VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      insertWork.run(
        "w-1",
        "Harem Chronicles",
        JSON.stringify(["Hikayat Harem"]),
        JSON.stringify(["Aoi Writer"]),
        "manhwa",
        "ongoing",
        "safe",
        0,
        JSON.stringify(["Action", "Harem"]),
        "Official verified synopsis.",
        "UNVERIFIED SCRAPED DESCRIPTION MUST NEVER LEAK",
        950,
      );
      insertWork.run(
        "w-2",
        "Unknown Taxonomy Work",
        JSON.stringify([]),
        JSON.stringify([]),
        "manga",
        "completed",
        "safe",
        0,
        null, // NULL genres => undefined (Q13 unknown!)
        null,
        "UNVERIFIED SCRAPED DESCRIPTION 2",
        500,
      );
      insertWork.run(
        "w-3",
        "Adult Only Work",
        JSON.stringify([]),
        JSON.stringify([]),
        "manhwa",
        "ongoing",
        "erotica",
        1,
        JSON.stringify(["Romance"]),
        null,
        "UNVERIFIED ADULT BLURB",
        999,
      );

      const insertBinding = db.prepare(
        "INSERT INTO source_bindings VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      insertBinding.run(
        "b-1",
        "w-1",
        "komiku-ii",
        "k-100",
        "CONFIRMED",
        "id",
        1,
        "https://cdn.example/1.jpg",
        "Ch. 55",
        "2026-12-02T00:00:00Z",
      );
      insertBinding.run(
        "b-2",
        "w-2",
        "komiku-ii",
        "k-200",
        "HIGH_CONFIDENCE",
        "id",
        1,
        "https://cdn.example/2.jpg",
        "Ch. 12",
        "2026-12-01T00:00:00Z",
      );
      db.prepare("INSERT INTO source_status VALUES (?, ?, ?)").run("komiku-ii", "degraded", 1);
      db.close();

      vi.stubEnv("YOMIRRA_CATALOG_V3_PATH", dbPath);
      const index = new CatalogIndex();
      const status = await index.getStatus();
      expect(status).toEqual({
        available: true,
        reason: "ok",
        source: "sqlite-v3",
        snapshotId: "snap-v3-20261202",
      });

      // Safe mode + excludedGenres: ["Harem"] must exclude BOTH w-1 (has Harem) AND w-2 (NULL genres)
      const excludeHarem = await index.query({ excludedGenres: ["Harem"] });
      expect(excludeHarem.available).toBe(true);
      if (excludeHarem.available) {
        expect(excludeHarem.result.totalMatched).toBe(0);
        expect(excludeHarem.result.emptyReason).toBe("unknown-taxonomy-excluded");
        expect(excludeHarem.result.degradedSources).toEqual(["komiku-ii"]);
        expect(excludeHarem.result.facets.genres.map((g) => g.id)).toEqual(["action", "harem"]);
      }

      // Include Harem matches w-1 and strips unverified `description`
      const includeHarem = await index.query({ genres: ["Harem"] });
      expect(includeHarem.available).toBe(true);
      if (includeHarem.available) {
        expect(includeHarem.result.items).toHaveLength(1);
        const item = includeHarem.result.items[0];
        expect(item.workId).toBe("w-1");
        expect(item.synopsisVerified).toBe("Official verified synopsis.");
        expect("description" in item).toBe(false);
        expect(item.bindingConfidence).toBe("CONFIRMED");
      }

      index.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("supports bounded indexed lookup when catalog exceeds maxScanWorks", async () => {
    const dir = await mkdtemp(join(tmpdir(), "yomirra-v3-lookup-"));
    try {
      const dbPath = join(dir, "catalog-lookup.sqlite");
      const { DatabaseSync } = getSqlite();
      const db = new DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE manifest (schema_version INTEGER NOT NULL);
        INSERT INTO manifest VALUES (3);
        CREATE TABLE works (
          work_id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          content_rating TEXT NOT NULL,
          is_nsfw INTEGER NOT NULL DEFAULT 0,
          genres_json TEXT
        );
        CREATE TABLE lookup (
          key TEXT NOT NULL,
          work_id TEXT NOT NULL,
          PRIMARY KEY (key, work_id)
        );
      `);
      const insWork = db.prepare("INSERT INTO works VALUES (?, ?, 'safe', 0, ?)");
      const insKey = db.prepare("INSERT INTO lookup VALUES (?, ?)");
      for (let i = 1; i <= 10; i++) {
        const wid = `w-${i}`;
        const title = i === 10 ? "Target Needle" : `Filler ${i}`;
        insWork.run(wid, title, JSON.stringify(["Action"]));
        insKey.run(`title:${title.toLowerCase()}`, wid);
      }
      db.close();

      // With maxScanWorks=3, unindexed full scan wouldn't reach row 10, but indexed lookup finds Target Needle!
      const res = await queryCatalogIndex(
        { q: "Target Needle" },
        { dbPath, maxScanWorks: 3 },
      );
      expect(res.available).toBe(true);
      if (res.available) {
        expect(res.result.items.map((i) => i.workId)).toEqual(["w-10"]);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("supports injected snapshotProvider and strips unverified description from snapshots", async () => {
    const rawWorkWithDescription = {
      workId: "w-mem",
      title: "Injected Work",
      aliases: [],
      authors: ["Author"],
      contentRating: "safe" as const,
      isNsfw: false,
      genres: ["Comedy"],
      synopsisVerified: "Verified summary",
      description: "RAW UNVERIFIED TEXT",
    };

    const res = await queryCatalogIndex(
      { q: "Injected" },
      {
        snapshotProvider: async () => ({
          snapshotId: "mem-1",
          works: [rawWorkWithDescription],
          bindings: [],
        }),
      },
    );

    expect(res.available).toBe(true);
    if (res.available) {
      expect(res.source).toBe("snapshot-provider");
      expect(res.result.items).toHaveLength(1);
      expect("description" in res.result.items[0]).toBe(false);
      expect(res.result.items[0].synopsisVerified).toBe("Verified summary");
    }

    const failedProvider = await queryCatalogIndex(
      {},
      {
        snapshotProvider: () => {
          throw new Error("boom");
        },
      },
    );
    expect(failedProvider).toEqual({ available: false, reason: "provider-error" });
  });

  it("reads databases produced by canonical schema-v3 / incremental-sync (coverage_manifest + work_taxonomy + taxonomy_known)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "yomirra-v3-sync-"));
    try {
      const dbPath = join(dir, "sync-v3.sqlite");
      const db = openCatalogV3Database(dbPath);
      const plan = planIncrementalSync(
        [
          {
            work: {
              workId: "mb:101",
              externalId: 101,
              title: "Canonical Harem Adventure",
              aliases: ["Petualangan Harem"],
              authors: ["Taro"],
              format: "manga",
              status: "ongoing",
              contentRating: "safe",
              verifiedFirstPartyDescription: false,
              description: "Unverified description must be blocked",
              coverUrl: "https://cdn.example/101.jpg",
              popularScore: 888,
              taxonomyKnown: true,
            },
            bindings: [
              {
                sourceId: "komiku-ii",
                sourceMangaId: "k-101",
                confidence: "CONFIRMED",
                isAvailable: true,
              },
            ],
            taxonomyTerms: [
              { termId: "action", label: "Action", category: "genre" },
              { termId: "harem", label: "Harem", category: "genre" },
            ],
          },
          {
            work: {
              workId: "mb:102",
              externalId: 102,
              title: "Unknown Taxonomy Series",
              format: "manhwa",
              status: "ongoing",
              contentRating: "safe",
              verifiedFirstPartyDescription: true,
              description: "Verified first-party synopsis",
              popularScore: 444,
              taxonomyKnown: false,
            },
            bindings: [
              {
                sourceId: "komiku-ii",
                sourceMangaId: "k-102",
                confidence: "HIGH_CONFIDENCE",
                isAvailable: true,
              },
            ],
          },
        ],
        { maxWorks: 10, maxRowWrites: 100, maxChapters: 50 },
      );

      applyIncrementalSyncBatch(db, plan, { snapshotId: "snap-sync-1" });
      db.close();

      const res = await queryCatalogIndex(
        { genres: ["Harem"] },
        { dbPath },
      );
      expect(res.available).toBe(true);
      if (res.available) {
        expect(res.snapshotId).toBe("snap-sync-1");
        expect(res.result.items.map((i) => i.workId)).toEqual(["mb:101"]);
        expect(res.result.items[0].synopsisVerified).toBeUndefined();
        expect(res.result.items[0].primaryBinding?.coverUrl).toBe("https://cdn.example/101.jpg");
        expect(res.result.facets.genres.map((g) => g.id)).toEqual(["action", "harem"]);
      }

      // Unknown taxonomy_known=0 work must NOT leak through -Harem!
      const excluded = await queryCatalogIndex(
        { excludedGenres: ["Harem"] },
        { dbPath },
      );
      expect(excluded.available).toBe(true);
      if (excluded.available) {
        expect(excluded.result.totalMatched).toBe(0);
        expect(excluded.result.emptyReason).toBe("unknown-taxonomy-excluded");
      }

      // Verified synopsis passes through on mb:102
      const verified = await queryCatalogIndex(
        { q: "Unknown Taxonomy Series" },
        { dbPath },
      );
      expect(verified.available).toBe(true);
      if (verified.available) {
        expect(verified.result.items[0].synopsisVerified).toBe("Verified first-party synopsis");
        expect(verified.result.items[0].genres).toBeUndefined();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("CatalogIndex (turso-v3 HTTP /v2/pipeline provider)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetCatalogPointerForTests();
  });

  const tursoSlot = {
    origin: "http://127.0.0.1:8088",
    token: "ro-loopback-test-token",
    snapshot: "a".repeat(64),
  };

  it("supports indexed lookup prefix query, taxonomy, Q13 unknown genres, and source_bindings over mocked /v2/pipeline", async () => {
    const db = openCatalogV3Database(":memory:");
    try {
      db.exec(`
        ALTER TABLE works ADD COLUMN description TEXT;
        CREATE TABLE lookup (
          key TEXT NOT NULL,
          work_id TEXT NOT NULL,
          PRIMARY KEY (key, work_id)
        );
      `);

      const plan = planIncrementalSync(
        [
          {
            work: {
              workId: "mb:1",
              externalId: 1,
              title: "Solo Leveling Chronicles",
              aliases: ["Na Honjaman Level Up"],
              authors: ["Chugong"],
              format: "manhwa",
              status: "completed",
              contentRating: "safe",
              verifiedFirstPartyDescription: false,
              popularScore: 980,
              taxonomyKnown: true,
            },
            bindings: [
              {
                sourceId: "komiku-ii",
                sourceMangaId: "k-solo",
                confidence: "CONFIRMED",
                isAvailable: true,
              },
              {
                sourceId: "mangadex",
                sourceMangaId: "md-solo",
                confidence: "HIGH_CONFIDENCE",
                isAvailable: true,
              },
            ],
            taxonomyTerms: [
              { termId: "genre:action", label: "Action", category: "genre" },
              { termId: "genre:fantasy", label: "Fantasy", category: "genre" },
            ],
          },
          {
            work: {
              workId: "mb:2",
              externalId: 2,
              title: "Harem Chronicle",
              authors: ["Harem Author"],
              format: "manga",
              status: "ongoing",
              contentRating: "safe",
              popularScore: 900,
              taxonomyKnown: true,
            },
            bindings: [
              {
                sourceId: "komiku-ii",
                sourceMangaId: "k-harem",
                confidence: "HIGH_CONFIDENCE",
                isAvailable: true,
              },
            ],
            taxonomyTerms: [
              { termId: "genre:action", label: "Action", category: "genre" },
              { termId: "genre:harem", label: "Harem", category: "genre" },
            ],
          },
          {
            work: {
              workId: "mb:3",
              externalId: 3,
              title: "Unknown Taxonomy Mystery",
              authors: ["Mystery Author"],
              format: "manga",
              status: "ongoing",
              contentRating: "safe",
              verifiedFirstPartyDescription: true,
              description: "Verified publisher synopsis for Q13 work.",
              popularScore: 850,
              taxonomyKnown: false,
            },
            bindings: [
              {
                sourceId: "mangadex",
                sourceMangaId: "md-mystery",
                confidence: "CONFIRMED",
                isAvailable: true,
              },
            ],
          },
          {
            work: {
              workId: "mb:4",
              externalId: 4,
              title: "Filler Action One",
              format: "manga",
              status: "ongoing",
              contentRating: "safe",
              popularScore: 200,
              taxonomyKnown: true,
            },
            taxonomyTerms: [{ termId: "genre:action", label: "Action", category: "genre" }],
          },
          {
            work: {
              workId: "mb:5",
              externalId: 5,
              title: "Filler Action Two",
              format: "manhua",
              status: "ongoing",
              contentRating: "safe",
              popularScore: 100,
              taxonomyKnown: true,
            },
            taxonomyTerms: [{ termId: "genre:action", label: "Action", category: "genre" }],
          },
        ],
        { maxWorks: 10, maxRowWrites: 100, maxChapters: 20 },
      );

      applyIncrementalSyncBatch(db, plan, { snapshotId: tursoSlot.snapshot });
      db.prepare("UPDATE works SET description = ? WHERE work_id = ?").run(
        "UNPROVEN RAW DESCRIPTION MUST NEVER LEAK",
        "mb:1",
      );
      const insLookup = db.prepare("INSERT INTO lookup (key, work_id) VALUES (?, ?)");
      insLookup.run("title:solo leveling chronicles", "mb:1");
      insLookup.run("title:na honjaman level up", "mb:1");
      insLookup.run("author:chugong", "mb:1");
      insLookup.run("title:harem chronicle", "mb:2");
      insLookup.run("title:unknown taxonomy mystery", "mb:3");
      insLookup.run("title:filler action one", "mb:4");
      insLookup.run("title:filler action two", "mb:5");

      const { mockFetch, capturedSql, capturedCalls } = createMockHranaFetch(db);
      vi.stubGlobal("fetch", mockFetch);

      // 1. Indexed lookup query (maxScanWorks=2 < totalWorks=5 triggers lookup prefix path)
      const index = new CatalogIndex({ tursoSlot, maxScanWorks: 2 });
      const searchRes = await index.queryAsync({ q: "Solo" });
      expect(searchRes.available).toBe(true);
      if (searchRes.available) {
        expect(searchRes.source).toBe("turso-v3");
        expect(searchRes.snapshotId).toBe(tursoSlot.snapshot);
        expect(searchRes.result.items).toHaveLength(1);
        const item = searchRes.result.items[0];
        expect(item.workId).toBe("mb:1");
        expect(item.bindingConfidence).toBe("CONFIRMED");
        expect(item.primaryBinding?.sourceId).toBe("komiku-ii");
        expect(item.bindings.map((b) => b.confidence)).toEqual(["CONFIRMED", "HIGH_CONFIDENCE"]);
        expect(item.genres).toEqual(["Action", "Fantasy"]);
        expect("description" in item).toBe(false);
      }

      expect(capturedSql.some((sql) => sql.includes('FROM "lookup" WHERE'))).toBe(true);
      expect(capturedSql.some((sql) => /\bdescription\b/i.test(sql))).toBe(false);
      expect(capturedCalls[0]?.url).toBe("http://127.0.0.1:8088/v2/pipeline");
      expect(capturedCalls[0]?.init?.method).toBe("POST");
      expect(capturedCalls[0]?.init?.redirect).toBe("error");
      expect(capturedCalls[0]?.init?.cache).toBe("no-store");
      expect((capturedCalls[0]?.init?.headers as Record<string, string>)?.Authorization).toBe(
        `Bearer ${tursoSlot.token}`,
      );

      // 2. Taxonomy filter + exclude (must exclude mb:2 Harem AND mb:3 Q13 unknown taxonomy)
      const taxIndex = new CatalogIndex({ tursoSlot });
      const filteredRes = await taxIndex.queryAsync({
        genres: ["Action"],
        excludedGenres: ["Harem"],
      });
      expect(filteredRes.available).toBe(true);
      if (filteredRes.available) {
        expect(filteredRes.source).toBe("turso-v3");
        expect(filteredRes.result.items.map((i) => i.workId)).toEqual(["mb:1", "mb:4", "mb:5"]);
        expect(filteredRes.result.facets.genres.map((g) => g.id)).toContain("harem");
      }

      // 3. Q13 unknown taxonomy verification via lookup + exclude
      const q13Lookup = await index.queryAsync({ q: "Unknown Taxonomy" });
      expect(q13Lookup.available).toBe(true);
      if (q13Lookup.available) {
        expect(q13Lookup.result.items).toHaveLength(1);
        expect(q13Lookup.result.items[0].genres).toBeUndefined();
        expect(q13Lookup.result.items[0].synopsisVerified).toBe(
          "Verified publisher synopsis for Q13 work.",
        );
      }

      const q13Excluded = await index.queryAsync({
        q: "Unknown Taxonomy",
        excludedGenres: ["Harem"],
      });
      expect(q13Excluded.available).toBe(true);
      if (q13Excluded.available) {
        expect(q13Excluded.result.totalMatched).toBe(0);
        expect(q13Excluded.result.emptyReason).toBe("unknown-taxonomy-excluded");
      }
    } finally {
      db.close();
    }
  });

  it("rejects schema_version: 2 over /v2/pipeline cleanly", async () => {
    const { DatabaseSync } = getSqlite();
    const v2Db = new DatabaseSync(":memory:");
    try {
      v2Db.exec("CREATE TABLE manifest (schema_version INTEGER NOT NULL); INSERT INTO manifest VALUES (2);");
      const { mockFetch } = createMockHranaFetch(v2Db);
      vi.stubGlobal("fetch", mockFetch);

      const res = await queryCatalogIndex({}, { tursoSlot });
      expect(res).toEqual({ available: false, reason: "unsupported-schema-version" });
    } finally {
      v2Db.close();
    }
  });

  it("fails closed on empty 0-table remote response", async () => {
    const { DatabaseSync } = getSqlite();
    const emptyDb = new DatabaseSync(":memory:");
    try {
      const { mockFetch } = createMockHranaFetch(emptyDb);
      vi.stubGlobal("fetch", mockFetch);

      const res = await queryCatalogIndex({}, { tursoSlot });
      expect(res).toEqual({ available: false, reason: "unsupported-schema-version" });
    } finally {
      emptyDb.close();
    }
  });

  it("fails closed and cancels body when /v2/pipeline response exceeds 2 MiB byte limit", async () => {
    let cancelled = false;
    let chunksSent = 0;
    const chunk = new Uint8Array(512 * 1024).fill(65);
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (chunksSent < 20) {
          chunksSent += 1;
          controller.enqueue(chunk);
        } else {
          controller.close();
        }
      },
      cancel() {
        cancelled = true;
      },
    });
    const mockFetch = vi.fn(async () => new Response(stream, { status: 200 }));
    vi.stubGlobal("fetch", mockFetch);

    const res = await queryCatalogIndex({}, { tursoSlot });
    expect(res).toEqual({ available: false, reason: "provider-error" });
    expect(cancelled).toBe(true);
    expect(chunksSent).toBeLessThan(10);
  });

  it("enforces reserveCatalogRequest() admission when using env-configured Turso slot", async () => {
    const db = openCatalogV3Database(":memory:");
    try {
      const plan = planIncrementalSync(
        [
          {
            work: {
              workId: "mb:77",
              externalId: 77,
              title: "Configured Slot Work",
              format: "manga",
              contentRating: "safe",
              taxonomyKnown: true,
            },
            taxonomyTerms: [{ termId: "genre:action", label: "Action", category: "genre" }],
          },
        ],
        { maxWorks: 5, maxRowWrites: 20, maxChapters: 5 },
      );
      applyIncrementalSyncBatch(db, plan, { snapshotId: "b".repeat(64) });

      vi.stubEnv("YOMIRRA_MANGABAKA_METADATA", "permitted");
      vi.stubEnv("YOMIRRA_TURSO_FREE_CONFIRMED", "yes");
      vi.stubEnv("YOMIRRA_TURSO_POINTER_ENABLED", "");
      vi.stubEnv("YOMIRRA_TURSO_URL", "libsql://configured-v3.turso.io");
      vi.stubEnv("YOMIRRA_TURSO_READ_TOKEN", fixtureTursoJwt());
      vi.stubEnv("YOMIRRA_TURSO_SNAPSHOT", "b".repeat(64));
      delete process.env.YOMIRRA_CATALOG_V3_PATH;

      const { mockFetch, capturedCalls } = createMockHranaFetch(db);
      vi.stubGlobal("fetch", mockFetch);

      const reserveSpy = vi.spyOn(catalogBudget, "reserveCatalogRequest").mockResolvedValueOnce(false);
      const denied = await queryCatalogIndex({});
      expect(denied).toEqual({ available: false, reason: "provider-error" });
      expect(reserveSpy).toHaveBeenCalledTimes(1);
      expect(capturedCalls).toHaveLength(0);

      reserveSpy.mockResolvedValueOnce(true);
      const allowed = await queryCatalogIndex({});
      expect(allowed.available).toBe(true);
      if (allowed.available) {
        expect(allowed.source).toBe("turso-v3");
        expect(allowed.result.items.map((i) => i.workId)).toEqual(["mb:77"]);
      }
      expect(capturedCalls[0]?.url).toBe("https://configured-v3.turso.io/v2/pipeline");
    } finally {
      db.close();
    }
  });
});
