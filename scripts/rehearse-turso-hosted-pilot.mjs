import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { createServer } from "vite";
import { restoreHostedPilotPrimary, withHostedPilotStandby } from "./lib/hosted-pilot-pointer.mjs";
import { V3_INDEX_STATEMENTS, V3_TABLE_STATEMENTS } from "../src/server/lib/catalog/schema-v3.mjs";
import { readBoundedResponseJson } from "../src/server/lib/security/read-bounded-json.ts";

const database = "yomirra-catalog-76aa8abcf1d9-557b061677e8";
const { values } = parseArgs({ options: {
  base: { type: "string" }, enriched: { type: "string" }, out: { type: "string" }, apply: { type: "boolean" },
} });
assert(values.base && values.out && values.apply, "Use --apply --base <local-v3> --out <evidence>");
const origin = new URL(process.env.YOMIRRA_TURSO_STAGING_URL);
assert(origin.protocol === "https:" && !origin.port && !origin.username && !origin.password &&
  origin.pathname === "/" && !origin.search && !origin.hash &&
  new RegExp(`^${database}(?:-[a-z0-9]+)?(?:\\.[a-z0-9-]+)+\\.turso\\.io$`).test(origin.hostname),
  "Configured target is outside the authorized staging database");
const token = process.env.YOMIRRA_TURSO_STAGING_WRITE_TOKEN;
const readerToken = process.env.YOMIRRA_TURSO_STAGING_READ_TOKEN;
assert(token, "Staging write credential is required");
assert(readerToken, "Separate staging read credential is required");
const scope = (value) => JSON.parse(Buffer.from(value.split(".")[1] ?? "", "base64url").toString()).a;
assert.equal(scope(token), "rw", "Use a staging write credential");
assert.equal(scope(readerToken), "ro", "Catalog reads require a read-only staging credential");

const tableNames = ["works", "chapters", "work_taxonomy", "taxonomy_terms", "source_bindings", "coverage_manifest"];
const tablePattern = new RegExp(`\\b(${tableNames.join("|")})\\b`, "g");
const quotedTables = new RegExp(`"(${tableNames.join("|")})"`, "g");
const count = { requests: 0, rowsRead: 0, rowsWritten: 0, readReports: 0, writeReports: 0 };

function encode(value) {
  if (value === null) return { type: "null" };
  if (typeof value === "string") return { type: "text", value };
  if (Number.isSafeInteger(value)) return { type: "integer", value: String(value) };
  assert(Number.isFinite(value));
  return { type: "float", value };
}

async function pipeline(specs, signal = AbortSignal.timeout(8_000), credential = token) {
  const requests = specs.map(({ sql, args = [] }) => ({ type: "execute", stmt: { sql, args: args.map(encode) } }));
  count.requests++;
  const response = await fetch(new URL("/v2/pipeline", origin), {
    method: "POST", redirect: "error", signal,
    headers: { Authorization: `Bearer ${credential}`, "Content-Type": "application/json" },
    body: JSON.stringify({ requests: [...requests, { type: "close" }] }),
  });
  assert(response.ok, `Hosted staging HTTP ${response.status}`);
  const data = await readBoundedResponseJson(response, 2 * 1024 * 1024);
  return specs.map((spec, index) => {
    const entry = data.results?.[index];
    assert(entry?.type === "ok", `Hosted staging statement ${index} failed (${entry?.error?.code ?? "unknown"})`);
    const result = entry.response.result;
    if (Number.isFinite(result.rows_read)) { count.readReports++; count.rowsRead += result.rows_read; }
    if (Number.isFinite(result.rows_written)) { count.writeReports++; count.rowsWritten += result.rows_written; }
    assert(result.rows.length <= spec.maxRows, "Unexpected hosted result cardinality");
    return {
      changes: result.affected_row_count,
      rows: result.rows.map((row) => Object.fromEntries(row.map((cell, i) =>
        [result.cols[i].name, cell.type === "integer" ? Number(cell.value) : (cell.value ?? null)]))),
    };
  });
}

const source = new DatabaseSync(resolve(values.base), { readOnly: true });
const metadata = source.prepare("SELECT * FROM coverage_manifest LIMIT 1").get();
assert(metadata?.schema_version === 3 && metadata.provider === "mangabaka");
assert(metadata.license && metadata.source_sha256, "Canonical provenance is required");
const workColumns = `work_id, provider, external_id, title, normalized_title, search_text_json,
    aliases_json, authors_json, format, content_rating, is_nsfw, updated_at, status,
    latest_chapter_num, latest_chapter_at, taxonomy_known`;
const sample = source.prepare(`
  SELECT ${workColumns}
  FROM works WHERE content_rating = 'safe' AND search_text_json IS NOT NULL
  ORDER BY work_id LIMIT 160
`).all();
source.close();
assert.equal(sample.length, 160);
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const enrichedWorks = [];
const evidenceTables = [
  ["source_bindings", "binding_id",
    "binding_id, work_id, source_id, source_manga_id, confidence, title_match_score, last_synced_at, is_available", []],
  ["chapters", "chapter_pk",
    "chapter_pk, work_id, source_id, source_chapter_id, chapter_number, chapter_label, language, published_at, updated_at", []],
  ["taxonomy_terms", "term_id", "term_id, label, category, aliases_json", []],
  ["work_taxonomy", "work_id, term_id", "work_id, term_id, source_provenance", []],
];
const sourceUuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
if (values.enriched) {
  const candidate = new DatabaseSync(resolve(values.enriched), { readOnly: true });
  try {
    assert(candidate.prepare("SELECT 1 FROM coverage_manifest WHERE schema_version=3 AND source_sha256=? LIMIT 1")
      .get(metadata.source_sha256), "Candidate must retain the canonical base provenance");
    enrichedWorks.push(...candidate.prepare(`SELECT ${workColumns} FROM works
      WHERE provider='mangadex' AND content_rating='safe' AND taxonomy_known=0 AND synopsis_verified IS NULL
      ORDER BY work_id LIMIT 25`).all());
    assert(enrichedWorks.length > 0 && enrichedWorks.length <= 24, "Expected a bounded verified candidate");
    const ids = enrichedWorks.map(({ work_id }) => work_id);
    assert(ids.every((id) => id.startsWith("mangadex:") && sourceUuid.test(id.slice("mangadex:".length))));
    const placeholders = ids.map(() => "?").join(", ");
    for (const [table, order, columns, records] of evidenceTables) {
      const scope = table === "taxonomy_terms"
        ? `term_id IN (SELECT term_id FROM work_taxonomy WHERE work_id IN (${placeholders}) AND source_provenance='mangadex')`
        : `work_id IN (${placeholders})`;
      records.push(...candidate.prepare(`SELECT ${columns} FROM ${table} WHERE ${scope} ORDER BY ${order} LIMIT 1601`).all(...ids));
      assert(records.length <= 1600, "Candidate observation exceeds the bounded write budget");
    }
    const bindings = evidenceTables[0][3];
    const chapters = evidenceTables[1][3];
    assert.equal(bindings.length, ids.length);
    assert.equal(chapters.length, ids.length);
    for (const id of ids) {
      assert(bindings.some((item) => item.work_id === id && item.source_id === "mangadex" &&
        `mangadex:${item.source_manga_id}` === id && item.confidence === "CONFIRMED" && item.is_available === 1));
      assert(chapters.some((item) => item.work_id === id && item.source_id === "mangadex" &&
        sourceUuid.test(item.source_chapter_id) && ["en", "id"].includes(item.language) &&
        Date.parse(item.published_at) <= Date.parse(item.updated_at) && Date.parse(item.updated_at) <= Date.now()));
    }
    assert.equal(new Set(chapters.map((chapter) => chapter.source_chapter_id)).size, chapters.length);
    assert(evidenceTables[2][3].every((row) => row.term_id.startsWith("mangadex:observed:") && row.category === "raw"));
    assert(evidenceTables[3][3].every((row) => row.source_provenance === "mangadex"));
  } finally { candidate.close(); }
}
const run = `yv3pilot_${digest([metadata.source_sha256, sample.map((row) => row.work_id),
  ...(enrichedWorks.length ? [enrichedWorks, evidenceTables] : [])]).slice(0, 12)}`;
const slotA = { prefix: `${run}_a_`, snapshot: digest([run, "a"]) };
const slotB = { prefix: `${run}_b_`, snapshot: digest([run, "b"]) };
const pointer = `${run}_pointer`;

async function makeSlot(slot) {
  const sql = [...V3_TABLE_STATEMENTS, ...V3_INDEX_STATEMENTS].map((statement) =>
    statement.replace(tablePattern, (_, name) => slot.prefix + name)
      .replace(/\bidx_[a-z0-9_]+\b/g, (name) => slot.prefix + name));
  await pipeline(sql.map((statement) => ({ sql: statement, maxRows: 0 })));
}

async function addRows(slot, rows) {
  const columns = Object.keys(sample[0]);
  let changes = 0;
  for (let i = 0; i < rows.length; i += 20) {
    const batch = rows.slice(i, i + 20);
    const columnList = [...columns, "snapshot_id"].join(", ");
    const placeholders = `(${columns.map(() => "?").join(", ")}, ?)`;
    const [result] = await pipeline([{
      sql: `INSERT INTO ${slot.prefix}works (${columnList}) VALUES ${batch.map(() => placeholders).join(", ")}
        ON CONFLICT(work_id) DO NOTHING`,
      args: batch.flatMap((row) => [...columns.map((column) => row[column]), slot.snapshot]),
      maxRows: 0,
    }]);
    changes += result.changes;
  }
  return changes;
}

async function syncObservations(slot) {
  const changes = {};
  for (const [table, , columnList, records] of evidenceTables) {
    changes[table] = 0;
    if (!records.length) continue;
    const columns = columnList.split(", ");
    const placeholders = `(${columns.map(() => "?").join(", ")})`;
    for (let i = 0; i < records.length; i += 20) {
      const batch = records.slice(i, i + 20);
      const [result] = await pipeline([{
        sql: `INSERT INTO ${slot.prefix}${table} (${columns.join(", ")})
          VALUES ${batch.map(() => placeholders).join(", ")} ON CONFLICT DO NOTHING`,
        args: batch.flatMap((row) => columns.map((column) => row[column])), maxRows: 0,
      }]);
      changes[table] += result.changes;
    }
  }
  return changes;
}

async function addManifest(slot, size) {
  const count = slot === slotB ? enrichedWorks.length : 0;
  await pipeline([{
    sql: `INSERT INTO ${slot.prefix}coverage_manifest (
      snapshot_id, schema_version, created_at, source_sha256, license, provider, works_count,
      bindings_count, chapters_count, taxonomy_known_count, verified_synopsis_count, notes
    ) VALUES (?, 3, ?, ?, ?, 'mangabaka', ?, ?, ?, 0, 0, ?)
    ON CONFLICT(snapshot_id) DO NOTHING`,
    args: [slot.snapshot, metadata.created_at, metadata.source_sha256, metadata.license, size, count, count,
      count ? "bounded hosted pilot with source-native MangaDex observations; synopsis rights unverified" : "bounded hosted pilot, canonical fields only"],
    maxRows: 0,
  }]);
}

async function verifySlot(slot, size) {
  const columns = Object.keys(sample[0]);
  const [{ rows }] = await pipeline([{
    sql: `SELECT ${columns.join(", ")} FROM ${slot.prefix}works ORDER BY work_id LIMIT ?`,
    args: [size + 1], maxRows: size + 1,
  }]);
  const expected = slot === slotB ? [...sample, ...enrichedWorks] : sample.slice(0, size);
  assert.equal(digest(rows), digest(expected), "Hosted slot content differs from its local pilot sample");
  const [{ rows: manifests }] = await pipeline([{
    sql: `SELECT schema_version, source_sha256, license, provider, works_count, bindings_count, chapters_count
      FROM ${slot.prefix}coverage_manifest WHERE snapshot_id=?`,
    args: [slot.snapshot], maxRows: 1,
  }]);
  assert.deepEqual(manifests[0], {
    schema_version: 3, source_sha256: metadata.source_sha256,
    license: metadata.license, provider: metadata.provider, works_count: size,
    bindings_count: slot === slotB ? enrichedWorks.length : 0,
    chapters_count: slot === slotB ? enrichedWorks.length : 0,
  });
  return digest(rows);
}

async function selected(credential = readerToken) {
  const [{ rows }] = await pipeline([{ sql: `SELECT snapshot FROM ${pointer} WHERE id=1`, maxRows: 1 }], undefined, credential);
  return rows[0]?.snapshot;
}

async function compareAndSet(from, to) {
  const [{ changes }] = await pipeline([{
    sql: `UPDATE ${pointer} SET snapshot=? WHERE id=1 AND snapshot=?`, args: [to.snapshot, from.snapshot], maxRows: 0,
  }]);
  return changes;
}

const vite = await createServer({ configFile: false, appType: "custom",
  server: { middlewareMode: true, ws: false }, optimizeDeps: { noDiscovery: true },
  resolve: { alias: { "@": resolve("src") } } });
try {
  const { executeIndexedCatalogQuery } = await vite.ssrLoadModule("/src/server/lib/catalog/indexed-query.ts");
  async function query(slot, request) {
    assert.equal(await selected(), slot.snapshot, "Pilot query selected the wrong slot");
    const signal = AbortSignal.timeout(2_500);
    const start = performance.now();
    const result = await executeIndexedCatalogQuery({
      source: "turso-v3", expectedSnapshotId: slot.snapshot, fallbackSnapshotId: slot.snapshot,
      executor: {
        async executeBatch(specs) {
          const mapped = specs.map((spec) => ({ ...spec, sql:
            spec.sql === "SELECT name FROM sqlite_master WHERE type='table' LIMIT 512"
              ? `SELECT substr(name, ${slot.prefix.length + 1}) AS name FROM sqlite_master WHERE type='table'
                AND substr(name, 1, ${slot.prefix.length})=? LIMIT 512`
              : spec.sql.replace(quotedTables, (_, name) => `"${slot.prefix}${name}"`),
            ...(spec.sql.includes("FROM sqlite_master") ? { args: [slot.prefix] } : {}),
          }));
          assert(mapped.every((spec) => /^(?:SELECT|WITH|PRAGMA)\b/.test(spec.sql)));
          return (await pipeline(mapped, signal, readerToken)).map(({ rows }) => rows);
        },
      },
    }, request);
    assert(result.available && result.snapshotId === slot.snapshot, "Pilot catalog query unavailable");
    return { elapsedMs: Math.round(performance.now() - start), matched: result.result.totalMatched,
      page: result.result.page, returned: result.result.items.length };
  }

  await makeSlot(slotA);
  await makeSlot(slotB);
  const initialA = await addRows(slotA, sample.slice(0, 128));
  const initialB = await addRows(slotB, sample.slice(0, 128));
  const deltaB = await addRows(slotB, sample.slice(128));
  const replayB = await addRows(slotB, sample.slice(128));
  assert.equal(replayB, 0);
  const enrichedDelta = await addRows(slotB, enrichedWorks);
  const observationsDelta = await syncObservations(slotB);
  assert.equal(await addRows(slotB, enrichedWorks), 0);
  const observationsReplay = await syncObservations(slotB);
  assert(Object.values(observationsReplay).every((value) => value === 0));
  const observationFingerprints = {};
  if (enrichedWorks.length) {
    const verified = await pipeline(evidenceTables.map(([table, order, columns, records]) => ({
      sql: `SELECT ${columns} FROM ${slotB.prefix}${table} ORDER BY ${order} LIMIT ?`,
      args: [records.length + 1], maxRows: records.length + 1,
    })), undefined, readerToken);
    for (const [index, [table, , , records]] of evidenceTables.entries()) {
      const fingerprint = digest(verified[index].rows);
      assert.equal(fingerprint, digest(records), `Hosted observation mismatch for ${table}`);
      observationFingerprints[table] = fingerprint;
    }
  }
  const standbyCount = 160 + enrichedWorks.length;
  await addManifest(slotA, 128);
  await addManifest(slotB, standbyCount);
  const slotFingerprints = { a: await verifySlot(slotA, 128), b: await verifySlot(slotB, standbyCount) };
  await pipeline([
    { sql: `CREATE TABLE IF NOT EXISTS ${pointer} (id INTEGER PRIMARY KEY CHECK(id=1), snapshot TEXT NOT NULL)`, maxRows: 0 },
    { sql: `INSERT INTO ${pointer} VALUES (1, ?) ON CONFLICT(id) DO NOTHING`, args: [slotA.snapshot], maxRows: 0 },
  ]);
  const before = await query(slotA, { sort: "title", page: 2, pageSize: 10 });
  assert.equal(before.matched, 128);
  const { after, exact, readable } = await withHostedPilotStandby({
    activate: async () => {
      assert.equal(await compareAndSet(slotA, slotB), 1, "Pilot pointer compare-and-set failed");
    },
    verify: async () => {
      const after = await query(slotB, { sort: "title", page: 2, pageSize: 10 });
      assert.equal(after.matched, standbyCount);
      const exact = await query(slotB, { q: sample[155].title, pageSize: 5 });
      assert(exact.matched > 0);
      const readable = enrichedWorks.length ? await query(slotB, {
        surface: "jelajah", sources: ["mangadex"], onlyAvailable: true, sort: "latest", pageSize: 10,
      }) : null;
      if (readable) assert.equal(readable.matched, enrichedWorks.length);
      return { after, exact, readable };
    },
    restore: () => restoreHostedPilotPrimary({
      compareAndSet, readWithWriter: () => selected(token), standby: slotB, primary: slotA,
    }),
  });
  const rolledBack = await query(slotA, { sort: "title", page: 2, pageSize: 10 });
  assert.equal(rolledBack.matched, before.matched);
  assert.equal(await verifySlot(slotA, 128), slotFingerprints.a);
  const [{ rows: plan }] = await pipeline([{
    sql: `EXPLAIN QUERY PLAN SELECT work_id FROM ${slotA.prefix}works
      WHERE is_nsfw=0 AND content_rating='safe' COLLATE NOCASE ORDER BY popular_score DESC LIMIT 10`,
    maxRows: 16,
  }]);
  const [{ rows: storage }] = await pipeline([{
    sql: "SELECT page_count * page_size AS bytes FROM pragma_page_count(), pragma_page_size()", maxRows: 1,
  }]);
  const evidence = { database, run, namespaceIsolation: "writes restricted to pilot tables", slotFingerprints,
    workCounts: { slotA: 128, slotB: standbyCount }, hostedQueryCredential: "read-only",
    retainedMetadata: "MangaBaka canonical fields with license and source hash",
    coverage: { confirmedBindings: enrichedWorks.length, chapters: enrichedWorks.length,
      observedTaxonomyLinks: evidenceTables[3][3].length, completeTaxonomy: 0, verifiedSynopses: 0 },
    writes: { initialA, initialB, deltaB, replayB, enrichedDelta, observationsDelta, observationsReplay },
    observationFingerprints,
    pointer: { switched: true, rolledBack: true, scope: "Turso-hosted SQL pilot CAS" },
    queries: { before, after, exact, readable, rolledBack },
    plans: plan.map(({ detail }) => detail), databaseLogicalBytes: storage[0]?.bytes ?? null,
    providerUsage: { requests: count.requests, rowsRead: count.readReports ? count.rowsRead : null,
      rowsWritten: count.writeReports ? count.rowsWritten : null, readReports: count.readReports,
      writeReports: count.writeReports },
  };
  await writeFile(resolve(values.out), JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
} finally {
  await vite.close();
}
