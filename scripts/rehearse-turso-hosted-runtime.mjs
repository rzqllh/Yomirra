import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { createServer } from "vite";
import { CATALOG_POINTER_KEY, SWITCH_CATALOG_LUA } from "../src/server/lib/metadata/catalog-slots.mjs";
import { readBoundedResponseJson } from "../src/server/lib/security/read-bounded-json.ts";

const database = "yomirra-catalog-76aa8abcf1d9-557b061677e8";
const { values } = parseArgs({ options: {
  "pilot-evidence": { type: "string" }, "loopback-redis-port": { type: "string" }, out: { type: "string" },
} });
const redisPort = values["loopback-redis-port"] === undefined ? null : Number(values["loopback-redis-port"]);
assert(redisPort === null || Number.isInteger(redisPort) && redisPort > 0 && redisPort <= 65535,
  "Expected a disposable loopback Redis port");
let pilot = null;
if (values["pilot-evidence"] !== undefined) {
  assert(values["pilot-evidence"].trim(), "Pilot evidence path is required");
  pilot = JSON.parse(await readFile(resolve(values["pilot-evidence"]), "utf8"));
  assert(pilot && typeof pilot === "object" && !Array.isArray(pilot), "Expected a hosted pilot evidence object");
  assert(pilot.database === database && /^yv3pilot_[a-f0-9]{12}$/.test(pilot.run));
  assert(pilot.namespaceIsolation === "writes restricted to pilot tables" && pilot.pointer?.rolledBack === true);
  assert(Number.isSafeInteger(pilot.coverage?.confirmedBindings) && pilot.coverage.confirmedBindings > 0 &&
    pilot.coverage.confirmedBindings <= 24, "Pilot evidence must contain verified readable bindings");
  assert.equal(pilot.workCounts?.slotA, 128);
  assert.equal(pilot.workCounts?.slotB, 160 + pilot.coverage.confirmedBindings);
}
const run = pilot?.run ?? "yv3pilot_28bd1ba8585c";
const standbyCount = pilot?.workCounts.slotB ?? 160;
const readableCount = pilot?.coverage.confirmedBindings ?? 0;
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const endpoint = new URL((process.env.YOMIRRA_TURSO_STAGING_URL ?? process.env.YOMIRRA_TURSO_URL).replace(/^libsql:/, "https:"));
assert(endpoint.origin === endpoint.href.slice(0, -1) && endpoint.protocol === "https:" && !endpoint.port &&
  new RegExp(`^${database}(?:-[a-z0-9]+)?(?:\\.[a-z0-9-]+)+\\.turso\\.io$`).test(endpoint.hostname),
"Runtime rehearsal requires the authorized pilot database");
const reader = process.env.YOMIRRA_TURSO_STAGING_READ_TOKEN ?? process.env.YOMIRRA_TURSO_READ_TOKEN;
assert.equal(JSON.parse(Buffer.from(reader.split(".")[1], "base64url")).a, "ro", "Expected read-only credential");
const slots = ["a", "b"].map((id) => ({ id, snapshot: digest([run, id]),
  origin: `https://runtime-slot-${id}.turso.io`, prefix: `${run}_${id}_` }));
const [primary, standby] = slots;
Object.assign(process.env, {
  YOMIRRA_MANGABAKA_METADATA: "permitted", YOMIRRA_TURSO_FREE_CONFIRMED: "yes",
  YOMIRRA_TURSO_POINTER_ENABLED: "yes", YOMIRRA_TURSO_URL: primary.origin,
  YOMIRRA_TURSO_READ_TOKEN: "local-test-a", YOMIRRA_TURSO_SNAPSHOT: primary.snapshot,
  YOMIRRA_TURSO_STANDBY_URL: standby.origin, YOMIRRA_TURSO_STANDBY_READ_TOKEN: "local-test-b",
  YOMIRRA_TURSO_STANDBY_SNAPSHOT: standby.snapshot, YOMIRRA_CATALOG_V3_PATH: "",
});

const fetchHosted = globalThis.fetch;
const tables = /"(works|chapters|work_taxonomy|taxonomy_terms|source_bindings|coverage_manifest)"/g;
const writes = { reported: 0, rows: 0 };
const requests = { a: 0, b: 0 };
let adapterError;
let loopback;
const redisKeys = new Set([CATALOG_POINTER_KEY]);
const bridgeKey = `yomirraRehearsalRedis:${randomUUID()}`;
globalThis.fetch = async (url, init) => {
  try {
    const slot = slots.find((item) => String(url) === `${item.origin}/v2/pipeline`);
    assert(slot && init.method === "POST" && init.redirect === "error", "Unexpected runtime transport");
    assert.equal(new Headers(init.headers).get("authorization"), `Bearer local-test-${slot.id}`);
    const body = JSON.parse(init.body);
    for (const request of body.requests) {
      if (request.type === "close") continue;
      assert.equal(request.type, "execute");
      const statement = request.stmt;
      assert(/^(?:SELECT|WITH|PRAGMA table_info)\b/.test(statement.sql) && !statement.sql.includes(";"),
        "Unexpected statement in read-only adapter");
      if (statement.sql === "SELECT name FROM sqlite_master WHERE type='table' LIMIT 512") {
        statement.sql = `SELECT substr(name, ${slot.prefix.length + 1}) AS name FROM sqlite_master
          WHERE type='table' AND substr(name, 1, ${slot.prefix.length})=? LIMIT 512`;
        statement.args = [{ type: "text", value: slot.prefix }];
      } else {
        statement.sql = statement.sql.replace(tables, (_, table) => `"${slot.prefix}${table}"`);
      }
    }
    requests[slot.id]++;
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${reader}`);
    const response = await fetchHosted(new URL("/v2/pipeline", endpoint), {
      ...init, headers, body: JSON.stringify(body),
    });
    assert(response.ok, `Authorized hosted runtime read failed (HTTP ${response.status})`);
    const preview = await readBoundedResponseJson(response.clone(), 2 * 1024 * 1024);
    for (const entry of preview.results) {
      assert.equal(entry.type, "ok", `Hosted statement failed (${entry.error?.code ?? "unknown"})`);
      const rows = entry.response.result?.rows_written;
      if (Number.isSafeInteger(rows)) {
        writes.reported++;
        writes.rows += rows;
        assert.equal(rows, 0);
      }
    }
    return response;
  } catch (error) {
    adapterError = error;
    throw error;
  }
};

const vite = await createServer({ configFile: false, appType: "custom",
  server: { middlewareMode: true, ws: false }, optimizeDeps: { noDiscovery: true },
  resolve: { alias: [
    { find: "@/server/lib/cache/redis", replacement: "isolated-runtime-redis" },
    { find: "@", replacement: resolve("src") },
  ] }, plugins: [{
    name: "isolated-runtime-redis",
    enforce: "pre",
    resolveId(id) { if (id === "isolated-runtime-redis") return "\0isolated-runtime-redis"; },
    load(id) {
      if (id !== "\0isolated-runtime-redis") return;
      return `const loopback=globalThis[${JSON.stringify(bridgeKey)}];
        export const isRedisConfigured=true;
        export const isRedisCommandAllowed=()=>true;
        export const state={pointer:null,reads:0,reservations:0};
        export const redis={get(key){if(key!=="yomirra:catalog:active-snapshot:v1")throw Error("unexpected pointer key");
          state.reads++;return loopback ? loopback.get(key) : state.pointer;},eval(script,count,key,cap){
          if(count!==1||!key.startsWith("yomirra:catalog:admission:")||cap!==1000)throw Error("unexpected admission key");
          state.reservations++;return loopback ? loopback.eval(script,count,key,cap) : 1;}};`;
    },
  }] });
const realNow = Date.now;
let evidence;
try {
  if (redisPort !== null) {
    const { default: Redis } = await import("ioredis");
    loopback = new Redis(redisPort, "127.0.0.1", {
      keyPrefix: `yomirra:rehearsal:${randomUUID()}:`, lazyConnect: true, enableOfflineQueue: false,
      maxRetriesPerRequest: 0, connectTimeout: 2_000, commandTimeout: 2_000, retryStrategy: () => null,
    });
    await loopback.connect();
    globalThis[bridgeKey] = {
      get: (key) => loopback.get(key),
      eval: (script, count, key, cap) => {
        redisKeys.add(key);
        return loopback.eval(script, count, key, cap);
      },
    };
  }
  const { state } = await vite.ssrLoadModule("@/server/lib/cache/redis");
  const { CatalogIndex } = await vite.ssrLoadModule("/src/server/lib/catalog/catalog-index.ts");
  const { catalogSlots } = await vite.ssrLoadModule("/src/server/lib/metadata/catalog-slots.mjs");
  assert.equal(catalogSlots({ ...process.env, YOMIRRA_TURSO_URL: endpoint.origin,
    YOMIRRA_TURSO_STANDBY_URL: endpoint.origin }), null);
  const index = new CatalogIndex();
  const movePointer = async (from, to) => {
    if (!loopback) { state.pointer = to; return; }
    assert.equal(Number(await loopback.eval(SWITCH_CATALOG_LUA, 1, CATALOG_POINTER_KEY,
      from, to, primary.snapshot)), 1);
    await loopback.expire(CATALOG_POINTER_KEY, 120);
  };
  let offset = 0;
  Date.now = () => realNow() + offset;
  const query = async (slot, expected) => {
    const result = await index.query({ sort: "title", page: 2, pageSize: 10 });
    if (adapterError) throw adapterError;
    assert(result.available, result.reason);
    assert.equal(result.source, "turso-v3");
    assert.equal(result.snapshotId, slot.snapshot);
    assert.equal(result.result.totalMatched, expected);
    assert.equal(result.result.page, 2);
    assert.equal(result.result.items.length, 10);
    return { slot: slot.id, totalMatched: expected, pageHash: digest(result.result.items) };
  };
  const before = await query(primary, 128);
  await movePointer(primary.snapshot, standby.snapshot);
  if (loopback) {
    assert.equal(Number(await loopback.eval(SWITCH_CATALOG_LUA, 1, CATALOG_POINTER_KEY,
      primary.snapshot, "unexpected-snapshot", primary.snapshot)), 0);
    assert.equal(await loopback.get(CATALOG_POINTER_KEY), standby.snapshot);
  }
  const cached = await query(primary, 128);
  assert.deepEqual(cached, before);
  assert.equal(state.reads, 1);
  offset += 30_001;
  const after = await query(standby, standbyCount);
  const consumerQueries = [];
  if (readableCount) {
    let title = "";
    let workId = "";
    for (const [surface, sort] of [["beranda", "popular"], ["populer", "popular"], ["jelajah", "latest"], ["cari", "relevance"]]) {
      const started = performance.now();
      const result = await index.query({ surface, sort, ...(surface === "cari" ? { q: title } : {}),
        onlyAvailable: true, sources: ["mangadex"], pageSize: 10 });
      if (adapterError) throw adapterError;
      assert(result.available && result.snapshotId === standby.snapshot);
      assert(result.result.items.length > 0 && result.result.items.every((item) => item.primaryBinding?.sourceId === "mangadex"));
      if (surface === "jelajah") {
        ({ title, workId } = result.result.items[0]);
        assert(title.trim() && workId, "Jelajah must identify the work used by Cari");
      }
      if (surface === "cari") assert(result.result.items.some((item) => item.workId === workId));
      if (surface !== "cari") assert.equal(result.result.totalMatched, readableCount);
      consumerQueries.push({ surface, matches: result.result.totalMatched, elapsedMs: Math.round(performance.now() - started) });
    }
  }
  await movePointer(standby.snapshot, primary.snapshot);
  offset += 30_001;
  const restored = await query(primary, 128);
  assert.deepEqual(restored, before);
  await movePointer(primary.snapshot, "unknown-snapshot");
  offset += 30_001;
  const beforeInvalid = { ...requests };
  assert.deepEqual(await index.query(), { available: false, reason: "not-configured" });
  assert.deepEqual(requests, beforeInvalid);
  assert.equal(state.reads, 4);
  assert.equal(state.reservations, 4 + consumerQueries.length);
  const redisAdmissionCount = loopback
    ? (await Promise.all([...redisKeys].filter((key) => key !== CATALOG_POINTER_KEY)
      .map((key) => loopback.get(key)))).reduce((sum, count) => sum + Number(count), 0)
    : null;
  if (loopback) assert.equal(redisAdmissionCount, state.reservations);
  evidence = { database, run, timestamp: new Date().toISOString(),
    runtime: "CatalogIndex.query with configured runtime provider and pointer resolver",
    adapter: "two synthetic origins forwarded to existing hosted pilot namespaces via read-only credential",
    pointer: loopback ? "disposable loopback Redis with application CAS and admission scripts; cache TTL uses injected clock"
      : "in-process Redis fixture; actual runtime positive cache TTL exercised with injected clock",
    nativeHostedDualSlot: "BLOCKED: runtime rejects same-origin slots; no authorized second v3 origin",
    before, cached, after, restored, consumerQueries, redisAdmissionCount,
    unknownPointerRejected: true, requests, providerWriteCounters: writes };
} finally {
  Date.now = realNow;
  globalThis.fetch = fetchHosted;
  delete globalThis[bridgeKey];
  try {
    if (loopback?.status === "ready") await loopback.del(...redisKeys);
  } finally {
    loopback?.disconnect();
    await vite.close();
  }
}
await writeFile(values.out ?? "artifacts/assessment-2026-12-01/evidence/followup-turso-runtime-dual-slot.json",
  `${JSON.stringify(evidence, null, 2)}\n`);
console.log(JSON.stringify(evidence));
