// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyIncrementalSyncBatch,
  CatalogSlotError,
  commitSlotSwitch,
  createCatalogSlotState,
  openCatalogV3Database,
  planIncrementalSync,
  prepareStagingSlot,
  rollbackSlot,
  validateSlotSnapshot,
  type IncrementalSyncCandidate,
  type SqliteDatabaseLike,
} from "../incremental-sync";
import { SCHEMA_V3_VERSION } from "../schema-v3.mjs";

const openDbs: SqliteDatabaseLike[] = [];
const tempDirs: string[] = [];

function openMemDb(): SqliteDatabaseLike {
  const db = openCatalogV3Database(":memory:");
  openDbs.push(db);
  return db;
}

afterEach(() => {
  while (openDbs.length > 0) {
    const db = openDbs.pop();
    try {
      db?.close();
    } catch {
      // already closed
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Unified Catalog v3 schema & incremental sync", () => {
  it("creates normalized tables and indexes for the incremental sync path via node:sqlite", () => {
    const db = openMemDb();
    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
      )
      .all()
      .map((r) => String(r.name));
    expect(tables).toEqual([
      "chapters",
      "coverage_manifest",
      "source_bindings",
      "taxonomy_terms",
      "work_taxonomy",
      "works",
    ]);

    const indexes = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%' ORDER BY name"
      )
      .all()
      .map((r) => String(r.name));
    expect(indexes).toEqual(expect.arrayContaining([
      "idx_chapters_work_num",
      "idx_source_bindings_work",
      "idx_work_taxonomy_term_work",
      "idx_works_browse",
      "idx_works_normalized_title",
    ]));
    expect(SCHEMA_V3_VERSION).toBe(3);
  });

  it("prioritizes Q12 Tier 1 -> Tier 2 -> Tier 3 and enforces hard maxWorks, maxRowWrites, maxChapters caps", () => {
    const candidates: IncrementalSyncCandidate[] = [
      {
        work: {
          workId: "mangabaka:300",
          title: "Stale Newer Sync",
          format: "manga",
          contentRating: "safe",
          popularScore: 20,
        },
        lastSyncedAt: "2026-11-20T00:00:00.000Z",
      },
      {
        work: {
          workId: "mangabaka:301",
          title: "Stale Oldest Never Synced",
          format: "manga",
          contentRating: "safe",
          popularScore: 5,
        },
        lastSyncedAt: null,
      },
      {
        work: {
          workId: "mangabaka:200",
          title: "Active Binding Work",
          format: "manhwa",
          contentRating: "safe",
          popularScore: 80,
        },
        bindings: [
          {
            sourceId: "komiku-ii",
            sourceMangaId: "solo-1",
            confidence: "CONFIRMED",
            isAvailable: true,
          },
        ],
      },
      {
        work: {
          workId: "mangabaka:100",
          title: "Library Hot Work",
          format: "manhwa",
          contentRating: "safe",
          popularScore: 99,
        },
        inUserLibrary: true,
        hasNewUpdate: true,
        bindings: [
          {
            sourceId: "komiku-ii",
            sourceMangaId: "hot-1",
            confidence: "CONFIRMED",
          },
        ],
        chapters: [
          { sourceId: "komiku-ii", sourceChapterId: "c1", chapterNumber: 1 },
          { sourceId: "komiku-ii", sourceChapterId: "c2", chapterNumber: 2 },
          { sourceId: "komiku-ii", sourceChapterId: "c3", chapterNumber: 3 },
          { sourceId: "komiku-ii", sourceChapterId: "c4", chapterNumber: 4 },
        ],
      },
      {
        work: {
          workId: "mangabaka:101",
          title: "Updated Non-Library Work",
          format: "manga",
          contentRating: "safe",
          popularScore: 95,
        },
        isHot: true,
        hasNewUpdate: true,
        chapters: [
          { sourceId: "mangadex", sourceChapterId: "md1", chapterNumber: 10 },
          { sourceId: "mangadex", sourceChapterId: "md2", chapterNumber: 11 },
        ],
      },
    ];

    const plan = planIncrementalSync(candidates, {
      maxWorks: 3,
      maxRowWrites: 10,
      maxChapters: 5,
    });

    expect(plan.selected.map((s) => s.work.workId)).toEqual([
      "mangabaka:100", // Tier 1 library + new update
      "mangabaka:101", // Tier 1 hot + new update
      "mangabaka:200", // Tier 2 active binding
    ]);
    expect(plan.selected[0].tier).toBe(1);
    expect(plan.selected[1].tier).toBe(1);
    expect(plan.selected[2].tier).toBe(2);

    // Chapter cap (5): first gets newest 4, second truncated to newest 1 (chapter 11)
    expect(plan.selected[0].chapters).toHaveLength(4);
    expect(plan.selected[1].chapters.map((c) => c.chapterNumber)).toEqual([11]);
    expect(plan.selected[1].truncatedChapters).toBe(1);

    expect(plan.totals.works).toBe(3);
    expect(plan.totals.works).toBeLessThanOrEqual(3);
    expect(plan.totals.chapters).toBe(5);
    expect(plan.totals.estimatedRowWrites).toBe(10); // (1+1+4) + (1+1) + (1+1) = 10
    expect(plan.skipped.map((s) => s.workId)).toEqual([
      "mangabaka:301",
      "mangabaka:300",
    ]);
    expect(plan.skipped.every((s) => s.reason === "max_works")).toBe(true);

    // Check Tier 3 stale ordering when budget allows stale candidates
    const stalePlan = planIncrementalSync(candidates, {
      maxWorks: 5,
      maxRowWrites: 50,
      maxChapters: 10,
    });
    expect(stalePlan.selected.slice(3).map((s) => s.work.workId)).toEqual([
      "mangabaka:301",
      "mangabaka:300",
    ]);
  });

  it("blocks unproven descriptions (G-SEC-05) and guarantees upsert idempotency", () => {
    const db = openMemDb();
    const snapshotId = "snap-v3-test-1";
    const syncedAt = "2026-12-01T12:00:00.000Z";

    const candidates: IncrementalSyncCandidate[] = [
      {
        work: {
          workId: "mangabaka:1",
          externalId: 1,
          title: "DICE",
          aliases: ["DICE", "The Cube"],
          authors: ["Yun Hyunseok"],
          format: "manhwa",
          status: "completed",
          contentRating: "safe",
          description: "Unproven third-party blurb (Source: WEBTOON)",
          verifiedFirstPartyDescription: false,
          popularScore: 92.5,
          latestChapterNum: 388,
          latestChapterAt: syncedAt,
          updatedAt: syncedAt,
          snapshotId,
        },
        bindings: [
          {
            sourceId: "komiku-ii",
            sourceMangaId: "dice",
            confidence: "CONFIRMED",
            titleMatchScore: 1,
            lastSyncedAt: syncedAt,
          },
        ],
        chapters: [
          {
            sourceId: "komiku-ii",
            sourceChapterId: "ch-388",
            chapterNumber: 388,
            chapterLabel: "Ch. 388",
            publishedAt: syncedAt,
            updatedAt: syncedAt,
          },
        ],
      },
      {
        work: {
          workId: "mangabaka:2",
          externalId: 2,
          title: "Verified First Party Work",
          aliases: ["Verified Work"],
          format: "manga",
          status: "ongoing",
          contentRating: "suggestive",
          description: "  Verified publisher synopsis text.  ",
          verifiedFirstPartyDescription: true,
          taxonomyKnown: true,
          popularScore: 50,
          updatedAt: syncedAt,
          snapshotId,
        },
        taxonomyTerms: [
          {
            termId: "genre:action",
            label: "Action",
            category: "genre",
            aliases: ["Aksi"],
          },
        ],
      },
    ];

    const plan = planIncrementalSync(candidates, {
      maxWorks: 10,
      maxRowWrites: 50,
      maxChapters: 20,
    });

    const first = applyIncrementalSyncBatch(db, plan, {
      snapshotId,
      syncedAt,
    });

    expect(first.worksProcessed).toBe(2);
    expect(first.bindingsProcessed).toBe(1);
    expect(first.chaptersProcessed).toBe(1);
    expect(first.taxonomyLinksProcessed).toBe(1);
    expect(first.unverifiedDescriptionsBlocked).toBe(1);
    expect(first.sqliteChanges).toBe(7); // 2 works + 1 term + 1 link + 1 binding + 1 chapter + 1 manifest

    const row1 = db
      .prepare(
        "SELECT synopsis_verified, is_nsfw, taxonomy_known FROM works WHERE work_id = ?"
      )
      .get("mangabaka:1");
    expect(row1?.synopsis_verified).toBeNull();
    expect(row1?.is_nsfw).toBe(0);
    expect(row1?.taxonomy_known).toBe(0);

    const row2 = db
      .prepare(
        "SELECT synopsis_verified, is_nsfw, taxonomy_known FROM works WHERE work_id = ?"
      )
      .get("mangabaka:2");
    expect(row2?.synopsis_verified).toBe("Verified publisher synopsis text.");
    expect(row2?.is_nsfw).toBe(1);
    expect(row2?.taxonomy_known).toBe(1);

    // Re-running exact same sync batch must produce 0 SQLite row mutations
    const second = applyIncrementalSyncBatch(db, plan, {
      snapshotId,
      syncedAt,
    });
    expect(second.sqliteChanges).toBe(0);
    expect(second.writeAmplificationFactor).toBe(0);

    // Changing only one chapter/popularity field updates only affected rows
    const updatedPlan = planIncrementalSync(
      [
        {
          ...candidates[0],
          work: { ...candidates[0].work, popularScore: 95 },
        },
      ],
      { maxWorks: 10, maxRowWrites: 50, maxChapters: 20 }
    );
    const third = applyIncrementalSyncBatch(db, updatedPlan, {
      snapshotId,
      syncedAt,
    });
    expect(third.changesByTable.works).toBe(1);
    expect(third.changesByTable.sourceBindings).toBe(0);
    expect(third.changesByTable.chapters).toBe(0);
  });

  it("preserves unknown taxonomy and rolls back a whole batch if a source binding would move", () => {
    const db = openMemDb();
    const options = { snapshotId: "snapshot", syncedAt: "2026-12-01T12:00:00.000Z" };
    const budget = { maxWorks: 2, maxRowWrites: 10, maxChapters: 2 };
    const candidate: IncrementalSyncCandidate = {
      work: { workId: "first", title: "First", format: "manga", contentRating: "safe" },
      bindings: [{ sourceId: "mangadex", sourceMangaId: "id-1", confidence: "CONFIRMED" }],
      taxonomyTerms: [{ termId: "action", label: "Action", category: "genre" }],
    };
    applyIncrementalSyncBatch(db, planIncrementalSync([candidate], budget), options);
    expect(db.prepare("SELECT taxonomy_known FROM works WHERE work_id = 'first'").get()?.taxonomy_known).toBe(0);

    const conflict = { ...candidate, work: { ...candidate.work, workId: "second" } };
    expect(() => applyIncrementalSyncBatch(db, planIncrementalSync([conflict], budget), options))
      .toThrow("Source binding already belongs to another work");
    expect(db.prepare("SELECT work_id FROM works").all()).toEqual([{ work_id: "first" }]);
    expect(db.prepare("SELECT work_id FROM source_bindings").all()).toEqual([{ work_id: "first" }]);

    db.exec("UPDATE coverage_manifest SET bindings_count = 0");
    expect(validateSlotSnapshot(db)).toMatchObject({ valid: false, reason: "Manifest bindings_count differs from actual count" });
  });

  it("promotes a source-native binding into a corroborated mangabaka work without conflict while rejecting canonical steals", () => {
    const db = openMemDb();
    const options = { snapshotId: "snap-promote", syncedAt: "2026-12-01T12:00:00.000Z" };
    const budget = { maxWorks: 5, maxRowWrites: 20, maxChapters: 10 };

    // Initial source-native sync
    applyIncrementalSyncBatch(db, planIncrementalSync([{
      work: {
        workId: "shinigami:sh-1",
        provider: "shinigami",
        title: "Overgeared",
        format: "manhwa",
        contentRating: "unknown",
        taxonomyKnown: true,
      },
      taxonomyTerms: [{ termId: "canonical:action", label: "Action", category: "genre", sourceProvenance: "shinigami" }],
      bindings: [{ sourceId: "shinigami", sourceMangaId: "sh-1", confidence: "CONFIRMED" }],
      chapters: [{ sourceId: "shinigami", sourceMangaId: "sh-1", sourceChapterId: "ch-1", chapterNumber: 1 } as never],
    }], budget), options);

    // Later canonical match promotes shinigami:sh-1 -> mangabaka:833 cleanly
    const promoted = applyIncrementalSyncBatch(db, planIncrementalSync([{
      work: {
        workId: "mangabaka:833",
        provider: "mangabaka",
        externalId: 833,
        title: "Overgeared",
        format: "manhwa",
        contentRating: "safe",
        taxonomyKnown: true,
      },
      taxonomyTerms: [{ termId: "canonical:action", label: "Action", category: "genre", sourceProvenance: "shinigami" }],
      bindings: [{ sourceId: "shinigami", sourceMangaId: "sh-1", confidence: "CONFIRMED" }],
      chapters: [{ sourceId: "shinigami", sourceChapterId: "ch-2", chapterNumber: 2 }],
    }], budget), options);
    expect(promoted.worksProcessed).toBe(1);
    expect(db.prepare("SELECT work_id FROM source_bindings WHERE source_id='shinigami' AND source_manga_id='sh-1'").get()?.work_id).toBe("mangabaka:833");
    expect(db.prepare("SELECT work_id FROM works WHERE work_id='shinigami:sh-1'").get()).toBeUndefined();
    expect(db.prepare("SELECT COUNT(*) AS cnt FROM chapters WHERE work_id='mangabaka:833'").get()?.cnt).toBe(2);

    // Never demote canonical binding back to source-native
    expect(() => applyIncrementalSyncBatch(db, planIncrementalSync([{
      work: {
        workId: "shinigami:sh-1",
        provider: "shinigami",
        title: "Overgeared",
        format: "manhwa",
        contentRating: "unknown",
      },
      bindings: [{ sourceId: "shinigami", sourceMangaId: "sh-1", confidence: "CONFIRMED" }],
    }], budget), options)).toThrow("Source binding already belongs to another work");
  });

  it("enforces fail-closed A/B slot validation, atomic switch, and safe rollback", () => {
    const slotADb = openMemDb();
    const slotBDb = openMemDb();

    // Populate slot A cleanly
    const planA = planIncrementalSync(
      [
        {
          work: {
            workId: "mangabaka:10",
            externalId: 10,
            title: "Slot A Title",
            format: "manga",
            contentRating: "safe",
            snapshotId: "snap-a",
            updatedAt: "2026-11-30T00:00:00.000Z",
          },
        },
      ],
      { maxWorks: 5, maxRowWrites: 10, maxChapters: 10 }
    );
    applyIncrementalSyncBatch(slotADb, planA, {
      snapshotId: "snap-a",
      syncedAt: "2026-11-30T00:00:00.000Z",
    });

    let state = createCatalogSlotState({
      activeSlot: "A",
      activeSnapshot: {
        snapshotId: "snap-a",
        schemaVersion: 3,
        worksCount: 1,
        verifiedAt: "2026-11-30T00:00:00.000Z",
      },
    });

    // Prepare slot B for snap-b, then test fail-closed rejection on empty slotBDb
    state = prepareStagingSlot(state, "snap-b");
    expect(state.stagingSlot).toBe("B");
    expect(() => commitSlotSwitch(state, slotBDb)).toThrow(CatalogSlotError);
    expect(state.activeSlot).toBe("A");

    // Populate slot B with snap-b and verify snapshot mismatch is also rejected
    const planB = planIncrementalSync(
      [
        {
          work: {
            workId: "mangabaka:20",
            externalId: 20,
            title: "Slot B Title",
            format: "manhwa",
            contentRating: "safe",
            snapshotId: "snap-wrong",
            updatedAt: "2026-12-01T00:00:00.000Z",
          },
        },
      ],
      { maxWorks: 5, maxRowWrites: 10, maxChapters: 10 }
    );
    applyIncrementalSyncBatch(slotBDb, planB, {
      snapshotId: "snap-wrong",
      syncedAt: "2026-12-01T00:00:00.000Z",
    });
    expect(() => commitSlotSwitch(state, slotBDb)).toThrow(CatalogSlotError);
    expect(state.activeSlot).toBe("A");

    // Test corrupt file in os.tmpdir() fails closed
    const dir = mkdtempSync(join(tmpdir(), "yomirra-slot-corrupt-"));
    tempDirs.push(dir);
    const corruptPath = join(dir, "corrupt.sqlite");
    writeFileSync(corruptPath, "not-a-valid-sqlite-database");
    expect(validateSlotSnapshot(null).valid).toBe(false);
    const corruptDb = openCatalogV3Database(corruptPath, { createSchema: false });
    openDbs.push(corruptDb);
    expect(validateSlotSnapshot(corruptDb).valid).toBe(false);
    expect(() => commitSlotSwitch(state, corruptDb)).toThrow(CatalogSlotError);
    expect(state.activeSlot).toBe("A");
    // Corrupt/uninitialized SQLite handle also fails closed on commitSlotSwitch
    const uninitializedPath = join(dir, "empty-uninit.sqlite");
    const uninitDb = openCatalogV3Database(uninitializedPath, { createSchema: false });
    openDbs.push(uninitDb);
    expect(() => commitSlotSwitch(state, uninitDb)).toThrow(CatalogSlotError);
    expect(state.activeSlot).toBe("A");

    // Now stage valid snap-b-real into fresh DB and commit atomically
    const validBDb = openMemDb();
    const validPlanB = planIncrementalSync(
      [
        {
          work: {
            workId: "mangabaka:20",
            externalId: 20,
            title: "Slot B Title",
            format: "manhwa",
            contentRating: "safe",
            snapshotId: "snap-b",
            updatedAt: "2026-12-01T00:00:00.000Z",
          },
        },
        {
          work: {
            workId: "mangabaka:21",
            externalId: 21,
            title: "Slot B Second",
            format: "manhua",
            contentRating: "safe",
            snapshotId: "snap-b",
            updatedAt: "2026-12-01T00:00:00.000Z",
          },
        },
      ],
      { maxWorks: 5, maxRowWrites: 10, maxChapters: 10 }
    );
    applyIncrementalSyncBatch(validBDb, validPlanB, {
      snapshotId: "snap-b",
      syncedAt: "2026-12-01T00:00:00.000Z",
    });

    state = commitSlotSwitch(state, validBDb, {
      now: "2026-12-01T01:00:00.000Z",
    });
    expect(state.activeSlot).toBe("B");
    expect(state.stagingSlot).toBeNull();
    expect(state.previousActiveSlot).toBe("A");
    expect(state.slots.B.status).toBe("active");
    expect(state.slots.B.worksCount).toBe(2);
    expect(state.slots.A.status).toBe("standby");

    // Rollback to A cleanly
    state = rollbackSlot(state, slotADb, {
      now: "2026-12-01T01:05:00.000Z",
      markFailedActiveCorrupt: true,
    });
    expect(state.activeSlot).toBe("A");
    expect(state.slots.A.status).toBe("active");
    expect(state.slots.B.status).toBe("corrupt");
    expect(state.switchHistory.map((h) => h.action)).toEqual([
      "commit",
      "rollback",
    ]);

    // Rolling back into a corrupt slot B must fail closed
    expect(() => rollbackSlot(state, validBDb)).toThrow(CatalogSlotError);
  });

  it("enforces maxRowWrites budget skips, rejects tampered manifests, and rolls back failed batches", () => {
    const db = openMemDb();

    // Tight maxRowWrites trims chapters and skips works that exceed remaining write budget
    const candidates: IncrementalSyncCandidate[] = [
      {
        work: {
          workId: "mangabaka:1001",
          title: "Heavy Work",
          format: "manga",
          contentRating: "safe",
        },
        isHot: true,
        bindings: [
          { sourceId: "komiku-ii", sourceMangaId: "heavy-1", confidence: "CONFIRMED" },
          { sourceId: "mangadex", sourceMangaId: "heavy-2", confidence: "HIGH_CONFIDENCE" },
        ],
        chapters: [
          { sourceId: "komiku-ii", sourceChapterId: "c1", chapterNumber: 1 },
          { sourceId: "komiku-ii", sourceChapterId: "c2", chapterNumber: 2 },
          { sourceId: "komiku-ii", sourceChapterId: "c3", chapterNumber: 3 },
        ],
      },
      {
        work: {
          workId: "mangabaka:1002",
          title: "Next Work Needs 3 Writes",
          format: "manhwa",
          contentRating: "safe",
        },
        bindings: [
          { sourceId: "komiku-ii", sourceMangaId: "next-1", confidence: "CONFIRMED" },
          { sourceId: "mangadex", sourceMangaId: "next-2", confidence: "CONFIRMED" },
        ],
      },
    ];

    const plan = planIncrementalSync(candidates, {
      maxWorks: 5,
      maxRowWrites: 5, // Work 1 baseWrites = 1 + 2 = 3, leaves 2 for chapters -> total 5 writes
      maxChapters: 10,
    });
    expect(plan.selected).toHaveLength(1);
    expect(plan.selected[0].chapters.map((c) => c.chapterNumber)).toEqual([3, 2]);
    expect(plan.selected[0].truncatedChapters).toBe(1);
    expect(plan.totals.estimatedRowWrites).toBe(5);
    expect(plan.skipped).toEqual([
      { workId: "mangabaka:1002", tier: 2, reason: "max_row_writes" },
    ]);

    // Apply batch, then tamper coverage_manifest.works_count -> validateSlotSnapshot must reject
    applyIncrementalSyncBatch(db, plan, {
      snapshotId: "snap-tamper",
      syncedAt: "2026-12-01T02:00:00.000Z",
    });
    db.prepare("UPDATE coverage_manifest SET works_count = 999 WHERE snapshot_id = ?").run(
      "snap-tamper"
    );
    const check = validateSlotSnapshot(db, { expectedSnapshotId: "snap-tamper" });
    expect(check.valid).toBe(false);
    expect(check.reason).toContain("differs from actual");

    // Failed batch transaction rolls back all writes atomically
    const badPlan = planIncrementalSync(
      [
        {
          work: {
            workId: "mangabaka:2001",
            title: "Valid Before Failure",
            format: "manga",
            contentRating: "safe",
          },
        },
        {
          work: {
            workId: "mangabaka:2002",
            title: "Invalid Null Format",
            format: null as unknown as "manga", // Violates NOT NULL mid-batch in SQLite
            contentRating: "safe",
          },
        },
      ],
      { maxWorks: 5, maxRowWrites: 10, maxChapters: 10 }
    );
    expect(() =>
      applyIncrementalSyncBatch(db, badPlan, { snapshotId: "snap-err" })
    ).toThrow();
    const rolledBackRow = db
      .prepare("SELECT work_id FROM works WHERE work_id = ?")
      .get("mangabaka:2001");
    expect(rolledBackRow).toBeUndefined();
  });
});
