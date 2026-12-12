import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { V3_INDEX_STATEMENTS, V3_TABLE_STATEMENTS } from "../../src/server/lib/catalog/schema-v3.mjs";
import {
  createReadOnlyTursoTransportFromEnv,
  isolateCollector,
  readProtectedSnapshotsFromUpstash,
  resolveMonotonicContentRating,
  resolveStandbySyncNamespace,
  runIncrementalTursoSync,
} from "../sync-turso-catalog.mjs";

const TABLE_NAMES = ["works", "chapters", "work_taxonomy", "taxonomy_terms", "source_bindings", "coverage_manifest"];
const TABLE_PATTERN = new RegExp(`\\b(${TABLE_NAMES.join("|")})\\b`, "g");

function createNamespaceSqliteTransport(db, namespace) {
  for (const ddl of [...V3_TABLE_STATEMENTS, ...V3_INDEX_STATEMENTS]) {
    db.exec(
      ddl
        .replace(TABLE_PATTERN, (_, name) => `${namespace}${name}`)
        .replace(/\bidx_[a-z0-9_]+\b/g, (name) => `${namespace}${name}`),
    );
  }
  return {
    async execute(specs) {
      return specs.map(({ sql, args = [] }) => {
        const stmt = db.prepare(sql);
        const upper = sql.trimStart().toUpperCase();
        if (upper.startsWith("SELECT")) {
          const rows = stmt.all(...args);
          return { changes: 0, rowsRead: rows.length, rowsWritten: 0, rows };
        }
        const info = stmt.run(...args);
        const changes = Number(info.changes ?? 0);
        return { changes, rowsRead: 1, rowsWritten: changes, rows: [] };
      });
    },
  };
}

function seedBase(db, ns) {
  db.exec(`
    INSERT INTO "${ns}works" (work_id, provider, external_id, title, normalized_title, search_text_json, norm_aliases_flat, norm_authors_flat, aliases_json, authors_json, format, status, content_rating, is_nsfw, popular_score, chapter_count, latest_chapter_at, taxonomy_known, updated_at, snapshot_id)
    VALUES ('mangabaka:10', 'mangabaka', 10, 'Canonical Title Ten', 'canonical title ten', '{"title":["canonical title ten"],"aliases":[],"authors":["author a"]}', '', '\x1fauthor a\x1f', '[]', '["Author A"]', 'manhua', 'ongoing', 'suggestive', 0, 500, 0, NULL, 1, '2026-06-01T00:00:00.000Z', 'base-snap');
    INSERT INTO "${ns}coverage_manifest" (snapshot_id, schema_version, created_at, source_sha256, license, provider, works_count, bindings_count, chapters_count, taxonomy_known_count, verified_synopsis_count)
    VALUES ('base-snap', 3, '2026-06-01T00:00:00.000Z', 'canonical-sha-fixed', 'CC-BY-NC-SA-4.0', 'mangabaka', 1, 0, 0, 1, 0);
  `);
}

test("covers Q12 ordering, canonical preservation, checkpoints, resume, replay, withdrawal, stale & transient failure isolation", async () => {
  const ns = "yv3stage_b_";
  const db = new DatabaseSync(":memory:");
  const transport = createNamespaceSqliteTransport(db, ns);
  seedBase(db, ns);

  const candUpdateExisting = {
    hasNewUpdate: true,
    isHot: false,
    work: {
      workId: "mangabaka:10",
      provider: "mangabaka",
      externalId: 10,
      title: "Scanlator Wrong Title",
      aliases: ["Alias Ten"],
      authors: ["Author A"],
      format: "manhwa",
      status: "ongoing",
      contentRating: "safe",
      taxonomyKnown: true,
      latestChapterAt: "2026-06-02T00:00:00.000Z",
      latestChapterNum: 12,
      chapterCount: 1,
      updatedAt: "2026-06-02T00:00:00.000Z",
    },
    taxonomyTerms: [{ termId: "canonical:action", label: "Action", category: "genre", sourceProvenance: "shinigami" }],
    bindings: [{ sourceId: "shinigami", sourceMangaId: "sh-10", confidence: "CONFIRMED", isAvailable: true, lastSyncedAt: "2026-06-02T00:00:00.000Z" }],
    chapters: [{ sourceId: "shinigami", sourceChapterId: "ch-12", chapterNumber: 12, language: "id", publishedAt: "2026-06-02T00:00:00.000Z", updatedAt: "2026-06-02T00:00:00.000Z" }],
  };

  const candNewHot = {
    hasNewUpdate: false,
    isHot: true,
    work: {
      workId: "mangadex:work-20",
      provider: "mangadex",
      title: "New Hot Work",
      aliases: ["Alt Twenty"],
      authors: ["Artist B"],
      format: "manga",
      status: "ongoing",
      contentRating: "safe",
      taxonomyKnown: true,
      latestChapterAt: "2026-06-02T01:00:00.000Z",
      latestChapterNum: 5,
      chapterCount: 1,
      updatedAt: "2026-06-02T01:00:00.000Z",
    },
    taxonomyTerms: [{ termId: "canonical:fantasy", label: "Fantasy", category: "genre", sourceProvenance: "mangadex" }],
    bindings: [{ sourceId: "mangadex", sourceMangaId: "work-20", confidence: "CONFIRMED", isAvailable: true, lastSyncedAt: "2026-06-02T01:00:00.000Z" }],
    chapters: [{ sourceId: "mangadex", sourceChapterId: "md-ch-5", chapterNumber: 5, language: "en", publishedAt: "2026-06-02T01:00:00.000Z", updatedAt: "2026-06-02T01:00:00.000Z" }],
  };

  // 1-4: Bounded budget stops after 1 work (Tier 1 first) -> interrupted batch
  const batch1 = await runIncrementalTursoSync({
    namespace: ns,
    candidates: [candNewHot, candUpdateExisting],
    maxWorksPerRun: 1,
    transport,
    nowIso: "2026-06-02T02:00:00.000Z",
  });
  assert.equal(batch1.status, "PARTIAL_BUDGET_REACHED");
  assert.equal(batch1.interruptedByBudget, true);
  assert.equal(batch1.worksApplied, 1);
  assert.equal(batch1.sourceSha256Preserved, "canonical-sha-fixed");
  assert.ok(batch1.checkpoint.sources.shinigami?.lastWorkId === "mangabaka:10");

  // Check canonical preservation & flat search columns populated
  const row10 = db.prepare(`SELECT title, format, content_rating, norm_aliases_flat FROM "${ns}works" WHERE work_id = 'mangabaka:10'`).get();
  assert.equal(row10.title, "Canonical Title Ten");
  assert.equal(row10.format, "manhua");
  assert.equal(row10.content_rating, "suggestive");
  assert.equal(row10.norm_aliases_flat, "\x1falias ten\x1f");

  // 5: Resume from interrupted checkpoint skips mangabaka:10 and adds mangadex:work-20
  const batch2 = await runIncrementalTursoSync({
    namespace: ns,
    candidates: [candNewHot, candUpdateExisting],
    checkpointState: batch1.checkpoint,
    maxWorksPerRun: 5,
    transport,
    nowIso: "2026-06-02T02:05:00.000Z",
  });
  assert.equal(batch2.status, "SYNCED");
  assert.deepEqual(batch2.skippedCompleted, ["mangabaka:10"]);
  assert.equal(batch2.worksApplied, 1);

  // 6-7: Idempotent replay -> 0 changes, 0 rows written, no duplicates
  const replay = await runIncrementalTursoSync({
    namespace: ns,
    candidates: [candUpdateExisting, candNewHot],
    maxWorksPerRun: 10,
    transport,
    nowIso: "2026-06-02T02:10:00.000Z",
  });
  assert.equal(replay.status, "UNCHANGED");
  assert.equal(replay.totalChanges, 0);
  assert.equal(replay.totalRowsWritten, 0);

  // 8-10: Stale metadata rejected, transient provider error preserves binding, explicit withdrawal disables binding
  const candStale = {
    hasNewUpdate: true,
    isHot: false,
    work: { ...candUpdateExisting.work, updatedAt: "2026-05-01T00:00:00.000Z", latestChapterAt: "2026-05-01T00:00:00.000Z" },
    bindings: candUpdateExisting.bindings,
    chapters: candUpdateExisting.chapters,
    taxonomyTerms: [],
  };
  const edgeRes = await runIncrementalTursoSync({
    namespace: ns,
    candidates: [candStale],
    withdrawals: [
      { sourceId: "mangadex", sourceMangaId: "work-20", verifiedWithdrawn: true },
      { sourceId: "shinigami", sourceMangaId: "sh-10", verifiedWithdrawn: false },
    ],
    providerErrors: { shinigami: "HTTP_429", komiku: "CERT_HAS_EXPIRED" },
    maxWorksPerRun: 10,
    transport,
    nowIso: "2026-06-02T02:15:00.000Z",
  });
  assert.deepEqual(edgeRes.staleRejected, ["mangabaka:10"]);
  assert.deepEqual(edgeRes.withdrawalsApplied, ["mangadex:work-20"]);
  assert.equal(edgeRes.providerErrors.shinigami.existingBindingsPreserved, true);
  assert.equal(db.prepare(`SELECT is_available FROM "${ns}source_bindings" WHERE source_id='mangadex'`).get().is_available, 0);
  assert.equal(db.prepare(`SELECT is_available FROM "${ns}source_bindings" WHERE source_id='shinigami'`).get().is_available, 1);

  db.close();
});

test("updates only the durable observation watermark for timestamp-only replay", async (t) => {
  const ns = "yv3stage_b_";
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const transport = createNamespaceSqliteTransport(db, ns);
  seedBase(db, ns);

  const first = "2026-06-02T00:00:00.000Z";
  const older = "2026-06-03T00:00:00.000Z";
  const newest = "2026-06-04T00:00:00.000Z";
  const sync = (observedAt, status = "ongoing") => runIncrementalTursoSync({
    namespace: ns,
    transport,
    nowIso: observedAt,
    candidates: [{
      work: {
        workId: "komiku:fixture",
        provider: "komiku",
        title: "Synthetic Fixture",
        status,
        contentRating: "safe",
        updatedAt: observedAt,
      },
      bindings: [{
        sourceId: "komiku",
        sourceMangaId: "fixture",
        confidence: "CONFIRMED",
        lastSyncedAt: observedAt,
      }],
      chapters: [{
        sourceId: "komiku",
        sourceChapterId: "fixture-chapter",
        chapterNumber: 1,
        language: "id",
        updatedAt: observedAt,
      }],
    }],
  });
  const initial = await sync(first);
  assert.equal(initial.status, "SYNCED");
  assert.equal(initial.totalChanges, 4);
  assert.equal(initial.observationChanges, 0);

  const unchanged = await sync(newest);
  assert.equal(unchanged.status, "UNCHANGED");
  assert.equal(unchanged.totalChanges, 1);
  assert.equal(unchanged.totalRowsWritten, 1);
  assert.equal(unchanged.observationChanges, 1);
  assert.equal(unchanged.snapshotId, initial.snapshotId);
  assert.equal(unchanged.checkpoint.sources.komiku.lastSuccessAt, newest);
  assert.equal(db.prepare(`SELECT last_synced_at FROM "${ns}source_bindings"`).get().last_synced_at, first);
  assert.equal(db.prepare(`SELECT updated_at FROM "${ns}chapters"`).get().updated_at, first);
  assert.equal(db.prepare(`SELECT COUNT(*) AS count FROM "${ns}coverage_manifest"`).get().count, 2);

  const stale = await sync(older, "completed");
  assert.deepEqual(stale.staleRejected, ["komiku:fixture"]);
  assert.equal(stale.totalRowsWritten, 0);
  assert.equal(db.prepare(`SELECT status FROM "${ns}works" WHERE work_id = ?`).get("komiku:fixture").status, "ongoing");

  const repeat = await sync(newest);
  assert.equal(repeat.totalRowsWritten, 0);
  assert.equal(repeat.snapshotId, initial.snapshotId);

  const changed = await sync("2026-06-05T00:00:00.000Z", "completed");
  assert.equal(changed.totalRowsWritten, 2);
  assert.equal(changed.observationChanges, 0);
  assert.notEqual(changed.snapshotId, initial.snapshotId);
  assert.equal(db.prepare(`SELECT status FROM "${ns}works" WHERE work_id = ?`).get("komiku:fixture").status, "completed");
});

test("rejects unauthorized namespace", async () => {
  await assert.rejects(
    runIncrementalTursoSync({
      namespace: "yv3pilot_0123456789ab_b_",
      transport: { async execute() { return []; } },
    }),
    /Disallowed sync namespace/,
  );
});

test("createReadOnlyTursoTransportFromEnv enforces slot routing, ro token, distinct origins/tokens, and allowed hosts", () => {
  const mkJwt = (access, id = "db") =>
    `eyJhbGciOiJFZERTQSJ9.${Buffer.from(JSON.stringify({ a: access, id })).toString("base64url")}.sig`;
  const primaryUrl = "https://yomirra-catalog-76aa8abcf1d9-557b061677e8-org.aws-ap-southeast-1.turso.io";
  const standbyUrl = "https://yomirra-rzqllh.aws-ap-southeast-1.turso.io";

  assert.throws(
    () =>
      createReadOnlyTursoTransportFromEnv({
        namespace: "yv3stage_x_",
        env: {
          YOMIRRA_TURSO_URL: primaryUrl,
          YOMIRRA_TURSO_READ_TOKEN: mkJwt("ro", "primary"),
        },
      }),
    /Disallowed namespace/,
  );

  assert.throws(
    () =>
      createReadOnlyTursoTransportFromEnv({
        namespace: "yv3stage_a_",
        env: {
          YOMIRRA_TURSO_URL: "https://evil-host.turso.io",
          YOMIRRA_TURSO_READ_TOKEN: mkJwt("ro", "primary"),
        },
      }),
    /Unauthorized Turso origin/,
  );

  assert.throws(
    () =>
      createReadOnlyTursoTransportFromEnv({
        namespace: "yv3stage_a_",
        env: {
          YOMIRRA_TURSO_URL: standbyUrl,
          YOMIRRA_TURSO_READ_TOKEN: mkJwt("ro", "primary"),
        },
      }),
    /Unauthorized Turso origin/,
  );

  assert.throws(
    () =>
      createReadOnlyTursoTransportFromEnv({
        namespace: "yv3stage_b_",
        env: {
          YOMIRRA_TURSO_STANDBY_URL: primaryUrl,
          YOMIRRA_TURSO_STANDBY_READ_TOKEN: mkJwt("ro", "standby"),
        },
      }),
    /Unauthorized Turso origin/,
  );

  assert.throws(
    () =>
      createReadOnlyTursoTransportFromEnv({
        namespace: "yv3stage_b_",
        env: {
          YOMIRRA_TURSO_STANDBY_URL: standbyUrl,
          YOMIRRA_TURSO_STANDBY_READ_TOKEN: mkJwt("rw", "standby"),
        },
      }),
    /read-only \(ro\) token/,
  );

  // Returns null (never falls back to primary) when standby URL is absent
  assert.equal(
    createReadOnlyTursoTransportFromEnv({
      namespace: "yv3stage_b_",
      env: {
        YOMIRRA_TURSO_URL: primaryUrl,
        YOMIRRA_TURSO_READ_TOKEN: mkJwt("ro", "primary"),
      },
    }),
    null,
  );

  // Rejects shared primary/standby RO tokens
  const sharedRoToken = mkJwt("ro", "shared");
  assert.throws(
    () =>
      createReadOnlyTursoTransportFromEnv({
        namespace: "yv3stage_b_",
        env: {
          YOMIRRA_TURSO_URL: primaryUrl,
          YOMIRRA_TURSO_READ_TOKEN: sharedRoToken,
          YOMIRRA_TURSO_STANDBY_URL: standbyUrl,
          YOMIRRA_TURSO_STANDBY_READ_TOKEN: sharedRoToken,
        },
      }),
    /Primary and standby read tokens must be distinct/,
  );

  const primaryRoTransport = createReadOnlyTursoTransportFromEnv({
    namespace: "yv3stage_a_",
    env: {
      YOMIRRA_TURSO_URL: primaryUrl,
      YOMIRRA_TURSO_READ_TOKEN: mkJwt("ro", "primary"),
      YOMIRRA_TURSO_STANDBY_URL: standbyUrl,
      YOMIRRA_TURSO_STANDBY_READ_TOKEN: mkJwt("ro", "standby"),
    },
  });
  assert.equal(primaryRoTransport?.namespace, "yv3stage_a_");
  assert.equal(primaryRoTransport?.slot, "primary");

  const standbyRoTransport = createReadOnlyTursoTransportFromEnv({
    namespace: "yv3stage_b_",
    env: {
      YOMIRRA_TURSO_URL: primaryUrl,
      YOMIRRA_TURSO_READ_TOKEN: mkJwt("ro", "primary"),
      YOMIRRA_TURSO_STANDBY_URL: standbyUrl,
      YOMIRRA_TURSO_STANDBY_READ_TOKEN: mkJwt("ro", "standby"),
    },
  });
  assert.equal(standbyRoTransport?.namespace, "yv3stage_b_");
  assert.equal(standbyRoTransport?.slot, "standby");
  assert.equal(typeof standbyRoTransport?.execute, "function");
});

test("promotes source-native bindings to corroborated mangabaka works without conflictRejected and preserves exact manifest counts without scanning works", async () => {
  const ns = "yv3stage_b_";
  const db = new DatabaseSync(":memory:");
  const executedSql = [];
  const baseTransport = createNamespaceSqliteTransport(db, ns);
  const transport = {
    async execute(specs, opts) {
      for (const s of specs) executedSql.push(s.sql);
      return baseTransport.execute(specs, opts);
    },
  };
  seedBase(db, ns);

  // Add a second canonical work mangabaka:20 and an unmerged source-native work shinigami:sh-20
  db.exec(`
    INSERT INTO "${ns}works" (work_id, provider, external_id, title, normalized_title, aliases_json, authors_json, format, status, content_rating, is_nsfw, popular_score, chapter_count, taxonomy_known, updated_at, snapshot_id)
    VALUES
      ('mangabaka:20', 'mangabaka', 20, 'Canonical Twenty', 'canonical twenty', '[]', '["Author Twenty"]', 'manhwa', 'ongoing', 'safe', 0, 100, 0, 0, '2026-06-01T00:00:00.000Z', 'base-snap'),
      ('shinigami:sh-20', 'shinigami', NULL, 'Canonical Twenty', 'canonical twenty', '[]', '["Author Twenty"]', 'manhwa', 'ongoing', 'erotica', 1, 10, 1, 1, '2026-06-01T12:00:00.000Z', 'base-snap');
    INSERT INTO "${ns}taxonomy_terms" (term_id, label, category, aliases_json) VALUES ('canonical:action', 'Action', 'genre', '[]');
    INSERT INTO "${ns}work_taxonomy" (work_id, term_id, source_provenance) VALUES ('shinigami:sh-20', 'canonical:action', 'shinigami');
    INSERT INTO "${ns}source_bindings" (binding_id, work_id, source_id, source_manga_id, confidence, title_match_score, last_synced_at, is_available)
    VALUES
      ('shinigami:sh-20', 'shinigami:sh-20', 'shinigami', 'sh-20', 'CONFIRMED', 0, '2026-06-01T12:00:00.000Z', 1),
      ('asurascans:as-10', 'mangabaka:10', 'asurascans', 'as-10', 'CONFIRMED', 1, '2026-06-01T12:00:00.000Z', 1);
    INSERT INTO "${ns}chapters" (chapter_pk, work_id, source_id, source_chapter_id, chapter_number, language, published_at, updated_at)
    VALUES ('shinigami:shinigami:sh-20:ch-1', 'shinigami:sh-20', 'shinigami', 'ch-1', 1, 'id', '2026-06-01T12:00:00.000Z', '2026-06-01T12:00:00.000Z');
    UPDATE "${ns}coverage_manifest" SET works_count = 3, bindings_count = 2, chapters_count = 1, taxonomy_known_count = 2, verified_synopsis_count = 0;
  `);

  // Promote shinigami:sh-20 -> mangabaka:20, while also attempting a secondary-binding steal from mangabaka:10
  const res = await runIncrementalTursoSync({
    namespace: ns,
    candidates: [
      {
        hasNewUpdate: true,
        work: {
          workId: "mangabaka:20",
          provider: "mangabaka",
          externalId: 20,
          title: "Canonical Twenty",
          format: "manhwa",
          contentRating: "safe",
          taxonomyKnown: true,
          updatedAt: "2026-06-02T00:00:00.000Z",
        },
        taxonomyTerms: [{ termId: "canonical:action", label: "Action", category: "genre", sourceProvenance: "shinigami" }],
        bindings: [{ sourceId: "shinigami", sourceMangaId: "sh-20", confidence: "CONFIRMED", isAvailable: true }],
        chapters: [{ sourceId: "shinigami", sourceChapterId: "ch-2", chapterNumber: 2, language: "id", publishedAt: "2026-06-02T00:00:00.000Z", updatedAt: "2026-06-02T00:00:00.000Z" }],
      },
      {
        hasNewUpdate: true,
        work: {
          workId: "mangabaka:20",
          provider: "mangabaka",
          externalId: 20,
          title: "Canonical Twenty",
          format: "manhwa",
          contentRating: "safe",
          updatedAt: "2026-06-02T00:00:00.000Z",
        },
        // Secondary binding belongs to mangabaka:10 -> MUST be conflictRejected!
        bindings: [
          { sourceId: "komiku-ii", sourceMangaId: "k-new", confidence: "CONFIRMED", isAvailable: true },
          { sourceId: "asurascans", sourceMangaId: "as-10", confidence: "CONFIRMED", isAvailable: true },
        ],
      },
    ],
    transport,
    nowIso: "2026-06-02T01:00:00.000Z",
  });

  assert.equal(res.status, "SYNCED");
  assert.deepEqual(res.conflictRejected, ["mangabaka:20"]);
  assert.equal(db.prepare(`SELECT work_id FROM "${ns}source_bindings" WHERE source_id='shinigami' AND source_manga_id='sh-20'`).get().work_id, "mangabaka:20");
  assert.equal(db.prepare(`SELECT work_id FROM "${ns}works" WHERE work_id='shinigami:sh-20'`).get(), undefined);
  const canonicalRating = db.prepare(`SELECT content_rating, is_nsfw FROM "${ns}works" WHERE work_id='mangabaka:20'`).get();
  assert.deepEqual({ ...canonicalRating }, { content_rating: "erotica", is_nsfw: 1 });
  assert.equal(db.prepare(`SELECT COUNT(*) AS cnt FROM "${ns}chapters" WHERE work_id='mangabaka:20'`).get().cnt, 2);

  // Verify delta manifest counts match actual table counts without scanning works!
  const latestManifest = db.prepare(`SELECT works_count, bindings_count, chapters_count, taxonomy_known_count, verified_synopsis_count FROM "${ns}coverage_manifest" ORDER BY created_at DESC LIMIT 1`).get();
  assert.equal(latestManifest.works_count, db.prepare(`SELECT COUNT(*) AS c FROM "${ns}works"`).get().c);
  assert.equal(latestManifest.bindings_count, db.prepare(`SELECT COUNT(*) AS c FROM "${ns}source_bindings"`).get().c);
  assert.equal(latestManifest.chapters_count, db.prepare(`SELECT COUNT(*) AS c FROM "${ns}chapters"`).get().c);
  assert.equal(latestManifest.taxonomy_known_count, db.prepare(`SELECT COUNT(*) AS c FROM "${ns}works" WHERE taxonomy_known = 1`).get().c);
  assert.equal(latestManifest.verified_synopsis_count, db.prepare(`SELECT COUNT(*) AS c FROM "${ns}works" WHERE synopsis_verified IS NOT NULL`).get().c);
  assert.equal(executedSql.some((sql) => sql.includes("synopsis_verified IS NOT NULL")), false);

  // Demotion attempt (source-native trying to overwrite canonical mangabaka binding) must be rejected
  const demoteRes = await runIncrementalTursoSync({
    namespace: ns,
    candidates: [
      {
        hasNewUpdate: true,
        work: {
          workId: "shinigami:sh-20",
          provider: "shinigami",
          title: "Canonical Twenty",
          format: "manhwa",
          contentRating: "unknown",
          updatedAt: "2026-06-03T00:00:00.000Z",
        },
        bindings: [{ sourceId: "shinigami", sourceMangaId: "sh-20", confidence: "CONFIRMED", isAvailable: true }],
      },
    ],
    transport,
    nowIso: "2026-06-03T00:00:00.000Z",
  });
  assert.equal(demoteRes.status, "UNCHANGED");
  assert.deepEqual(demoteRes.conflictRejected, ["shinigami:sh-20"]);
  assert.equal(demoteRes.totalChanges, 0);

  db.close();
});

test("fails closed BEFORE any writes when prevManifest.snapshot_id matches a protected active snapshot and verifies Upstash pointer reads", async () => {
  const ns = "yv3stage_b_";
  const db = new DatabaseSync(":memory:");
  const baseTransport = createNamespaceSqliteTransport(db, ns);
  seedBase(db, ns);

  let writeCalls = 0;
  const guardedTransport = {
    async execute(specs, opts) {
      if (opts?.write === true) writeCalls += 1;
      return baseTransport.execute(specs, opts);
    },
  };

  await assert.rejects(
    runIncrementalTursoSync({
      namespace: ns,
      protectedSnapshots: ["base-snap"],
      candidates: [
        {
          hasNewUpdate: true,
          work: {
            workId: "mangabaka:10",
            provider: "mangabaka",
            externalId: 10,
            title: "Canonical Title Ten",
            format: "manhua",
            contentRating: "suggestive",
            updatedAt: "2026-06-05T00:00:00.000Z",
          },
          bindings: [{ sourceId: "shinigami", sourceMangaId: "sh-10", confidence: "CONFIRMED", isAvailable: true }],
        },
      ],
      transport: guardedTransport,
    }),
    /Refusing incremental sync against active protected snapshot: base-snap/,
  );

  assert.equal(writeCalls, 0);
  assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM "${ns}source_bindings"`).get().c, 0);
  assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM "${ns}coverage_manifest"`).get().c, 1);

  const requestedUrls = [];
  const snapshots = await readProtectedSnapshotsFromUpstash({
    env: {
      UPSTASH_REDIS_REST_URL: "https://fixture.upstash.io",
      UPSTASH_REDIS_REST_TOKEN: "ro-upstash-token",
      YOMIRRA_CATALOG_POINTER_KEY: "yomirra:staging:catalog:active-snapshot:v1",
    },
    fetchImpl: async (url) => {
      requestedUrls.push(String(url));
      const key = decodeURIComponent(String(url).split("/get/")[1] ?? "");
      return {
        ok: true,
        async json() {
          return {
            result: key === "yomirra:catalog:active-snapshot:v1" ? "a".repeat(64) : null,
          };
        },
      };
    },
  });
  assert.deepEqual(snapshots, ["a".repeat(64)]);
  assert.equal(requestedUrls.length, 2);

  await assert.rejects(
    readProtectedSnapshotsFromUpstash({ env: {} }),
    /requires UPSTASH_REDIS_REST_URL/,
  );
  await assert.rejects(
    readProtectedSnapshotsFromUpstash({
      env: {
        UPSTASH_REDIS_REST_URL: "https://fixture.upstash.io",
        UPSTASH_REDIS_REST_TOKEN: "ro-upstash-token",
        YOMIRRA_CATALOG_POINTER_KEY: "evil:pointer:key",
      },
      fetchImpl: async () => ({ ok: true, async json() { return { result: null }; } }),
    }),
    /Invalid YOMIRRA_CATALOG_POINTER_KEY/,
  );
  await assert.rejects(
    readProtectedSnapshotsFromUpstash({
      env: {
        UPSTASH_REDIS_REST_URL: "https://fixture.upstash.io",
        UPSTASH_REDIS_REST_TOKEN: "ro-upstash-token",
      },
      fetchImpl: async () => ({ ok: false, status: 503, body: { cancel: async () => undefined } }),
    }),
    /HTTP_503/,
  );

  db.close();
});

test("bounds checkpoint.processedKeys after completed runs while preserving union during interrupted resume", async () => {
  const ns = "yv3stage_b_";
  const db = new DatabaseSync(":memory:");
  const transport = createNamespaceSqliteTransport(db, ns);
  seedBase(db, ns);

  const cand1 = {
    hasNewUpdate: true,
    work: {
      workId: "mangadex:w-1",
      provider: "mangadex",
      title: "Work One",
      format: "manga",
      contentRating: "safe",
      updatedAt: "2026-06-05T02:00:00.000Z",
    },
    bindings: [{ sourceId: "mangadex", sourceMangaId: "w-1", confidence: "CONFIRMED", isAvailable: true }],
  };
  const cand2 = {
    hasNewUpdate: true,
    work: {
      workId: "mangadex:w-2",
      provider: "mangadex",
      title: "Work Two",
      format: "manga",
      contentRating: "safe",
      updatedAt: "2026-06-05T01:00:00.000Z",
    },
    bindings: [{ sourceId: "mangadex", sourceMangaId: "w-2", confidence: "CONFIRMED", isAvailable: true }],
  };

  // Interrupted batch preserves union with prior processedKeys for resume.
  const interrupted = await runIncrementalTursoSync({
    namespace: ns,
    candidates: [cand1, cand2],
    checkpointState: {
      resumeFromInterrupted: false,
      processedKeys: ["historical-work@2026-01-01:old:1"],
    },
    maxWorksPerRun: 1,
    transport,
    nowIso: "2026-06-05T03:00:00.000Z",
  });
  assert.equal(interrupted.interruptedByBudget, true);
  assert.equal(interrupted.checkpoint.resumeFromInterrupted, true);
  assert.equal(interrupted.checkpoint.processedKeys.length, 2);
  assert.ok(interrupted.checkpoint.processedKeys.includes("historical-work@2026-01-01:old:1"));

  // Completed resume run prunes historical keys and prior-run keys, emitting only current-run processed keys.
  const resumed = await runIncrementalTursoSync({
    namespace: ns,
    candidates: [cand1, cand2],
    checkpointState: interrupted.checkpoint,
    maxWorksPerRun: 5,
    transport,
    nowIso: "2026-06-05T03:05:00.000Z",
  });
  assert.equal(resumed.interruptedByBudget, false);
  assert.equal(resumed.checkpoint.resumeFromInterrupted, false);
  assert.deepEqual(resumed.skippedCompleted, ["mangadex:w-1"]);
  assert.deepEqual(resumed.checkpoint.processedKeys, [
    "mangadex:w-2@2026-06-05T01:00:00.000Z:mangadex:w-2",
  ]);

  db.close();
});

test("resolveStandbySyncNamespace selects inactive standby slot, respects protected snapshots, validates namespaces, and fails closed with zero writes", async () => {
  const db = new DatabaseSync(":memory:");
  const baseB = createNamespaceSqliteTransport(db, "yv3stage_b_");
  createNamespaceSqliteTransport(db, "yv3stage_a_");

  db.exec(`
    INSERT INTO "yv3stage_b_coverage_manifest" (snapshot_id, schema_version, created_at, source_sha256, license, provider, works_count, bindings_count, chapters_count, taxonomy_known_count, verified_synopsis_count)
    VALUES ('snap-b-1', 3, '2026-06-02T00:00:00.000Z', 'sha-fixed', 'CC-BY-NC-SA-4.0', 'mangabaka', 1, 0, 0, 0, 0);
    INSERT INTO "yv3stage_a_coverage_manifest" (snapshot_id, schema_version, created_at, source_sha256, license, provider, works_count, bindings_count, chapters_count, taxonomy_known_count, verified_synopsis_count)
    VALUES ('snap-a-1', 3, '2026-06-01T00:00:00.000Z', 'sha-fixed', 'CC-BY-NC-SA-4.0', 'mangabaka', 1, 0, 0, 0, 0);
  `);

  let writeCalls = 0;
  const readOnlyFlags = [];
  const roGuardTransport = {
    async execute(specs, opts) {
      readOnlyFlags.push(opts?.write);
      if (opts?.write !== false) writeCalls += 1;
      return baseB.execute(specs, opts);
    },
  };

  // 1. auto chooses yv3stage_b_ when no slot is protected
  const noneProtected = await resolveStandbySyncNamespace({
    requestedNamespace: "auto",
    transport: roGuardTransport,
    protectedSnapshots: [],
  });
  assert.deepEqual(noneProtected, {
    namespace: "yv3stage_b_",
    autoSelected: true,
    slotSnapshots: { yv3stage_b_: "snap-b-1", yv3stage_a_: "snap-a-1" },
  });

  // 2. auto chooses yv3stage_a_ when yv3stage_b_ is protected
  const bProtected = await resolveStandbySyncNamespace({
    requestedNamespace: "auto",
    transport: roGuardTransport,
    protectedSnapshots: ["snap-b-1"],
  });
  assert.deepEqual(bProtected, {
    namespace: "yv3stage_a_",
    autoSelected: true,
    slotSnapshots: { yv3stage_b_: "snap-b-1", yv3stage_a_: "snap-a-1" },
  });

  // 3. auto chooses yv3stage_b_ when yv3stage_a_ is protected
  const aProtected = await resolveStandbySyncNamespace({
    requestedNamespace: "auto",
    transport: roGuardTransport,
    protectedSnapshots: ["snap-a-1"],
  });
  assert.deepEqual(aProtected, {
    namespace: "yv3stage_b_",
    autoSelected: true,
    slotSnapshots: { yv3stage_b_: "snap-b-1", yv3stage_a_: "snap-a-1" },
  });

  // 4. auto fails closed when both yv3stage_a_ and yv3stage_b_ are protected
  await assert.rejects(
    resolveStandbySyncNamespace({
      requestedNamespace: "auto",
      transport: roGuardTransport,
      protectedSnapshots: ["snap-b-1", "snap-a-1"],
    }),
    /All candidate staging namespaces are currently protected\/active; refusing incremental sync/,
  );

  // 5. explicit yv3stage_a_ returns yv3stage_a_
  const explicitA = await resolveStandbySyncNamespace({
    requestedNamespace: "yv3stage_a_",
    transport: roGuardTransport,
    protectedSnapshots: ["snap-b-1"],
  });
  assert.deepEqual(explicitA, {
    namespace: "yv3stage_a_",
    autoSelected: false,
    slotSnapshots: {},
  });

  // 6. validates candidateNamespaces & requestedNamespace against ALLOWED_NAMESPACE_RE
  await assert.rejects(
    resolveStandbySyncNamespace({
      requestedNamespace: "auto",
      candidateNamespaces: ["yv3pilot_0123456789ab_b_"],
      transport: roGuardTransport,
    }),
    /Disallowed candidate sync namespace/,
  );
  await assert.rejects(
    resolveStandbySyncNamespace({
      requestedNamespace: "yv3stage_x_",
      transport: roGuardTransport,
    }),
    /Disallowed sync namespace/,
  );

  // 7. fails closed if all candidate manifests are missing
  const emptyDb = new DatabaseSync(":memory:");
  const emptyTransport = createNamespaceSqliteTransport(emptyDb, "yv3stage_b_");
  createNamespaceSqliteTransport(emptyDb, "yv3stage_a_");
  await assert.rejects(
    resolveStandbySyncNamespace({
      requestedNamespace: "auto",
      transport: emptyTransport,
      protectedSnapshots: [],
    }),
    /All candidate staging namespaces are currently protected\/active; refusing incremental sync/,
  );

  assert.equal(writeCalls, 0);
  assert.ok(readOnlyFlags.every((flag) => flag === false));

  emptyDb.close();
  db.close();
});

test("resolveStandbySyncNamespace routes Slot A and Slot B across separate transportsByNamespace DBs with zero writes", async () => {
  const primaryDb = new DatabaseSync(":memory:");
  const standbyDb = new DatabaseSync(":memory:");
  const basePrimary = createNamespaceSqliteTransport(primaryDb, "yv3stage_a_");
  const baseStandby = createNamespaceSqliteTransport(standbyDb, "yv3stage_b_");

  primaryDb.exec(`
    INSERT INTO "yv3stage_a_coverage_manifest" (snapshot_id, schema_version, created_at, source_sha256, license, provider, works_count, bindings_count, chapters_count, taxonomy_known_count, verified_synopsis_count)
    VALUES ('snap-primary-a', 3, '2026-06-01T00:00:00.000Z', 'sha-fixed', 'CC-BY-NC-SA-4.0', 'mangabaka', 1, 0, 0, 0, 0);
  `);
  standbyDb.exec(`
    INSERT INTO "yv3stage_b_coverage_manifest" (snapshot_id, schema_version, created_at, source_sha256, license, provider, works_count, bindings_count, chapters_count, taxonomy_known_count, verified_synopsis_count)
    VALUES ('snap-standby-b', 3, '2026-06-02T00:00:00.000Z', 'sha-fixed', 'CC-BY-NC-SA-4.0', 'mangabaka', 1, 0, 0, 0, 0);
  `);

  let writes = 0;
  const transportsByNamespace = {
    yv3stage_a_: {
      async execute(specs, opts) {
        if (opts?.write !== false) writes += 1;
        return basePrimary.execute(specs, opts);
      },
    },
    yv3stage_b_: {
      async execute(specs, opts) {
        if (opts?.write !== false) writes += 1;
        return baseStandby.execute(specs, opts);
      },
    },
  };

  const preferB = await resolveStandbySyncNamespace({
    requestedNamespace: "auto",
    transportsByNamespace,
    protectedSnapshots: ["snap-primary-a"],
  });
  assert.deepEqual(preferB, {
    namespace: "yv3stage_b_",
    autoSelected: true,
    slotSnapshots: { yv3stage_b_: "snap-standby-b", yv3stage_a_: "snap-primary-a" },
  });

  const fallbackA = await resolveStandbySyncNamespace({
    requestedNamespace: "auto",
    transportsByNamespace,
    protectedSnapshots: ["snap-standby-b"],
  });
  assert.deepEqual(fallbackA, {
    namespace: "yv3stage_a_",
    autoSelected: true,
    slotSnapshots: { yv3stage_b_: "snap-standby-b", yv3stage_a_: "snap-primary-a" },
  });
  assert.equal(writes, 0);

  primaryDb.close();
  standbyDb.close();
});

test("isolateCollector converts single-provider rejection into providerError and preserves existing bindings in incremental sync", async () => {
  const failedRun = await isolateCollector("shinigami", "direct-https", async () => {
    throw new Error("HTTP_403");
  });
  assert.equal(failedRun.sourceId, "shinigami");
  assert.deepEqual(failedRun.items, []);
  assert.equal(failedRun.providerError, "HTTP_403");

  const ns = "yv3stage_b_";
  const db = new DatabaseSync(":memory:");
  const transport = createNamespaceSqliteTransport(db, ns);
  seedBase(db, ns);

  db.exec(`
    INSERT INTO "${ns}source_bindings" (binding_id, work_id, source_id, source_manga_id, confidence, title_match_score, last_synced_at, is_available)
    VALUES ('shinigami:sh-10', 'mangabaka:10', 'shinigami', 'sh-10', 'CONFIRMED', 1.0, '2026-06-01T00:00:00.000Z', 1);
  `);

  const healthyKomiku = {
    hasNewUpdate: true,
    isHot: false,
    work: {
      workId: "mangabaka:10",
      provider: "mangabaka",
      externalId: 10,
      title: "Canonical Title Ten",
      aliases: ["Alias Ten"],
      authors: ["Author A"],
      format: "manhua",
      status: "ongoing",
      contentRating: "safe",
      taxonomyKnown: true,
      latestChapterAt: "2026-06-03T00:00:00.000Z",
      latestChapterNum: 15,
      chapterCount: 1,
      updatedAt: "2026-06-03T00:00:00.000Z",
    },
    taxonomyTerms: [{ termId: "canonical:action", label: "Action", category: "genre", sourceProvenance: "komiku" }],
    bindings: [{ sourceId: "komiku", sourceMangaId: "k-10", confidence: "CONFIRMED", isAvailable: true, lastSyncedAt: "2026-06-03T00:00:00.000Z" }],
    chapters: [{ sourceId: "komiku", sourceChapterId: "k-ch-15", chapterNumber: 15, language: "id", publishedAt: "2026-06-03T00:00:00.000Z", updatedAt: "2026-06-03T00:00:00.000Z" }],
  };

  const res = await runIncrementalTursoSync({
    namespace: ns,
    candidates: [healthyKomiku],
    providerErrors: { [failedRun.sourceId]: failedRun.providerError },
    maxWorksPerRun: 10,
    transport,
    nowIso: "2026-06-03T01:00:00.000Z",
  });
  assert.equal(res.status, "SYNCED");
  assert.equal(res.providerErrors.shinigami.transientError, "HTTP_403");
  assert.equal(res.providerErrors.shinigami.existingBindingsPreserved, true);
  assert.equal(
    db.prepare(`SELECT is_available FROM "${ns}source_bindings" WHERE source_id='shinigami'`).get().is_available,
    1,
  );
  assert.equal(
    db.prepare(`SELECT is_available FROM "${ns}source_bindings" WHERE source_id='komiku'`).get().is_available,
    1,
  );
  db.close();
});

test("static audit of .github/workflows/catalog-sync.yml enforces hardened inputs, concurrency, env passing, fail-closed dual-origin creds, standby resolution, and active-pointer protection", () => {
  const workflowPath = resolve(".github/workflows/catalog-sync.yml");
  const raw = readFileSync(workflowPath, "utf8");
  const lines = raw.split(/\r?\n/);

  // Extract all `run:` blocks and single-line `run:` values, ensuring zero `${{ ... }}` interpolation.
  const runBlocks = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(/^(\s*)(?:-\s*)?run:\s*(.*)$/);
    if (!match) continue;
    const baseIndent = match[1].length;
    const inlineVal = match[2].trim();
    if (inlineVal === "|" || inlineVal === ">" || inlineVal === "|-" || inlineVal === ">-") {
      const body = [];
      for (let j = i + 1; j < lines.length; j += 1) {
        const line = lines[j];
        if (!line.trim()) {
          body.push(line);
          continue;
        }
        const indent = (line.match(/^(\s*)/)?.[1] ?? "").length;
        if (indent <= baseIndent) break;
        body.push(line);
      }
      runBlocks.push(body.join("\n"));
    } else {
      runBlocks.push(inlineVal);
    }
  }
  assert.ok(runBlocks.length >= 4);
  for (const block of runBlocks) {
    assert.equal(/\$\{\{[\s\S]*?\}\}/.test(block), false, `Found expression interpolation inside run block:\n${block}`);
  }

  // Push branches/paths + Node 22 alignment.
  assert.match(raw, /branches:\s*\['main'\]/);
  assert.match(raw, /'scripts\/sync-turso-catalog\.mjs'/);
  assert.match(raw, /'scripts\/__tests__\/sync-turso-catalog\.test\.mjs'/);
  assert.match(raw, /node-version:\s*22\b/);
  assert.equal(/node-version:\s*24\b/.test(raw), false);

  // Unified ref-independent concurrency group with cancel-in-progress: false.
  assert.match(raw, /^concurrency:\r?\n\s+group:\s+hosted-catalog-sync-staging\r?\n\s+cancel-in-progress:\s+false/m);
  assert.equal(/github\.ref/.test(raw), false);

  // Strict workflow_dispatch choice inputs.
  assert.match(raw, /namespace:[\s\S]*?type:\s*choice[\s\S]*?-\s*'auto'[\s\S]*?-\s*'yv3stage_a_'[\s\S]*?-\s*'yv3stage_b_'[\s\S]*?default:\s*'auto'/);
  assert.match(raw, /mode:[\s\S]*?type:\s*choice[\s\S]*?-\s*'sync'[\s\S]*?-\s*'offline-verify'[\s\S]*?default:\s*'sync'/);

  // Explicit env mapping + allowlist case checks.
  assert.match(raw, /REQUESTED_NAMESPACE:\s*\$\{\{\s*inputs\.namespace\s*\|\|\s*'auto'\s*\}\}/);
  assert.match(raw, /SYNC_MODE:\s*\$\{\{ github\.event_name == 'push' && 'offline-verify' \|\| inputs\.mode \|\| 'sync' \}\}/);
  const steps = raw.split(/^      - /m).slice(1);
  const hostedSteps = steps.filter((step) => /secrets\.(?:YOMIRRA_TURSO_|UPSTASH_REDIS_)/.test(step));
  assert.equal(hostedSteps.length, 4);
  for (const step of hostedSteps) {
    assert.match(step, /^        if: env\.SYNC_MODE != 'offline-verify'$/m);
  }
  assert.match(raw, /EVENT_NAME:\s*\$\{\{\s*github\.event_name\s*\}\}/);
  assert.match(raw, /case\s+"\$REQUESTED_NAMESPACE"\s+in\s+auto\|yv3stage_a_\|yv3stage_b_\)/);
  assert.match(raw, /case\s+"\$TARGET_NAMESPACE"\s+in\s+yv3stage_a_\|yv3stage_b_\)/);

  // Fail-closed check when SYNC_MODE != offline-verify for all required primary/standby Turso AND Upstash secrets + origin/token distinctness.
  assert.match(
    raw,
    /if\s+\[\s+"\$SYNC_MODE"\s+!=\s+"offline-verify"\s+\];\s*then[\s\S]*?-z\s+"\$YOMIRRA_TURSO_URL"[\s\S]*?-z\s+"\$YOMIRRA_TURSO_WRITE_TOKEN"[\s\S]*?-z\s+"\$YOMIRRA_TURSO_READ_TOKEN"[\s\S]*?-z\s+"\$YOMIRRA_TURSO_STANDBY_URL"[\s\S]*?-z\s+"\$YOMIRRA_TURSO_STANDBY_WRITE_TOKEN"[\s\S]*?-z\s+"\$YOMIRRA_TURSO_STANDBY_READ_TOKEN"[\s\S]*?-z\s+"\$UPSTASH_REDIS_REST_URL"[\s\S]*?-z\s+"\$UPSTASH_REDIS_REST_TOKEN"[\s\S]*?\$YOMIRRA_TURSO_URL"\s*=\s*"\$YOMIRRA_TURSO_STANDBY_URL[\s\S]*?exit 1/,
  );

  // Dynamic standby namespace resolution + cache key + Upstash active-pointer protection + standby secrets passed.
  assert.match(raw, /id:\s*resolve-namespace/);
  assert.match(raw, /--namespace "\$REQUESTED_NAMESPACE"[\s\S]*?--protect-active-pointer[\s\S]*?--resolve-target-namespace/);
  assert.match(raw, /TARGET_NAMESPACE=\$TARGET_NS"\s*>>\s*"\$GITHUB_ENV"/);
  assert.match(raw, /target_namespace=\$TARGET_NS"\s*>>\s*"\$GITHUB_OUTPUT"/);
  assert.match(raw, /steps\.resolve-namespace\.outputs\.target_namespace/);
  assert.match(raw, /YOMIRRA_TURSO_STANDBY_URL:\s*\$\{\{\s*secrets\.YOMIRRA_TURSO_STANDBY_URL\s*\}\}/);
  assert.match(raw, /YOMIRRA_TURSO_STANDBY_WRITE_TOKEN:\s*\$\{\{\s*secrets\.YOMIRRA_TURSO_STANDBY_WRITE_TOKEN\s*\}\}/);
  assert.match(raw, /YOMIRRA_TURSO_STANDBY_READ_TOKEN:\s*\$\{\{\s*secrets\.YOMIRRA_TURSO_STANDBY_READ_TOKEN\s*\}\}/);
  assert.match(raw, /UPSTASH_REDIS_REST_URL:\s*\$\{\{\s*secrets\.UPSTASH_REDIS_REST_URL\s*\}\}/);
  assert.match(raw, /UPSTASH_REDIS_REST_TOKEN:\s*\$\{\{\s*secrets\.UPSTASH_REDIS_REST_TOKEN\s*\}\}/);
  assert.match(raw, /YOMIRRA_CATALOG_POINTER_KEY:/);
  assert.match(raw, /--turso-namespace "\$TARGET_NAMESPACE"/);
  assert.match(raw, /--namespace "\$TARGET_NAMESPACE"/);
  assert.match(raw, /--protect-active-pointer/);

  // Cohort collection step must receive only RO Turso secrets and zero write/Upstash tokens.
  const collectStepMatch = raw.match(
    /- name: Collect bounded multi-source cohort\r?\n([\s\S]*?)\r?\n\s+- name: Run bounded incremental catalog sync/,
  );
  assert.ok(collectStepMatch, "Expected isolated Collect bounded multi-source cohort step");
  const collectStepBlock = collectStepMatch[1];
  assert.equal(/YOMIRRA_TURSO_WRITE_TOKEN/.test(collectStepBlock), false);
  assert.equal(/YOMIRRA_TURSO_STANDBY_WRITE_TOKEN/.test(collectStepBlock), false);
  assert.equal(/UPSTASH_REDIS_REST_TOKEN/.test(collectStepBlock), false);
  assert.equal(/UPSTASH_REDIS_REST_URL/.test(collectStepBlock), false);
  assert.match(collectStepBlock, /scripts\/collect-multi-source-cohort\.mjs/);
  assert.equal(/scripts\/sync-turso-catalog\.mjs/.test(collectStepBlock), false);
});

test("Gap C: resolveMonotonicContentRating and incremental sync strictly tighten safe/unknown to restricted without weakening", async () => {
  assert.equal(resolveMonotonicContentRating("safe", "suggestive"), "suggestive");
  assert.equal(resolveMonotonicContentRating("unknown", "erotica"), "erotica");
  assert.equal(resolveMonotonicContentRating("suggestive", "pornographic"), "pornographic");
  assert.equal(resolveMonotonicContentRating("pornographic", "safe"), "pornographic");
  assert.equal(resolveMonotonicContentRating("suggestive", "unknown"), "suggestive");
  assert.equal(resolveMonotonicContentRating("safe", "unknown"), "safe");

  const ns = "yv3stage_b_";
  const db = new DatabaseSync(":memory:");
  const transport = createNamespaceSqliteTransport(db, ns);
  seedBase(db, ns);

  db.exec(`
    INSERT INTO "${ns}works" (work_id, provider, external_id, title, normalized_title, search_text_json, norm_aliases_flat, norm_authors_flat, aliases_json, authors_json, format, status, content_rating, is_nsfw, popular_score, chapter_count, latest_chapter_at, taxonomy_known, updated_at, snapshot_id)
    VALUES
      ('komikindo:k-safe', 'komikindo', NULL, 'K Safe Work', 'k safe work', '{"title":["k safe work"],"aliases":[],"authors":[]}', '', '', '[]', '[]', 'manhwa', 'ongoing', 'safe', 0, 100, 1, NULL, 1, '2026-12-01T00:00:00.000Z', 'base-snap'),
      ('komiknesia:k-unk', 'komiknesia', NULL, 'K Unknown Work', 'k unknown work', '{"title":["k unknown work"],"aliases":[],"authors":[]}', '', '', '[]', '[]', 'manhwa', 'ongoing', 'unknown', 1, 100, 1, NULL, 1, '2026-12-01T00:00:00.000Z', 'base-snap'),
      ('mangabaka:99', 'mangabaka', 99, 'Strict Adult Work', 'strict adult work', '{"title":["strict adult work"],"aliases":[],"authors":[]}', '', '', '[]', '[]', 'manga', 'ongoing', 'pornographic', 1, 100, 1, NULL, 1, '2026-12-01T00:00:00.000Z', 'base-snap');
  `);

  const batch = await runIncrementalTursoSync({
    namespace: ns,
    candidates: [
      {
        hasNewUpdate: true,
        work: {
          workId: "komikindo:k-safe",
          provider: "komikindo",
          title: "K Safe Work",
          format: "manhwa",
          status: "ongoing",
          contentRating: "erotica",
          taxonomyKnown: true,
          updatedAt: "2026-12-02T00:00:00.000Z",
        },
        bindings: [],
        chapters: [],
        taxonomyTerms: [],
      },
      {
        hasNewUpdate: true,
        work: {
          workId: "komiknesia:k-unk",
          provider: "komiknesia",
          title: "K Unknown Work",
          format: "manhwa",
          status: "ongoing",
          contentRating: "suggestive",
          taxonomyKnown: true,
          updatedAt: "2026-12-02T00:00:00.000Z",
        },
        bindings: [],
        chapters: [],
        taxonomyTerms: [],
      },
      {
        hasNewUpdate: true,
        work: {
          workId: "mangabaka:99",
          provider: "mangabaka",
          externalId: 99,
          title: "Strict Adult Work",
          format: "manga",
          status: "ongoing",
          contentRating: "safe",
          taxonomyKnown: true,
          updatedAt: "2026-12-02T00:00:00.000Z",
        },
        bindings: [],
        chapters: [],
        taxonomyTerms: [],
      },
    ],
    maxWorksPerRun: 10,
    transport,
    nowIso: "2026-12-02T01:00:00.000Z",
  });

  assert.equal(batch.status, "SYNCED");
  assert.deepEqual(
    { ...db.prepare(`SELECT content_rating, is_nsfw FROM "${ns}works" WHERE work_id = 'komikindo:k-safe'`).get() },
    { content_rating: "erotica", is_nsfw: 1 },
  );
  assert.deepEqual(
    { ...db.prepare(`SELECT content_rating, is_nsfw FROM "${ns}works" WHERE work_id = 'komiknesia:k-unk'`).get() },
    { content_rating: "suggestive", is_nsfw: 1 },
  );
  assert.deepEqual(
    { ...db.prepare(`SELECT content_rating, is_nsfw FROM "${ns}works" WHERE work_id = 'mangabaka:99'`).get() },
    { content_rating: "pornographic", is_nsfw: 1 },
  );

  // Idempotent replay produces 0 writes
  const replay = await runIncrementalTursoSync({
    namespace: ns,
    candidates: [
      {
        hasNewUpdate: true,
        work: {
          workId: "komikindo:k-safe",
          provider: "komikindo",
          title: "K Safe Work",
          format: "manhwa",
          status: "ongoing",
          contentRating: "erotica",
          taxonomyKnown: true,
          updatedAt: "2026-12-02T00:00:00.000Z",
        },
        bindings: [],
        chapters: [],
        taxonomyTerms: [],
      },
    ],
    maxWorksPerRun: 10,
    transport,
    nowIso: "2026-12-02T02:00:00.000Z",
  });
  assert.equal(replay.status, "UNCHANGED");
  assert.equal(replay.totalRowsWritten, 0);

  db.close();
});

test("Gap C: the upsert preserves preexisting flags and stricter ratings written after the read", async () => {
  const ns = "yv3stage_b_";
  const db = new DatabaseSync(":memory:");
  const baseTransport = createNamespaceSqliteTransport(db, ns);
  seedBase(db, ns);
  db.exec(`UPDATE "${ns}works" SET content_rating = 'safe', is_nsfw = 1`);

  const candidate = {
    work: {
      workId: "mangabaka:10",
      title: "Canonical Title Ten",
      contentRating: "safe",
      updatedAt: "2026-12-02T00:00:00.000Z",
    },
  };
  const rating = db.prepare(`SELECT content_rating, is_nsfw FROM "${ns}works"`);
  const options = { namespace: ns, candidates: [candidate], nowIso: "2026-12-02T01:00:00.000Z" };
  assert.equal((await runIncrementalTursoSync({ ...options, transport: baseTransport })).status, "SYNCED");
  assert.deepEqual({ ...rating.get() }, { content_rating: "safe", is_nsfw: 1 });

  const transport = {
    async execute(specs, executeOptions) {
      if (executeOptions.write && specs[0].sql.startsWith(`INSERT INTO "${ns}works"`)) {
        db.exec(`UPDATE "${ns}works" SET content_rating = 'pornographic', is_nsfw = 1`);
      }
      return baseTransport.execute(specs);
    },
  };
  candidate.work.contentRating = "suggestive";
  await runIncrementalTursoSync({ ...options, transport });
  assert.deepEqual({ ...rating.get() }, { content_rating: "pornographic", is_nsfw: 1 });
  db.close();
});
