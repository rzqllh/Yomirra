import {
  applyV3FtsIndex,
  applyV3Indexes,
  applyV3Schema,
  computeAsciiCharMasks,
  extractVerifiedSynopsis,
  SCHEMA_V3_VERSION,
  serializeCatalogFlatFields,
  serializeCatalogSearchText,
} from "../src/server/lib/catalog/schema-v3.mjs";
// Build a Unified Catalog v3 SQLite database from an existing v2 canonical snapshot.
// Strictly read-only on source; never modifies data/canonical/candidate-20261127/catalog.sqlite.
// Excludes unproven row.description unless verifiedFirstPartyDescription === true (G-SEC-05).

import { randomUUID } from "node:crypto";
import { mkdir, rename, stat, unlink } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { decodeCatalogPayload } from "../src/server/lib/metadata/catalog-payload.mjs";
import { normalizeTitle } from "../src/shared/lib/normalize-title.mjs";

const DEFAULT_SOURCE_PATH = "data/canonical/candidate-20261127/catalog.sqlite";
const BATCH_SIZE = 5000;

function assertSafeOutputPath(resolvedOut, resolvedSource) {
  if (resolvedOut === resolvedSource) {
    throw new Error("Refusing to overwrite source SQLite database");
  }
  const canonicalDir = resolve("data/canonical");
  if (
    resolvedOut === canonicalDir ||
    resolvedOut.startsWith(`${canonicalDir}${sep}`)
  ) {
    throw new Error(
      `Refusing to write output inside protected canonical directory: ${canonicalDir}`
    );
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

function readDbstatBreakdown(db) {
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

function normalizeWorkTitle(work) {
  const primary = normalizeTitle(work.title);
  if (primary) return primary;
  for (const alias of work.aliases) {
    const candidate = normalizeTitle(alias);
    if (candidate) return candidate;
  }
  return work.title.trim().toLowerCase();
}

export async function buildCatalogV3(options = {}) {
  const sourcePath = options.sourcePath ?? DEFAULT_SOURCE_PATH;
  const outPath = options.outPath;
  if (!outPath || typeof outPath !== "string") {
    throw new Error("Missing required --out <path>");
  }

  const limit =
    options.limit !== undefined && options.limit !== null
      ? Number(options.limit)
      : undefined;
  if (
    limit !== undefined &&
    (!Number.isSafeInteger(limit) || limit <= 0)
  ) {
    throw new Error("--limit must be a positive integer");
  }

  const deferIndexes = options.deferIndexes !== false;
  const runAnalyze = options.analyze !== false;

  const resolvedSource = resolve(sourcePath);
  const resolvedOut = resolve(outPath);
  assertSafeOutputPath(resolvedOut, resolvedSource);

  const sourceFileStat = await stat(resolvedSource);
  if (!sourceFileStat.isFile()) {
    throw new Error(`Source is not a regular file: ${resolvedSource}`);
  }

  await mkdir(dirname(resolvedOut), { recursive: true });
  const partialPath = `${resolvedOut}.${randomUUID()}.partial`;

  let sourceDb;
  let targetDb;
  let partialCreated = false;

  const totalStart = performance.now();

  try {
    sourceDb = new DatabaseSync(resolvedSource, { readOnly: true });
    const sourcePages = readPageStats(sourceDb);
    const sourceManifest = sourceDb
      .prepare(
        "SELECT schema_version, created_at, license, provider, source_sha256, accepted FROM manifest LIMIT 1"
      )
      .get();

    if (
      !sourceManifest ||
      (sourceManifest.schema_version !== 1 &&
        sourceManifest.schema_version !== 2) ||
      sourceManifest.provider !== "mangabaka"
    ) {
      throw new Error("Invalid or unsupported source catalog manifest");
    }

    const createdAt =
      typeof sourceManifest.created_at === "string" &&
      sourceManifest.created_at.trim()
        ? sourceManifest.created_at
        : new Date().toISOString();
    const sourceSha256 =
      typeof sourceManifest.source_sha256 === "string"
        ? sourceManifest.source_sha256
        : null;
    const license =
      typeof sourceManifest.license === "string"
        ? sourceManifest.license
        : "CC-BY-NC-SA-4.0";
    const provider = String(sourceManifest.provider);

    const snapshotId =
      typeof options.snapshotId === "string" && options.snapshotId.trim()
        ? options.snapshotId.trim()
        : limit !== undefined
          ? `${sourceSha256 ?? "mangabaka"}-limit-${limit}`
          : sourceSha256 ?? randomUUID();

    targetDb = new DatabaseSync(partialPath);
    partialCreated = true;

    // Use DELETE journal mode so no -wal/-shm sidecars remain after rename.
    targetDb.exec(`
      PRAGMA journal_mode = DELETE;
      PRAGMA synchronous = NORMAL;
      PRAGMA temp_store = MEMORY;
      PRAGMA cache_size = -65536;
      PRAGMA foreign_keys = ON;
    `);

    applyV3Schema(targetDb, { withIndexes: !deferIndexes, foreignKeys: true });

    const insertWorkStmt = targetDb.prepare(`
      INSERT INTO works (
        work_id, provider, external_id, title, normalized_title, search_text_json,
        norm_aliases_flat, norm_authors_flat, ascii_char_mask, exact_1char_mask,
        aliases_json, authors_json, format, status, content_rating,
        is_nsfw, synopsis_verified, cover_url, popular_score,
        chapter_count, latest_chapter_num, latest_chapter_at,
        taxonomy_known, updated_at, snapshot_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const selectSql =
      limit !== undefined
        ? "SELECT id, payload FROM works ORDER BY id ASC LIMIT ?"
        : "SELECT id, payload FROM works ORDER BY id ASC";
    const selectStmt = sourceDb.prepare(selectSql);
    const iterator =
      limit !== undefined ? selectStmt.iterate(limit) : selectStmt.iterate();

    let worksCount = 0;
    let verifiedSynopsisCount = 0;
    let skippedUnverifiedDescriptionCount = 0;
    let taxonomyKnownCount = 0;
    let batchCount = 0;
    const formatCounts = { manga: 0, manhwa: 0, manhua: 0 };
    const ratingCounts = {
      safe: 0,
      suggestive: 0,
      erotica: 0,
      pornographic: 0,
    };

    const insertStart = performance.now();
    targetDb.exec("BEGIN");

    for (const row of iterator) {
      const work = decodeCatalogPayload(row.payload);
      const synopsisVerified = extractVerifiedSynopsis(work);
      if (synopsisVerified !== null) {
        verifiedSynopsisCount += 1;
      } else if (
        typeof work.description === "string" &&
        work.description.trim().length > 0
      ) {
        skippedUnverifiedDescriptionCount += 1;
      }

      const isNsfw = work.contentRating === "safe" ? 0 : 1;
      const workId = `${work.provider}:${work.externalId}`;
      const normalizedTitle = normalizeWorkTitle(work);
      const flatFields = serializeCatalogFlatFields(work.aliases, work.authors ?? []);
      const charMasks = computeAsciiCharMasks(work.title, work.aliases, work.authors ?? []);

      insertWorkStmt.run(
        workId,
        work.provider,
        work.externalId,
        work.title,
        normalizedTitle,
        serializeCatalogSearchText(work.title, work.aliases, work.authors ?? []),
        flatFields.normAliasesFlat,
        flatFields.normAuthorsFlat,
        charMasks.asciiCharMask,
        charMasks.exact1CharMask,
        JSON.stringify(work.aliases),
        JSON.stringify(work.authors ?? []),
        work.format,
        "unknown",
        work.contentRating,
        isNsfw,
        synopsisVerified,
        null,
        0,
        0,
        null,
        null,
        0,
        createdAt,
        snapshotId
      );

      worksCount += 1;
      batchCount += 1;
      if (work.format in formatCounts) {
        formatCounts[work.format] += 1;
      }
      if (work.contentRating in ratingCounts) {
        ratingCounts[work.contentRating] += 1;
      }

      if (batchCount >= BATCH_SIZE) {
        targetDb.exec("COMMIT");
        targetDb.exec("BEGIN");
        batchCount = 0;
      }
    }

    targetDb.exec("COMMIT");
    const insertMs = performance.now() - insertStart;

    const beforeIndexesPages = readPageStats(targetDb);
    const beforeIndexesDbstat = readDbstatBreakdown(targetDb);

    let indexMs = 0;
    if (deferIndexes) {
      const indexStart = performance.now();
      applyV3Indexes(targetDb);
      indexMs = performance.now() - indexStart;
    }

    const ftsStart = performance.now();
    applyV3FtsIndex(targetDb);
    const ftsMs = performance.now() - ftsStart;

    let analyzeMs = 0;
    if (runAnalyze) {
      const analyzeStart = performance.now();
      targetDb.exec("ANALYZE;");
      analyzeMs = performance.now() - analyzeStart;
    }

    const notes = JSON.stringify({
      convertedFromSchemaVersion: sourceManifest.schema_version,
      unverifiedDescriptionsExcluded: skippedUnverifiedDescriptionCount,
      batchSize: BATCH_SIZE,
      deferredIndexes: deferIndexes,
    });

    targetDb
      .prepare(
        `INSERT INTO coverage_manifest (
          snapshot_id, schema_version, created_at, source_sha256,
          license, provider, works_count, bindings_count, chapters_count,
          taxonomy_known_count, verified_synopsis_count, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        snapshotId,
        SCHEMA_V3_VERSION,
        createdAt,
        sourceSha256,
        license,
        provider,
        worksCount,
        0,
        0,
        taxonomyKnownCount,
        verifiedSynopsisCount,
        notes
      );

    const verifyStart = performance.now();
    const integrity = targetDb.prepare("PRAGMA integrity_check").get();
    const fkViolation = targetDb.prepare("PRAGMA foreign_key_check").get();
    if (integrity?.integrity_check !== "ok" || fkViolation !== undefined) {
      throw new Error("Target v3 SQLite failed integrity or foreign key check");
    }
    const verifyMs = performance.now() - verifyStart;

    const afterIndexesPages = readPageStats(targetDb);
    const afterIndexesDbstat = readDbstatBreakdown(targetDb);

    targetDb.close();
    targetDb = undefined;
    sourceDb.close();
    sourceDb = undefined;

    await rename(partialPath, resolvedOut);
    partialCreated = false;

    const outStat = await stat(resolvedOut);
    const totalBuildMs = performance.now() - totalStart;

    return {
      schemaVersion: SCHEMA_V3_VERSION,
      snapshotId,
      sourcePath: resolvedSource,
      outPath: resolvedOut,
      limit: limit ?? null,
      sourceStats: {
        fileBytes: sourceFileStat.size,
        pageCount: sourcePages.pageCount,
        pageSize: sourcePages.pageSize,
        pageBytes: sourcePages.bytes,
        manifestAccepted: Number(sourceManifest.accepted ?? worksCount),
      },
      coverageManifest: {
        snapshot_id: snapshotId,
        schema_version: SCHEMA_V3_VERSION,
        created_at: createdAt,
        source_sha256: sourceSha256,
        license,
        provider,
        works_count: worksCount,
        bindings_count: 0,
        chapters_count: 0,
        taxonomy_known_count: taxonomyKnownCount,
        verified_synopsis_count: verifiedSynopsisCount,
      },
      fieldAudit: {
        unverifiedDescriptionsExcluded: skippedUnverifiedDescriptionCount,
        formatCounts,
        ratingCounts,
      },
      storage: {
        fileBytes: outStat.size,
        beforeIndexes: beforeIndexesPages,
        afterIndexes: afterIndexesPages,
        indexOverheadBytes:
          afterIndexesPages.bytes - beforeIndexesPages.bytes,
        dbstatBeforeIndexes: beforeIndexesDbstat,
        dbstatAfterIndexes: afterIndexesDbstat,
      },
      timingsMs: {
        insertWorks: Number(insertMs.toFixed(2)),
        createIndexes: Number(indexMs.toFixed(2)),
        buildFtsIndex: Number(ftsMs.toFixed(2)),
        analyze: Number(analyzeMs.toFixed(2)),
        integrityVerify: Number(verifyMs.toFixed(2)),
        totalBuild: Number(totalBuildMs.toFixed(2)),
      },
    };
  } finally {
    if (sourceDb) {
      try {
        sourceDb.close();
      } catch {
        // ignore close errors during cleanup
      }
    }
    if (targetDb) {
      try {
        targetDb.close();
      } catch {
        // ignore close errors during cleanup
      }
    }
    if (partialCreated) {
      await unlink(partialPath).catch(() => {});
    }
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
      limit: { type: "string" },
      "snapshot-id": { type: "string" },
      "eager-indexes": { type: "boolean", default: false },
    },
    strict: true,
    allowPositionals: false,
  });

  const summary = await buildCatalogV3({
    sourcePath: values.source,
    outPath: values.out,
    limit: values.limit !== undefined ? Number(values.limit) : undefined,
    snapshotId: values["snapshot-id"],
    deferIndexes: !values["eager-indexes"],
  });
  console.log(JSON.stringify(summary, null, 2));
}
