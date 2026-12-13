// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  runCatalogQuery,
  type CatalogQueryRequest,
  type CatalogSnapshot,
  type CatalogSourceBinding,
  type CatalogWorkRecord,
} from "@/shared/catalog/catalog-query-engine";
import { normalizeTitle } from "@/shared/lib/title-matcher";
import { CatalogIndex, queryCatalogIndex } from "../catalog-index";
import { buildFtsFuzzyMatchExpr, clearDiscoveredSchemaCacheForTests } from "../indexed-query";
import {
  applyV3FtsIndex,
  applyV3Schema,
  computeAsciiCharMasks,
  migrateV3Schema,
  SCHEMA_V3_VERSION,
} from "../schema-v3.mjs";

type BuiltinSqlite = {
  DatabaseSync: new (path: string, opts?: { readOnly?: boolean }) => {
    exec(sql: string): void;
    prepare(sql: string): {
      run(...params: unknown[]): void;
      all(...params: unknown[]): Array<Record<string, unknown>>;
      get(...params: unknown[]): Record<string, unknown> | undefined;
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

function encodeHranaCell(val: unknown): Record<string, unknown> {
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

function decodeHranaArg(arg: { type?: string; value?: unknown; base64?: string }): unknown {
  if (!arg || arg.type === "null") return null;
  if (arg.type === "integer") return Number(arg.value);
  if (arg.type === "float") return Number(arg.value);
  if (arg.type === "blob" && typeof arg.base64 === "string") {
    return Buffer.from(arg.base64, "base64");
  }
  return typeof arg.value === "string" ? arg.value : String(arg.value ?? "");
}

interface LoopbackHranaStats {
  requestCount: number;
  maxRowsReturnedInSingleStatement: number;
  totalRowsReturned: number;
  capturedSql: string[];
  reset(): void;
}

async function startLoopbackHranaServer(dbPath: string): Promise<{
  origin: string;
  token: string;
  stats: LoopbackHranaStats;
  close(): Promise<void>;
}> {
  const { DatabaseSync } = getSqlite();
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const token = "loopback-ro-qa-cont-02-token";
  const stats: LoopbackHranaStats = {
    requestCount: 0,
    maxRowsReturnedInSingleStatement: 0,
    totalRowsReturned: 0,
    capturedSql: [],
    reset() {
      this.requestCount = 0;
      this.maxRowsReturnedInSingleStatement = 0;
      this.totalRowsReturned = 0;
      this.capturedSql = [];
    },
  };

  const server = http.createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/v2/pipeline") {
      res.writeHead(404).end();
      return;
    }
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401).end();
      return;
    }
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      stats.requestCount += 1;
      try {
        const parsed = JSON.parse(body) as {
          requests: Array<{
            type: string;
            stmt?: {
              sql: string;
              args?: Array<{ type?: string; value?: unknown; base64?: string }>;
            };
          }>;
        };
        const results = parsed.requests.map((entry) => {
          if (entry.type === "close") {
            return { type: "ok", response: { type: "close" } };
          }
          const sql = entry.stmt?.sql ?? "";
          stats.capturedSql.push(sql);
          const args = (entry.stmt?.args ?? []).map(decodeHranaArg);
          const rows = db.prepare(sql).all(...args);
          stats.totalRowsReturned += rows.length;
          if (rows.length > stats.maxRowsReturnedInSingleStatement) {
            stats.maxRowsReturnedInSingleStatement = rows.length;
          }
          const colNames = rows.length > 0 ? Object.keys(rows[0]) : [];
          return {
            type: "ok",
            response: {
              type: "execute",
              result: {
                cols: colNames.map((name) => ({ name, decltype: null })),
                rows: rows.map((r) => colNames.map((name) => encodeHranaCell(r[name]))),
                rows_read: rows.length,
                rows_written: 0,
              },
            },
          };
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ results }));
      } catch (err) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: String(err) }));
      }
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to bind loopback Hrana server");
  }

  return {
    origin: `http://127.0.0.1:${addr.port}`,
    token,
    stats,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    },
  };
}

/**
 * Builds a rich 640-work canonical v3 fixture (plus matching in-memory CatalogSnapshot oracle)
 * with high-rank works, substring/alias/author text hits, tied scores, Q13 unknown-taxonomy rows,
 * NSFW works, and unavailable/degraded sources deliberately placed beyond row #550 (outside old 250/500 caps).
 */
function buildLargeV3Fixture(dbPath: string): CatalogSnapshot {
  const { DatabaseSync } = getSqlite();
  const db = new DatabaseSync(dbPath);
  const snapshotId = "snap-qa-cont-02-large";

  applyV3Schema(db, { withIndexes: true, foreignKeys: true });
  db.exec(`
    CREATE TABLE IF NOT EXISTS source_status (
      source_id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      degraded INTEGER NOT NULL DEFAULT 0
    );
  `);

  const terms = [
    { id: "genre:action", label: "Action", category: "genre" },
    { id: "genre:fantasy", label: "Fantasy", category: "genre" },
    { id: "genre:comedy", label: "Comedy", category: "genre" },
    { id: "genre:romance", label: "Romance", category: "genre" },
    { id: "genre:harem", label: "Harem", category: "genre" },
    { id: "genre:mystery", label: "Mystery", category: "genre" },
    { id: "theme:isekai", label: "Isekai", category: "theme" },
  ];
  const insTerm = db.prepare(
    "INSERT INTO taxonomy_terms (term_id, label, category, aliases_json) VALUES (?, ?, ?, '[]')",
  );
  for (const t of terms) {
    insTerm.run(t.id, t.label, t.category);
  }

  const sourceStatus: Record<string, { status: string; degraded: boolean }> = {
    "komiku-ii": { status: "online", degraded: false },
    mangadex: { status: "online", degraded: false },
    westmanga: { status: "degraded", degraded: true },
    shinigami: { status: "unavailable", degraded: true },
  };
  const insStatus = db.prepare("INSERT INTO source_status (source_id, status, degraded) VALUES (?, ?, ?)");
  for (const [sid, st] of Object.entries(sourceStatus)) {
    insStatus.run(sid, st.status, st.degraded ? 1 : 0);
  }

  const insWork = db.prepare(`
    INSERT INTO works (
      work_id, provider, external_id, title, normalized_title, search_text_json,
      aliases_json, authors_json, format, status, content_rating,
      is_nsfw, synopsis_verified, cover_url, popular_score,
      chapter_count, latest_chapter_num, latest_chapter_at,
      taxonomy_known, updated_at, snapshot_id
    ) VALUES (?, 'mangabaka', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insTax = db.prepare(
    "INSERT INTO work_taxonomy (work_id, term_id, source_provenance) VALUES (?, ?, 'canonical')",
  );
  const insBind = db.prepare(`
    INSERT INTO source_bindings (
      binding_id, work_id, source_id, source_manga_id,
      confidence, title_match_score, last_synced_at, is_available
    ) VALUES (?, ?, ?, ?, ?, 1.0, ?, ?)
  `);

  const works: CatalogWorkRecord[] = [];
  const bindings: CatalogSourceBinding[] = [];

  const addRecord = (spec: {
    workId: string;
    externalId: number;
    title: string;
    aliases?: string[];
    authors?: string[];
    format: string;
    status: string;
    contentRating: CatalogWorkRecord["contentRating"];
    isNsfw?: boolean;
    synopsisVerified?: string;
    coverUrl?: string;
    popularScore: number;
    chapterCount?: number;
    latestChapterNum?: number;
    latestChapterAt?: string;
    taxonomyKnown: boolean;
    termIds?: string[];
    bindings?: Array<{
      bindingId: string;
      sourceId: string;
      sourceMangaId: string;
      confidence: CatalogSourceBinding["confidence"];
      isAvailable: boolean;
      updatedAt: string;
    }>;
  }) => {
    const aliases = spec.aliases ?? [];
    const authors = spec.authors ?? ["Fixture Author"];
    const isNsfw = spec.isNsfw ?? spec.contentRating !== "safe";
    const coverUrl = spec.coverUrl ?? `https://cdn.example/${spec.externalId}.jpg`;
    const chapterCount = spec.chapterCount ?? 10;
    const latestChapterNum = spec.latestChapterNum ?? 10;
    const updatedAt = spec.latestChapterAt ?? "2026-11-01T00:00:00.000Z";

    insWork.run(
      spec.workId,
      spec.externalId,
      spec.title,
      normalizeTitle(spec.title),
      JSON.stringify({ title: [normalizeTitle(spec.title)], aliases: aliases.map(normalizeTitle), authors: authors.map(normalizeTitle) })
        .replace("celestial", String.raw`\u0063elestial`),
      JSON.stringify(aliases),
      JSON.stringify(authors),
      spec.format,
      spec.status,
      spec.contentRating,
      isNsfw ? 1 : 0,
      spec.synopsisVerified ?? null,
      coverUrl,
      spec.popularScore,
      chapterCount,
      latestChapterNum,
      spec.latestChapterAt ?? null,
      spec.taxonomyKnown ? 1 : 0,
      updatedAt,
      snapshotId,
    );

    const genreLabels: string[] = [];
    for (const termId of spec.termIds ?? []) {
      insTax.run(spec.workId, termId);
      const term = terms.find((t) => t.id === termId);
      if (term) genreLabels.push(term.label);
    }

    const workRecord: CatalogWorkRecord = {
      workId: spec.workId,
      title: spec.title,
      aliases,
      authors,
      format: spec.format,
      status: spec.status,
      contentRating: spec.contentRating,
      isNsfw,
      ...(spec.taxonomyKnown ? { genres: genreLabels } : {}),
      ...(spec.synopsisVerified ? { synopsisVerified: spec.synopsisVerified } : {}),
      popularScore: spec.popularScore,
      ...(spec.latestChapterAt ? { latestChapterAt: spec.latestChapterAt } : {}),
      chapterCount,
    };
    works.push(workRecord);

    for (const b of spec.bindings ?? []) {
      insBind.run(
        b.bindingId,
        spec.workId,
        b.sourceId,
        b.sourceMangaId,
        b.confidence,
        b.updatedAt,
        b.isAvailable ? 1 : 0,
      );
      bindings.push({
        bindingId: b.bindingId,
        workId: spec.workId,
        sourceId: b.sourceId,
        sourceMangaId: b.sourceMangaId,
        confidence: b.confidence,
        isAvailable: b.isAvailable,
        coverUrl,
        latestChapterLabel: `Ch. ${latestChapterNum}`,
        updatedAt: b.updatedAt,
      });
    }
  };

  db.exec("BEGIN");

  // 1..540: Base filler enriched works (moderate popular_score 50..350)
  for (let i = 1; i <= 540; i++) {
    const pad = String(i).padStart(4, "0");
    const format = i % 3 === 0 ? "manhwa" : i % 3 === 1 ? "manga" : "manhua";
    const status = i % 4 === 0 ? "completed" : "ongoing";
    const isHarem = i % 5 === 0;
    const isUnknownTax = i % 18 === 0; // 30 unknown-taxonomy rows sprinkled in base
    const termIds = isUnknownTax
      ? []
      : isHarem
        ? ["genre:action", "genre:harem"]
        : i % 2 === 0
          ? ["genre:action", "genre:fantasy"]
          : ["genre:comedy", "genre:romance"];
    const sourceId = i % 4 === 0 ? "mangadex" : i % 7 === 0 ? "westmanga" : "komiku-ii";
    const ts = new Date(Date.UTC(2026, 9, 1, 0, i, 0)).toISOString();
    addRecord({
      workId: `mb:${pad}`,
      externalId: i,
      title: `Archive Series ${pad}`,
      aliases: i % 20 === 0 ? [`Alt Archive ${pad}`] : [],
      authors: [`Author ${i % 15}`],
      format,
      status,
      contentRating: "safe",
      popularScore: 50 + (i % 300),
      latestChapterAt: ts,
      taxonomyKnown: !isUnknownTax,
      termIds,
      bindings: [
        {
          bindingId: `b:${pad}`,
          sourceId,
          sourceMangaId: `sm-${pad}`,
          confidence: i % 3 === 0 ? "CONFIRMED" : "HIGH_CONFIDENCE",
          isAvailable: true,
          updatedAt: ts,
        },
      ],
    });
  }

  // 541..560: 20 works with IDENTICAL popular_score = 777 to test multi-page deterministic ties
  // Deliberately varying bindingQuality (CONFIRMED > HIGH_CONFIDENCE > UNVERIFIED > none), latestChapterAt, workId
  for (let t = 1; t <= 20; t++) {
    const id = 540 + t;
    const pad = String(id).padStart(4, "0");
    const conf: CatalogSourceBinding["confidence"] =
      t % 3 === 1 ? "CONFIRMED" : t % 3 === 2 ? "HIGH_CONFIDENCE" : "UNVERIFIED";
    const ts = new Date(Date.UTC(2026, 10, 15, t % 5, 0, 0)).toISOString();
    addRecord({
      workId: `mb:${pad}`,
      externalId: id,
      title: `Tie Breaker Series ${pad}`,
      format: "manhwa",
      status: "ongoing",
      contentRating: "safe",
      popularScore: 777,
      latestChapterAt: ts,
      taxonomyKnown: true,
      termIds: ["genre:action", "genre:fantasy"],
      bindings:
        t === 20
          ? []
          : [
              {
                bindingId: `b:${pad}`,
                sourceId: "komiku-ii",
                sourceMangaId: `tie-${pad}`,
                confidence: conf,
                isAvailable: t !== 19,
                updatedAt: ts,
              },
            ],
    });
  }

  // 561..600: Additional rows OUTSIDE old 500 cap — high-rank hits, text matches, Q13 traps, NSFW traps, unavailable works
  // #561: Highest-rank safe Action+Fantasy work outside old 500 cap
  addRecord({
    workId: "mb:0561",
    externalId: 561,
    title: "Apex Sovereign Outside Cap",
    aliases: ["Penguasa Puncak"],
    authors: ["Satoshi Apex"],
    format: "manhwa",
    status: "ongoing",
    contentRating: "safe",
    synopsisVerified: "Verified apex synopsis outside old 500 limit.",
    popularScore: 9999,
    latestChapterAt: "2026-12-03T06:00:00.000Z",
    taxonomyKnown: true,
    termIds: ["genre:action", "genre:fantasy", "theme:isekai"],
    bindings: [
      {
        bindingId: "b:0561-k",
        sourceId: "komiku-ii",
        sourceMangaId: "k-561",
        confidence: "CONFIRMED",
        isAvailable: true,
        updatedAt: "2026-12-03T06:00:00.000Z",
      },
      {
        bindingId: "b:0561-md",
        sourceId: "mangadex",
        sourceMangaId: "md-561",
        confidence: "HIGH_CONFIDENCE",
        isAvailable: true,
        updatedAt: "2026-12-03T05:00:00.000Z",
      },
    ],
  });

  // #562: High-rank Harem work outside old 500 cap (must be excluded by -Harem!)
  addRecord({
    workId: "mb:0562",
    externalId: 562,
    title: "Forbidden Harem Emperor",
    format: "manhwa",
    status: "ongoing",
    contentRating: "safe",
    popularScore: 9950,
    latestChapterAt: "2026-12-03T05:30:00.000Z",
    taxonomyKnown: true,
    termIds: ["genre:action", "genre:fantasy", "genre:harem"],
    bindings: [
      {
        bindingId: "b:0562",
        sourceId: "komiku-ii",
        sourceMangaId: "k-562",
        confidence: "CONFIRMED",
        isAvailable: true,
        updatedAt: "2026-12-03T05:30:00.000Z",
      },
    ],
  });

  // #563: High-rank Q13 unknown-taxonomy work outside old 500 cap (MUST NOT leak through -Harem!)
  addRecord({
    workId: "mb:0563",
    externalId: 563,
    title: "Enigma Unknown Taxonomy Outside Cap",
    format: "manhwa",
    status: "ongoing",
    contentRating: "safe",
    popularScore: 9980,
    latestChapterAt: "2026-12-03T05:45:00.000Z",
    taxonomyKnown: false,
    termIds: [],
    bindings: [
      {
        bindingId: "b:0563",
        sourceId: "komiku-ii",
        sourceMangaId: "k-563",
        confidence: "CONFIRMED",
        isAvailable: true,
        updatedAt: "2026-12-03T05:45:00.000Z",
      },
    ],
  });

  // #564: Q13 known-empty taxonomy work (`taxonomy_known=1`, zero work_taxonomy rows) — MUST pass -Harem!
  addRecord({
    workId: "mb:0564",
    externalId: 564,
    title: "Verified Empty Genres Work",
    format: "manga",
    status: "completed",
    contentRating: "safe",
    popularScore: 9920,
    latestChapterAt: "2026-12-03T04:00:00.000Z",
    taxonomyKnown: true,
    termIds: [],
    bindings: [
      {
        bindingId: "b:0564",
        sourceId: "mangadex",
        sourceMangaId: "md-564",
        confidence: "CONFIRMED",
        isAvailable: true,
        updatedAt: "2026-12-03T04:00:00.000Z",
      },
    ],
  });

  // #565: Substring title match + alias + author match outside old 500 cap
  addRecord({
    workId: "mb:0565",
    externalId: 565,
    title: "Chronicles of the Astral Starweaver",
    aliases: ["Bintang Penenun Langit", "Célestial—Needle"],
    authors: ["Kurogane Haruto"],
    format: "manga",
    status: "ongoing",
    contentRating: "safe",
    popularScore: 9910,
    latestChapterAt: "2026-12-03T03:00:00.000Z",
    taxonomyKnown: true,
    termIds: ["genre:mystery", "genre:fantasy"],
    bindings: [
      {
        bindingId: "b:0565",
        sourceId: "mangadex",
        sourceMangaId: "md-565",
        confidence: "CONFIRMED",
        isAvailable: true,
        updatedAt: "2026-12-03T03:00:00.000Z",
      },
    ],
  });

  // #566: High-score NSFW adult work outside old 500 cap (MUST stay hidden in safe mode!)
  addRecord({
    workId: "mb:0566",
    externalId: 566,
    title: "Astral Starweaver Adult Edition",
    format: "manhwa",
    status: "ongoing",
    contentRating: "erotica",
    isNsfw: true,
    popularScore: 50000,
    latestChapterAt: "2026-12-03T07:00:00.000Z",
    taxonomyKnown: true,
    termIds: ["genre:action", "genre:fantasy"],
    bindings: [
      {
        bindingId: "b:0566",
        sourceId: "mangadex",
        sourceMangaId: "md-566",
        confidence: "CONFIRMED",
        isAvailable: true,
        updatedAt: "2026-12-03T07:00:00.000Z",
      },
    ],
  });

  // #567: Unavailable high-rank work (shinigami is down) — preserved in Q6 Cari (onlyAvailable=false), filtered in onlyAvailable=true
  addRecord({
    workId: "mb:0567",
    externalId: 567,
    title: "Offline Starweaver Legend",
    format: "manhwa",
    status: "ongoing",
    contentRating: "safe",
    popularScore: 9970,
    latestChapterAt: "2026-12-03T06:30:00.000Z",
    taxonomyKnown: true,
    termIds: ["genre:action", "genre:fantasy"],
    bindings: [
      {
        bindingId: "b:0567",
        sourceId: "shinigami",
        sourceMangaId: "sh-567",
        confidence: "CONFIRMED",
        isAvailable: true,
        updatedAt: "2026-12-03T06:30:00.000Z",
      },
    ],
  });

  // #568..640: More safe enriched rows so total is 640 (>500)
  for (let i = 568; i <= 640; i++) {
    const pad = String(i).padStart(4, "0");
    const ts = new Date(Date.UTC(2026, 8, 1, 0, i - 560, 0)).toISOString();
    addRecord({
      workId: `mb:${pad}`,
      externalId: i,
      title: `Tail Catalog Work ${pad}`,
      format: i % 2 === 0 ? "manhwa" : "manga",
      status: "ongoing",
      contentRating: "safe",
      popularScore: 20 + (i % 30),
      latestChapterAt: ts,
      taxonomyKnown: true,
      termIds: ["genre:action"],
      bindings: [
        {
          bindingId: `b:${pad}`,
          sourceId: "komiku-ii",
          sourceMangaId: `k-${pad}`,
          confidence: "HIGH_CONFIDENCE",
          isAvailable: true,
          updatedAt: ts,
        },
      ],
    });
  }

  // Insert coverage_manifest
  db.prepare(`
    INSERT INTO coverage_manifest (
      snapshot_id, schema_version, created_at, source_sha256,
      license, provider, works_count, bindings_count, chapters_count,
      taxonomy_known_count, verified_synopsis_count, notes
    ) VALUES (?, ?, '2026-12-03T00:00:00.000Z', NULL, 'CC-BY-NC-SA-4.0', 'mangabaka', ?, ?, 0, ?, 1, 'QA-CONT-02 fixture')
  `).run(
    snapshotId,
    SCHEMA_V3_VERSION,
    works.length,
    bindings.length,
    works.filter((w) => Array.isArray(w.genres)).length,
  );

  db.exec("COMMIT");
  db.exec("ANALYZE;");
  db.close();

  return {
    snapshotId,
    works,
    bindings,
    sourceStatus,
  };
}

describe("QA-CONT-02: Indexed DB execution over full logical snapshot (>500 rows, local SQLite & loopback Hrana)", () => {
  let dir: string;
  let dbPath: string;
  let oracleSnapshot: CatalogSnapshot;
  let hranaServer: Awaited<ReturnType<typeof startLoopbackHranaServer>>;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "yomirra-qa-cont-02-"));
    dbPath = join(dir, "large-v3.sqlite");
    oracleSnapshot = buildLargeV3Fixture(dbPath);
    hranaServer = await startLoopbackHranaServer(dbPath);
  });

  afterAll(async () => {
    await hranaServer?.close();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  async function runAcrossAllProviders(request: CatalogQueryRequest) {
    const oracle = runCatalogQuery(oracleSnapshot, request);
    hranaServer.stats.reset();

    const localIndex = new CatalogIndex({ dbPath, maxScanWorks: 50 });
    const tursoIndex = new CatalogIndex({
      tursoSlot: {
        origin: hranaServer.origin,
        token: hranaServer.token,
        snapshot: oracleSnapshot.snapshotId,
      },
      maxScanWorks: 50,
    });

    const localRes = await localIndex.query(request);
    const tursoRes = await tursoIndex.query(request);

    expect(localRes.available).toBe(true);
    expect(tursoRes.available).toBe(true);
    if (!localRes.available || !tursoRes.available) {
      throw new Error("Expected both sqlite-v3 and turso-v3 to succeed");
    }

    return {
      oracle,
      local: localRes.result,
      turso: tursoRes.result,
      hranaStats: {
        requestCount: hranaServer.stats.requestCount,
        maxRowsReturnedInSingleStatement: hranaServer.stats.maxRowsReturnedInSingleStatement,
        totalRowsReturned: hranaServer.stats.totalRowsReturned,
        capturedSql: [...hranaServer.stats.capturedSql],
      },
    };
  }

  it("rejects a hosted slot whose manifest differs from the activation pointer", async () => {
    const index = new CatalogIndex({ tursoSlot: {
      origin: hranaServer.origin,
      token: hranaServer.token,
      snapshot: "f".repeat(64),
    } });
    await expect(index.query({ page: 2 })).resolves.toMatchObject({ available: false, reason: "provider-error" });
    await expect(index.getStatus()).resolves.toMatchObject({ available: false });
  });

  it("queries only allowlisted pilot tables and rejects legacy snapshot loading", async () => {
    const namespace = "yv3pilot_0123456789ab_b_";
    const path = join(dir, "preview-pilot.sqlite");
    const snapshot = buildLargeV3Fixture(path);
    const { DatabaseSync } = getSqlite();
    const db = new DatabaseSync(path);
    for (const table of ["works", "chapters", "work_taxonomy", "taxonomy_terms", "source_bindings", "coverage_manifest"]) {
      db.exec(`ALTER TABLE ${table} RENAME TO ${namespace}${table}`);
    }
    db.exec(`CREATE TABLE ${namespace}lookup(key TEXT, work_id TEXT)`);
    db.close();
    const server = await startLoopbackHranaServer(path);
    try {
      const index = new CatalogIndex({ tursoSlot: { origin: server.origin, token: server.token,
        snapshot: snapshot.snapshotId, namespace } });
      await expect(index.loadAsync()).resolves.toMatchObject({ available: false, reason: "not-configured" });
      await expect(index.getStatus()).resolves.toMatchObject({ available: true, snapshotId: snapshot.snapshotId });
      const request = { q: "Starweaver", pageSize: 5 };
      const actual = await index.query(request);
      if (!actual.available) throw new Error(`Pilot query failed: ${actual.reason}`);
      const expected = runCatalogQuery(snapshot, request);
      expect(actual.result.items.map((work) => work.workId)).toEqual(expected.items.map((work) => work.workId));
      expect(actual.result.facets).toEqual(expected.facets);
      expect(server.stats.capturedSql.some((sql) => /"(?:works|lookup)"/.test(sql))).toBe(false);
    } finally {
      await server.close();
    }
  });

  it("finds high-rank works outside old 250/500 scan limits, computes full counts & facets before pagination, and matches local SQLite + loopback Hrana + oracle", async () => {
    const { oracle, local, turso, hranaStats } = await runAcrossAllProviders({
      genres: ["Action", "Fantasy"],
      excludedGenres: ["Harem"],
      formats: ["manhwa"],
      onlyAvailable: true,
      sort: "popular",
      page: 1,
      pageSize: 10,
    });

    // High-rank row #561 (outside old 250/500 limits) MUST be #1!
    expect(oracle.items[0].workId).toBe("mb:0561");
    expect(local.items.map((i) => i.workId)).toEqual(oracle.items.map((i) => i.workId));
    expect(turso.items.map((i) => i.workId)).toEqual(oracle.items.map((i) => i.workId));

    // Exact totalMatched across ALL 640 rows (not truncated!)
    expect(local.totalMatched).toBe(oracle.totalMatched);
    expect(turso.totalMatched).toBe(oracle.totalMatched);
    expect(local.hasNextPage).toBe(oracle.hasNextPage);
    expect(turso.hasNextPage).toBe(oracle.hasNextPage);

    // Exact coverage facets computed over full base-scoped snapshot BEFORE taxonomy filters & pagination
    expect(local.facets).toEqual(oracle.facets);
    expect(turso.facets).toEqual(oracle.facets);
    // Harem must remain visible in base-scoped facets even though excluded from matched items
    expect(turso.facets.genres.find((g) => g.id === "harem")?.count).toBeGreaterThan(50);

    // Q13 & policy guards: no Harem (#562), no unknown-taxonomy (#563), no NSFW (#566), no unavailable (#567)
    const ids = turso.items.map((i) => i.workId);
    expect(ids).not.toContain("mb:0562");
    expect(ids).not.toContain("mb:0563");
    expect(ids).not.toContain("mb:0566");
    expect(ids).not.toContain("mb:0567");
    expect(turso.degradedSources).toEqual(["shinigami", "westmanga"]);

    // Bounded Hrana transfer: never loads all 640 works over the wire!
    expect(hranaStats.maxRowsReturnedInSingleStatement).toBeLessThan(150);
    expect(hranaStats.totalRowsReturned).toBeLessThan(300);
    expect(hranaStats.capturedSql.some((sql) => /\bdescription\b/i.test(sql))).toBe(false);
  });

  // The test builds 10,001 matches and queries both SQLite and loopback Hrana, including historical schemas.
  it("ranks and paginates broad exact matches past the fuzzy budget on unbound snapshots", { timeout: 30_000 }, async () => {
    const broadPath = join(dir, "broad-v3.sqlite");
    buildLargeV3Fixture(broadPath);
    const { DatabaseSync } = getSqlite();
    const db = new DatabaseSync(broadPath);
    db.exec(`
      DELETE FROM source_bindings;
      WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM seq WHERE n < 10001)
      INSERT INTO works (work_id, provider, title, normalized_title, search_text_json,
        aliases_json, authors_json, format, status, content_rating, is_nsfw, updated_at, snapshot_id)
      SELECT printf('broad:%05d', n), 'fixture',
        CASE WHEN n = 10001 THEN 'XX' ELSE 'Orchard xx' END,
        CASE WHEN n = 10001 THEN 'xx' ELSE 'orchard xx' END,
        CASE WHEN n = 10001 THEN '{"title":["xx"],"aliases":[],"authors":[]}'
          ELSE '{"title":["orchard xx"],"aliases":[],"authors":[]}' END,
        '[]', '[]', 'manga', 'unknown', 'safe', 0, '2026-11-01', (SELECT snapshot_id FROM coverage_manifest)
      FROM seq
    `);
    db.exec(`UPDATE works SET aliases_json = '["Ω"]',
      search_text_json = json_set(search_text_json, '$.aliases', json('["ω"]'))
      WHERE work_id IN ('broad:00001', 'broad:00002', 'broad:00003', 'broad:10001')`);
    db.exec("UPDATE coverage_manifest SET works_count = (SELECT COUNT(*) FROM works)");
    db.close();
    const local = new CatalogIndex({ dbPath: broadPath });
    const server = await startLoopbackHranaServer(broadPath);
    try {
      const hosted = new CatalogIndex({
        tursoSlot: { origin: server.origin, token: server.token, snapshot: oracleSnapshot.snapshotId },
      });
      for (const index of [local, hosted]) {
        const first = await index.query({ q: "xx", pageSize: 3 });
        const second = await index.query({ q: "xx", page: 2, pageSize: 3 });
        if (!first.available || !second.available) throw new Error("Expected both catalog pages");
        expect(first.result.items.map((row) => row.workId)).toEqual(["broad:10001", "broad:00001", "broad:00002"]);
        expect(second.result.totalMatched).toBe(10001);
        expect(second.result.items.map((row) => row.workId)).toEqual(["broad:00003", "broad:00004", "broad:00005"]);
        expect(second.result.facets).toEqual(first.result.facets);
        expect(second.result.facets.formats).toContainEqual({ id: "manga", label: "Manga", count: 10001 });
        const singleLetter = await index.query({ q: "Ω", page: 2, pageSize: 2 });
        if (!singleLetter.available) throw new Error("Expected single-letter catalog page");
        expect(singleLetter.result.totalMatched).toBe(4);
        expect(singleLetter.result.items.map((row) => row.workId)).toEqual(["broad:00003", "broad:10001"]);
        expect(singleLetter.result.facets.formats).toEqual([{ id: "manga", label: "Manga", count: 4 }]);
        const author = await index.query({ q: "author", pageSize: 3 });
        expect(author.available).toBe(true);
        if (author.available) {
          expect(author.result.totalMatched).toBe(runCatalogQuery(oracleSnapshot, { q: "author" }).totalMatched);
        }
      }
      expect(server.stats.capturedSql.some((sql) => sql.includes("WITH ranked AS MATERIALIZED"))).toBe(true);
      expect(server.stats.capturedSql.some((sql) => sql.includes("ROW_NUMBER() OVER"))).toBe(true);
      const nullable = new DatabaseSync(broadPath);
      nullable.exec("UPDATE works SET work_id = NULL WHERE work_id = 'broad:10001'");
      nullable.close();
      server.stats.reset();
      const historicalShape = await hosted.query({ q: "xx", page: 2, pageSize: 3 });
      if (!historicalShape.available) throw new Error("Expected nullable historical catalog to remain queryable");
      expect(historicalShape.result.totalMatched).toBe(10001);
      expect(historicalShape.result.items.map((row) => row.workId)).toEqual(["broad:00003", "broad:00004", "broad:00005"]);
      expect(server.stats.capturedSql.some((sql) => sql.includes("WITH ranked AS MATERIALIZED"))).toBe(false);
      const nullableSingleLetter = await hosted.query({ q: "Ω", page: 2, pageSize: 2 });
      if (!nullableSingleLetter.available) throw new Error("Expected nullable single-letter catalog page");
      expect(nullableSingleLetter.result.totalMatched).toBe(4);
      expect(nullableSingleLetter.result.items.map((row) => row.workId)).toEqual(["broad:00002", "broad:00003"]);
      expect(server.stats.capturedSql.some((sql) => sql.includes("ROW_NUMBER() OVER"))).toBe(false);
    } finally {
      await server.close();
    }
    const historical = new DatabaseSync(broadPath);
    historical.exec("UPDATE works SET search_text_json = NULL");
    historical.close();
    await expect(local.getStatus()).resolves.toMatchObject({ available: false, reason: "unsupported-schema-version" });
  });

  it("finds substring title, alias, and author text matches outside old 250/500 limits while enforcing safe-mode", async () => {
    // Substring match ("Starweaver") hits #565 (safe) and #567 (safe unavailable) while hiding #566 (erotica)!
    const sub = await runAcrossAllProviders({
      q: "Starweaver",
      onlyAvailable: false,
      sort: "relevance",
      page: 1,
      pageSize: 10,
    });
    expect(sub.local.items.map((i) => i.workId)).toEqual(sub.oracle.items.map((i) => i.workId));
    expect(sub.turso.items.map((i) => i.workId)).toEqual(sub.oracle.items.map((i) => i.workId));
    expect(sub.turso.items.map((i) => i.workId)).toContain("mb:0565");
    expect(sub.turso.items.map((i) => i.workId)).toContain("mb:0567");
    expect(sub.turso.items.map((i) => i.workId)).not.toContain("mb:0566");
    expect(sub.turso.totalMatched).toBe(2);
    expect(sub.turso.facets).toEqual(sub.oracle.facets);

    // Alias match ("Celestial Needle") outside old limit
    const alias = await runAcrossAllProviders({ q: "Celestial Needle" });
    expect(alias.local.items.map((i) => i.workId)).toEqual(["mb:0565"]);
    expect(alias.turso.items.map((i) => i.workId)).toEqual(["mb:0565"]);

    // Author match ("Kurogane Haruto") outside old limit
    const author = await runAcrossAllProviders({ q: "Kurogane Haruto" });
    expect(author.local.items.map((i) => i.workId)).toEqual(["mb:0565"]);
    expect(author.turso.items.map((i) => i.workId)).toEqual(["mb:0565"]);

    const fuzzy = await runAcrossAllProviders({ q: "Celestial Neadle", sort: "relevance" });
    expect(fuzzy.oracle.items.map((i) => i.workId)).toEqual(["mb:0565"]);
    for (const actual of [fuzzy.local, fuzzy.turso]) {
      expect(actual.items.map(({ workId, relevanceScore }) => ({ workId, relevanceScore }))).toEqual(
        fuzzy.oracle.items.map(({ workId, relevanceScore }) => ({ workId, relevanceScore })),
      );
      expect(actual.totalMatched).toBe(fuzzy.oracle.totalMatched);
      expect(actual.facets).toEqual(fuzzy.oracle.facets);
    }
    const combinedExcludes = await runAcrossAllProviders({
      excludedGenres: ["Mystery", "Fantasy"], genreExcludeMode: "and", q: "Celestial Neadle",
    });
    expect(combinedExcludes.oracle.totalMatched).toBe(0);
    expect(combinedExcludes.local.totalMatched).toBe(0);
    expect(combinedExcludes.turso.facets).toEqual(combinedExcludes.oracle.facets);
    const reorderedAlias = await runAcrossAllProviders({ q: "Langit Bintang" });
    expect(reorderedAlias.local.items.map((i) => i.workId)).toEqual(["mb:0565"]);
    expect(reorderedAlias.turso.items.map((i) => i.workId)).toEqual(["mb:0565"]);
  });

  it("enforces strict Q13 exclusion of absent/incomplete taxonomy on exclusions while preserving known-empty genres", async () => {
    const res = await runAcrossAllProviders({
      excludedGenres: ["Harem"],
      sort: "popular",
      page: 1,
      pageSize: 20,
    });

    expect(res.local.totalMatched).toBe(res.oracle.totalMatched);
    expect(res.turso.totalMatched).toBe(res.oracle.totalMatched);
    expect(res.local.items.map((i) => i.workId)).toEqual(res.oracle.items.map((i) => i.workId));
    expect(res.turso.items.map((i) => i.workId)).toEqual(res.oracle.items.map((i) => i.workId));
    expect(res.local.facets).toEqual(res.oracle.facets);
    expect(res.turso.facets).toEqual(res.oracle.facets);

    // #563 (taxonomy_known=0, popular_score=9980) MUST NOT leak!
    expect(res.turso.items.some((i) => i.workId === "mb:0563")).toBe(false);
    // #562 (Harem, popular_score=9950) MUST NOT leak!
    expect(res.turso.items.some((i) => i.workId === "mb:0562")).toBe(false);
    // #564 (taxonomy_known=1, empty genres [], popular_score=9920) MUST be included!
    expect(res.turso.items.some((i) => i.workId === "mb:0564")).toBe(true);
    // #561 (Action+Fantasy, popular_score=9999) MUST be #1!
    expect(res.turso.items[0].workId).toBe("mb:0561");
  });

  it("maintains multi-page stable ordering across tied popular_score rows without duplicates or drift", async () => {
    // Filter to the 20 tied works (all manhwa, Action+Fantasy, popular_score=777, plus #561 & #567 above them)
    const pages = await Promise.all(
      [1, 2, 3, 4].map((page) =>
        runAcrossAllProviders({
          genres: ["Action", "Fantasy"],
          excludedGenres: ["Harem"],
          formats: ["manhwa"],
          sort: "popular",
          page,
          pageSize: 7,
        }),
      ),
    );

    const seenLocal = new Set<string>();
    const seenTurso = new Set<string>();
    for (const p of pages) {
      expect(p.local.items.map((i) => i.workId)).toEqual(p.oracle.items.map((i) => i.workId));
      expect(p.turso.items.map((i) => i.workId)).toEqual(p.oracle.items.map((i) => i.workId));
      expect(p.local.totalMatched).toBe(p.oracle.totalMatched);
      expect(p.turso.totalMatched).toBe(p.oracle.totalMatched);
      // Facets stay identical across all pages (computed before pagination!)
      expect(p.local.facets).toEqual(pages[0].oracle.facets);
      expect(p.turso.facets).toEqual(pages[0].oracle.facets);

      for (const item of p.local.items) {
        expect(seenLocal.has(item.workId)).toBe(false);
        seenLocal.add(item.workId);
      }
      for (const item of p.turso.items) {
        expect(seenTurso.has(item.workId)).toBe(false);
        seenTurso.add(item.workId);
      }
    }

    // All 4 pages combined must contain 28 distinct works (no overlap/omission across tie boundaries)
    expect(seenLocal.size).toBe(28);
    expect(seenTurso.size).toBe(28);
  });

  it("preserves Q6 jelajah preferAvailable ordering, latest sort, and title sort across full >500 snapshot", async () => {
    // Q6 Jelajah: available works come before unavailable #567 even though #567 has popular_score=9970
    const jelajah = await runAcrossAllProviders({
      surface: "jelajah",
      sort: "popular",
      page: 1,
      pageSize: 10,
    });
    expect(jelajah.local.items.map((i) => i.workId)).toEqual(jelajah.oracle.items.map((i) => i.workId));
    expect(jelajah.turso.items.map((i) => i.workId)).toEqual(jelajah.oracle.items.map((i) => i.workId));
    expect(jelajah.turso.items[0].workId).toBe("mb:0561");
    expect(jelajah.turso.items.some((i) => i.workId === "mb:0567")).toBe(false);

    // Q6 Cari (onlyAvailable=false, preferAvailable=false): unavailable #567 ranks #3 by popular_score!
    const cari = await runAcrossAllProviders({
      surface: "cari",
      onlyAvailable: false,
      sort: "popular",
      page: 1,
      pageSize: 5,
    });
    expect(cari.local.items.map((i) => i.workId)).toEqual(cari.oracle.items.map((i) => i.workId));
    expect(cari.turso.items.map((i) => i.workId)).toEqual(cari.oracle.items.map((i) => i.workId));
    expect(cari.turso.items.some((i) => i.workId === "mb:0567" && i.isAvailable === false)).toBe(true);

    // Latest sort across full snapshot
    const latest = await runAcrossAllProviders({
      sort: "latest",
      onlyAvailable: true,
      page: 1,
      pageSize: 10,
    });
    expect(latest.local.items.map((i) => i.workId)).toEqual(latest.oracle.items.map((i) => i.workId));
    expect(latest.turso.items.map((i) => i.workId)).toEqual(latest.oracle.items.map((i) => i.workId));

    // Title sort across full snapshot (including page 2)
    const titleP2 = await runAcrossAllProviders({
      sort: "title",
      page: 2,
      pageSize: 15,
    });
    expect(titleP2.local.items.map((i) => i.workId)).toEqual(titleP2.oracle.items.map((i) => i.workId));
    expect(titleP2.turso.items.map((i) => i.workId)).toEqual(titleP2.oracle.items.map((i) => i.workId));
  });

  it("fails closed when a historical schema lacks required indexed columns instead of returning unsafe or incorrect results", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "yomirra-hist-failclosed-"));
    try {
      const { DatabaseSync } = getSqlite();

      // Historical v3 DB with blob-only payload lacking extracted content_rating / format / taxonomy columns
      const blobOnlyPath = join(tempDir, "blob-only-v3.sqlite");
      const blobDb = new DatabaseSync(blobOnlyPath);
      blobDb.exec(`
        CREATE TABLE manifest (schema_version INTEGER NOT NULL, snapshot_id TEXT NOT NULL);
        INSERT INTO manifest VALUES (3, 'snap-blob-only');
        CREATE TABLE works (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          payload TEXT NOT NULL
        );
      `);
      blobDb
        .prepare("INSERT INTO works VALUES (?, ?, ?)")
        .run("w-1", "Hidden Adult Work", JSON.stringify({ contentRating: "erotica", isNsfw: true }));
      blobDb.close();

      const res = await queryCatalogIndex({}, { dbPath: blobOnlyPath });
      expect(res).toEqual({ available: false, reason: "unsupported-schema-version" });

      // Historical v3 DB missing both content_rating and is_nsfw must fail closed under safe mode
      const noRatingPath = join(tempDir, "no-rating-v3.sqlite");
      const noRatingDb = new DatabaseSync(noRatingPath);
      noRatingDb.exec(`
        CREATE TABLE manifest (schema_version INTEGER NOT NULL, snapshot_id TEXT NOT NULL);
        INSERT INTO manifest VALUES (3, 'snap-no-rating');
        CREATE TABLE works (
          work_id TEXT PRIMARY KEY,
          title TEXT NOT NULL
        );
        INSERT INTO works VALUES ('w-1', 'Unrated Work');
      `);
      noRatingDb.close();

      const noRatingRes = await queryCatalogIndex({}, { dbPath: noRatingPath });
      expect(noRatingRes).toEqual({ available: false, reason: "unsupported-schema-version" });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("preserves emptyReason semantics, genreMode='or', negated genres, adult unlock, and deep pagination (>250 offset) identically across SQLite and loopback Hrana", async () => {
    // Q13 unknown-taxonomy-excluded on #563
    const q13Empty = await runAcrossAllProviders({
      q: "Enigma Unknown Taxonomy",
      excludedGenres: ["Harem"],
    });
    expect(q13Empty.local.totalMatched).toBe(0);
    expect(q13Empty.turso.totalMatched).toBe(0);
    expect(q13Empty.local.emptyReason).toBe("unknown-taxonomy-excluded");
    expect(q13Empty.turso.emptyReason).toBe("unknown-taxonomy-excluded");

    const request = { q: "Celestial Needle", excludedGenres: ["Harem"], pageSize: 1 };
    const first = await runAcrossAllProviders(request);
    const pastEnd = await runAcrossAllProviders({ ...request, page: 2 });
    expect(first.turso.items.map(({ workId }) => workId)).toEqual(["mb:0565"]);
    for (const page of [pastEnd.local, pastEnd.turso]) {
      expect(page.totalMatched).toBe(1);
      expect(page.items).toEqual([]);
      expect(page.facets).toEqual(first.turso.facets);
    }

    // Adult-restricted on #566 in safe mode
    const adultEmpty = await runAcrossAllProviders({
      q: "Astral Starweaver Adult Edition",
      hideNsfw: true,
    });
    expect(adultEmpty.local.totalMatched).toBe(0);
    expect(adultEmpty.turso.totalMatched).toBe(0);
    expect(adultEmpty.local.emptyReason).toBe("adult-restricted");
    expect(adultEmpty.turso.emptyReason).toBe("adult-restricted");

    // Explicit verified adult unlock returns #566 (#1 by popular_score=50000)
    const adultUnlocked = await runAcrossAllProviders({
      hideNsfw: false,
      sort: "popular",
      page: 1,
      pageSize: 5,
    });
    expect(adultUnlocked.local.items.map((i) => i.workId)).toEqual(
      adultUnlocked.oracle.items.map((i) => i.workId),
    );
    expect(adultUnlocked.turso.items.map((i) => i.workId)).toEqual(
      adultUnlocked.oracle.items.map((i) => i.workId),
    );
    expect(adultUnlocked.turso.items[0].workId).toBe("mb:0566");

    // Sources unavailable on shinigami when onlyAvailable=true
    const unavailEmpty = await runAcrossAllProviders({
      sources: ["shinigami"],
      onlyAvailable: true,
    });
    expect(unavailEmpty.local.totalMatched).toBe(0);
    expect(unavailEmpty.turso.totalMatched).toBe(0);
    expect(unavailEmpty.local.emptyReason).toBe("sources-unavailable");
    expect(unavailEmpty.turso.emptyReason).toBe("sources-unavailable");

    // genreMode='or' + negated genre syntax ("-Harem" inside genres)
    const orNegated = await runAcrossAllProviders({
      genres: ["Mystery", "Isekai", "-Harem"],
      genreMode: "or",
      sort: "popular",
      page: 1,
      pageSize: 10,
    });
    expect(orNegated.local.items.map((i) => i.workId)).toEqual(
      orNegated.oracle.items.map((i) => i.workId),
    );
    expect(orNegated.turso.items.map((i) => i.workId)).toEqual(
      orNegated.oracle.items.map((i) => i.workId),
    );
    expect(orNegated.turso.items.map((i) => i.workId)).toEqual(["mb:0561", "mb:0565"]);

    // Deep pagination past old Turso 250-row cap (page 12, pageSize 24 => offset 264)
    const deepPage = await runAcrossAllProviders({
      sort: "popular",
      page: 12,
      pageSize: 24,
    });
    expect(deepPage.local.items).toHaveLength(24);
    expect(deepPage.turso.items).toHaveLength(24);
    expect(deepPage.local.items.map((i) => i.workId)).toEqual(
      deepPage.oracle.items.map((i) => i.workId),
    );
    expect(deepPage.turso.items.map((i) => i.workId)).toEqual(
      deepPage.oracle.items.map((i) => i.workId),
    );
    expect(deepPage.turso.totalMatched).toBe(deepPage.oracle.totalMatched);
    expect(deepPage.turso.facets).toEqual(deepPage.oracle.facets);
  });

  it("migrates a historical v3 schema additively and idempotently via migrateV3Schema while preserving fail-closed defaults", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "yomirra-migrate-v3-"));
    try {
      const histPath = join(tempDir, "historical-v3.sqlite");
      const { DatabaseSync } = getSqlite();
      const db = new DatabaseSync(histPath);
      db.exec(`
        CREATE TABLE coverage_manifest (
          snapshot_id TEXT PRIMARY KEY,
          schema_version INTEGER NOT NULL,
          created_at TEXT NOT NULL
        );
        INSERT INTO coverage_manifest VALUES ('snap-hist-1', 3, '2026-11-01T00:00:00Z');
        CREATE TABLE works (
          work_id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          format TEXT NOT NULL,
          status TEXT NOT NULL,
          content_rating TEXT NOT NULL,
          is_nsfw INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE taxonomy_terms (
          term_id TEXT PRIMARY KEY,
          label TEXT NOT NULL,
          category TEXT NOT NULL,
          aliases_json TEXT NOT NULL
        );
        CREATE TABLE work_taxonomy (
          work_id TEXT NOT NULL,
          term_id TEXT NOT NULL,
          PRIMARY KEY(work_id, term_id)
        ) WITHOUT ROWID;
        INSERT INTO works VALUES ('mb:1', 'Historical Safe Title', 'manhwa', 'ongoing', 'safe', 0);
        INSERT INTO works VALUES ('mb:2', 'Historical Unknown Tax', 'manga', 'completed', 'safe', 0);
        INSERT INTO taxonomy_terms VALUES ('genre:action', 'Action', 'genre', '[]');
        INSERT INTO work_taxonomy VALUES ('mb:1', 'genre:action');
      `);

      const first = migrateV3Schema(db);
      expect(first.addedColumns).toContain("works.normalized_title");
      expect(first.addedColumns).toContain("works.taxonomy_known");
      expect(first.addedColumns).toContain("works.popular_score");
      expect(first.addedColumns).toContain("works.latest_chapter_at");
      expect(first.backfilledTitles).toBe(2);
      expect(first.createdIndexes).toEqual(
        expect.arrayContaining([
          "idx_works_safe_popular",
          "idx_works_safe_latest",
          "idx_works_safe_title",
          "idx_works_safe_facets",
          "idx_works_normalized_title",
          "idx_work_taxonomy_term_work",
        ]),
      );

      // Idempotent second run changes nothing
      const second = migrateV3Schema(db);
      expect(second).toEqual({
        addedColumns: [],
        backfilledTitles: 0,
        createdIndexes: [],
      });

      // Mark mb:1 taxonomy known while leaving mb:2 at fail-closed default taxonomy_known=0
      db.prepare("UPDATE works SET taxonomy_known = 1, popular_score = 500 WHERE work_id = ?").run(
        "mb:1",
      );
      db.close();

      // Verify migrated DB serves full indexed queries and enforces Q13 fail-closed default on mb:2
      const res = await queryCatalogIndex({ excludedGenres: ["Harem"] }, { dbPath: histPath });
      expect(res.available).toBe(true);
      if (res.available) {
        expect(res.result.items.map((i) => i.workId)).toEqual(["mb:1"]);
        expect(res.result.totalMatched).toBe(1);
      }

      const search = await queryCatalogIndex({ q: "Historical Safe" }, { dbPath: histPath });
      expect(search.available).toBe(true);
      if (search.available) {
        expect(search.result.items.map((i) => i.workId)).toEqual(["mb:1"]);
      }
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("uses covering indexes in SQLite EXPLAIN QUERY PLAN for core v3 browse, facet, taxonomy, and source predicates", () => {
    const { DatabaseSync } = getSqlite();
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const planText = (sql: string) =>
        db
          .prepare(`EXPLAIN QUERY PLAN ${sql}`)
          .all()
          .map((r) => String(r.detail))
          .join(" | ");

      expect(
        planText(
          `SELECT w."format" AS val, COUNT(*) AS cnt FROM "works" w WHERE w."is_nsfw" = 0 AND w."content_rating" COLLATE NOCASE = 'safe' GROUP BY w."format"`,
        ),
      ).toContain("idx_works_safe_facets");

      expect(
        planText(
          `SELECT w."work_id" FROM "works" w WHERE w."is_nsfw" = 0 AND w."content_rating" COLLATE NOCASE = 'safe' ORDER BY w."popular_score" DESC, w."work_id" ASC LIMIT 24`,
        ),
      ).toContain("idx_works_safe_popular");

      expect(
        planText(
          `SELECT w."work_id" FROM "works" w WHERE w."is_nsfw" = 0 AND w."content_rating" COLLATE NOCASE = 'safe' ORDER BY w."latest_chapter_at" DESC, w."popular_score" DESC, w."work_id" ASC LIMIT 24`,
        ),
      ).toContain("idx_works_safe_latest");

      expect(
        planText(
          `SELECT w."work_id" FROM "works" w WHERE w."is_nsfw" = 0 AND w."content_rating" COLLATE NOCASE = 'safe' ORDER BY w."title" COLLATE NOCASE ASC, w."popular_score" DESC, w."work_id" ASC LIMIT 24`,
        ),
      ).toContain("idx_works_safe_title");

      expect(
        planText(
          `SELECT COUNT(*) FROM "works" w WHERE w."is_nsfw" = 0 AND w."content_rating" COLLATE NOCASE = 'safe' AND w."taxonomy_known" = 1 AND EXISTS (SELECT 1 FROM "work_taxonomy" wt WHERE wt.work_id = w."work_id" AND wt.term_id IN ('genre:action')) AND NOT EXISTS (SELECT 1 FROM "work_taxonomy" wt WHERE wt.work_id = w."work_id" AND wt.term_id IN ('genre:harem'))`,
        ),
      ).toContain("idx_work_taxonomy_term_work");

      expect(
        planText(
          `SELECT w."work_id" FROM "works" w WHERE w."is_nsfw" = 0 AND w."content_rating" COLLATE NOCASE = 'safe' AND EXISTS (SELECT 1 FROM "source_bindings" b WHERE b."work_id" = w."work_id" AND b."source_id" COLLATE NOCASE IN ('komiku-ii') AND b."is_available" = 1) LIMIT 24`,
        ),
      ).toMatch(/idx_source_bindings_(?:source_avail_work|work_avail_conf)/);
    } finally {
      db.close();
    }
  });

  it("computes 36-bit BigInt ASCII masks (including bit 35 for '9'), FTS5 fuzzy witness covers, and internal workIds hydration parity", async () => {
    const masksNine = computeAsciiCharMasks("9", ["Az09"], []);
    // '9' maps to bit 26 + 9 = 35 (2^35 = 34359738368, outside 32-bit signed int)
    expect(masksNine.exact1CharMask).toBe(2 ** 35);
    expect(masksNine.asciiCharMask).toBe(2 ** 0 + 2 ** 25 + 2 ** 26 + 2 ** 35);

    // 1-edit and 2-edit fuzzy witness covers preserve exact FTS5 trigram matches
    const oneEditExpr = buildFtsFuzzyMatchExpr(Array.from("solo levling"), "solo levling".length, 1);
    expect(oneEditExpr).toContain("AND");
    const twoEditExpr = buildFtsFuzzyMatchExpr(
      Array.from("solo leveling manhwa"),
      "solo leveling manhwa".length,
      2,
    );
    expect(twoEditExpr).toContain("AND");

    // Verify applyV3FtsIndex enables FTS5 trigram fuzzy prefilter without breaking mutations
    const ftsDir = await mkdtemp(join(tmpdir(), "yomirra-fts-unit-"));
    const ftsPath = join(ftsDir, "fts.sqlite");
    try {
      const { DatabaseSync } = getSqlite();
      const ftsDb = new DatabaseSync(ftsPath);
      try {
        applyV3Schema(ftsDb);
        ftsDb
          .prepare(
            `INSERT INTO works (work_id, provider, title, normalized_title, norm_aliases_flat, norm_authors_flat, aliases_json, authors_json, format, status, content_rating, is_nsfw, popular_score, taxonomy_known, ascii_char_mask, exact_1char_mask, search_text_json, updated_at, snapshot_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            "mb:solo",
            "mangabaka",
            "Solo Leveling",
            "solo leveling",
            "\x1fna honjaman level up\x1f",
            "\x1fchugong\x1f",
            JSON.stringify(["Na Honjaman Level Up"]),
            JSON.stringify(["Chugong"]),
            "manhwa",
            "completed",
            "safe",
            0,
            999,
            1,
            computeAsciiCharMasks("Solo Leveling", ["Na Honjaman Level Up"], ["Chugong"]).asciiCharMask,
            0,
            JSON.stringify({
              title: ["solo leveling"],
              aliases: ["na honjaman level up"],
              authors: ["chugong"],
            }),
            "2026-12-04T00:00:00Z",
            "test-fts-snap",
          );
        applyV3FtsIndex(ftsDb);
        const hits = ftsDb
          .prepare(`SELECT rowid FROM "works_fts" WHERE "works_fts" MATCH ?`)
          .all(oneEditExpr!) as Array<{ rowid: number }>;
        expect(hits.length).toBeGreaterThan(0);
      } finally {
        ftsDb.close();
      }
    } finally {
      await rm(ftsDir, { recursive: true, force: true });
    }

    // Verify internal `workIds` hydration filter enforces safe-mode and Q13 parity
    const safeKnown = oracleSnapshot.works.find(
      (w) =>
        !w.isNsfw &&
        w.contentRating === "safe" &&
        Array.isArray(w.genres) &&
        !w.genres.some((g) => g.toLowerCase() === "harem"),
    )!;
    const nsfwWork = oracleSnapshot.works.find((w) => w.isNsfw)!;
    const unknownTaxWork = oracleSnapshot.works.find(
      (w) => !w.isNsfw && w.contentRating === "safe" && w.genres === undefined,
    )!;
    expect(safeKnown).toBeDefined();
    expect(nsfwWork).toBeDefined();
    expect(unknownTaxWork).toBeDefined();

    const targetIds = [safeKnown.workId, nsfwWork.workId, unknownTaxWork.workId];
    const req: CatalogQueryRequest = {
      workIds: targetIds,
      excludedGenres: ["harem"],
      hideNsfw: true,
    };
    const [indexedRes, hranaRes] = await Promise.all([
      queryCatalogIndex(req, { dbPath }),
      queryCatalogIndex(req, {
        tursoSlot: {
          origin: hranaServer.origin,
          token: hranaServer.token,
          snapshot: oracleSnapshot.snapshotId,
        },
      }),
    ]);
    const oracleRes = runCatalogQuery(oracleSnapshot, req);

    expect(indexedRes.available).toBe(true);
    expect(hranaRes.available).toBe(true);
    if (indexedRes.available && hranaRes.available) {
      expect(indexedRes.result.items.map((i) => i.workId)).toEqual([safeKnown.workId]);
      expect(indexedRes.result.items.map((i) => i.workId)).toEqual(
        oracleRes.items.map((i) => i.workId),
      );
      expect(hranaRes.result.items.map((i) => i.workId)).toEqual(
        oracleRes.items.map((i) => i.workId),
      );
    }

    // Empty workIds fails closed to 0 items
    const emptyRes = await queryCatalogIndex({ workIds: ["   "] }, { dbPath });
    expect(emptyRes.available).toBe(true);
    if (emptyRes.available) {
      expect(emptyRes.result.totalMatched).toBe(0);
      expect(emptyRes.result.items).toHaveLength(0);
    }

    // Verify incremental Q12 coverage_manifest rotation works against pinned ancestor expectedSnapshotId
    // with matching source_sha256, while mismatched or forged expectedSnapshotIds still fail closed.
    const rotDir = await mkdtemp(join(tmpdir(), "yomirra-manifest-rot-"));
    try {
      const rotDbPath = join(rotDir, "rot.sqlite");
      const sqlite = getSqlite();
      const rotDb = new sqlite.DatabaseSync(rotDbPath);
      try {
        applyV3Schema(rotDb);
        rotDb.exec(`
          INSERT INTO coverage_manifest (
            snapshot_id, schema_version, created_at, source_sha256, license, provider,
            works_count, bindings_count, chapters_count, taxonomy_known_count, verified_synopsis_count, notes
          ) VALUES
            ('snap-base-001', 3, '2026-12-01T00:00:00Z', 'sha-src-root', 'CC-BY-NC-SA-4.0', 'mangabaka', 1, 0, 0, 1, 0, 'base'),
            ('snap-sync-002', 3, '2026-12-02T00:00:00Z', 'sha-src-root', 'CC-BY-NC-SA-4.0', 'mangabaka', 1, 0, 0, 1, 0, 'sync');
          INSERT INTO works (
            work_id, provider, title, normalized_title, norm_aliases_flat, norm_authors_flat,
            aliases_json, authors_json, format, status, content_rating, is_nsfw,
            popular_score, taxonomy_known, ascii_char_mask, exact_1char_mask, search_text_json, updated_at, snapshot_id
          ) VALUES (
            'mb:rot-1', 'mangabaka', 'Rotation Work', 'rotation work', '', '',
            '[]', '[]', 'manhwa', 'ongoing', 'safe', 0, 100, 1, 0, 0,
            '{"title":["rotation work"],"aliases":[],"authors":[]}', '2026-12-02T00:00:00Z', 'snap-sync-002'
          );
        `);
      } finally {
        rotDb.close();
      }
      const rotHrana = await startLoopbackHranaServer(rotDbPath);
      try {
        clearDiscoveredSchemaCacheForTests();
        const ancestorPin = await queryCatalogIndex(
          { page: 1, pageSize: 5 },
          { tursoSlot: { origin: rotHrana.origin, token: rotHrana.token, snapshot: "snap-base-001" } },
        );
        expect(ancestorPin.available).toBe(true);
        if (ancestorPin.available) {
          expect(ancestorPin.snapshotId).toBe("snap-sync-002");
          expect(ancestorPin.result.items.map((w) => w.workId)).toEqual(["mb:rot-1"]);
        }
        clearDiscoveredSchemaCacheForTests();
        const forgedPin = await queryCatalogIndex(
          { page: 1, pageSize: 5 },
          { tursoSlot: { origin: rotHrana.origin, token: rotHrana.token, snapshot: "forged-unknown-snap" } },
        );
        expect(forgedPin).toEqual({ available: false, reason: "provider-error" });
      } finally {
        await rotHrana.close();
      }
    } finally {
      await rm(rotDir, { recursive: true, force: true });
    }
  });

  it("enforces Q13 action/manhwa filtering, safe workIds lookup, and join-free normalized taxonomy hydration", async () => {
    const dir = await mkdtemp(join(tmpdir(), "yomirra-action-manhwa-"));
    try {
      const dbPath = join(dir, "tax.sqlite");
      const sqlite = getSqlite();
      const db = new sqlite.DatabaseSync(dbPath);
      try {
        applyV3Schema(db);
        db.exec(`
          INSERT INTO coverage_manifest (
            snapshot_id, schema_version, created_at, source_sha256, license, provider,
            works_count, bindings_count, chapters_count, taxonomy_known_count, verified_synopsis_count
          ) VALUES ('snap-tax-1', 3, '2026-12-02T00:00:00Z', 'sha-tax', 'CC-BY-NC-SA-4.0', 'mangabaka', 4, 1, 0, 3, 0);
          INSERT INTO works (
            work_id, provider, title, normalized_title, norm_aliases_flat, norm_authors_flat,
            aliases_json, authors_json, format, status, content_rating, is_nsfw,
            popular_score, taxonomy_known, ascii_char_mask, exact_1char_mask, search_text_json, updated_at, snapshot_id
          ) VALUES
            ('mangabaka:10', 'mangabaka', 'Safe Action Manhwa', 'safe action manhwa', '', '', '[]', '[]', 'manhwa', 'ongoing', 'safe', 0, 100, 1, 0, 0, '{"title":["safe action manhwa"],"aliases":[],"authors":[]}', '2026-12-02T00:00:00Z', 'snap-tax-1'),
            ('mangabaka:11', 'mangabaka', 'Unknown Tax Manhwa', 'unknown tax manhwa', '', '', '[]', '[]', 'manhwa', 'ongoing', 'safe', 0, 90, 0, 0, 0, '{"title":["unknown tax manhwa"],"aliases":[],"authors":[]}', '2026-12-02T00:00:00Z', 'snap-tax-1'),
            ('mangabaka:12', 'mangabaka', 'Adult Action Manhwa', 'adult action manhwa', '', '', '[]', '[]', 'manhwa', 'ongoing', 'erotica', 1, 80, 1, 0, 0, '{"title":["adult action manhwa"],"aliases":[],"authors":[]}', '2026-12-02T00:00:00Z', 'snap-tax-1'),
            ('mangabaka:13', 'mangabaka', 'Conflicting Tag Manhwa', 'conflicting tag manhwa', '', '', '[]', '[]', 'manhwa', 'ongoing', 'safe', 0, 1000, 1, 0, 0, '{"title":["conflicting tag manhwa"],"aliases":[],"authors":[]}', '2026-12-02T00:00:00Z', 'snap-tax-1');
          INSERT INTO taxonomy_terms (term_id, label, category, aliases_json) VALUES
            ('canonical:action', 'Action', 'genre', '[]'),
            ('custom:regression-tag', 'Regression Custom', 'theme', '[]'),
            ('canonical:ecchi', 'Ecchi', 'genre', '[]');
          INSERT INTO work_taxonomy (work_id, term_id, source_provenance) VALUES
            ('mangabaka:10', 'canonical:action', 'shinigami'),
            ('mangabaka:10', 'custom:regression-tag', 'shinigami'),
            ('mangabaka:12', 'canonical:action', 'shinigami'),
            ('mangabaka:13', 'canonical:action', 'shinigami'),
            ('mangabaka:13', 'canonical:ecchi', 'shinigami');
          INSERT INTO source_bindings (binding_id, work_id, source_id, source_manga_id, confidence, title_match_score, last_synced_at, is_available)
          VALUES ('shinigami:s-10', 'mangabaka:10', 'shinigami', 's-10', 'CONFIRMED', 1, '2026-12-02T00:00:00Z', 1);
        `);
      } finally {
        db.close();
      }

      const hrana = await startLoopbackHranaServer(dbPath);
      try {
        clearDiscoveredSchemaCacheForTests();
        const slot = { origin: hrana.origin, token: hrana.token, snapshot: "snap-tax-1" };

        const actionManhwa = await queryCatalogIndex(
          { genres: ["action"], formats: ["manhwa"], hideNsfw: true, page: 1, pageSize: 10 },
          { tursoSlot: slot },
        );
        expect(actionManhwa.available).toBe(true);
        if (actionManhwa.available) {
          expect(actionManhwa.result.totalMatched).toBe(1);
          expect(actionManhwa.result.items[0].workId).toBe("mangabaka:10");
          expect(actionManhwa.result.items[0].genres).toEqual(
            expect.arrayContaining(["Action", "Regression Custom"]),
          );
        }
        // Hydration must not JOIN taxonomy_terms at query time
        expect(
          hrana.stats.capturedSql.some((s) => s.includes("JOIN \"taxonomy_terms\"") && s.includes("work_id IN")),
        ).toBe(false);

        for (const options of [{ dbPath }, { tursoSlot: slot }]) {
          const safe = await queryCatalogIndex({ workIds: ["mangabaka:13"], hideNsfw: true }, options);
          expect(safe.available).toBe(true);
          if (safe.available) expect(safe.result.totalMatched).toBe(0);
        }

        const adultWorkLookup = await queryCatalogIndex(
          { workIds: ["mangabaka:12"], hideNsfw: true, page: 1, pageSize: 1 },
          { tursoSlot: slot },
        );
        expect(adultWorkLookup.available).toBe(true);
        if (adultWorkLookup.available) {
          expect(adultWorkLookup.result.items).toHaveLength(0);
        }
      } finally {
        await hrana.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
