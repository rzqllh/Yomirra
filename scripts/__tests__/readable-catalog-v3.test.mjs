import assert from "node:assert/strict";
import { mkdtemp, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createServer } from "vite";
import { collectReadableWorks, renewReadableCatalog, verifyReadableSnapshot, writeReadableSnapshot } from "../readable-catalog-v3.mjs";
import { publishCatalog } from "../publish-turso-catalog.mjs";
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
