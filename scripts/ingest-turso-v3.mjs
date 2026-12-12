import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import {
  prefixFtsDdl,
  V3_FTS_TABLE_SQL,
  V3_FTS_TRIGGER_STATEMENTS,
  V3_INDEX_STATEMENTS,
  V3_TABLE_STATEMENTS,
} from "../src/server/lib/catalog/schema-v3.mjs";

const PRIMARY_ALLOWED_HOST_RE =
  /^yomirra-catalog-76aa8abcf1d9-557b061677e8(?:-[a-z0-9]+)?(?:\.[a-z0-9-]+)+\.turso\.io$/;
const STANDBY_ALLOWED_HOST_RE = /^yomirra-rzqllh(?:\.[a-z0-9-]+)+\.turso\.io$/;
const ALLOWED_NAMESPACE_RE = /^(?:yv3read_[a-f0-9]{12}_[ab]_|yv3stage_[ab]_|yv3_[ab]_)$/;
const TABLE_NAMES = [
  "works",
  "chapters",
  "work_taxonomy",
  "taxonomy_terms",
  "source_bindings",
  "coverage_manifest",
];
const TABLE_PATTERN = new RegExp(`\\b(${TABLE_NAMES.join("|")})\\b`, "g");

function loadDotEnv() {
  const env = { ...process.env };
  const envPath = resolve(".env");
  if (existsSync(envPath)) {
    for (const rawLine of readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!(key in env) || !env[key]) {
        env[key] = val;
      }
    }
  }
  return env;
}

function decodeJwtAccess(token) {
  try {
    const parts = String(token ?? "").trim().split(".");
    if (parts.length !== 3) return null;
    return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")).a ?? null;
  } catch {
    return null;
  }
}

function encodeArg(value) {
  if (value === null || value === undefined) return { type: "null" };
  if (typeof value === "string") return { type: "text", value };
  if (Number.isSafeInteger(value)) return { type: "integer", value: String(value) };
  if (typeof value === "number" && Number.isFinite(value)) return { type: "float", value };
  throw new Error(`Unsupported SQL scalar value: ${typeof value}`);
}

function decodeCell(cell) {
  if (!cell || cell.type === "null") return null;
  if (cell.type === "integer") return Number(cell.value);
  return cell.value ?? null;
}

function createHranaClient(originUrl, writeToken, readToken) {
  const stats = {
    requests: 0,
    rowsRead: 0,
    rowsWritten: 0,
    byPhase: {},
  };

  async function pipeline(specs, { token = writeToken, phase = "general", timeoutMs = 25_000, maxRetries = 4 } = {}) {
    const payload = JSON.stringify({
      requests: [
        ...specs.map(({ sql, args = [] }) => ({
          type: "execute",
          stmt: { sql, args: args.map(encodeArg) },
        })),
        { type: "close" },
      ],
    });

    let lastError;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const res = await fetch(new URL("/v2/pipeline", originUrl), {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: payload,
        });
        stats.requests += 1;
        if (res.status === 429 || res.status >= 500) {
          throw new Error(`HTTP_${res.status}`);
        }
        if (!res.ok) {
          const text = await res.text().catch(() => "");
          const err = new Error(`Turso HTTP ${res.status}: ${text.slice(0, 200)}`);
          err.statusCode = res.status;
          err.nonRetryable = true;
          throw err;
        }
        const json = await res.json();
        const phaseStat = (stats.byPhase[phase] ??= { requests: 0, rowsRead: 0, rowsWritten: 0 });
        phaseStat.requests += 1;

        return specs.map((spec, idx) => {
          const entry = json.results?.[idx];
          if (entry?.type !== "ok") {
            throw new Error(`Turso stmt ${idx} failed (${entry?.error?.code ?? "err"}): ${entry?.error?.message ?? "unknown"}`);
          }
          const result = entry.response.result;
          const rRead = Number.isFinite(result.rows_read) ? result.rows_read : 0;
          const rWritten = Number.isFinite(result.rows_written) ? result.rows_written : 0;
          stats.rowsRead += rRead;
          stats.rowsWritten += rWritten;
          phaseStat.rowsRead += rRead;
          phaseStat.rowsWritten += rWritten;
          if (spec.maxRows !== undefined && result.rows.length > spec.maxRows) {
            throw new Error(`Unexpected row cardinality (${result.rows.length} > ${spec.maxRows})`);
          }
          return {
            changes: result.affected_row_count ?? 0,
            rowsRead: rRead,
            rowsWritten: rWritten,
            rows: result.rows.map((row) =>
              Object.fromEntries(row.map((cell, ci) => [result.cols[ci].name, decodeCell(cell)])),
            ),
          };
        });
      } catch (err) {
        lastError = err;
        if (err?.nonRetryable || attempt === maxRetries) break;
        await new Promise((r) => setTimeout(r, 350 * (attempt + 1) ** 2));
      }
    }
    throw lastError;
  }

  return { pipeline, stats };
}

function prefixTablesDdl(sql, namespace) {
  return sql
    .replace(TABLE_PATTERN, (_, name) => `${namespace}${name}`)
    .replace(/\bidx_[a-z0-9_]+\b/g, (name) => `${namespace}${name}`);
}

const WORK_COLS = [
  "work_id",
  "provider",
  "external_id",
  "title",
  "normalized_title",
  "search_text_json",
  "norm_aliases_flat",
  "norm_authors_flat",
  "ascii_char_mask",
  "exact_1char_mask",
  "aliases_json",
  "authors_json",
  "format",
  "status",
  "content_rating",
  "is_nsfw",
  "synopsis_verified",
  "cover_url",
  "popular_score",
  "chapter_count",
  "latest_chapter_num",
  "latest_chapter_at",
  "taxonomy_known",
  "updated_at",
  "snapshot_id",
];

function resolveSlot(namespace, explicitSlot) {
  const inferredSlot = namespace.endsWith("_b_") ? "standby" : namespace.endsWith("_a_") ? "primary" : null;
  assert(inferredSlot, `Cannot infer slot from namespace: ${namespace}`);
  if (explicitSlot !== undefined && explicitSlot.trim() !== "") {
    const cleanSlot = explicitSlot.trim().toLowerCase();
    assert(cleanSlot === "primary" || cleanSlot === "standby", `Invalid --slot: ${explicitSlot}`);
    assert.equal(cleanSlot, inferredSlot, `Slot mismatch: --slot=${cleanSlot} conflicts with ${namespace}`);
    return cleanSlot;
  }
  return inferredSlot;
}

function validateSlotUrl(rawUrl, slot) {
  const originUrl = new URL(String(rawUrl ?? "").replace(/^(?:libsql|turso):\/\//, "https://"));
  const hostRe = slot === "standby" ? STANDBY_ALLOWED_HOST_RE : PRIMARY_ALLOWED_HOST_RE;
  assert(
    originUrl.protocol === "https:" &&
      !originUrl.port &&
      !originUrl.username &&
      !originUrl.password &&
      !originUrl.search &&
      !originUrl.hash &&
      originUrl.pathname === "/" &&
      hostRe.test(originUrl.hostname),
    `Unauthorized Turso ${slot} target host: ${originUrl.hostname}`,
  );
  return originUrl;
}

async function run() {
  const { values } = parseArgs({
    options: {
      db: { type: "string" },
      namespace: { type: "string" },
      slot: { type: "string" },
      limit: { type: "string" },
      calibrate: { type: "boolean", default: false },
      reset: { type: "boolean", default: false },
      "batch-rows": { type: "string", default: "100" },
      "stmts-per-req": { type: "string", default: "4" },
      checkpoint: { type: "string" },
      out: { type: "string" },
    },
  });

  assert(values.db && values.namespace, "Required: --db <local.sqlite> --namespace <valid catalog namespace>");
  const namespace = values.namespace.trim();
  assert(ALLOWED_NAMESPACE_RE.test(namespace), `Disallowed namespace: ${namespace}`);
  const slot = resolveSlot(namespace, values.slot);

  const env = loadDotEnv();
  const isStandby = slot === "standby";
  const rawUrl = (isStandby
    ? env.YOMIRRA_TURSO_STANDBY_URL
    : env.YOMIRRA_TURSO_URL || env.YOMIRRA_TURSO_STAGING_URL) || "";
  const originUrl = validateSlotUrl(rawUrl, slot);

  const writeToken = ((isStandby
    ? env.YOMIRRA_TURSO_STANDBY_WRITE_TOKEN
    : env.YOMIRRA_TURSO_WRITE_TOKEN || env.YOMIRRA_TURSO_STAGING_WRITE_TOKEN) || "").trim();
  const readToken = ((isStandby
    ? env.YOMIRRA_TURSO_STANDBY_READ_TOKEN
    : env.YOMIRRA_TURSO_READ_TOKEN || env.YOMIRRA_TURSO_STAGING_READ_TOKEN) || "").trim();
  assert.equal(decodeJwtAccess(writeToken), "rw", `Write token for ${slot} must have a === 'rw'`);
  assert.equal(decodeJwtAccess(readToken), "ro", `Read token for ${slot} must have a === 'ro'`);
  assert.notEqual(writeToken, readToken, "Write and read tokens must be distinct");

  const oppositeRawUrl = (isStandby
    ? env.YOMIRRA_TURSO_URL || env.YOMIRRA_TURSO_STAGING_URL
    : env.YOMIRRA_TURSO_STANDBY_URL) || "";
  if (oppositeRawUrl.trim()) {
    const oppositeOriginUrl = validateSlotUrl(oppositeRawUrl, isStandby ? "primary" : "standby");
    assert.notEqual(originUrl.origin, oppositeOriginUrl.origin, "Primary and standby Turso origins must be distinct");
  }
  const oppositeRead = ((isStandby
    ? env.YOMIRRA_TURSO_READ_TOKEN || env.YOMIRRA_TURSO_STAGING_READ_TOKEN
    : env.YOMIRRA_TURSO_STANDBY_READ_TOKEN) || "").trim();
  if (oppositeRead) {
    assert.notEqual(readToken, oppositeRead, "Primary and standby read tokens must be distinct");
  }
  const oppositeWrite = ((isStandby
    ? env.YOMIRRA_TURSO_WRITE_TOKEN || env.YOMIRRA_TURSO_STAGING_WRITE_TOKEN
    : env.YOMIRRA_TURSO_STANDBY_WRITE_TOKEN) || "").trim();
  if (oppositeWrite) {
    assert.notEqual(writeToken, oppositeWrite, "Primary and standby write tokens must be distinct");
  }

  const batchRows = Math.max(10, Math.min(200, Number(values["batch-rows"])));
  const stmtsPerReq = Math.max(1, Math.min(10, Number(values["stmts-per-req"])));
  const limit = values.limit ? Number(values.limit) : values.calibrate ? 1000 : null;
  const checkpointPath = resolve(values.checkpoint ?? `scratch/ingest-checkpoint-${slot}-${namespace.slice(0, -1)}.json`);

  const localDb = new DatabaseSync(resolve(values.db), { readOnly: true });
  const hrana = createHranaClient(originUrl, writeToken, readToken);
  const startMs = performance.now();

  try {
    const localCounts = localDb
      .prepare(`
        SELECT
          (SELECT COUNT(*) FROM works) AS works,
          (SELECT COUNT(*) FROM taxonomy_terms) AS taxonomy_terms,
          (SELECT COUNT(*) FROM work_taxonomy) AS work_taxonomy,
          (SELECT COUNT(*) FROM source_bindings) AS source_bindings,
          (SELECT COUNT(*) FROM chapters) AS chapters,
          (SELECT COUNT(*) FROM coverage_manifest) AS coverage_manifest
      `)
      .get();
    const localManifest = localDb
      .prepare("SELECT * FROM coverage_manifest ORDER BY created_at DESC LIMIT 1")
      .get();
    assert(localManifest?.schema_version === 3, "Local DB must be schema_version 3");
    const isReadable = localManifest.notes === "readable-only-v1";
    if (namespace.startsWith("yv3read_") || isReadable) {
      assert(isReadable && namespace.startsWith(`yv3read_${localManifest.snapshot_id.slice(0, 12)}_`),
        "Readable artifacts must use their own snapshot-specific namespace");
      assert(!values.reset && !values.calibrate && !values.limit, "Readable snapshots require a complete additive ingest");
      const [existing] = await hrana.pipeline([{
        sql: "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
        args: [`${namespace}coverage_manifest`],
        maxRows: 1,
      }], { token: readToken, phase: "readable-namespace-check" });
      if (existing.rows.length) {
        const [existingManifest] = await hrana.pipeline([{
          sql: `SELECT snapshot_id FROM "${namespace}coverage_manifest" LIMIT 1`,
          maxRows: 1,
        }], { token: readToken, phase: "readable-manifest-check" });
        if (existingManifest.rows.length) {
          assert.equal(existingManifest.rows[0].snapshot_id, localManifest.snapshot_id, "Readable snapshot namespace collision");
          console.log(JSON.stringify({ status: "ALREADY_INGESTED", namespace, snapshot: localManifest.snapshot_id }));
          return;
        }
      }
    }

    // Capture legacy baseline counts if legacy `works` table exists (must stay untouched after ingest).
    const [legacyTableCheck] = await hrana.pipeline(
      [{ sql: "SELECT name FROM sqlite_master WHERE type='table' AND name='works'", maxRows: 1 }],
      { token: readToken, phase: "legacy-baseline" },
    );
    const hasLegacyWorksTable = legacyTableCheck.rows.length > 0;
    let legacyWorksBefore = null;
    if (hasLegacyWorksTable) {
      const [legacyBefore] = await hrana.pipeline(
        [{ sql: "SELECT COUNT(*) AS cnt FROM works", maxRows: 1 }],
        { token: readToken, phase: "legacy-baseline" },
      );
      legacyWorksBefore = legacyBefore.rows[0].cnt;
    }

    if (values.reset) {
      const dropSpecs = [
        ...["ai", "ad", "au"].map((suffix) => ({
          sql: `DROP TRIGGER IF EXISTS "${namespace}trg_works_fts_${suffix}"`,
          maxRows: 0,
        })),
        { sql: `DROP TABLE IF EXISTS "${namespace}works_fts"`, maxRows: 0 },
        ...["work_taxonomy", "chapters", "source_bindings", "taxonomy_terms", "works", "coverage_manifest"].map(
          (t) => ({ sql: `DROP TABLE IF EXISTS "${namespace}${t}"`, maxRows: 0 }),
        ),
      ];
      await hrana.pipeline(dropSpecs, { phase: "reset-tables" });
    }

    // Create slot tables cleanly (secondary indexes deferred until after bulk INSERT!).
    const createTableSpecs = V3_TABLE_STATEMENTS.map((stmt) => ({
      sql: prefixTablesDdl(stmt, namespace),
      maxRows: 0,
    }));
    await hrana.pipeline(createTableSpecs, { phase: "create-tables" });

    let checkpoint = { lastWorkId: "", worksInserted: 0, ftsLastRowId: 0, auxiliaryDone: false, indexesDone: false };
    if (!values.reset && !values.calibrate && existsSync(checkpointPath)) {
      try {
        const saved = JSON.parse(await readFile(checkpointPath, "utf8"));
        if (saved?.namespace === namespace && typeof saved.lastWorkId === "string") {
          checkpoint = { ftsLastRowId: 0, ...saved };
        }
      } catch {
        // Ignore corrupted checkpoint and start cleanly from remote count / upsert
      }
    }

    const totalTargetWorks = limit ?? localCounts.works;
    const selectWorksStmt = localDb.prepare(
      `SELECT ${WORK_COLS.join(", ")} FROM works WHERE work_id > ? ORDER BY work_id ASC LIMIT ?`,
    );
    const placeholders = `(${WORK_COLS.map(() => "?").join(", ")})`;

    let cursor = checkpoint.lastWorkId;
    let worksIngested = checkpoint.worksInserted;
    const chunkSize = batchRows * stmtsPerReq;

    while (worksIngested < totalTargetWorks) {
      const remaining = totalTargetWorks - worksIngested;
      const rows = selectWorksStmt.all(cursor, Math.min(chunkSize, remaining));
      if (rows.length === 0) break;

      const specs = [];
      for (let i = 0; i < rows.length; i += batchRows) {
        const slice = rows.slice(i, i + batchRows);
        specs.push({
          sql: `INSERT INTO "${namespace}works" (${WORK_COLS.join(", ")}) VALUES ${slice
            .map(() => placeholders)
            .join(", ")} ON CONFLICT(work_id) DO NOTHING`,
          args: slice.flatMap((r) => WORK_COLS.map((c) => r[c] ?? null)),
          maxRows: 0,
        });
      }

      await hrana.pipeline(specs, { phase: "insert-works", timeoutMs: 30_000 });
      cursor = rows[rows.length - 1].work_id;
      worksIngested += rows.length;

      if (!values.calibrate) {
        await mkdir(dirname(checkpointPath), { recursive: true });
        await writeFile(
          checkpointPath,
          JSON.stringify({
            namespace,
            lastWorkId: cursor,
            worksInserted: worksIngested,
            ftsLastRowId: checkpoint.ftsLastRowId ?? 0,
            snapshotId: localManifest.snapshot_id,
          }),
        );
      }
      if (worksIngested % 20_000 === 0 || worksIngested >= totalTargetWorks) {
        console.error(
          `[${namespace}] works ${worksIngested}/${totalTargetWorks} | rw=${hrana.stats.rowsWritten} rr=${hrana.stats.rowsRead}`,
        );
      }
    }

    // Create secondary indexes AFTER bulk INSERT.
    const indexSpecs = V3_INDEX_STATEMENTS.map((stmt) => ({
      sql: prefixTablesDdl(stmt, namespace),
      maxRows: 0,
    }));
    await hrana.pipeline(indexSpecs, { phase: "create-indexes", timeoutMs: 60_000 });

    // Create and populate FTS5 trigram external-content index in bounded batches, then attach sync triggers.
    await hrana.pipeline(
      [{ sql: prefixFtsDdl(V3_FTS_TABLE_SQL, namespace), maxRows: 0 }],
      { phase: "build-fts", timeoutMs: 30_000 },
    );
    const [maxRidRes] = await hrana.pipeline(
      [{ sql: `SELECT COALESCE(MAX(rowid), 0) AS max_rid FROM "${namespace}works"`, maxRows: 1 }],
      { token: readToken, phase: "build-fts-range", timeoutMs: 25_000 },
    );
    const maxRid = Number(maxRidRes.rows[0]?.max_rid ?? 0);
    let ftsLastRowId = Number(checkpoint.ftsLastRowId ?? 0);
    const FTS_CHUNK = 10_000;
    while (ftsLastRowId < maxRid) {
      const nextRid = Math.min(maxRid, ftsLastRowId + FTS_CHUNK);
      await hrana.pipeline(
        [
          {
            sql: `INSERT INTO "${namespace}works_fts"(rowid, normalized_title, norm_aliases_flat, norm_authors_flat)
              SELECT rowid, normalized_title, norm_aliases_flat, norm_authors_flat
              FROM "${namespace}works" WHERE rowid > ? AND rowid <= ? ORDER BY rowid ASC`,
            args: [ftsLastRowId, nextRid],
            maxRows: 0,
          },
        ],
        { phase: "build-fts", timeoutMs: 45_000 },
      );
      ftsLastRowId = nextRid;
      checkpoint.ftsLastRowId = ftsLastRowId;
      if (!values.calibrate) {
        await mkdir(dirname(checkpointPath), { recursive: true });
        await writeFile(
          checkpointPath,
          JSON.stringify({
            namespace,
            lastWorkId: cursor,
            worksInserted: worksIngested,
            ftsLastRowId,
            snapshotId: localManifest.snapshot_id,
          }),
        );
      }
      if (ftsLastRowId % 50_000 === 0 || ftsLastRowId >= maxRid) {
        console.error(`[${namespace}] fts5 ${ftsLastRowId}/${maxRid} | rw=${hrana.stats.rowsWritten}`);
      }
    }
    await hrana.pipeline(
      V3_FTS_TRIGGER_STATEMENTS.map((stmt) => ({
        sql: prefixFtsDdl(stmt, namespace),
        maxRows: 0,
      })),
      { phase: "build-fts", timeoutMs: 25_000 },
    );

    if (values.calibrate) {
      const [ftsProbe] = await hrana.pipeline(
        [
          {
            sql: `SELECT COUNT(*) AS cnt FROM "${namespace}works_fts" WHERE "${namespace}works_fts" MATCH ?`,
            args: ['"the"'],
            maxRows: 1,
          },
        ],
        { token: readToken, phase: "fts-ro-probe" },
      );
      const insertPhase = hrana.stats.byPhase["insert-works"] ?? { rowsWritten: 0, rowsRead: 0, requests: 0 };
      const idxPhase = hrana.stats.byPhase["create-indexes"] ?? { rowsWritten: 0, rowsRead: 0, requests: 0 };
      const ftsPhase = hrana.stats.byPhase["build-fts"] ?? { rowsWritten: 0, rowsRead: 0, requests: 0 };
      const ratioInsertPerWork = worksIngested > 0 ? insertPhase.rowsWritten / worksIngested : 0;
      const ratioIdxPerWork = worksIngested > 0 ? idxPhase.rowsWritten / worksIngested : 0;
      const ratioFtsPerWork = worksIngested > 0 ? ftsPhase.rowsWritten / worksIngested : 0;
      const projOneSlot = Math.round(localCounts.works * (ratioInsertPerWork + ratioIdxPerWork + ratioFtsPerWork));
      const projTwoSlots = projOneSlot * 2 + 5_000;
      const out = {
        mode: "calibration",
        namespace,
        calibratedWorks: worksIngested,
        totalCatalogWorks: localCounts.works,
        insertPhase,
        indexPhase: idxPhase,
        ftsPhase,
        ftsMatchTheCount: ftsProbe.rows[0]?.cnt ?? 0,
        totalRowsWritten: hrana.stats.rowsWritten,
        totalRowsRead: hrana.stats.rowsRead,
        projectedSingleSlotRowsWritten: projOneSlot,
        projectedTwoSlotsRowsWritten: projTwoSlots,
        pctOf10MMonthlyWriteCap: Number(((projTwoSlots / 10_000_000) * 100).toFixed(2)),
        exceeds50PctCap: projTwoSlots > 5_000_000,
      };
      if (values.out) {
        await mkdir(dirname(resolve(values.out)), { recursive: true });
        await writeFile(resolve(values.out), `${JSON.stringify(out, null, 2)}\n`);
      }
      console.log(JSON.stringify(out, null, 2));
      return;
    }

    // Insert auxiliary tables (`taxonomy_terms`, `work_taxonomy`, `source_bindings`, `chapters`, `coverage_manifest`).
    const auxSpecs = [
      {
        table: "taxonomy_terms",
        cols: ["term_id", "label", "category", "aliases_json"],
        conflict: "ON CONFLICT(term_id) DO UPDATE SET label=excluded.label, category=excluded.category, aliases_json=excluded.aliases_json",
      },
      {
        table: "work_taxonomy",
        cols: ["work_id", "term_id", "source_provenance"],
        conflict: "ON CONFLICT(work_id, term_id) DO UPDATE SET source_provenance=excluded.source_provenance",
      },
      {
        table: "source_bindings",
        cols: [
          "binding_id",
          "work_id",
          "source_id",
          "source_manga_id",
          "confidence",
          "title_match_score",
          "last_synced_at",
          "is_available",
        ],
        conflict:
          "ON CONFLICT(binding_id) DO UPDATE SET work_id=excluded.work_id, confidence=excluded.confidence, title_match_score=excluded.title_match_score, last_synced_at=excluded.last_synced_at, is_available=excluded.is_available",
      },
      {
        table: "chapters",
        cols: [
          "chapter_pk",
          "work_id",
          "source_id",
          "source_chapter_id",
          "chapter_number",
          "chapter_label",
          "language",
          "published_at",
          "updated_at",
        ],
        conflict:
          "ON CONFLICT(chapter_pk) DO UPDATE SET chapter_number=excluded.chapter_number, chapter_label=excluded.chapter_label, published_at=excluded.published_at, updated_at=excluded.updated_at",
      },
    ];

    for (const aux of auxSpecs) {
      const rows = localDb.prepare(`SELECT ${aux.cols.join(", ")} FROM ${aux.table}`).all();
      const ph = `(${aux.cols.map(() => "?").join(", ")})`;
      for (let i = 0; i < rows.length; i += 100) {
        const slice = rows.slice(i, i + 100);
        await hrana.pipeline(
          [
            {
              sql: `INSERT INTO "${namespace}${aux.table}" (${aux.cols.join(", ")}) VALUES ${slice
                .map(() => ph)
                .join(", ")} ${aux.conflict}`,
              args: slice.flatMap((r) => aux.cols.map((c) => r[c] ?? null)),
              maxRows: 0,
            },
          ],
          { phase: `aux-${aux.table}` },
        );
      }
    }

    const manifests = localDb
      .prepare(
        "SELECT snapshot_id, schema_version, created_at, source_sha256, license, provider, works_count, bindings_count, chapters_count, taxonomy_known_count, verified_synopsis_count, notes FROM coverage_manifest",
      )
      .all();
    for (const m of manifests) {
      await hrana.pipeline(
        [
          {
            sql: `INSERT INTO "${namespace}coverage_manifest" (
              snapshot_id, schema_version, created_at, source_sha256, license, provider,
              works_count, bindings_count, chapters_count, taxonomy_known_count, verified_synopsis_count, notes
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(snapshot_id) DO NOTHING`,
            args: [
              m.snapshot_id,
              m.schema_version,
              m.created_at,
              m.source_sha256,
              m.license,
              m.provider,
              m.works_count,
              m.bindings_count,
              m.chapters_count,
              m.taxonomy_known_count,
              m.verified_synopsis_count,
              m.notes ?? null,
            ],
            maxRows: 0,
          },
        ],
        { phase: "manifest" },
      );
    }

    await hrana.pipeline(
      ["works", "work_taxonomy", "source_bindings", "chapters"].map((t) => ({
        sql: `ANALYZE "${namespace}${t}"`,
        maxRows: 0,
      })),
      { phase: "analyze", timeoutMs: 40_000 },
    );

    // Verify with read-only token + check legacy v2 isolation + verify ro rejects INSERT.
    const [verifyCounts, verifyManifest, legacyAfter] = await hrana.pipeline(
      [
        {
          sql: `SELECT
            (SELECT COUNT(*) FROM "${namespace}works") AS works,
            (SELECT COUNT(*) FROM "${namespace}taxonomy_terms") AS taxonomy_terms,
            (SELECT COUNT(*) FROM "${namespace}work_taxonomy") AS work_taxonomy,
            (SELECT COUNT(*) FROM "${namespace}source_bindings") AS source_bindings,
            (SELECT COUNT(*) FROM "${namespace}chapters") AS chapters,
            (SELECT COUNT(*) FROM "${namespace}coverage_manifest") AS coverage_manifest`,
          maxRows: 1,
        },
        {
          sql: `SELECT snapshot_id, schema_version, source_sha256, works_count, bindings_count, chapters_count, taxonomy_known_count, verified_synopsis_count FROM "${namespace}coverage_manifest" ORDER BY created_at DESC LIMIT 1`,
          maxRows: 1,
        },
        {
          sql: hasLegacyWorksTable
            ? "SELECT COUNT(*) AS cnt FROM works"
            : "SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type='table' AND name='works'",
          maxRows: 1,
        },
      ],
      { token: readToken, phase: "verify-ro" },
    );

    const hostedCounts = verifyCounts.rows[0];
    assert.equal(hostedCounts.works, localCounts.works, "Hosted works count mismatch");
    assert.equal(hostedCounts.taxonomy_terms, localCounts.taxonomy_terms, "Hosted taxonomy_terms mismatch");
    assert.equal(hostedCounts.work_taxonomy, localCounts.work_taxonomy, "Hosted work_taxonomy mismatch");
    assert.equal(hostedCounts.source_bindings, localCounts.source_bindings, "Hosted source_bindings mismatch");
    assert.equal(hostedCounts.chapters, localCounts.chapters, "Hosted chapters mismatch");
    assert.equal(verifyManifest.rows[0].snapshot_id, localManifest.snapshot_id, "Snapshot ID mismatch");
    assert.equal(verifyManifest.rows[0].source_sha256, localManifest.source_sha256, "Canonical source_sha256 mismatch");
    assert.equal(
      legacyAfter.rows[0].cnt,
      hasLegacyWorksTable ? legacyWorksBefore : 0,
      hasLegacyWorksTable ? "Legacy v2 works table must be untouched" : "Fresh DB must remain free of legacy works table",
    );

    // Verify read-only credential cannot perform INSERT.
    let roWriteRejectedStatus = null;
    try {
      await hrana.pipeline(
        [
          {
            sql: `INSERT INTO "${namespace}taxonomy_terms" (term_id, label, category, aliases_json) VALUES ('__ro_probe__', 'Probe', 'raw', '[]')`,
            maxRows: 0,
          },
        ],
        { token: readToken, phase: "ro-boundary-probe", maxRetries: 0 },
      );
      throw new Error("CRITICAL: Read-only token unexpectedly permitted INSERT!");
    } catch (err) {
      const msg = String(err?.message ?? "");
      assert(
        err?.statusCode === 401 || err?.statusCode === 403 || /\(BLOCKED\).*write operations are forbidden/i.test(msg),
        `Expected 401/403 or Turso BLOCKED on ro INSERT, got ${msg}`,
      );
      roWriteRejectedStatus = err?.statusCode ?? "TURSO_BLOCKED_RO";
    }

    const report = {
      mode: "full-ingest",
      slot,
      targetHost: originUrl.hostname,
      namespace,
      dbPath: values.db,
      snapshotId: localManifest.snapshot_id,
      sourceSha256: localManifest.source_sha256,
      localCounts,
      hostedCounts,
      hostedManifest: verifyManifest.rows[0],
      legacyV2WorksUnchanged: legacyWorksBefore,
      roWriteRejectedStatus,
      durationMs: Number((performance.now() - startMs).toFixed(1)),
      hranaStats: hrana.stats,
    };

    if (values.out) {
      await mkdir(dirname(resolve(values.out)), { recursive: true });
      await writeFile(resolve(values.out), `${JSON.stringify(report, null, 2)}\n`);
    }
    console.log(JSON.stringify(report, null, 2));
  } finally {
    localDb.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
