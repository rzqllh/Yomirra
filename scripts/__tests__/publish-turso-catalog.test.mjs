import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";
import { createServer } from "vite";
import {publishCatalog} from "../publish-turso-catalog.mjs";
import {renewCatalogFreshness} from "../renew-catalog-freshness.mjs";
import { writeReadableSnapshot } from "../readable-catalog-v3.mjs";
import {
  CATALOG_POINTER_KEY,
  catalogFreshnessKey,
  encodeReadableCatalogFreshness,
  SWITCH_CATALOG_LUA,
} from "../../src/server/lib/metadata/catalog-slots.mjs";
import {fixtureTursoJwt} from "./turso-jwt-fixture.mjs";
const a="a".repeat(64),b="b".repeat(64);
const env={YOMIRRA_CATALOG_PUBLICATION_CONFIRMED:"yes",YOMIRRA_TURSO_CANDIDATE_READ_ONLY_CONFIRMED:"yes",VERCEL_ENV:"production",YOMIRRA_MANGABAKA_METADATA:"permitted",YOMIRRA_TURSO_FREE_CONFIRMED:"yes",YOMIRRA_TURSO_POINTER_ENABLED:"yes",YOMIRRA_TURSO_URL:"https://a-test.turso.io",YOMIRRA_TURSO_READ_TOKEN:fixtureTursoJwt({a:"ro",id:"a"}),YOMIRRA_TURSO_SNAPSHOT:a,YOMIRRA_TURSO_STANDBY_URL:"https://b-test.turso.io",YOMIRRA_TURSO_STANDBY_READ_TOKEN:fixtureTursoJwt({a:"ro",id:"b"}),YOMIRRA_TURSO_STANDBY_SNAPSHOT:b};
const options={expected:a,target:b,stage:"fixture",readHeadroom:10000};
const evidence=slot=>({status:"REMOTE_CANDIDATE_VERIFIED",snapshot:slot.snapshot,activation:{YOMIRRA_TURSO_URL:slot.origin,YOMIRRA_TURSO_SNAPSHOT:slot.snapshot},productionActivated:false,readOnlyTokenVerifiedByOperator:true,accepted:100,sampled:3,verifiedAt:new Date().toISOString()});
test("real legacy publish and renewal fail before Redis or hosted verification",async()=>{
  const redis={get:async()=>assert.fail("Unexpected Redis read"),eval:async()=>assert.fail("Unexpected CAS")};
  const denied=/Publication clearance missing for the legacy metadata projection/;
  await assert.rejects(publishCatalog(env,options,{redis}),denied);
  await assert.rejects(renewCatalogFreshness({...env,YOMIRRA_CATALOG_FRESHNESS_RENEWAL_CONFIRMED:"yes"},
    {expected:a,snapshotDir:"fixture"},{redis}),denied);
});
test("publishes and rolls back only configured verified slots",async()=>{
  let active=null,verifications=0;
  const redis={get:async key=>{assert.equal(key,CATALOG_POINTER_KEY);return active;},eval:async(sql,count,key,expected,target,primary)=>{
    assert.equal(sql,SWITCH_CATALOG_LUA);assert.equal(count,1);assert.equal(key,CATALOG_POINTER_KEY);
    if((active??primary)!==expected)return 0;active=target;return 1;
  }};
  const verify=async slot=>{verifications++;return evidence(slot)};
  const published=await publishCatalog(env,options,{redis,verify});
  assert.equal(active,b);assert.equal(published.status,"POINTER_SWITCHED");assert.equal(published.deploymentTriggered,false);
  assert.ok(!JSON.stringify(published).includes(env.YOMIRRA_TURSO_STANDBY_READ_TOKEN));
  await publishCatalog(env,{...options,expected:b,target:a},{redis,verify});
  assert.equal(active,a);assert.equal(verifications,2);
});
test("never writes on unapproved environment, wrong current pointer, or failed verification",async()=>{
  let writes=0;
  const redis={get:async()=>a,eval:async()=>{writes++;return 1}};
  const verify=async slot=>evidence(slot);
  for(const bad of [{...env,CI:"true"},{...env,YOMIRRA_CATALOG_PUBLICATION_CONFIRMED:""},{...env,YOMIRRA_TURSO_STANDBY_READ_TOKEN:"opaque-fixture"}])
    await assert.rejects(publishCatalog(bad,options,{redis,verify}));
  await assert.rejects(publishCatalog(env,{...options,expected:b,target:a},{redis,verify}));
  await assert.rejects(publishCatalog(env,options,{redis,verify:async()=>{throw Error("remote failed")}}));
  await assert.rejects(publishCatalog(env,options,{redis,verify:async slot=>({...evidence(slot),snapshot:a})}));
  assert.equal(writes,0);
});
test("CAS refuses concurrent switch without retry",async()=>{
  let calls=0;
  const redis={get:async()=>a,eval:async()=>{calls++;return 0}};
  await assert.rejects(publishCatalog(env,options,{redis,verify:async slot=>evidence(slot)}),/conflict/);
  assert.equal(calls,1);
});

test("allows readable slot rollback >7d only with valid schema v2 freshness receipt and verified remote material", async (t) => {
  const vite = await createServer({
    configFile: false, appType: "custom",
    server: { middlewareMode: true, ws: false },
    optimizeDeps: { noDiscovery: true }, resolve: { alias: { "@": resolve("src") } },
  });
  t.after(() => vite.close());
  const { applyIncrementalSyncBatch, planIncrementalSync } = await vite.ssrLoadModule("/src/server/lib/catalog/incremental-sync.ts");

  const dbA = new DatabaseSync(":memory:");
  t.after(() => dbA.close());
  const oldCreated = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
  const resA = await writeReadableSnapshot(dbA, [{
    work: { workId: "mangabaka:101", provider: "mangabaka", title: "Rollback Safe", format: "unknown", contentRating: "safe", updatedAt: oldCreated, taxonomyKnown: false },
    bindings: [{ sourceId: "shinigami", sourceMangaId: "sh-101", confidence: "CONFIRMED", lastSyncedAt: null, isAvailable: true }],
    chapters: [{ sourceId: "shinigami", sourceChapterId: "ch-101", language: "id", chapterNumber: 1, chapterLabel: "Ch 1", publishedAt: oldCreated, updatedAt: oldCreated }],
    taxonomyTerms: [],
  }], { apply: applyIncrementalSyncBatch, plan: planIncrementalSync, createdAt: oldCreated });

  const snapA = resA.snapshot;
  const snapB = createHash("sha256").update("standby-b").digest("hex");
  const nsA = `yv3read_${snapA.slice(0, 12)}_a_`;
  const nsB = `yv3read_${snapB.slice(0, 12)}_b_`;
  const manifestA = dbA.prepare("SELECT source_sha256, created_at FROM coverage_manifest").get();
  const readableEnv = {
    YOMIRRA_CATALOG_PUBLICATION_CONFIRMED: "yes",
    YOMIRRA_TURSO_CANDIDATE_READ_ONLY_CONFIRMED: "yes",
    VERCEL_ENV: "production",
    YOMIRRA_TURSO_FREE_CONFIRMED: "yes",
    YOMIRRA_TURSO_POINTER_ENABLED: "yes",
    YOMIRRA_TURSO_URL: "https://a-test.turso.io",
    YOMIRRA_TURSO_READ_TOKEN: fixtureTursoJwt({ a: "ro", id: "a" }),
    YOMIRRA_TURSO_SNAPSHOT: snapA,
    YOMIRRA_TURSO_NAMESPACE: nsA,
    YOMIRRA_TURSO_STANDBY_URL: "https://b-test.turso.io",
    YOMIRRA_TURSO_STANDBY_READ_TOKEN: fixtureTursoJwt({ a: "ro", id: "b" }),
    YOMIRRA_TURSO_STANDBY_SNAPSHOT: snapB,
    YOMIRRA_TURSO_STANDBY_NAMESPACE: nsB,
  };

  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(String(url), "https://a-test.turso.io/v2/pipeline");
    const body = JSON.parse(init.body);
    const results = body.requests.map((req) => {
      if (req.type === "close") return { type: "ok", response: { type: "close" } };
      const sql = req.stmt.sql.replaceAll(nsA, "");
      const args = (req.stmt.args ?? []).map((x) => x.type === "null" ? null : x.type === "integer" ? Number(x.value) : x.value);
      const stmt = dbA.prepare(sql);
      const cols = stmt.columns().map((c) => ({ name: c.name }));
      const rows = stmt.all(...args).map((row) => cols.map((c) => {
        const v = row[c.name];
        if (v === null || v === undefined) return { type: "null" };
        if (typeof v === "number" && Number.isSafeInteger(v)) return { type: "integer", value: String(v) };
        if (typeof v === "number") return { type: "float", value: v };
        return { type: "text", value: String(v) };
      }));
      return { type: "ok", response: { type: "execute", result: { cols, rows, affected_row_count: 0, rows_read: rows.length, rows_written: 0 } } };
    });
    return new Response(JSON.stringify({ results }), { status: 200, headers: { "Content-Type": "application/json" } });
  });

  let active = snapB;
  let receipt = null;
  const redis = {
    get: async (key) => key === CATALOG_POINTER_KEY ? active : key === catalogFreshnessKey(snapA) ? receipt : null,
    eval: async (sql, count, key, expected, target) => {
      assert.equal(sql, SWITCH_CATALOG_LUA);
      if (active !== expected) return 0;
      active = target;
      return 1;
    },
  };

  // Without receipt, >7d rollback fails closed
  await assert.rejects(publishCatalog(readableEnv, { expected: snapB, target: snapA, readHeadroom: 20 }, { redis }), /Missing or stale/);
  assert.equal(active, snapB);

  // With mismatched digest receipt, fails closed
  receipt = encodeReadableCatalogFreshness({
    snapshot: snapA, digest: "f".repeat(64), createdAt: manifestA.created_at, verifiedAt: Date.now() - 60_000,
  }).json;
  await assert.rejects(publishCatalog(readableEnv, { expected: snapB, target: snapA, readHeadroom: 20 }, { redis }), /Mismatched readable freshness receipt/);
  assert.equal(active, snapB);

  // With valid schema v2 receipt + verified remote material, rollback B -> A succeeds
  receipt = encodeReadableCatalogFreshness({
    snapshot: snapA, digest: manifestA.source_sha256, createdAt: manifestA.created_at, verifiedAt: Date.now() - 60_000,
  }).json;
  const rolledBack = await publishCatalog(readableEnv, { expected: snapB, target: snapA, readHeadroom: 20 }, { redis });
  assert.equal(rolledBack.status, "POINTER_SWITCHED");
  assert.equal(rolledBack.active, snapA);
  assert.equal(active, snapA);
});
