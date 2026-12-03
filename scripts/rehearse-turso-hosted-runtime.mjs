import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createServer } from "vite";
import { readBoundedResponseJson } from "../src/server/lib/security/read-bounded-json.ts";

const database = "yomirra-catalog-76aa8abcf1d9-557b061677e8";
const run = "yv3pilot_28bd1ba8585c";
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
      return `export const isRedisConfigured=true;
        export const isRedisCommandAllowed=()=>true;
        export const state={pointer:null,reads:0,reservations:0};
        export const redis={get(key){if(key!=="yomirra:catalog:active-snapshot:v1")throw Error("unexpected pointer key");
          state.reads++;return state.pointer;},eval(_script,count,key,cap){
          if(count!==1||!key.startsWith("yomirra:catalog:admission:")||cap!==1000)throw Error("unexpected admission key");
          state.reservations++;return 1;}};`;
    },
  }] });
const realNow = Date.now;
try {
  const { state } = await vite.ssrLoadModule("@/server/lib/cache/redis");
  const { CatalogIndex } = await vite.ssrLoadModule("/src/server/lib/catalog/catalog-index.ts");
  const { catalogSlots } = await vite.ssrLoadModule("/src/server/lib/metadata/catalog-slots.mjs");
  assert.equal(catalogSlots({ ...process.env, YOMIRRA_TURSO_URL: endpoint.origin,
    YOMIRRA_TURSO_STANDBY_URL: endpoint.origin }), null);
  const index = new CatalogIndex();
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
  state.pointer = standby.snapshot;
  const cached = await query(primary, 128);
  assert.deepEqual(cached, before);
  assert.equal(state.reads, 1);
  offset += 30_001;
  const after = await query(standby, 160);
  state.pointer = primary.snapshot;
  offset += 30_001;
  const restored = await query(primary, 128);
  assert.deepEqual(restored, before);
  state.pointer = "unknown-snapshot";
  offset += 30_001;
  const beforeInvalid = { ...requests };
  assert.deepEqual(await index.query(), { available: false, reason: "not-configured" });
  assert.deepEqual(requests, beforeInvalid);
  assert.equal(state.reads, 4);
  assert.equal(state.reservations, 4);
  const evidence = { database, run, timestamp: new Date().toISOString(),
    runtime: "CatalogIndex.query with configured runtime provider and pointer resolver",
    adapter: "two synthetic origins forwarded to existing hosted pilot namespaces via read-only credential",
    pointer: "in-process Redis fixture; actual runtime positive cache TTL exercised with injected clock",
    nativeHostedDualSlot: "BLOCKED: runtime rejects same-origin slots; no authorized second v3 origin",
    before, cached, after, restored, unknownPointerRejected: true, requests, providerWriteCounters: writes };
  await writeFile("artifacts/assessment-2026-12-01/evidence/followup-turso-runtime-dual-slot.json",
    `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(JSON.stringify(evidence));
} finally {
  Date.now = realNow;
  globalThis.fetch = fetchHosted;
  await vite.close();
}
