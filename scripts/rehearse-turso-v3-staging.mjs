/**
 * Isolated Dual-Slot Turso v3 Staging Rehearsal & Non-Destructive Guardrail Proof.
 *
 * - Reads the canonical input and rehearses slot changes over loopback.
 * - The optional hosted audit probes only a separately configured staging database.
 * - Executes full 240,827-work Slot A ingestion, enriched + Q12-synced Slot B build,
 *   loopback Hrana `/v2/pipeline` dual-slot servers, end-to-end `CatalogIndex` queries,
 *   `EXPLAIN QUERY PLAN` verification, atomic CAS switch (`SWITCH_CATALOG_LUA`),
 *   fail-closed empty/conflict guards, and instant rollback in an `os.tmpdir()` workspace.
 */

import { createHash, randomBytes } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { createServer } from "vite";
import { buildCatalogV3 } from "./build-catalog-v3.mjs";
import {
  CATALOG_POINTER_KEY,
  SWITCH_CATALOG_LUA,
  isSnapshot,
  selectCatalogSlot,
} from "../src/server/lib/metadata/catalog-slots.mjs";
import { normalizeTitle } from "../src/shared/lib/normalize-title.mjs";
import { readBoundedResponseJson } from "../src/server/lib/security/read-bounded-json.ts";

const CANONICAL_SOURCE_PATH = "data/canonical/candidate-20261127/catalog.sqlite";
const EVIDENCE_OUTPUT_DIR = "artifacts/assessment-2026-12-01/evidence";

const TURSO_FREE_QUOTAS = {
  storageBytesDecimal: 5 * 1000 * 1000 * 1000,
  rowsReadPerMonth: 500_000_000,
  rowsWrittenPerMonth: 10_000_000,
};

function assert(condition, message) {
  if (!condition) {
    throw new Error(`Staging rehearsal assertion failed: ${message}`);
  }
}

function parseDotEnvText(raw) {
  const result = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let value = trimmed.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

function decodeJwtPayloadSafe(token) {
  if (typeof token !== "string" || !token.trim()) return null;
  const parts = token.trim().split(".");
  if (parts.length !== 3) return null;
  try {
    const json = Buffer.from(parts[1], "base64url").toString("utf8");
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function normalizeTursoOrigin(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  try {
    const u = new URL(rawUrl.trim().replace(/^(?:libsql|turso):\/\//, "https://"));
    if (u.protocol !== "https:" || u.username || u.password || u.port || u.pathname !== "/" || u.search || u.hash ||
        !/^[a-z0-9-]+(?:\.[a-z0-9-]+)?\.turso\.io$/.test(u.hostname)) return null;
    return u.origin;
  } catch {
    return null;
  }
}

async function probeRemoteTursoReadOnly(origin, readToken) {
  if (!origin || !readToken) {
    return {
      checked: false,
      reason: "missing-url-or-token",
    };
  }
  const started = performance.now();
  try {
    const res = await fetch(`${origin}/v2/pipeline`, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
      headers: {
        Authorization: `Bearer ${readToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        requests: [
          {
            type: "execute",
            stmt: {
              sql: "SELECT count(*) AS table_count FROM sqlite_master WHERE type='table'",
              args: [],
            },
          },
          { type: "close" },
        ],
      }),
    });

    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return {
        checked: true,
        ok: false,
        httpStatus: res.status,
      };
    }
    const parsed = await readBoundedResponseJson(res, 32 * 1024);
    const execResult = parsed?.results?.[0]?.response?.result;
    const rawCount = execResult?.rows?.[0]?.[0]?.value;
    const tableCount = typeof rawCount === "string" ? Number(rawCount) : NaN;
    const readCounter = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;
    return {
      checked: true,
      ok: Number.isSafeInteger(tableCount) && tableCount >= 0,
      httpStatus: res.status,
      tableCount: readCounter(tableCount),
      rowsRead: readCounter(execResult?.rows_read),
      rowsWritten: readCounter(execResult?.rows_written),
      latencyMs: Number((performance.now() - started).toFixed(2)),
    };
  } catch {
    return {
      checked: true,
      ok: false,
      error: "remote-probe-failed",
    };
  }
}

function encodeHranaCell(value) {
  if (value === null || value === undefined) return { type: "null" };
  if (typeof value === "number") {
    return Number.isSafeInteger(value)
      ? { type: "integer", value: String(value) }
      : { type: "float", value };
  }
  if (value instanceof Uint8Array) {
    return { type: "blob", base64: Buffer.from(value).toString("base64") };
  }
  return { type: "text", value: String(value) };
}

function decodeHranaArg(arg) {
  if (!arg || arg.type === "null") return null;
  if (arg.type === "integer") return Number(arg.value);
  if (arg.type === "float") return Number(arg.value);
  if (arg.type === "blob" && typeof arg.base64 === "string") {
    return Buffer.from(arg.base64, "base64");
  }
  return typeof arg.value === "string" ? arg.value : String(arg.value ?? "");
}

async function startLoopbackHranaServer(label, dbPath, token) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const stats = {
    label,
    pipelineRequests: 0,
    statementsExecuted: 0,
    rowsReturned: 0,
    rowsWritten: 0,
    unauthorizedRequests: 0,
  };

  const server = http.createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/v2/pipeline") {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not found" }));
      return;
    }

    const auth = req.headers.authorization;
    if (auth !== `Bearer ${token}`) {
      stats.unauthorizedRequests += 1;
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }

    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const requests = Array.isArray(body?.requests) ? body.requests : [];
        stats.pipelineRequests += 1;

        const results = requests.map((entry) => {
          if (entry?.type === "close") {
            return { type: "ok", response: { type: "close" } };
          }
          if (entry?.type !== "execute" || typeof entry?.stmt?.sql !== "string") {
            return {
              type: "error",
              error: { message: "Unsupported pipeline request", code: "PROTOCOL_ERROR" },
            };
          }
          const sql = entry.stmt.sql;
          const args = Array.isArray(entry.stmt.args)
            ? entry.stmt.args.map(decodeHranaArg)
            : [];
          try {
            const stmt = db.prepare(sql);
            const rawRows = stmt.all(...args);
            const colNames = rawRows.length > 0 ? Object.keys(rawRows[0]) : [];
            stats.statementsExecuted += 1;
            stats.rowsReturned += rawRows.length;
            return {
              type: "ok",
              response: {
                type: "execute",
                result: {
                  cols: colNames.map((name) => ({ name, decltype: null })),
                  rows: rawRows.map((row) =>
                    colNames.map((name) => encodeHranaCell(row[name]))
                  ),
                  affected_row_count: 0,
                  last_insert_rowid: null,
                  rows_written: 0,
                },
              },
            };
          } catch (sqlErr) {
            return {
              type: "error",
              error: {
                message: sqlErr instanceof Error ? sqlErr.message : "SQL error",
                code: "SQLITE_ERROR",
              },
            };
          }
        });

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ baton: null, base_url: null, results }));
      } catch {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Invalid JSON" }));
      }
    });
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => resolveListen());
  });

  const addr = server.address();
  assert(addr && typeof addr === "object", `Failed to bind loopback server ${label}`);

  return {
    origin: `http://127.0.0.1:${addr.port}`,
    stats,
    async close() {
      await new Promise((resolveClose) => server.close(() => resolveClose()));
      db.close();
    },
  };
}

class SimulatedPointerStore {
  constructor(primarySnapshot, standbySnapshot) {
    this.primarySnapshot = primarySnapshot;
    this.standbySnapshot = standbySnapshot;
    this.pointerValue = null;
    this.history = [];
  }

  getRawPointer() {
    return this.pointerValue;
  }

  evalSwitch(script, numKeys, key, expected, target, primaryDefault) {
    assert(script === SWITCH_CATALOG_LUA, "Must execute canonical SWITCH_CATALOG_LUA");
    assert(numKeys === 1 && key === CATALOG_POINTER_KEY, "Must target CATALOG_POINTER_KEY");
    // Exact SWITCH_CATALOG_LUA semantics:
    // local current=redis.call('GET',KEYS[1])
    // if not current then current=ARGV[3] end
    // if current~=ARGV[1] then return 0 end
    // redis.call('SET',KEYS[1],ARGV[2])
    // return 1
    let current = this.pointerValue;
    if (!current) current = primaryDefault;
    if (current !== expected) {
      return 0;
    }
    this.pointerValue = target;
    this.history.push({
      previous: current,
      next: target,
      at: new Date().toISOString(),
    });
    return 1;
  }
}

async function validateSlotOverPipeline(slot) {
  try {
    const res = await fetch(`${slot.origin}/v2/pipeline`, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(2500),
      headers: {
        Authorization: `Bearer ${slot.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        requests: [
          {
            type: "execute",
            stmt: {
              sql: "SELECT name FROM sqlite_master WHERE type='table' AND name='coverage_manifest'",
              args: [],
            },
          },
          {
            type: "execute",
            stmt: {
              sql: "SELECT snapshot_id, schema_version, works_count FROM coverage_manifest ORDER BY created_at DESC LIMIT 1",
              args: [],
            },
          },
          {
            type: "execute",
            stmt: {
              sql: "SELECT COUNT(*) AS actual_works FROM works",
              args: [],
            },
          },
          { type: "close" },
        ],
      }),
    });
    if (!res.ok) {
      return { valid: false, reason: `HTTP_${res.status}` };
    }
    const payload = await res.json();
    const r0 = payload?.results?.[0];
    const r1 = payload?.results?.[1];
    const r2 = payload?.results?.[2];
    if (
      r0?.type !== "ok" ||
      (r0.response?.result?.rows?.length ?? 0) === 0 ||
      r1?.type !== "ok" ||
      r2?.type !== "ok"
    ) {
      return { valid: false, reason: "MISSING_V3_TABLES_OR_MANIFEST" };
    }
    const manifestRow = r1.response.result.rows[0];
    const manifestSnapshot = manifestRow?.[0]?.value;
    const schemaVersion = Number(manifestRow?.[1]?.value);
    const manifestWorks = Number(manifestRow?.[2]?.value);
    const actualWorks = Number(r2.response.result.rows?.[0]?.[0]?.value);
    if (schemaVersion !== 3) {
      return { valid: false, reason: `UNSUPPORTED_SCHEMA_${schemaVersion}` };
    }
    if (manifestSnapshot !== slot.snapshot) {
      return { valid: false, reason: "SNAPSHOT_ID_MISMATCH" };
    }
    if (!Number.isSafeInteger(actualWorks) || actualWorks <= 0 || actualWorks !== manifestWorks) {
      return { valid: false, reason: "EMPTY_OR_COUNT_MISMATCH" };
    }
    return {
      valid: true,
      schemaVersion,
      snapshotId: manifestSnapshot,
      worksCount: actualWorks,
    };
  } catch (err) {
    return {
      valid: false,
      reason: err instanceof Error ? err.message : "PROBE_FAILED",
    };
  }
}

function buildEnrichedSlotBCandidates(snapshotId) {
  const syncedAt = "2026-12-02T12:00:00.000Z";
  const candidates = [
    {
      work: {
        workId: "mangabaka:9100001",
        externalId: 9100001,
        title: "Solo Leveling Staging",
        aliases: ["Na Honjaman Level Up", "Petualangan Solo"],
        authors: ["Chugong"],
        format: "manhwa",
        status: "completed",
        contentRating: "safe",
        verifiedFirstPartyDescription: false,
        description: "UNPROVEN_SCRAPED_BLURB_DO_NOT_LEAK",
        coverUrl: "https://cdn.example/9100001.jpg",
        popularScore: 9900,
        chapterCount: 2,
        latestChapterNum: 102,
        latestChapterAt: syncedAt,
        taxonomyKnown: true,
        updatedAt: syncedAt,
        snapshotId,
      },
      inUserLibrary: true,
      hasNewUpdate: true,
      bindings: [
        {
          sourceId: "komiku-ii",
          sourceMangaId: "k-solo-staging",
          confidence: "CONFIRMED",
          titleMatchScore: 1.0,
          lastSyncedAt: syncedAt,
          isAvailable: true,
        },
        {
          sourceId: "mangadex",
          sourceMangaId: "md-solo-staging",
          confidence: "HIGH_CONFIDENCE",
          titleMatchScore: 0.96,
          lastSyncedAt: syncedAt,
          isAvailable: true,
        },
      ],
      taxonomyTerms: [
        { termId: "genre:action", label: "Action", category: "genre", aliases: ["Aksi"] },
        { termId: "genre:fantasy", label: "Fantasy", category: "genre", aliases: ["Fantasi"] },
      ],
      chapters: [
        {
          sourceId: "komiku-ii",
          sourceChapterId: "solo-ch-101",
          chapterNumber: 101,
          chapterLabel: "Ch. 101",
          language: "id",
          publishedAt: "2026-12-01T10:00:00.000Z",
          updatedAt: syncedAt,
        },
        {
          sourceId: "komiku-ii",
          sourceChapterId: "solo-ch-102",
          chapterNumber: 102,
          chapterLabel: "Ch. 102",
          language: "id",
          publishedAt: syncedAt,
          updatedAt: syncedAt,
        },
      ],
    },
    {
      work: {
        workId: "mangabaka:9100002",
        externalId: 9100002,
        title: "Chronicles of Harem Kingdom",
        aliases: ["Hikayat Harem"],
        authors: ["Aoi Author"],
        format: "manhwa",
        status: "ongoing",
        contentRating: "safe",
        verifiedFirstPartyDescription: true,
        description: "Official verified publisher synopsis for Slot B.",
        popularScore: 9800,
        chapterCount: 1,
        latestChapterNum: 55,
        latestChapterAt: syncedAt,
        taxonomyKnown: true,
        updatedAt: syncedAt,
        snapshotId,
      },
      bindings: [
        {
          sourceId: "komiku-ii",
          sourceMangaId: "k-harem-staging",
          confidence: "HIGH_CONFIDENCE",
          titleMatchScore: 0.95,
          lastSyncedAt: syncedAt,
          isAvailable: true,
        },
      ],
      taxonomyTerms: [
        { termId: "genre:action", label: "Action", category: "genre" },
        { termId: "genre:harem", label: "Harem", category: "genre" },
      ],
      chapters: [
        {
          sourceId: "komiku-ii",
          sourceChapterId: "harem-ch-55",
          chapterNumber: 55,
          chapterLabel: "Ch. 55",
          language: "id",
          publishedAt: syncedAt,
          updatedAt: syncedAt,
        },
      ],
    },
    {
      work: {
        workId: "mangabaka:9100003",
        externalId: 9100003,
        title: "Mystery Unknown Taxonomy",
        aliases: ["Misteri Taksonomi"],
        authors: ["Unknown Tax Author"],
        format: "manga",
        status: "ongoing",
        contentRating: "safe",
        verifiedFirstPartyDescription: true,
        description: "Verified synopsis on Q13 unknown taxonomy work.",
        popularScore: 9700,
        chapterCount: 1,
        latestChapterNum: 12,
        latestChapterAt: syncedAt,
        taxonomyKnown: false,
        updatedAt: syncedAt,
        snapshotId,
      },
      bindings: [
        {
          sourceId: "mangadex",
          sourceMangaId: "md-q13-staging",
          confidence: "CONFIRMED",
          titleMatchScore: 0.99,
          lastSyncedAt: syncedAt,
          isAvailable: true,
        },
      ],
      chapters: [
        {
          sourceId: "mangadex",
          sourceChapterId: "q13-ch-12",
          chapterNumber: 12,
          chapterLabel: "Ch. 12",
          language: "en",
          publishedAt: syncedAt,
          updatedAt: syncedAt,
        },
      ],
    },
    {
      work: {
        workId: "mangabaka:9100004",
        externalId: 9100004,
        title: "Shadow Blade Partial Availability",
        aliases: ["Pedang Bayangan"],
        authors: ["Kenji Writer"],
        format: "manga",
        status: "hiatus",
        contentRating: "safe",
        popularScore: 9600,
        chapterCount: 1,
        latestChapterNum: 24,
        latestChapterAt: syncedAt,
        taxonomyKnown: true,
        updatedAt: syncedAt,
        snapshotId,
      },
      bindings: [
        {
          sourceId: "kiryu",
          sourceMangaId: "ky-shadow-1",
          confidence: "CONFIRMED",
          titleMatchScore: 1.0,
          lastSyncedAt: syncedAt,
          isAvailable: false,
        },
        {
          sourceId: "komiku-ii",
          sourceMangaId: "k-shadow-1",
          confidence: "HIGH_CONFIDENCE",
          titleMatchScore: 0.92,
          lastSyncedAt: syncedAt,
          isAvailable: true,
        },
      ],
      taxonomyTerms: [
        { termId: "genre:action", label: "Action", category: "genre" },
        { termId: "genre:drama", label: "Drama", category: "genre" },
      ],
      chapters: [
        {
          sourceId: "komiku-ii",
          sourceChapterId: "shadow-ch-24",
          chapterNumber: 24,
          chapterLabel: "Ch. 24",
          language: "id",
          publishedAt: syncedAt,
          updatedAt: syncedAt,
        },
      ],
    },
    {
      work: {
        workId: "mangabaka:9100005",
        externalId: 9100005,
        title: "Offline Source Chronicles",
        aliases: [],
        authors: ["Offline Author"],
        format: "manhua",
        status: "ongoing",
        contentRating: "safe",
        popularScore: 9500,
        chapterCount: 1,
        latestChapterNum: 5,
        latestChapterAt: syncedAt,
        taxonomyKnown: true,
        updatedAt: syncedAt,
        snapshotId,
      },
      bindings: [
        {
          sourceId: "kiryu",
          sourceMangaId: "ky-offline-1",
          confidence: "CONFIRMED",
          titleMatchScore: 1.0,
          lastSyncedAt: syncedAt,
          isAvailable: false,
        },
      ],
      taxonomyTerms: [{ termId: "genre:action", label: "Action", category: "genre" }],
      chapters: [
        {
          sourceId: "kiryu",
          sourceChapterId: "off-ch-5",
          chapterNumber: 5,
          chapterLabel: "Ch. 5",
          language: "id",
          publishedAt: syncedAt,
          updatedAt: syncedAt,
        },
      ],
    },
    {
      work: {
        workId: "mangabaka:9100006",
        externalId: 9100006,
        title: "Restricted Erotica Work",
        aliases: [],
        authors: ["Adult Author"],
        format: "manhwa",
        status: "ongoing",
        contentRating: "erotica",
        popularScore: 9999,
        taxonomyKnown: true,
        updatedAt: syncedAt,
        snapshotId,
      },
      bindings: [
        {
          sourceId: "komiku-ii",
          sourceMangaId: "k-adult-1",
          confidence: "CONFIRMED",
          titleMatchScore: 1.0,
          lastSyncedAt: syncedAt,
          isAvailable: true,
        },
      ],
      taxonomyTerms: [
        { termId: "genre:action", label: "Action", category: "genre" },
        { termId: "genre:romance", label: "Romance", category: "genre" },
      ],
    },
  ];

  for (let i = 7; i <= 18; i++) {
    const extId = 9100000 + i;
    candidates.push({
      work: {
        workId: `mangabaka:${extId}`,
        externalId: extId,
        title: `Action Pagination Fixture ${i}`,
        aliases: [`Paginasi Aksi ${i}`],
        authors: [`Fixture Author ${i}`],
        format: i % 2 === 0 ? "manhwa" : "manga",
        status: i % 3 === 0 ? "completed" : "ongoing",
        contentRating: "safe",
        popularScore: 9400 - i * 10,
        taxonomyKnown: true,
        updatedAt: syncedAt,
        snapshotId,
      },
      bindings: [
        {
          sourceId: i % 2 === 0 ? "komiku-ii" : "mangadex",
          sourceMangaId: `fix-${extId}`,
          confidence: i % 2 === 0 ? "CONFIRMED" : "HIGH_CONFIDENCE",
          titleMatchScore: 0.97,
          lastSyncedAt: syncedAt,
          isAvailable: true,
        },
      ],
      taxonomyTerms: [
        { termId: "genre:action", label: "Action", category: "genre", aliases: ["Aksi"] },
        { termId: "genre:fantasy", label: "Fantasy", category: "genre", aliases: ["Fantasi"] },
      ],
    });
  }

  return candidates;
}

function populateLookupTable(db, enrichedCandidates) {
  const start = performance.now();
  db.exec(`
    CREATE TABLE IF NOT EXISTS lookup (
      key TEXT NOT NULL,
      work_id TEXT NOT NULL,
      PRIMARY KEY (key, work_id)
    );
  `);

  const ins = db.prepare("INSERT OR IGNORE INTO lookup (key, work_id) VALUES (?, ?)");
  const rows = db.prepare("SELECT work_id, normalized_title FROM works").all();

  db.exec("BEGIN");
  for (const row of rows) {
    const wid = String(row.work_id);
    const norm = typeof row.normalized_title === "string" ? row.normalized_title.trim() : "";
    if (norm) {
      ins.run(`title:${norm}`, wid);
    }
  }
  for (const item of enrichedCandidates) {
    const wid = item.work.workId;
    for (const alias of item.work.aliases ?? []) {
      const norm = normalizeTitle(alias);
      if (norm) ins.run(`title:${norm}`, wid);
    }
    for (const author of item.work.authors ?? []) {
      const norm = normalizeTitle(author);
      if (norm) ins.run(`author:${norm}`, wid);
    }
  }
  db.exec("COMMIT");
  db.exec("ANALYZE;");
  return Number((performance.now() - start).toFixed(2));
}

function explainSql(db, sql, params = []) {
  return db
    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .all(...params)
    .map((r) => ({
      id: Number(r.id),
      parent: Number(r.parent),
      detail: String(r.detail),
    }));
}

async function main(evidenceOutput) {
  const resolvedEvidencePath = path.resolve(evidenceOutput ?? path.join(
    EVIDENCE_OUTPUT_DIR, `turso-v3-staging-rehearsal-${Date.now()}.json`
  ));
  assert(path.extname(resolvedEvidencePath) === ".json", "Evidence output must be a JSON file");
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "yomirra-turso-v3-rehearsal-"));
  const slotAPath = path.join(tempRoot, "slot-a.sqlite");
  const slotBPath = path.join(tempRoot, "slot-b.sqlite");
  const emptyPath = path.join(tempRoot, "empty-staging.sqlite");

  let vite;
  let slotADbCheck;
  let slotBDb;
  let slotBReadDb;
  let emptyCreateDb;
  let serverA;
  let serverB;
  let serverEmpty;

  try {
    // 1. Full Slot A Ingestion (buildCatalogV3 from 240,827-work canonical v2 DB)
    const slotABuild = await buildCatalogV3({
      sourcePath: CANONICAL_SOURCE_PATH,
      outPath: slotAPath,
    });
    assert(
      slotABuild.coverageManifest.works_count === 240827,
      `Expected 240827 works in Slot A, got ${slotABuild.coverageManifest.works_count}`
    );
    assert(
      slotABuild.coverageManifest.verified_synopsis_count === 0,
      `Expected verified_synopsis_count === 0, got ${slotABuild.coverageManifest.verified_synopsis_count}`
    );
    assert(
      slotABuild.fieldAudit.unverifiedDescriptionsExcluded === 153835,
      `Expected 153835 unverified descriptions excluded, got ${slotABuild.fieldAudit.unverifiedDescriptionsExcluded}`
    );
    assert(isSnapshot(slotABuild.snapshotId), "Slot A snapshotId must be 64-hex SHA-256");

    slotADbCheck = new DatabaseSync(slotAPath, { readOnly: true });
    const slotATables = slotADbCheck
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((r) => String(r.name));
    const slotAIndexes = slotADbCheck
      .prepare("SELECT name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((r) => String(r.name));
    const slotAWorkBtrees = 1 + Number(slotADbCheck.prepare(
      "SELECT count(*) AS count FROM sqlite_master WHERE type = 'index' AND tbl_name = 'works'"
    ).get().count);
    const slotATitlePlan = explainSql(
      slotADbCheck,
      "SELECT work_id, title FROM works WHERE normalized_title >= ? AND normalized_title < ? LIMIT ?",
      ["solo", "solo\uffff", 250]
    );
    slotADbCheck.close();
    slotADbCheck = undefined;

    // 2. Enriched Slot B Build + Q12 Incremental Sync
    await copyFile(slotAPath, slotBPath);
    const slotBSnapshotId = createHash("sha256")
      .update(`turso-v3-staging-slot-b:${slotABuild.snapshotId}`)
      .digest("hex");
    assert(isSnapshot(slotBSnapshotId), "Slot B snapshotId must be 64-hex SHA-256");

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
    const incSync = await vite.ssrLoadModule("/src/server/lib/catalog/incremental-sync.ts");
    const catalogIndexMod = await vite.ssrLoadModule("/src/server/lib/catalog/catalog-index.ts");

    slotBDb = incSync.openCatalogV3Database(slotBPath);
    const enrichedCandidates = buildEnrichedSlotBCandidates(slotBSnapshotId);
    const initialPlan = incSync.planIncrementalSync(enrichedCandidates, {
      maxWorks: 100,
      maxRowWrites: 1000,
      maxChapters: 200,
    });
    const initialSyncResult = incSync.applyIncrementalSyncBatch(slotBDb, initialPlan, {
      snapshotId: slotBSnapshotId,
      syncedAt: "2026-12-02T12:00:00.000Z",
    });
    assert(
      initialSyncResult.unverifiedDescriptionsBlocked >= 1,
      "Expected at least 1 unverified description blocked on Slot B initial sync"
    );

    // Add source_status + lookup index for full Q1-Q15 rehearsal on Slot B
    slotBDb.exec(`
      CREATE TABLE IF NOT EXISTS source_status (
        source_id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        degraded INTEGER NOT NULL DEFAULT 0
      );
      INSERT OR REPLACE INTO source_status VALUES ('komiku-ii', 'healthy', 0);
      INSERT OR REPLACE INTO source_status VALUES ('mangadex', 'healthy', 0);
      INSERT OR REPLACE INTO source_status VALUES ('kiryu', 'unavailable', 1);
    `);
    const lookupBuildMs = populateLookupTable(slotBDb, enrichedCandidates);

    // Q12 Delta Sync: update 1 work + add 1 new chapter, leave other works/bindings untouched
    const deltaSyncedAt = "2026-12-02T12:05:00.000Z";
    const deltaCandidates = [
      {
        ...enrichedCandidates[0],
        work: {
          ...enrichedCandidates[0].work,
          popularScore: 9950,
          chapterCount: 3,
          latestChapterNum: 103,
          latestChapterAt: deltaSyncedAt,
          updatedAt: deltaSyncedAt,
        },
        chapters: [
          ...enrichedCandidates[0].chapters,
          {
            sourceId: "komiku-ii",
            sourceChapterId: "solo-ch-103",
            chapterNumber: 103,
            chapterLabel: "Ch. 103",
            language: "id",
            publishedAt: deltaSyncedAt,
            updatedAt: deltaSyncedAt,
          },
        ],
      },
    ];
    const deltaPlan = incSync.planIncrementalSync(deltaCandidates, {
      maxWorks: 10,
      maxRowWrites: 50,
      maxChapters: 20,
    });
    const deltaSyncResult = incSync.applyIncrementalSyncBatch(slotBDb, deltaPlan, {
      snapshotId: slotBSnapshotId,
      syncedAt: deltaSyncedAt,
    });
    assert(
      deltaSyncResult.changesByTable.works === 1 &&
        deltaSyncResult.changesByTable.chapters === 1 &&
        deltaSyncResult.changesByTable.taxonomyTerms === 0 &&
        deltaSyncResult.changesByTable.sourceBindings === 0 &&
        deltaSyncResult.changesByTable.workTaxonomy === 0,
      `Expected minimal Q12 delta changes (1 work, 1 chapter, 0 terms/bindings/taxonomy), got ${JSON.stringify(deltaSyncResult.changesByTable)}`
    );

    // Idempotent 0-write re-sync
    const idempotentSyncResult = incSync.applyIncrementalSyncBatch(slotBDb, deltaPlan, {
      snapshotId: slotBSnapshotId,
      syncedAt: deltaSyncedAt,
    });
    assert(
      idempotentSyncResult.sqliteChanges === 0 &&
        idempotentSyncResult.writeAmplificationFactor === 0,
      `Expected 0 sqliteChanges on idempotent re-sync, got ${idempotentSyncResult.sqliteChanges}`
    );

    const slotBValidation = incSync.validateSlotSnapshot(slotBDb, {
      expectedSnapshotId: slotBSnapshotId,
      integrityCheck: "quick",
    });
    assert(slotBValidation.valid === true, `Slot B failed validation: ${slotBValidation.reason}`);

    slotBDb.close();
    slotBDb = undefined;
    const slotBStat = await stat(slotBPath);

    // Create empty 0-table staging DB for fail-closed check
    emptyCreateDb = new DatabaseSync(emptyPath);
    emptyCreateDb.close();
    emptyCreateDb = undefined;

    // Capture EXPLAIN QUERY PLAN on Slot B read-only
    slotBReadDb = new DatabaseSync(slotBPath, { readOnly: true });
    const explainPlans = {
      slotATitleNormalizedPrefix: slotATitlePlan,
      slotBLookupPrefixOr: explainSql(
        slotBReadDb,
        'SELECT DISTINCT work_id FROM "lookup" WHERE (key >= ? AND key < ?) OR (key >= ? AND key < ?) LIMIT ?',
        ["title:solo", "title:solo\uffff", "author:solo", "author:solo\uffff", 250]
      ),
      slotBWorksByPkIn: explainSql(
        slotBReadDb,
        'SELECT work_id, title FROM "works" WHERE "work_id" IN (?, ?) LIMIT ?',
        ["mangabaka:9100001", "mangabaka:9100002", 250]
      ),
      slotBWorkTaxonomyIndex: explainSql(
        slotBReadDb,
        'SELECT DISTINCT work_id FROM "work_taxonomy" WHERE term_id IN (?) LIMIT ?',
        ["genre:action", 250]
      ),
      slotBSourceBindingsByWorkIndex: explainSql(
        slotBReadDb,
        'SELECT * FROM "source_bindings" WHERE "work_id" IN (?) LIMIT ?',
        ["mangabaka:9100001", 100]
      ),
    };
    slotBReadDb.close();
    slotBReadDb = undefined;

    assert(
      explainPlans.slotBLookupPrefixOr.some((p) =>
        p.detail.includes("SEARCH lookup USING COVERING INDEX")
      ),
      "Expected lookup prefix query to use SEARCH lookup USING COVERING INDEX"
    );
    assert(
      explainPlans.slotATitleNormalizedPrefix.some((p) =>
        p.detail.includes("SEARCH works USING INDEX idx_works_normalized_title")
      ),
      "Expected Slot A normalized_title prefix query to use idx_works_normalized_title"
    );

    // 3. Spin up Loopback Hrana HTTP `/v2/pipeline` Servers (127.0.0.1)
    const tokenA = `rehearsal-slot-a-${randomBytes(12).toString("hex")}`;
    const tokenB = `rehearsal-slot-b-${randomBytes(12).toString("hex")}`;
    const tokenEmpty = `rehearsal-slot-empty-${randomBytes(12).toString("hex")}`;

    serverA = await startLoopbackHranaServer("slot-a", slotAPath, tokenA);
    serverB = await startLoopbackHranaServer("slot-b", slotBPath, tokenB);
    serverEmpty = await startLoopbackHranaServer("empty-staging", emptyPath, tokenEmpty);

    const slotA = { origin: serverA.origin, token: tokenA, snapshot: slotABuild.snapshotId };
    const slotB = { origin: serverB.origin, token: tokenB, snapshot: slotBSnapshotId };
    const emptySlot = { origin: serverEmpty.origin, token: tokenEmpty, snapshot: "e".repeat(64) };

    const slotsConfig = { primary: slotA, standby: slotB, pointer: true };
    const pointerStore = new SimulatedPointerStore(slotA.snapshot, slotB.snapshot);
    const getActiveSlot = () => selectCatalogSlot(slotsConfig, pointerStore.getRawPointer());

    // Helper to execute a CatalogIndex query over active `/v2/pipeline` and record metrics
    const measureActiveQuery = async (label, request, overrideSlot = null) => {
      const targetSlot = overrideSlot ?? getActiveSlot();
      const targetStats =
        targetSlot.origin === serverA.origin
          ? serverA.stats
          : targetSlot.origin === serverB.origin
            ? serverB.stats
            : serverEmpty.stats;
      const beforeReqs = targetStats.pipelineRequests;
      const beforeStmts = targetStats.statementsExecuted;
      const beforeRows = targetStats.rowsReturned;

      const t0 = performance.now();
      const idx = new catalogIndexMod.CatalogIndex({ tursoSlot: targetSlot });
      const response = await idx.queryAsync(request);
      const latencyMs = Number((performance.now() - t0).toFixed(3));

      return {
        label,
        request,
        slotOrigin: targetSlot.origin,
        slotSnapshot: targetSlot.snapshot,
        latencyMs,
        pipelineRoundTrips: targetStats.pipelineRequests - beforeReqs,
        statementsExecuted: targetStats.statementsExecuted - beforeStmts,
        rowsReturnedByServer: targetStats.rowsReturned - beforeRows,
        response,
      };
    };

    // 4. Verify initial active Slot A & Fail-Closed Guards
    const preSwitchSlotAQuery = await measureActiveQuery("slotA_initial_canonical_only", {
      q: "Solo Leveling Staging",
    });
    assert(
      preSwitchSlotAQuery.response.available === true &&
        preSwitchSlotAQuery.response.source === "turso-v3" &&
        preSwitchSlotAQuery.response.snapshotId === slotA.snapshot &&
        preSwitchSlotAQuery.response.result.totalMatched === 0,
      "Expected Slot A active before switch"
    );

    const preSwitchSlotAQ13 = await measureActiveQuery("slotA_q13_unknown_taxonomy_excluded", {
      excludedGenres: ["Harem"],
    });
    assert(
      preSwitchSlotAQ13.response.available === true &&
        preSwitchSlotAQ13.response.result.emptyReason === "unknown-taxonomy-excluded",
      "Expected Slot A to fail closed with unknown-taxonomy-excluded"
    );

    // Fail-closed empty 0-table staging slot rejection
    const emptyValidation = await validateSlotOverPipeline(emptySlot);
    assert(emptyValidation.valid === false, "Empty staging slot must fail validation");
    const emptyCatalogQuery = await measureActiveQuery(
      "empty_staging_slot_direct_query",
      {},
      emptySlot
    );
    assert(
      emptyCatalogQuery.response.available === false &&
        emptyCatalogQuery.response.reason === "unsupported-schema-version",
      `Expected empty slot CatalogIndex query to fail closed, got ${JSON.stringify(emptyCatalogQuery.response)}`
    );

    // Wrong-expected CAS conflict must reject cleanly without mutation
    const wrongExpectedCas = pointerStore.evalSwitch(
      SWITCH_CATALOG_LUA,
      1,
      CATALOG_POINTER_KEY,
      "f".repeat(64),
      slotB.snapshot,
      slotA.snapshot
    );
    assert(wrongExpectedCas === 0, "Wrong-expected CAS switch must return 0");
    assert(
      getActiveSlot().snapshot === slotA.snapshot,
      "Pointer must remain on Slot A after CAS conflict"
    );

    // 5. Validate Slot B over `/v2/pipeline` & Atomic Activation (slot-a -> slot-b)
    const slotBRemoteValidation = await validateSlotOverPipeline(slotB);
    assert(
      slotBRemoteValidation.valid === true &&
        slotBRemoteValidation.worksCount === 240827 + enrichedCandidates.length,
      `Expected valid Slot B over /v2/pipeline, got ${JSON.stringify(slotBRemoteValidation)}`
    );

    const activateSwitch = pointerStore.evalSwitch(
      SWITCH_CATALOG_LUA,
      1,
      CATALOG_POINTER_KEY,
      slotA.snapshot,
      slotB.snapshot,
      slotA.snapshot
    );
    assert(activateSwitch === 1, "Expected atomic CAS switch slot-a -> slot-b to succeed");
    assert(
      getActiveSlot().snapshot === slotB.snapshot,
      "Active slot must immediately resolve to Slot B"
    );

    // 6. End-to-End CatalogIndex Queries on Active Slot B over `/v2/pipeline`
    const q1TitleLookup = await measureActiveQuery("q1_title_lookup_en", {
      q: "Solo Leveling Staging",
    });
    assert(
      q1TitleLookup.response.available === true &&
        q1TitleLookup.response.snapshotId === slotB.snapshot &&
        q1TitleLookup.response.result.items.length === 1 &&
        q1TitleLookup.response.result.items[0].workId === "mangabaka:9100001" &&
        q1TitleLookup.response.result.items[0].popularScore === 9950 &&
        q1TitleLookup.response.result.items[0].bindingConfidence === "CONFIRMED" &&
        !("description" in q1TitleLookup.response.result.items[0]),
      "Q1 title lookup failed assertions"
    );

    const q1BilingualAliasLookup = await measureActiveQuery("q1_bilingual_alias_lookup", {
      q: "Petualangan Solo",
    });
    assert(
      q1BilingualAliasLookup.response.available === true &&
        q1BilingualAliasLookup.response.result.items.some(
          (i) => i.workId === "mangabaka:9100001"
        ),
      "Q1 bilingual alias lookup failed assertions"
    );

    const q9TaxonomyIncludeExclude = await measureActiveQuery("q9_taxonomy_include_exclude", {
      genres: ["Action"],
      excludedGenres: ["Harem"],
    });
    assert(q9TaxonomyIncludeExclude.response.available === true);
    const q9Ids = q9TaxonomyIncludeExclude.response.result.items.map((i) => i.workId);
    assert(
      q9Ids.includes("mangabaka:9100001") &&
        !q9Ids.includes("mangabaka:9100002") && // Harem excluded
        !q9Ids.includes("mangabaka:9100003") && // Q13 unknown taxonomy excluded
        !q9Ids.includes("mangabaka:9100006"), // NSFW erotica excluded
      "Q9 include/exclude or Q13/NSFW boundary failed"
    );

    const q13UnknownLookup = await measureActiveQuery("q13_unknown_taxonomy_direct", {
      q: "Mystery Unknown Taxonomy",
    });
    assert(
      q13UnknownLookup.response.available === true &&
        q13UnknownLookup.response.result.items.length === 1 &&
        q13UnknownLookup.response.result.items[0].genres === undefined &&
        q13UnknownLookup.response.result.items[0].synopsisVerified ===
          "Verified synopsis on Q13 unknown taxonomy work.",
      "Q13 unknown taxonomy must keep genres === undefined"
    );

    const q13UnknownExcluded = await measureActiveQuery("q13_unknown_taxonomy_excluded", {
      q: "Mystery Unknown Taxonomy",
      excludedGenres: ["Harem"],
    });
    assert(
      q13UnknownExcluded.response.available === true &&
        q13UnknownExcluded.response.result.totalMatched === 0 &&
        q13UnknownExcluded.response.result.emptyReason === "unknown-taxonomy-excluded",
      "Q13 unknown taxonomy must be excluded by -Harem"
    );

    const sortPage1 = await measureActiveQuery("sort_popular_page_1", {
      genres: ["Action"],
      excludedGenres: ["Harem"],
      sort: "popular",
      page: 1,
      pageSize: 5,
    });
    const sortPage2 = await measureActiveQuery("sort_popular_page_2", {
      genres: ["Action"],
      excludedGenres: ["Harem"],
      sort: "popular",
      page: 2,
      pageSize: 5,
    });
    assert(
      sortPage1.response.available === true &&
        sortPage2.response.available === true &&
        sortPage1.response.result.items.length === 5 &&
        sortPage1.response.result.hasNextPage === true &&
        sortPage2.response.result.items.length === 5 &&
        sortPage1.response.result.items.every(
          (p1) => !sortPage2.response.result.items.some((p2) => p2.workId === p1.workId)
        ),
      "Pagination / sorting failed assertions"
    );

    const partialBinding = await measureActiveQuery("binding_partial_confirmed_vs_high_confidence", {
      q: "Shadow Blade Partial Availability",
    });
    assert(
      partialBinding.response.available === true &&
        partialBinding.response.result.items.length === 1 &&
        partialBinding.response.result.items[0].bindingConfidence === "CONFIRMED" &&
        partialBinding.response.result.items[0].isAvailable === true &&
        partialBinding.response.result.items[0].bindings.map((b) => b.confidence).join(",") ===
          "CONFIRMED,HIGH_CONFIDENCE",
      "Partial unavailable binding failed CONFIRMED vs HIGH_CONFIDENCE assertions"
    );

    const unavailableOnly = await measureActiveQuery("binding_unavailable_only_available_true", {
      q: "Offline Source Chronicles",
      onlyAvailable: true,
    });
    assert(
      unavailableOnly.response.available === true &&
        unavailableOnly.response.result.totalMatched === 0 &&
        unavailableOnly.response.result.emptyReason === "sources-unavailable",
      "Expected sources-unavailable for offline binding with onlyAvailable=true"
    );

    const sortUnfilteredPage1 = await measureActiveQuery("sort_popular_unfiltered_page_1", {
      sort: "popular",
      page: 1,
      pageSize: 5,
    });
    assert(
      sortUnfilteredPage1.response.available === true &&
        sortUnfilteredPage1.response.result.items.length === 5 &&
        sortUnfilteredPage1.response.result.items[0].workId === "mangabaka:9100001",
      "Unfiltered popular sort must return top enriched safe work first without scanning 240k rows"
    );

    const queryBenchmarks = [
      preSwitchSlotAQuery,
      preSwitchSlotAQ13,
      q1TitleLookup,
      q1BilingualAliasLookup,
      q9TaxonomyIncludeExclude,
      q13UnknownLookup,
      q13UnknownExcluded,
      sortPage1,
      sortPage2,
      sortUnfilteredPage1,
      partialBinding,
      unavailableOnly,
    ].map((entry) => ({
      label: entry.label,
      slotSnapshot: entry.slotSnapshot,
      latencyMs: entry.latencyMs,
      pipelineRoundTrips: entry.pipelineRoundTrips,
      statementsExecuted: entry.statementsExecuted,
      rowsReturnedByServer: entry.rowsReturnedByServer,
      available: entry.response.available,
      totalMatched: entry.response.available ? entry.response.result.totalMatched : null,
      emptyReason: entry.response.available ? entry.response.result.emptyReason : entry.response.reason,
      returnedWorkIds: entry.response.available
        ? entry.response.result.items.map((i) => i.workId)
        : [],
    }));

    // 7. Atomic Rollback (slot-b -> slot-a) & Zero-Drift Verification
    const rollbackSwitch = pointerStore.evalSwitch(
      SWITCH_CATALOG_LUA,
      1,
      CATALOG_POINTER_KEY,
      slotB.snapshot,
      slotA.snapshot,
      slotA.snapshot
    );
    assert(rollbackSwitch === 1, "Expected atomic CAS rollback slot-b -> slot-a to succeed");
    assert(
      getActiveSlot().snapshot === slotA.snapshot,
      "Active slot must immediately roll back to Slot A"
    );

    const postRollbackQuery = await measureActiveQuery("slotA_post_rollback_verify", {
      q: "Solo Leveling Staging",
    });
    assert(
      postRollbackQuery.response.available === true &&
        postRollbackQuery.response.snapshotId === slotA.snapshot &&
        postRollbackQuery.response.result.totalMatched === 0 &&
        postRollbackQuery.response.result.items.length === 0,
      "Post-rollback Slot A query must match pre-switch state identically (0 residual drift)"
    );

    const avgRowsPerIndexedQuery = Number(
      (
        queryBenchmarks.reduce((sum, q) => sum + q.rowsReturnedByServer, 0) /
        Math.max(1, queryBenchmarks.length)
      ).toFixed(2)
    );
    const combinedDualSlotStorageBytes =
      slotABuild.storage.fileBytes + slotBStat.size;

    const evidence = {
      generatedAt: new Date().toISOString(),
      executionClassification: {
        localRehearsalMode: "LOCAL_HRANA_V2_PIPELINE_REHEARSAL",
        remoteTursoStagingWrite: "NOT_ATTEMPTED_LOCAL_ONLY",
        productionResourcesAccessed: false,
      },
      slotA: {
        snapshotId: slotABuild.snapshotId,
        sourcePath: CANONICAL_SOURCE_PATH,
        worksCount: slotABuild.coverageManifest.works_count,
        verifiedSynopsisCount: slotABuild.coverageManifest.verified_synopsis_count,
        unverifiedDescriptionsExcluded: slotABuild.fieldAudit.unverifiedDescriptionsExcluded,
        storageBytes: slotABuild.storage.fileBytes,
        tables: slotATables,
        indexes: slotAIndexes,
        timingsMs: slotABuild.timingsMs,
      },
      slotB: {
        snapshotId: slotBSnapshotId,
        storageBytes: slotBStat.size,
        lookupBuildMs,
        validation: slotBValidation,
        initialEnrichedSync: initialSyncResult,
        q12DeltaSync: deltaSyncResult,
        q12IdempotentResync: idempotentSyncResult,
      },
      loopbackServers: {
        slotAStats: serverA.stats,
        slotBStats: serverB.stats,
        emptyStagingStats: serverEmpty.stats,
      },
      explainQueryPlans: explainPlans,
      queryRehearsal: queryBenchmarks,
      atomicSwitchAndRollback: {
        pointerKey: CATALOG_POINTER_KEY,
        emptyStagingRejectedFailClosed: !emptyValidation.valid && emptyCatalogQuery.response.available === false,
        emptyValidationReason: emptyValidation.reason,
        wrongExpectedCasRejected: wrongExpectedCas === 0,
        activateSlotBResult: activateSwitch,
        rollbackSlotAResult: rollbackSwitch,
        postRollbackVerifiedZeroDrift:
          postRollbackQuery.response.available === true &&
          postRollbackQuery.response.snapshotId === slotA.snapshot &&
          postRollbackQuery.response.result.totalMatched === 0,
        switchHistory: pointerStore.history,
      },
      tursoFreeQuotaAssessment: {
        methodologyNote:
          "rowsReturnedByServer counts response rows over loopback HTTP. Query plans show indexed access for the listed probe statements. Local SQLite does not report hosted billable rows scanned.",
        quotas: TURSO_FREE_QUOTAS,
        dualSlotStorageMeasuredBytes: combinedDualSlotStorageBytes,
        dualSlotStoragePctOf5GbCap: Number(
          ((combinedDualSlotStorageBytes / TURSO_FREE_QUOTAS.storageBytesDecimal) * 100).toFixed(2)
        ),
        avgRowsReturnedPerRehearsedQuery: avgRowsPerIndexedQuery,
        hostedBillableRowsPerQuery: null,
        q12DeltaLogicalChanges: deltaSyncResult.sqliteChanges,
        q12DeltaBtreeEntryWrites: deltaSyncResult.estimatedBtreeEntryWrites,
        q12IdempotentChanges: idempotentSyncResult.sqliteChanges,
        slotAInitialLogicalInserts: slotABuild.coverageManifest.works_count,
        slotAInitialBtreeEntryWrites: slotABuild.coverageManifest.works_count * slotAWorkBtrees,
      },
    };

    await mkdir(path.dirname(resolvedEvidencePath), { recursive: true });
    await writeFile(resolvedEvidencePath, `${JSON.stringify(evidence, null, 2)}\n`, { encoding: "utf8", flag: "wx" });

    console.log(
      JSON.stringify(
        {
          status: "REHEARSAL_COMPLETE",
          localRehearsalMode: "LOCAL_HRANA_V2_PIPELINE_REHEARSAL",
          remoteTursoStagingWrite: "NOT_ATTEMPTED_LOCAL_ONLY",
          slotAWorksCount: slotABuild.coverageManifest.works_count,
          slotAUnverifiedDescriptionsExcluded: slotABuild.fieldAudit.unverifiedDescriptionsExcluded,
          slotBWorksCount: slotBValidation.worksCount,
          q12DeltaChanges: deltaSyncResult.sqliteChanges,
          q12IdempotentChanges: idempotentSyncResult.sqliteChanges,
          emptyStagingRejected: !emptyValidation.valid,
          casConflictRejected: wrongExpectedCas === 0,
          activatedToSlotB: activateSwitch === 1,
          rolledBackToSlotA: rollbackSwitch === 1,
          avgRowsReturnedPerRehearsedQuery: avgRowsPerIndexedQuery,
          evidencePath: resolvedEvidencePath,
        },
        null,
        2
      )
    );
  } finally {
    if (slotADbCheck) {
      try {
        slotADbCheck.close();
      } catch {
        // ignore
      }
    }
    if (slotBDb) {
      try {
        slotBDb.close();
      } catch {
        // ignore
      }
    }
    if (slotBReadDb) {
      try {
        slotBReadDb.close();
      } catch {
        // ignore
      }
    }
    if (emptyCreateDb) {
      try {
        emptyCreateDb.close();
      } catch {
        // ignore
      }
    }
    if (serverA) await serverA.close().catch(() => {});
    if (serverB) await serverB.close().catch(() => {});
    if (serverEmpty) await serverEmpty.close().catch(() => {});
    if (vite) await vite.close().catch(() => {});
    await rm(tempRoot, { recursive: true, force: true }).catch(() => {});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { "hosted-audit": { type: "boolean" }, out: { type: "string" } } });
  if (values["hosted-audit"]) {
    const env = { ...parseDotEnvText(await readFile(".env", "utf8").catch(() => "")), ...process.env };
    const origin = normalizeTursoOrigin(env.YOMIRRA_TURSO_STAGING_URL);
    const ro = env.YOMIRRA_TURSO_STAGING_READ_TOKEN;
    const rwConfigured = Boolean(env.YOMIRRA_TURSO_STAGING_WRITE_TOKEN?.trim());
    const applicationOrigins = [env.YOMIRRA_TURSO_URL, env.YOMIRRA_TURSO_STANDBY_URL].map(normalizeTursoOrigin);
    const report = {
      status: rwConfigured ? "STAGING_WRITE_TOKEN_PRESENT_UNVERIFIED" : "BLOCKED_NO_REMOTE_TURSO_WRITE_TOKEN",
      stagingUrlConfigured: Boolean(origin),
      stagingReadTokenPresent: Boolean(ro?.trim()),
      stagingSchema: origin && !applicationOrigins.includes(origin) && decodeJwtPayloadSafe(ro)?.a === "ro"
        ? await probeRemoteTursoReadOnly(origin, ro)
        : { checked: false, reason: "requires-isolated-staging-url-and-read-only-token" },
    };
    console.log(JSON.stringify(report, null, 2));
  } else {
    await main(values.out);
  }
}
