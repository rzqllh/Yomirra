import assert from "node:assert/strict";
import { mkdtemp, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createServer } from "vite";
import { collectReadableWorks, renewReadableCatalog, verifyReadableSnapshot, writeReadableSnapshot } from "../readable-catalog-v3.mjs";
import { publishCatalog } from "../publish-turso-catalog.mjs";
import {
  CATALOG_POINTER_KEY, catalogFreshnessKey, encodeReadableCatalogFreshness,
  RENEW_INACTIVE_READABLE_CATALOG_LUA, RENEW_READABLE_CATALOG_LUA,
} from "../../src/server/lib/metadata/catalog-slots.mjs";
import { fixtureTursoJwt } from "./turso-jwt-fixture.mjs";


const proposed = (workId, bindings, chapterId = "chapter-one") => ({
  work: { workId, provider: "mangabaka", title: "Offline dump title", synopsisVerified: "Third-party text" },
  bindings: bindings.map(([sourceId, sourceMangaId]) => ({ sourceId, sourceMangaId, isAvailable: true, confidence: "CONFIRMED" })),
  chapters: bindings.map(([sourceId]) => ({ sourceId, sourceChapterId: chapterId })),
});

test("builds only exact readable works and verifies every material row before hosted publication", async (t) => {
  const trials = [
    proposed("mangabaka:1", [["kiryuu", "readable-title"]], "manga/readable-title/chapter-one"),
    proposed("mangabaka:2", [["komiku", "other-title"]]),
    proposed("mangabaka:3", [["komiku", "stale-title"]]),
    proposed("mangabaka:4", [["komiku", "one-edition"], ["komiku", "other-edition"]]),
    proposed("mangabaka:5", []),
  ];
  const seen = [];
  const { readable, attempted, failed } = await collectReadableWorks(trials, {
    maxChecks: 3,
    async attest(target) {
      seen.push(target);
      return {
        ...target,
        ...(target.mangaId === "other-title" ? { mangaId: "readable-title" } : {}),
        language: "id",
        title: "Source title",
        chapterNumber: null,
        chapterLabel: "Prologue",
        checkedAt: target.mangaId === "stale-title" ? "2020-01-01T00:00:00Z" : new Date().toISOString(),
      };
    },
  });
  assert.deepEqual(seen.map((target) => target.mangaId), ["readable-title", "other-title", "stale-title"]);
  assert.equal(attempted, 3);
  assert.equal(failed, 2);
  assert.equal(readable.length, 1);
  assert.equal(readable[0].work.workId, "mangabaka:1");
  assert.equal(readable[0].work.title, "Source title");
  assert.equal(readable[0].chapters[0].sourceChapterId, "manga/readable-title/chapter-one");

  const root = await mkdtemp(join(tmpdir(), "yomirra-readable-test-"));
  const stage = join(root, "stage.sqlite");
  const db = new DatabaseSync(stage);
  t.after(async () => {
    db.close();
    await rm(stage, { force: true });
    await rmdir(root);
  });
  const upstreamStubs = {
    "runtime-sources": "getRuntimeSource",
    "source-manager": "sourceManager",
    "health/probe-image": "decodeProbeImage",
    "content-access": "assertSourceAccess,loadSourceDetail",
    "source-upstream": "loadSourceUpstream",
  };
  const vite = await createServer({
    configFile: false, appType: "custom",
    server: { middlewareMode: true, ws: false },
    optimizeDeps: { noDiscovery: true }, resolve: { alias: { "@": resolve("src") } },
    plugins: [{
      name: "block-real-attestation-io",
      enforce: "pre",
      resolveId(id) {
        const path = id.split("/server/lib/sources/").at(-1);
        if (Object.hasOwn(upstreamStubs, path)) return `\0${upstreamStubs[path]}`;
      },
      load(id) {
        if (id === "\0getRuntimeSource") return "export const getRuntimeSource = async () => null;";
        if (id.startsWith("\0") && Object.values(upstreamStubs).includes(id.slice(1))) {
          return id.slice(1).split(",").map(name =>
            `export const ${name} = () => { throw new Error('Unexpected upstream access') };`
          ).join("\n");
        }
      },
    }],
  });
  t.after(() => vite.close());
  const { attestReadableChapter } = await vite.ssrLoadModule("/src/server/lib/catalog/attest-readable-chapter.ts");
  assert.equal(await attestReadableChapter(seen[0], AbortSignal.timeout(1_000)), null);
  const { applyIncrementalSyncBatch, planIncrementalSync } = await vite.ssrLoadModule("/src/server/lib/catalog/incremental-sync.ts");
  const { snapshot } = await writeReadableSnapshot(db, readable, { apply: applyIncrementalSyncBatch, plan: planIncrementalSync });
  const replay = new DatabaseSync(":memory:");
  try {
    const observedAgain = structuredClone(readable);
    observedAgain[0].work.updatedAt = "2026-12-01T12:00:00.000Z";
    observedAgain[0].chapters[0].updatedAt = observedAgain[0].work.updatedAt;
    const rebuilt = await writeReadableSnapshot(replay, observedAgain, {
      apply: applyIncrementalSyncBatch,
      plan: planIncrementalSync,
      createdAt: "2026-12-01T12:00:00.000Z",
    });
    assert.equal(rebuilt.snapshot, snapshot);
  } finally {
    replay.close();
  }
  assert.equal(db.prepare("SELECT synopsis_verified FROM works").get().synopsis_verified, null);
  const chapter = db.prepare("SELECT chapter_number, chapter_label, published_at, language FROM chapters").get();
  assert.deepEqual({ ...chapter }, { chapter_number: null, chapter_label: "Prologue", published_at: null, language: "id" });

  const transport = {
    async execute(specs, options) {
      assert.equal(options.write, false);
      return specs.map(({ sql, args = [] }) => {
        const rows = db.prepare(sql.replaceAll("yv3stage_a_", "")).all(...args);
        return { rows, rowsRead: rows.length };
      });
    },
  };
  const slot = { snapshot, namespace: "yv3stage_a_", origin: "https://fixture.turso.io" };
  const evidence = await verifyReadableSnapshot(slot, { stage, readHeadroom: 4 }, transport);
  assert.equal(evidence.accepted, 1);
  assert.equal(evidence.sampled, 1);
  assert.equal(evidence.status, "REMOTE_READABLE_CANDIDATE_VERIFIED");
  await assert.rejects(verifyReadableSnapshot(slot, { stage, readHeadroom: 2 }, transport), /headroom/);
  db.exec("UPDATE works SET status = 'ongoing'");
  await assert.rejects(verifyReadableSnapshot(slot, { stage, readHeadroom: 4 }, transport), /non-base readable projection/);
  db.exec("UPDATE works SET status = 'unknown'");

  const active = "a".repeat(64);
  const env = {
    VERCEL_ENV: "production",
    YOMIRRA_TURSO_FREE_CONFIRMED: "yes",
    YOMIRRA_TURSO_POINTER_ENABLED: "yes",
    YOMIRRA_CATALOG_PUBLICATION_CONFIRMED: "yes",
    YOMIRRA_CATALOG_FRESHNESS_RENEWAL_CONFIRMED: "yes",
    YOMIRRA_TURSO_CANDIDATE_READ_ONLY_CONFIRMED: "yes",
    YOMIRRA_TURSO_URL: "https://primary-fixture.turso.io",
    YOMIRRA_TURSO_READ_TOKEN: fixtureTursoJwt({ a: "ro", id: "primary" }),
    YOMIRRA_TURSO_SNAPSHOT: active,
    YOMIRRA_TURSO_NAMESPACE: "yv3read_123456789abc_a_",
    YOMIRRA_TURSO_STANDBY_URL: "https://standby-fixture.turso.io",
    YOMIRRA_TURSO_STANDBY_READ_TOKEN: fixtureTursoJwt({ a: "ro", id: "standby" }),
    YOMIRRA_TURSO_STANDBY_SNAPSHOT: snapshot,
    YOMIRRA_TURSO_STANDBY_NAMESPACE: "yv3read_123456789abc_b_",
  };
  const options = { stage, readHeadroom: 4, maxChecks: 1 };
  let pointer = active;
  const redis = { get: async () => pointer, eval: t.mock.fn(async () => assert.fail("Unexpected CAS")) };
  const hostedFetch = t.mock.method(globalThis, "fetch", async () => assert.fail("Unexpected hosted request"));
  db.exec("UPDATE source_bindings SET source_id = 'doujindesu'; UPDATE chapters SET source_id = 'doujindesu'");
  const denied = /Publication clearance missing for a retained readable source/;
  await assert.rejects(publishCatalog(env, { ...options, expected: active, target: snapshot }, { redis }), denied);
  pointer = snapshot;
  await assert.rejects(renewReadableCatalog(env, { ...options, expected: snapshot }, {
    redis, attest: async () => assert.fail("Unexpected upstream attestation"),
  }), denied);
  assert.equal(hostedFetch.mock.callCount(), 0);
  assert.equal(redis.eval.mock.callCount(), 0);
  assert.equal(db.prepare("SELECT snapshot_id FROM coverage_manifest").get().snapshot_id, snapshot);

  db.exec("UPDATE chapters SET source_id = 'kiryuu'; UPDATE source_bindings SET source_id = 'kiryuu', source_manga_id = 'sibling-title'");
  await assert.rejects(verifyReadableSnapshot(slot, { stage, readHeadroom: 4 }, transport), /decoded reader evidence/);
  db.exec("DELETE FROM chapters");
  await assert.rejects(verifyReadableSnapshot(slot, { stage, readHeadroom: 4 }, transport), /unreadable works/);
});

test("rejects conflicting canonical ownership of one source title even if the work IDs differ", async () => {
  const rows = [
    proposed("mangabaka:1", [["komiku", "same-title"]]),
    proposed("mangabaka:2", [["komiku", "same-title"]]),
  ];
  await assert.rejects(collectReadableWorks(rows, { maxChecks: 2, attest: async () => null }), /conflicting work identities/);
});

test("supports remote-only verification, active and inactive slot renewal, and threshold skip without mutating pointer", async (t) => {
  const vite = await createServer({
    configFile: false, appType: "custom",
    server: { middlewareMode: true, ws: false },
    optimizeDeps: { noDiscovery: true }, resolve: { alias: { "@": resolve("src") } },
  });
  t.after(() => vite.close());
  const { applyIncrementalSyncBatch, planIncrementalSync } = await vite.ssrLoadModule("/src/server/lib/catalog/incremental-sync.ts");

  const checkedNow = new Date(Date.now() - 60_000).toISOString();
  const buildReadable = (workId, mangaId, chapterId) => [{
    work: {
      workId, provider: "mangabaka", title: "Remote Safe", format: "unknown", contentRating: "safe",
      updatedAt: checkedNow, latestChapterAt: checkedNow, latestChapterNum: 1, taxonomyKnown: false,
    },
    bindings: [{ sourceId: "shinigami", sourceMangaId: mangaId, confidence: "CONFIRMED", lastSyncedAt: null, isAvailable: true }],
    chapters: [{ sourceId: "shinigami", sourceChapterId: chapterId, language: "id", chapterNumber: 1, chapterLabel: "Ch 1", publishedAt: checkedNow, updatedAt: checkedNow }],
    taxonomyTerms: [],
  }];

  const dbA = new DatabaseSync(":memory:");
  const dbB = new DatabaseSync(":memory:");
  t.after(() => { dbA.close(); dbB.close(); });
  const createdOld = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
  const snapA = (await writeReadableSnapshot(dbA, buildReadable("mangabaka:10", "sh-10", "ch-10"), {
    apply: applyIncrementalSyncBatch, plan: planIncrementalSync, createdAt: createdOld,
  })).snapshot;
  const snapB = (await writeReadableSnapshot(dbB, buildReadable("mangabaka:20", "sh-20", "ch-20"), {
    apply: applyIncrementalSyncBatch, plan: planIncrementalSync, createdAt: checkedNow,
  })).snapshot;
  assert.notEqual(snapA, snapB);

  const nsA = `yv3read_${snapA.slice(0, 12)}_a_`;
  const nsB = `yv3read_${snapB.slice(0, 12)}_b_`;
  const makeTransport = (db, ns) => ({
    async execute(specs, options) {
      assert.equal(options?.write, false);
      return specs.map(({ sql, args = [] }) => {
        const rows = db.prepare(sql.replaceAll(ns, "")).all(...args);
        return { rows, rowsRead: rows.length };
      });
    },
  });
  const transportA = makeTransport(dbA, nsA);
  const transportB = makeTransport(dbB, nsB);

  // Remote-only verification without --stage rejects >7d manifest unless allowExpiredOriginal is true
  const slotA = { snapshot: snapA, namespace: nsA, origin: "https://a.turso.io" };
  await assert.rejects(verifyReadableSnapshot(slotA, { readHeadroom: 20 }, transportA), /Missing or stale/);
  const verifiedRemote = await verifyReadableSnapshot(slotA, { readHeadroom: 20 }, transportA, { allowExpiredOriginal: true });
  assert.equal(verifiedRemote.accepted, 1);
  assert.equal(verifiedRemote.sampled, 1);

  const env = {
    YOMIRRA_TURSO_FREE_CONFIRMED: "yes",
    YOMIRRA_TURSO_POINTER_ENABLED: "yes",
    YOMIRRA_CATALOG_FRESHNESS_RENEWAL_CONFIRMED: "yes",
    YOMIRRA_TURSO_CANDIDATE_READ_ONLY_CONFIRMED: "yes",
    YOMIRRA_TURSO_URL: "https://a.turso.io",
    YOMIRRA_TURSO_READ_TOKEN: fixtureTursoJwt({ a: "ro", id: "a" }),
    YOMIRRA_TURSO_SNAPSHOT: snapA,
    YOMIRRA_TURSO_NAMESPACE: nsA,
    YOMIRRA_TURSO_STANDBY_URL: "https://b.turso.io",
    YOMIRRA_TURSO_STANDBY_READ_TOKEN: fixtureTursoJwt({ a: "ro", id: "b" }),
    YOMIRRA_TURSO_STANDBY_SNAPSHOT: snapB,
    YOMIRRA_TURSO_STANDBY_NAMESPACE: nsB,
  };

  // Active pointer is A (pointer key === null defaults to primary A).
  const store = new Map();
  const evalCalls = [];
  const redis = {
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async eval(lua, count, key1, key2, ...args) {
      evalCalls.push({ lua, count, key1, key2, args });
      assert.equal(count, 2);
      assert.equal(key1, CATALOG_POINTER_KEY);
      const current = store.get(key1) ?? (lua === RENEW_READABLE_CATALOG_LUA ? args[1] : args[1]);
      if (lua === RENEW_READABLE_CATALOG_LUA) {
        if (current !== args[0]) return 0;
        const ttl = Number(args[6]);
        if (!Number.isFinite(ttl) || ttl <= 0 || ttl > 604800000) return 0;
        store.set(key2, args[5]);
        return 1;
      }
      if (lua === RENEW_INACTIVE_READABLE_CATALOG_LUA) {
        if (current === args[0] || current !== args[2]) return 0;
        const ttl = Number(args[7]);
        if (!Number.isFinite(ttl) || ttl <= 0 || ttl > 604800000) return 0;
        store.set(key2, args[6]);
        return 1;
      }
      throw new Error("Unexpected Lua");
    },
  };

  const freshAttest = async (target) => ({
    ...target,
    language: "id",
    title: "Remote Safe",
    chapterNumber: 1,
    chapterLabel: "Ch 1",
    publishedAt: checkedNow,
    checkedAt: new Date().toISOString(),
  });

  // 1. Renew inactive Slot B while A is active (pointer stays null / A).
  const renewB = await renewReadableCatalog(env, { slot: "B", readHeadroom: 20, maxChecks: 5 }, {
    redis, transport: transportB, attest: freshAttest, apply: applyIncrementalSyncBatch, plan: planIncrementalSync,
  });
  assert.equal(renewB.status, "READABLE_FRESHNESS_RENEWED");
  assert.equal(renewB.slot, "B");
  assert.equal(renewB.active, false);
  assert.equal(store.get(CATALOG_POINTER_KEY), undefined);
  assert.ok(store.has(catalogFreshnessKey(snapB)));
  assert.equal(evalCalls.at(-1).lua, RENEW_INACTIVE_READABLE_CATALOG_LUA);

  // 2. Min-remaining threshold skips Slot B when still fresh (>48h left).
  const skipB = await renewReadableCatalog(env, {
    slot: "B", readHeadroom: 20, maxChecks: 5, minRemainingMs: 48 * 60 * 60 * 1000,
  }, {
    redis,
    transport: transportB,
    attest: async () => assert.fail("Should not attest while still fresh"),
    apply: applyIncrementalSyncBatch,
    plan: planIncrementalSync,
  });
  assert.equal(skipB.status, "READABLE_FRESHNESS_STILL_FRESH");
  assert.equal(skipB.slot, "B");

  // 3. Renew active Slot A via --expected (expired >7d original manifest, no receipt yet).
  const renewA = await renewReadableCatalog(env, { expected: snapA, readHeadroom: 20, maxChecks: 5 }, {
    redis, transport: transportA, attest: freshAttest, apply: applyIncrementalSyncBatch, plan: planIncrementalSync,
  });
  assert.equal(renewA.status, "READABLE_FRESHNESS_RENEWED");
  assert.equal(renewA.slot, "A");
  assert.equal(renewA.active, true);
  assert.equal(evalCalls.at(-1).lua, RENEW_READABLE_CATALOG_LUA);
  assert.ok(store.has(catalogFreshnessKey(snapA)));

  // An incomplete observation is never a renewal; the failure must show why.
  const priorEvalCount = evalCalls.length;
  await assert.rejects(renewReadableCatalog(env, { slot: "B", readHeadroom: 20, maxChecks: 5 }, {
    redis, transport: transportB, attest: async target => ({ ...await freshAttest(target), checkedAt: "invalid" }),
    apply: applyIncrementalSyncBatch, plan: planIncrementalSync,
  }), /Published reader evidence is incomplete.*attempted=1\/1.*failed=1.*outageFailures=0.*INVALID_EVIDENCE/);
  assert.equal(evalCalls.length, priorEvalCount);

  // 4. Rejects inactive renewal conflict if pointer switched mid-flight.
  const staleSnapReceipt = encodeReadableCatalogFreshness({
    snapshot: snapB, digest: verifiedRemote.digest, createdAt: createdOld, verifiedAt: Date.now() - 10_000,
  });
  assert.ok(staleSnapReceipt.ttlMs > 0);
  await assert.rejects(renewReadableCatalog(env, { slot: "B", readHeadroom: 20, maxChecks: 5 }, {
    redis: {
      get: async (k) => (k === CATALOG_POINTER_KEY ? snapA : null),
      eval: async () => 0,
    },
    transport: transportB, attest: freshAttest, apply: applyIncrementalSyncBatch, plan: planIncrementalSync,
  }), /conflicted/);

  // 5. Remote-only verification rejects tampered content_rating.
  dbA.exec("UPDATE works SET content_rating = 'suggestive'");
  await assert.rejects(verifyReadableSnapshot(slotA, { readHeadroom: 20 }, transportA, { allowExpiredOriginal: true }), /non-base readable projection/);
});

test("excludes ROUTE_CHANGED and NOT_CONFIGURED sources without aborting healthy ones, while keeping null/decode/timeout hard-fail with structured diagnostics", async () => {
  const candidates = [
    {
      work: { workId: "w-1", provider: "healthy" },
      bindings: [{ sourceId: "healthy", sourceMangaId: "m-1", confidence: "CONFIRMED", isAvailable: true }],
      chapters: [{ sourceId: "healthy", sourceChapterId: "c-1" }],
    },
    {
      work: { workId: "w-2", provider: "route-bad" },
      bindings: [{ sourceId: "route-bad", sourceMangaId: "m-2", confidence: "CONFIRMED", isAvailable: true }],
      chapters: [{ sourceId: "route-bad", sourceChapterId: "c-2" }],
    },
    {
      work: { workId: "w-3", provider: "unconf" },
      bindings: [{ sourceId: "unconf", sourceMangaId: "m-3", confidence: "CONFIRMED", isAvailable: true }],
      chapters: [{ sourceId: "unconf", sourceChapterId: "c-3" }],
    },
  ];
  const outages = new Map();
  let blocked = 0;
  const res = await collectReadableWorks(candidates, {
    maxChecks: 10,
    onSourceOutage(sourceId, code) {
      outages.set(sourceId, code);
      blocked++;
    },
    attest: async (target) => {
      if (target.sourceId === "route-bad") {
        throw Object.assign(new Error("HTTP 404"), { code: "ROUTE_CHANGED", stage: "popular", sourceId: "route-bad" });
      }
      if (target.sourceId === "unconf") {
        throw Object.assign(new Error("missing secret"), { code: "NOT_CONFIGURED", stage: "pages", sourceId: "unconf" });
      }
      return {
        ...target,
        title: "Healthy Title",
        language: "id",
        chapterNumber: 1,
        chapterLabel: "Ch 1",
        publishedAt: new Date().toISOString(),
        checkedAt: new Date().toISOString(),
      };
    },
  });
  assert.equal(res.readable.length, 1);
  assert.equal(res.readable[0].bindings[0].sourceId, "healthy");
  assert.equal(res.failed, 2);
  assert.equal(blocked, 2);
  assert.deepEqual(Object.fromEntries(outages), {
    "route-bad": "ROUTE_CHANGED",
    unconf: "NOT_CONFIGURED",
  });
  assert.deepEqual(res.failures, [
    { sourceId: "route-bad", code: "ROUTE_CHANGED", stage: "popular", chapterId: "c-2" },
    { sourceId: "unconf", code: "NOT_CONFIGURED", stage: "pages", chapterId: "c-3" },
  ]);

  // Hard-fail cases must NOT call onSourceOutage and must report sourceId/code/stage/chapterId.
  for (const [label, impl, expectedCode] of [
    ["null attest", async () => null, "ATTEST_NULL"],
    ["decode failure", async () => { throw Object.assign(new Error("bad img"), { code: "PARSER_BROKEN", stage: "pages" }); }, "PARSER_BROKEN"],
    ["timeout", async () => { throw Object.assign(new Error("timed out"), { code: "UPSTREAM_TIMEOUT", stage: "chapters" }); }, "UPSTREAM_TIMEOUT"],
  ]) {
    let outageCalls = 0;
    const hardFail = await collectReadableWorks(
      [
        {
          work: { workId: `w-${expectedCode}`, provider: "src-hard" },
          bindings: [{ sourceId: "src-hard", sourceMangaId: "m-x", confidence: "CONFIRMED", isAvailable: true }],
          chapters: [{ sourceId: "src-hard", sourceChapterId: "c-x" }],
        },
      ],
      {
        maxChecks: 5,
        onSourceOutage() { outageCalls++; },
        attest: impl,
      },
    );
    assert.equal(outageCalls, 0, `${label} must stay hard-fail`);
    assert.equal(hardFail.failed, 1);
    assert.equal(hardFail.failures.length, 1);
    assert.equal(hardFail.failures[0].sourceId, "src-hard");
    assert.equal(hardFail.failures[0].code, expectedCode);
    assert.equal(hardFail.failures[0].chapterId, "c-x");
  }
});
