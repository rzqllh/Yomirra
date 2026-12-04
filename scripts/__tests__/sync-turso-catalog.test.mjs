import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { V3_INDEX_STATEMENTS, V3_TABLE_STATEMENTS } from "../../src/server/lib/catalog/schema-v3.mjs";
import { runIncrementalTursoSync } from "../sync-turso-catalog.mjs";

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

test("rejects unauthorized namespace", async () => {
  await assert.rejects(
    runIncrementalTursoSync({
      namespace: "yv3pilot_0123456789ab_b_",
      transport: { async execute() { return []; } },
    }),
    /Disallowed sync namespace/,
  );
});
