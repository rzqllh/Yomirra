/**
 * Unified Catalog v3 & Comparative Turso/D1 Storage, Query Plan, and Write-Amplification Benchmark.
 *
 * - Converts the real 240,827-work candidate snapshot (`data/canonical/candidate-20261127/catalog.sqlite`)
 *   READ-ONLY into a disposable temp DB (`os.tmpdir()/yomirra-catalog-v3-bench.sqlite`).
 * - Measures pure canonical v3 build metrics, page/dbstat footprint, and coverage_manifest.
 * - Applies a clearly-labeled synthetic overlay (`taxonomy_terms`, `work_taxonomy`, `source_bindings`,
 *   `chapters`, `popular_score`, `status`) on top of the 240,827 real works to measure multi-table
 *   EXPLAIN QUERY PLAN + real query timings.
 * - Benchmarks Q12 incremental upsert (`works=100, bindings=150, chapters=400`), SQLite changes(),
 *   index write amplification, idempotency, and A/B slot switch + rollback latencies.
 * - Cleans up all temporary `.sqlite` files on completion.
 */

import { mkdir, stat, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { createServer } from "vite";
import { buildCatalogV3 } from "./build-catalog-v3.mjs";

const DEFAULT_SOURCE_PATH = "data/canonical/candidate-20261127/catalog.sqlite";
const DEFAULT_REPORT_PATH =
  "artifacts/assessment-2026-12-01/evidence/catalog-v3-benchmark.json";

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)
  );
  return sorted[idx];
}

function summarizeTimings(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    iterations: sorted.length,
    minMs: Number(sorted[0].toFixed(3)),
    medianMs: Number(percentile(sorted, 50).toFixed(3)),
    p95Ms: Number(percentile(sorted, 95).toFixed(3)),
    meanMs: Number((sum / sorted.length).toFixed(3)),
    maxMs: Number(sorted[sorted.length - 1].toFixed(3)),
  };
}

function readDbstat(db) {
  try {
    const rows = db
      .prepare(
        `SELECT
          name,
          COUNT(*) AS pages,
          SUM(pgsize) AS total_bytes,
          SUM(payload) AS payload_bytes,
          SUM(unused) AS unused_bytes
        FROM dbstat
        GROUP BY name
        ORDER BY total_bytes DESC`
      )
      .all();
    return rows.map((row) => ({
      name: String(row.name),
      pages: Number(row.pages),
      totalBytes: Number(row.total_bytes),
      payloadBytes: Number(row.payload_bytes),
      unusedBytes: Number(row.unused_bytes),
    }));
  } catch {
    return null;
  }
}

function readPageStats(db) {
  const pageCount = Number(db.prepare("PRAGMA page_count").get()?.page_count ?? 0);
  const pageSize = Number(db.prepare("PRAGMA page_size").get()?.page_size ?? 4096);
  return {
    pageCount,
    pageSize,
    bytes: pageCount * pageSize,
  };
}

function benchmarkQuery(db, label, sql, params = [], options = {}) {
  const warmup = options.warmup ?? 5;
  const iterations = options.iterations ?? 40;
  const planRows = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params);
  const stmt = db.prepare(sql);

  let lastRowCount = 0;
  for (let i = 0; i < warmup; i++) {
    lastRowCount = stmt.all(...params).length;
  }

  const samples = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    const rows = stmt.all(...params);
    const t1 = performance.now();
    lastRowCount = rows.length;
    samples.push(t1 - t0);
  }

  return {
    label,
    sql: sql.replace(/\s+/g, " ").trim(),
    params,
    rowsReturned: lastRowCount,
    explainQueryPlan: planRows.map((r) => ({
      id: Number(r.id),
      parent: Number(r.parent),
      detail: String(r.detail),
    })),
    timings: summarizeTimings(samples),
  };
}

function seedSyntheticOverlay(db) {
  const t0 = performance.now();
  const terms = [
    { id: "genre:action", label: "Action", category: "genre", aliases: ["Aksi"] },
    { id: "genre:fantasy", label: "Fantasy", category: "genre", aliases: ["Fantasi"] },
    { id: "genre:romance", label: "Romance", category: "genre", aliases: ["Romansa"] },
    { id: "genre:harem", label: "Harem", category: "genre", aliases: [] },
    { id: "genre:comedy", label: "Comedy", category: "genre", aliases: ["Komedi"] },
    { id: "genre:drama", label: "Drama", category: "genre", aliases: [] },
    { id: "genre:horror", label: "Horror", category: "genre", aliases: ["Horor"] },
    { id: "genre:sci-fi", label: "Sci-Fi", category: "genre", aliases: ["Science Fiction"] },
    { id: "theme:isekai", label: "Isekai", category: "theme", aliases: [] },
    { id: "theme:school", label: "School Life", category: "theme", aliases: [] },
    { id: "demographic:shounen", label: "Shounen", category: "demographic", aliases: [] },
    { id: "demographic:seinen", label: "Seinen", category: "demographic", aliases: [] },
  ];

  const statuses = ["ongoing", "completed", "hiatus"];
  const sources = ["komiku-ii", "mangadex", "kiryu"];

  const targetWorks = db
    .prepare(
      "SELECT work_id, external_id FROM works ORDER BY external_id ASC LIMIT 20000"
    )
    .all();

  db.exec("BEGIN");
  const insertTerm = db.prepare(
    "INSERT OR REPLACE INTO taxonomy_terms(term_id, label, category, aliases_json) VALUES (?, ?, ?, ?)"
  );
  for (const term of terms) {
    insertTerm.run(
      term.id,
      term.label,
      term.category,
      JSON.stringify(term.aliases)
    );
  }

  const updateWork = db.prepare(
    `UPDATE works
     SET status = ?, popular_score = ?, chapter_count = ?,
         latest_chapter_num = ?, latest_chapter_at = ?, taxonomy_known = 1
     WHERE work_id = ?`
  );
  const insertTax = db.prepare(
    "INSERT OR IGNORE INTO work_taxonomy(work_id, term_id, source_provenance) VALUES (?, ?, 'synthetic-benchmark')"
  );
  const insertBinding = db.prepare(
    `INSERT OR IGNORE INTO source_bindings(
      binding_id, work_id, source_id, source_manga_id,
      confidence, title_match_score, last_synced_at, is_available
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 1)`
  );
  const insertChapter = db.prepare(
    `INSERT OR IGNORE INTO chapters(
      chapter_pk, work_id, source_id, source_chapter_id,
      chapter_number, chapter_label, language, published_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'en', ?, ?)`
  );

  let taxonomyLinks = 0;
  let bindings = 0;
  let chapters = 0;
  const nowIso = "2026-12-01T12:00:00.000Z";

  for (let i = 0; i < targetWorks.length; i++) {
    const workId = String(targetWorks[i].work_id);
    const extId = Number(targetWorks[i].external_id);
    const status = statuses[i % statuses.length];
    const popularScore = Number(((20000 - i) / 200).toFixed(2));
    const chapCount = i < 200 ? 50 : i < 4200 ? 5 : 0;

    updateWork.run(
      status,
      popularScore,
      chapCount,
      chapCount > 0 ? chapCount : null,
      chapCount > 0 ? nowIso : null,
      workId
    );

    // Assign 2-3 deterministic taxonomy terms per enriched work (~50k rows)
    const t1 = terms[i % terms.length].id;
    const t2 = terms[(i + 3) % terms.length].id;
    insertTax.run(workId, t1);
    insertTax.run(workId, t2);
    taxonomyLinks += 2;
    if (i % 2 === 0) {
      const t3 = terms[(i + 7) % terms.length].id;
      insertTax.run(workId, t3);
      taxonomyLinks += 1;
    }

    // 10,000 source bindings across 3 sources
    if (i < 10000) {
      const src = sources[i % sources.length];
      const srcMangaId = `bench-${extId}`;
      insertBinding.run(
        `${src}:${srcMangaId}`,
        workId,
        src,
        srcMangaId,
        i % 3 === 0 ? "CONFIRMED" : "HIGH_CONFIDENCE",
        0.98,
        nowIso
      );
      bindings += 1;

      if (chapCount > 0) {
        for (let c = 1; c <= chapCount; c++) {
          insertChapter.run(
            `${src}:${workId}:ch-${c}`,
            workId,
            src,
            `ch-${c}`,
            c,
            `Ch. ${c}`,
            nowIso,
            nowIso
          );
          chapters += 1;
        }
      }
    }
  }

  db.exec("COMMIT");
  db.exec("ANALYZE;");
  const overlayMs = performance.now() - t0;

  return {
    overlayAppliedMs: Number(overlayMs.toFixed(2)),
    enrichedWorks: targetWorks.length,
    taxonomyTerms: terms.length,
    workTaxonomyLinks: taxonomyLinks,
    sourceBindings: bindings,
    chapters,
  };
}

function buildQ12BenchmarkCandidates(batchSize = 100, popularOffset = 1000) {
  const syncedAt = "2026-12-01T18:00:00.000Z";
  const candidates = [];

  for (let i = 0; i < batchSize; i++) {
    const workId = `mangabaka:${9_000_000 + i}`;
    const bindingCount = i < 50 ? 2 : 1; // 50*2 + 50*1 = 150 bindings
    const bindings = [];
    for (let b = 0; b < bindingCount; b++) {
      const sourceId = b === 0 ? "komiku-ii" : "mangadex";
      bindings.push({
        sourceId,
        sourceMangaId: `q12-${i}-${b}`,
        confidence: b === 0 ? "CONFIRMED" : "HIGH_CONFIDENCE",
        titleMatchScore: 0.99,
        lastSyncedAt: syncedAt,
        isAvailable: true,
      });
    }

    const chapters = [];
    for (let c = 1; c <= 4; c++) {
      // 100 * 4 = 400 chapters
      chapters.push({
        sourceId: "komiku-ii",
        sourceChapterId: `q12-ch-${i}-${c}`,
        chapterNumber: c,
        chapterLabel: `Ch. ${c}`,
        publishedAt: syncedAt,
        updatedAt: syncedAt,
      });
    }

    candidates.push({
      work: {
        workId,
        provider: "mangabaka",
        externalId: 9_000_000 + i,
        title: `Q12 Benchmark Work ${i}`,
        aliases: [`Q12 Work ${i}`],
        authors: [`Author ${i % 17}`],
        format: i % 3 === 0 ? "manhwa" : i % 3 === 1 ? "manga" : "manhua",
        status: "ongoing",
        contentRating: "safe",
        description: "Unproven third-party description (Source: BENCH)",
        verifiedFirstPartyDescription: false,
        popularScore: popularOffset + i,
        chapterCount: 4,
        latestChapterNum: 4,
        latestChapterAt: syncedAt,
        taxonomyKnown: false,
        updatedAt: syncedAt,
        snapshotId: "q12-bench-snapshot",
      },
      inUserLibrary: i < 30,
      hasNewUpdate: i < 70,
      bindings,
      chapters,
    });
  }

  return candidates;
}

function buildProviderComparison({
  pureCanonicalBytes,
  enrichedOverlayBytes,
  worksCount,
  q12LogicalWrites,
  q12BtreeWrites,
  queryMetrics,
}) {
  const TURSO_STORAGE_CAP_BYTES = 5 * 1000 * 1000 * 1000; // 5 GB decimal
  const TURSO_READS_MO = 500_000_000;
  const TURSO_WRITES_MO = 10_000_000;

  const D1_ACCOUNT_STORAGE_BYTES = 5 * 1000 * 1000 * 1000; // 5 GB account
  const D1_DB_CAP_BYTES = 500 * 1000 * 1000; // 500 MB per DB on Free
  const D1_READS_DAY = 5_000_000;
  const D1_WRITES_DAY = 100_000;

  // Each pure canonical work row inserts 1 table row + 3 index entries (work_id autoindex + 2 secondary indexes)
  const initialWorkTableWrites = worksCount;
  const initialWorkBtreeWrites = worksCount * 4;

  // Projected full enriched DB size if all 240,827 works had bindings + taxonomy (modeled linear projection)
  const overlayDeltaBytes = Math.max(0, enrichedOverlayBytes - pureCanonicalBytes);
  const modeledFullEnrichedBytes = Math.round(
    pureCanonicalBytes + overlayDeltaBytes * (worksCount / 20000)
  );

  const avgIndexedRowsReturned =
    queryMetrics.reduce((sum, q) => sum + Math.max(1, q.rowsReturned), 0) /
    Math.max(1, queryMetrics.length);

  return {
    methodologyNote:
      "Measured figures come directly from the 240,827-work local SQLite conversion and Q12 batch runs. Full-catalog enrichment and daily traffic capacity are explicitly labeled modeled projections. Free-tier quotas use published 2026-12-01 limits (Turso Free: 5 GB / 500M reads/mo / 10M writes/mo; Cloudflare D1 Free: 5 GB account / 500 MB per-DB / 5M reads/day / 100k writes/day).",
    tursoFreeTier: {
      quotas: {
        storageBytesDecimal: TURSO_STORAGE_CAP_BYTES,
        readsPerMonth: TURSO_READS_MO,
        writesPerMonth: TURSO_WRITES_MO,
      },
      storageMeasured: {
        singlePureCanonicalBytes: pureCanonicalBytes,
        threeSlotPureCanonicalBytes: pureCanonicalBytes * 3,
        threeSlotPureCanonicalPctOfCap: Number(
          (((pureCanonicalBytes * 3) / TURSO_STORAGE_CAP_BYTES) * 100).toFixed(2)
        ),
        singleOverlayBenchBytes: enrichedOverlayBytes,
        threeSlotOverlayBenchBytes: enrichedOverlayBytes * 3,
      },
      storageModeled: {
        modeledFullEnrichedSingleDbBytes: modeledFullEnrichedBytes,
        modeledThreeSlotFullEnrichedBytes: modeledFullEnrichedBytes * 3,
        modeledThreeSlotFullEnrichedPctOfCap: Number(
          (
            ((modeledFullEnrichedBytes * 3) / TURSO_STORAGE_CAP_BYTES) *
            100
          ).toFixed(2)
        ),
      },
      writesMeasuredAndModeled: {
        initialImportLogicalRowWrites: initialWorkTableWrites,
        initialImportBtreeEntryWrites: initialWorkBtreeWrites,
        initialImportPctOfMonthlyQuotaLogical: Number(
          ((initialWorkTableWrites / TURSO_WRITES_MO) * 100).toFixed(2)
        ),
        initialImportPctOfMonthlyQuotaBtree: Number(
          ((initialWorkBtreeWrites / TURSO_WRITES_MO) * 100).toFixed(2)
        ),
        q12BatchLogicalWrites: q12LogicalWrites,
        q12BatchBtreeEntryWrites: q12BtreeWrites,
        modeled30DaysDailyQ12LogicalWrites: q12LogicalWrites * 30,
        modeled30DaysDailyQ12BtreeWrites: q12BtreeWrites * 30,
        modeled30DaysQ12PctOfMonthlyCapBtree: Number(
          (((q12BtreeWrites * 30) / TURSO_WRITES_MO) * 100).toFixed(3)
        ),
      },
      readsModeled: {
        avgSampledRowsPerIndexedQuery: Number(avgIndexedRowsReturned.toFixed(1)),
        estimatedQueriesPerMonthAt20RowsPerQuery: Math.floor(
          TURSO_READS_MO / 20
        ),
      },
    },
    cloudflareD1FreeTier: {
      quotas: {
        accountStorageBytesDecimal: D1_ACCOUNT_STORAGE_BYTES,
        perDatabaseMaxBytesDecimal: D1_DB_CAP_BYTES,
        readsPerDay: D1_READS_DAY,
        writesPerDay: D1_WRITES_DAY,
      },
      storageMeasured: {
        singlePureCanonicalBytes: pureCanonicalBytes,
        fits500MbPerDbLimitPureCanonical: pureCanonicalBytes <= D1_DB_CAP_BYTES,
        pureCanonicalPctOf500MbDbLimit: Number(
          ((pureCanonicalBytes / D1_DB_CAP_BYTES) * 100).toFixed(2)
        ),
        singleOverlayBenchBytes: enrichedOverlayBytes,
        fits500MbPerDbLimitOverlayBench: enrichedOverlayBytes <= D1_DB_CAP_BYTES,
        twoSlotAccountBytesPureCanonical: pureCanonicalBytes * 2,
      },
      storageModeled: {
        modeledFullEnrichedSingleDbBytes: modeledFullEnrichedBytes,
        fits500MbPerDbLimitModeledFullEnriched:
          modeledFullEnrichedBytes <= D1_DB_CAP_BYTES,
        modeledFullEnrichedPctOf500MbDbLimit: Number(
          ((modeledFullEnrichedBytes / D1_DB_CAP_BYTES) * 100).toFixed(2)
        ),
      },
      writesMeasuredAndModeled: {
        v2LegacyRowCount: 240827 + 1145382,
        v3CanonicalRowCount: initialWorkTableWrites,
        rowCountReductionVsV2Pct: Number(
          ((1 - initialWorkTableWrites / (240827 + 1145382)) * 100).toFixed(2)
        ),
        minQuotaDaysInitialImportLogicalRows: Math.ceil(
          initialWorkTableWrites / D1_WRITES_DAY
        ),
        minQuotaDaysInitialImportBtreeEntries: Math.ceil(
          initialWorkBtreeWrites / D1_WRITES_DAY
        ),
        q12BatchLogicalWrites: q12LogicalWrites,
        q12BatchBtreeEntryWrites: q12BtreeWrites,
        q12BatchPctOfDailyWriteCapLogical: Number(
          ((q12LogicalWrites / D1_WRITES_DAY) * 100).toFixed(2)
        ),
        q12BatchPctOfDailyWriteCapBtree: Number(
          ((q12BtreeWrites / D1_WRITES_DAY) * 100).toFixed(2)
        ),
      },
      readsModeled: {
        estimatedIndexedQueriesPerDayAt20RowsPerQuery: Math.floor(
          D1_READS_DAY / 20
        ),
        fullTableScanRowsPerSingleQuery: worksCount,
        fullTableScansToExhaust5MDailyCap: Math.floor(
          D1_READS_DAY / worksCount
        ),
      },
    },
  };
}

export async function runBenchmark(options = {}) {
  const sourcePath = options.sourcePath ?? DEFAULT_SOURCE_PATH;
  const reportPath = options.reportPath ?? DEFAULT_REPORT_PATH;
  const benchDbPath = path.join(os.tmpdir(), "yomirra-catalog-v3-bench.sqlite");
  const emptyStagingDbPath = path.join(
    os.tmpdir(),
    "yomirra-catalog-v3-empty-staging.sqlite"
  );
  const smallStagingDbPath = path.join(
    os.tmpdir(),
    "yomirra-catalog-v3-small-staging.sqlite"
  );

  // Clean stale temp DBs if left over from a prior interrupted run
  await unlink(benchDbPath).catch(() => {});
  await unlink(emptyStagingDbPath).catch(() => {});
  await unlink(smallStagingDbPath).catch(() => {});

  let sourceDb;
  let benchDb;
  let emptyStagingDb;
  let smallStagingDb;
  let vite;

  try {
    // 0. Inspect v2 source dbstat READ-ONLY
    sourceDb = new DatabaseSync(path.resolve(sourcePath), { readOnly: true });
    const v2Dbstat = readDbstat(sourceDb);
    const v2LookupCount = Number(
      sourceDb.prepare("SELECT COUNT(*) AS n FROM lookup").get()?.n ?? 0
    );
    sourceDb.close();
    sourceDb = undefined;

    // 1. Full 240,827-work pure canonical v3 conversion into os.tmpdir()
    const buildSummary = await buildCatalogV3({
      sourcePath,
      outPath: benchDbPath,
    });

    // 2. Load incremental-sync.ts via Vite SSR loader (matches benchmark-yomirra-workload.mjs pattern)
    vite = await createServer({
      root: process.cwd(),
      server: { middlewareMode: true },
      appType: "custom",
      optimizeDeps: { noDiscovery: true },
      resolve: {
        alias: {
          "@": path.resolve(process.cwd(), "src"),
        },
      },
    });
    const incSync = await vite.ssrLoadModule(
      "/src/server/lib/catalog/incremental-sync.ts"
    );

    benchDb = new DatabaseSync(benchDbPath);
    benchDb.exec("PRAGMA foreign_keys = ON;");

    // Measure slot validation + atomic commit + rollback on the real 240,827-work DB
    const slotSwitchBenchmarks = {};

    const tQuick0 = performance.now();
    const quickValidation = incSync.validateSlotSnapshot(benchDb, {
      expectedSnapshotId: buildSummary.snapshotId,
      integrityCheck: "quick",
    });
    slotSwitchBenchmarks.validate240kQuickCheckMs = Number(
      (performance.now() - tQuick0).toFixed(3)
    );

    const tFull0 = performance.now();
    const fullValidation = incSync.validateSlotSnapshot(benchDb, {
      expectedSnapshotId: buildSummary.snapshotId,
      integrityCheck: "full",
    });
    slotSwitchBenchmarks.validate240kFullIntegrityCheckMs = Number(
      (performance.now() - tFull0).toFixed(3)
    );

    // Measure fail-closed empty staging slot rejection
    emptyStagingDb = incSync.openCatalogV3Database(emptyStagingDbPath);
    let slotState = incSync.createCatalogSlotState({
      activeSlot: "A",
      activeSnapshot: {
        snapshotId: "prev-canonical-snapshot",
        schemaVersion: 3,
        worksCount: buildSummary.coverageManifest.works_count,
        verifiedAt: buildSummary.coverageManifest.created_at,
      },
    });
    slotState = incSync.prepareStagingSlot(slotState, buildSummary.snapshotId);
    let emptyRejected = false;
    try {
      incSync.commitSlotSwitch(slotState, emptyStagingDb, {
        integrityCheck: "quick",
      });
    } catch {
      emptyRejected = true;
    }
    emptyStagingDb.close();
    emptyStagingDb = undefined;

    const tSwitch0 = performance.now();
    slotState = incSync.commitSlotSwitch(slotState, benchDb, {
      integrityCheck: "quick",
    });
    slotSwitchBenchmarks.commitSlotSwitchQuickMs = Number(
      (performance.now() - tSwitch0).toFixed(3)
    );

    const tRollback0 = performance.now();
    slotState = incSync.rollbackSlot(slotState, undefined, {});
    slotSwitchBenchmarks.rollbackSlotInMemoryMs = Number(
      (performance.now() - tRollback0).toFixed(3)
    );

    // Prepare a real 240k-row active slot -> small valid staging commit -> rollback to 240k-row DB with quick_check
    smallStagingDb = incSync.openCatalogV3Database(smallStagingDbPath);
    const smallPlan = incSync.planIncrementalSync(
      [
        {
          work: {
            workId: "mangabaka:1",
            externalId: 1,
            title: "DICE",
            format: "manhwa",
            contentRating: "safe",
            snapshotId: "small-staging-snap",
            updatedAt: "2026-12-01T19:00:00.000Z",
          },
        },
      ],
      { maxWorks: 1, maxRowWrites: 5, maxChapters: 0 }
    );
    incSync.applyIncrementalSyncBatch(smallStagingDb, smallPlan, {
      snapshotId: "small-staging-snap",
      syncedAt: "2026-12-01T19:00:00.000Z",
    });

    let roundTripState = incSync.createCatalogSlotState({
      activeSlot: "A",
      activeSnapshot: {
        snapshotId: buildSummary.snapshotId,
        schemaVersion: 3,
        worksCount: buildSummary.coverageManifest.works_count,
        verifiedAt: buildSummary.coverageManifest.created_at,
      },
    });
    roundTripState = incSync.prepareStagingSlot(
      roundTripState,
      "small-staging-snap"
    );
    roundTripState = incSync.commitSlotSwitch(roundTripState, smallStagingDb, {
      integrityCheck: "quick",
    });
    smallStagingDb.close();
    smallStagingDb = undefined;

    const tRollbackWithCheck0 = performance.now();
    roundTripState = incSync.rollbackSlot(roundTripState, benchDb, {
      integrityCheck: "quick",
    });
    slotSwitchBenchmarks.rollbackSlotWith240kQuickCheckMs = Number(
      (performance.now() - tRollbackWithCheck0).toFixed(3)
    );
    slotSwitchBenchmarks.roundTripRolledBackToSlot = roundTripState.activeSlot;
    slotSwitchBenchmarks.emptyStagingRejectedFailClosed = emptyRejected;
    slotSwitchBenchmarks.quickValidationOk = quickValidation.valid;
    slotSwitchBenchmarks.fullValidationOk = fullValidation.valid;

    // 3. Apply clearly-labeled synthetic benchmark overlay on top of the 240,827 works
    const overlayStats = seedSyntheticOverlay(benchDb);
    const postOverlayPages = readPageStats(benchDb);
    const postOverlayStat = await stat(benchDbPath);
    const postOverlayDbstat = readDbstat(benchDb);

    // Pick sample real records for query benchmarks
    const sampleTitleRow = benchDb
      .prepare(
        "SELECT work_id, normalized_title FROM works WHERE normalized_title <> '' LIMIT 1"
      )
      .get();
    const sampleBoundRow = benchDb
      .prepare(
        `SELECT b.work_id, b.source_id, b.source_manga_id
         FROM source_bindings b
         JOIN chapters c ON c.work_id = b.work_id
         GROUP BY b.work_id
         HAVING COUNT(c.chapter_pk) >= 50
         LIMIT 1`
      )
      .get();

    const queryBenchmarks = [
      benchmarkQuery(
        benchDb,
        "titleExactLookup",
        "SELECT work_id, title, format, content_rating, is_nsfw FROM works WHERE normalized_title = ? LIMIT 20",
        [String(sampleTitleRow.normalized_title)]
      ),
      benchmarkQuery(
        benchDb,
        "titlePrefixDiscovery",
        "SELECT work_id, title, format, popular_score FROM works WHERE normalized_title >= ? AND normalized_title < ? AND is_nsfw = 0 LIMIT 20",
        ["solo", "solo\uffff"]
      ),
      benchmarkQuery(
        benchDb,
        "safeFormatStatusPopularBrowse",
        "SELECT work_id, title, format, status, popular_score, chapter_count FROM works WHERE format = ? AND status = ? AND is_nsfw = 0 ORDER BY popular_score DESC LIMIT 24",
        ["manga", "ongoing"]
      ),
      benchmarkQuery(
        benchDb,
        "taxonomyJoinAndNotExistsQ13",
        `SELECT w.work_id, w.title, w.format, w.popular_score
         FROM works w
         JOIN work_taxonomy wt_inc ON wt_inc.work_id = w.work_id AND wt_inc.term_id = ?
         WHERE w.is_nsfw = 0
           AND w.taxonomy_known = 1
           AND NOT EXISTS (
             SELECT 1 FROM work_taxonomy wt_exc
             WHERE wt_exc.work_id = w.work_id AND wt_exc.term_id = ?
           )
         ORDER BY w.popular_score DESC
         LIMIT 24`,
        ["genre:action", "genre:harem"]
      ),
      benchmarkQuery(
        benchDb,
        "taxonomyMultiGenreAndExcludeQ13",
        `SELECT w.work_id, w.title, w.format, w.popular_score
         FROM works w
         JOIN work_taxonomy wt1 ON wt1.work_id = w.work_id AND wt1.term_id = ?
         JOIN work_taxonomy wt2 ON wt2.work_id = w.work_id AND wt2.term_id = ?
         WHERE w.is_nsfw = 0
           AND w.taxonomy_known = 1
           AND NOT EXISTS (
             SELECT 1 FROM work_taxonomy wt_exc
             WHERE wt_exc.work_id = w.work_id AND wt_exc.term_id = ?
           )
         ORDER BY w.popular_score DESC
         LIMIT 24`,
        ["genre:action", "genre:harem", "genre:horror"]
      ),
      benchmarkQuery(
        benchDb,
        "sourceBindingByWork",
        "SELECT binding_id, source_id, source_manga_id, confidence, title_match_score, is_available FROM source_bindings WHERE work_id = ?",
        [String(sampleBoundRow.work_id)]
      ),
      benchmarkQuery(
        benchDb,
        "sourceBindingByProviderUnique",
        "SELECT binding_id, work_id, confidence, is_available FROM source_bindings WHERE source_id = ? AND source_manga_id = ?",
        [String(sampleBoundRow.source_id), String(sampleBoundRow.source_manga_id)]
      ),
      benchmarkQuery(
        benchDb,
        "chapterFeedByWork",
        "SELECT chapter_pk, source_id, source_chapter_id, chapter_number, chapter_label, language, published_at FROM chapters WHERE work_id = ? ORDER BY chapter_number DESC LIMIT 50",
        [String(sampleBoundRow.work_id)]
      ),
    ];

    // 4. Q12 Incremental Upsert Batch Measurement (works=100, bindings=150, chapters=400)
    const q12InitialCandidates = buildQ12BenchmarkCandidates(100, 1000);
    const q12Plan = incSync.planIncrementalSync(q12InitialCandidates, {
      maxWorks: 100,
      maxRowWrites: 650,
      maxChapters: 400,
    });

    const q12InitialResult = incSync.applyIncrementalSyncBatch(benchDb, q12Plan, {
      snapshotId: "q12-bench-snapshot",
      syncedAt: "2026-12-01T18:00:00.000Z",
      updateManifest: false,
    });

    const q12IdempotentResult = incSync.applyIncrementalSyncBatch(
      benchDb,
      q12Plan,
      {
        snapshotId: "q12-bench-snapshot",
        syncedAt: "2026-12-01T18:00:00.000Z",
        updateManifest: false,
      }
    );

    const q12DeltaCandidates = buildQ12BenchmarkCandidates(100, 2000);
    const q12DeltaPlan = incSync.planIncrementalSync(q12DeltaCandidates, {
      maxWorks: 100,
      maxRowWrites: 650,
      maxChapters: 400,
    });
    const q12DeltaResult = incSync.applyIncrementalSyncBatch(
      benchDb,
      q12DeltaPlan,
      {
        snapshotId: "q12-bench-snapshot",
        syncedAt: "2026-12-01T18:00:00.000Z",
        updateManifest: false,
      }
    );

    // Confirm zero unproven synopsis leaked during full build or Q12 batch
    const leakedSynopsisCount = Number(
      benchDb
        .prepare(
          "SELECT COUNT(*) AS n FROM works WHERE synopsis_verified IS NOT NULL"
        )
        .get()?.n ?? 0
    );

    benchDb.close();
    benchDb = undefined;

    const providerComparison = buildProviderComparison({
      pureCanonicalBytes: buildSummary.storage.afterIndexes.bytes,
      enrichedOverlayBytes: postOverlayPages.bytes,
      worksCount: buildSummary.coverageManifest.works_count,
      q12LogicalWrites: q12InitialResult.sqliteChanges,
      q12BtreeWrites: q12InitialResult.estimatedBtreeEntryWrites,
      queryMetrics: queryBenchmarks,
    });

    const report = {
      generatedAt: new Date().toISOString(),
      environment: {
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
        sqliteVersion: String(
          new DatabaseSync(":memory:").prepare("SELECT sqlite_version() AS v").get()
            ?.v ?? "unknown"
        ),
        sourcePath,
        tempBenchPathUsedAndCleaned: benchDbPath,
      },
      sourceV2Measured: {
        ...buildSummary.sourceStats,
        lookupCount: v2LookupCount,
        dbstat: v2Dbstat,
      },
      pureCanonicalV3Measured: {
        snapshotId: buildSummary.snapshotId,
        coverageManifest: buildSummary.coverageManifest,
        fieldAudit: buildSummary.fieldAudit,
        verifiedSynopsisCountAfterAllTests: leakedSynopsisCount,
        storage: buildSummary.storage,
        timingsMs: buildSummary.timingsMs,
      },
      syntheticOverlayAndQueryBenchmarks: {
        syntheticOverlayNote:
          "Synthetic taxonomy_terms/work_taxonomy/source_bindings/chapters/popular_score overlay applied on top of the 240,827 real canonical works inside the disposable temp DB to measure multi-table index plans and timings.",
        overlayCounts: overlayStats,
        postOverlayStorage: {
          fileBytes: postOverlayStat.size,
          ...postOverlayPages,
          dbstat: postOverlayDbstat,
        },
        queryPlansAndTimings: queryBenchmarks,
      },
      q12IncrementalSyncMeasured: {
        plannedTotals: q12Plan.totals,
        initialInsertBatch: q12InitialResult,
        idempotentNoopBatch: q12IdempotentResult,
        deltaUpdateWorksOnlyBatch: q12DeltaResult,
      },
      slotSwitchAndRollbackMeasured: slotSwitchBenchmarks,
      providerComparison,
    };

    const resolvedReportPath = path.resolve(reportPath);
    await mkdir(path.dirname(resolvedReportPath), { recursive: true });
    await writeFile(
      resolvedReportPath,
      `${JSON.stringify(report, null, 2)}\n`,
      "utf8"
    );

    return { reportPath: resolvedReportPath, report };
  } finally {
    if (sourceDb) {
      try {
        sourceDb.close();
      } catch {
        // ignore
      }
    }
    if (benchDb) {
      try {
        benchDb.close();
      } catch {
        // ignore
      }
    }
    if (emptyStagingDb) {
      try {
        emptyStagingDb.close();
      } catch {
        // ignore
      }
    }
    if (smallStagingDb) {
      try {
        smallStagingDb.close();
      } catch {
        // ignore
      }
    }
    if (vite) {
      await vite.close().catch(() => {});
    }
    await unlink(benchDbPath).catch(() => {});
    await unlink(emptyStagingDbPath).catch(() => {});
    await unlink(smallStagingDbPath).catch(() => {});
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const { values } = parseArgs({
    options: {
      source: { type: "string" },
      out: { type: "string" },
    },
    strict: true,
    allowPositionals: false,
  });

  const { reportPath, report } = await runBenchmark({
    sourcePath: values.source,
    reportPath: values.out,
  });

  console.log(
    JSON.stringify(
      {
        status: "BENCHMARK_COMPLETE",
        reportPath,
        worksCount: report.pureCanonicalV3Measured.coverageManifest.works_count,
        verifiedSynopsisCount:
          report.pureCanonicalV3Measured.verifiedSynopsisCountAfterAllTests,
        v2Bytes: report.sourceV2Measured.fileBytes,
        v3PureBytes: report.pureCanonicalV3Measured.storage.afterIndexes.bytes,
        v3BuildMs: report.pureCanonicalV3Measured.timingsMs.totalBuild,
        q12InitialChanges: report.q12IncrementalSyncMeasured.initialInsertBatch.sqliteChanges,
        q12WriteAmp:
          report.q12IncrementalSyncMeasured.initialInsertBatch
            .writeAmplificationFactor,
        q12IdempotentChanges:
          report.q12IncrementalSyncMeasured.idempotentNoopBatch.sqliteChanges,
      },
      null,
      2
    )
  );
}
