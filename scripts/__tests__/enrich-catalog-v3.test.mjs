import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { applyV3Schema } from "../../src/server/lib/catalog/schema-v3.mjs";

const run = promisify(execFile);

test("builds a new candidate from verified feed evidence and replays without changes", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "yomirra-enrichment-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const basePath = join(dir, "base.sqlite");
  const candidatePath = join(dir, "candidate.sqlite");
  const mockPath = join(dir, "mock-fetch.mjs");
  const replayPath = join(dir, "replay.sqlite");

  const base = new DatabaseSync(basePath);
  applyV3Schema(base);
  base.exec(`
    INSERT INTO works (work_id, provider, title, normalized_title, aliases_json, authors_json,
      format, status, content_rating, is_nsfw, updated_at, snapshot_id)
    VALUES ('mangabaka:1', 'mangabaka', 'Base fixture', 'base fixture', '[]', '[]',
      'manga', 'unknown', 'safe', 0, '2025-01-01T00:00:00.000Z', 'base');
    INSERT INTO coverage_manifest (snapshot_id, schema_version, created_at, source_sha256,
      license, provider, works_count, bindings_count, chapters_count, taxonomy_known_count, verified_synopsis_count)
    VALUES ('base', 3, '2025-01-01T00:00:00.000Z', 'fixture-source', 'CC-BY-NC-SA-4.0', 'mangabaka', 1, 0, 0, 0, 0);
  `);
  base.close();
  const original = await readFile(basePath);

  await writeFile(mockPath, `
    const id = '00000000-0000-4000-8000-000000000001';
    const date = '2025-01-02T00:00:00.000Z';
    globalThis.fetch = async (url) => {
      if (url.origin !== 'https://api.mangadex.org') throw new Error('Unexpected fixture host');
      if (url.pathname === '/manga') return Response.json({ result: 'ok', data: [{ id, type: 'manga',
        attributes: { title: { en: 'Active fixture' }, contentRating: 'safe', status: 'ongoing',
          updatedAt: date, description: { en: 'Unverified fixture synopsis' } } }] });
      if (url.pathname !== '/manga/' + id + '/feed') throw new Error('Unexpected fixture path');
      return Response.json({ result: 'ok', data: [{ type: 'chapter', id: '00000000-0000-4000-8000-000000000002',
        attributes: { externalUrl: null, translatedLanguage: 'en', readableAt: date, pages: 12, chapter: '2' },
        relationships: [{ type: 'manga', id }] }] });
    };
  `);

  const enrich = async (baseFile, outFile) => JSON.parse((await run(process.execPath, [
    "--import", pathToFileURL(mockPath).href, "scripts/enrich-catalog-v3.mjs",
    "--base", baseFile, "--out", outFile, "--limit", "1",
  ])).stdout);

  const first = await enrich(basePath, candidatePath);
  assert.equal(first.status, "LOCAL_CANDIDATE_VERIFIED");
  assert.equal(first.sample.verifiedReadable, 1);
  assert.equal(first.coverage.baseAndSourceWorks, 2);
  assert.equal(first.coverage.confirmedBindings, 1);
  assert.equal(first.coverage.observedChapters, 1);
  assert.equal(first.coverage.withCompleteTaxonomy, 0);
  assert.equal(first.coverage.withVerifiedSynopsis, 0);
  assert.deepEqual(await readFile(basePath), original);

  const candidate = new DatabaseSync(candidatePath, { readOnly: true });
  try {
    const manifest = candidate.prepare("SELECT source_sha256 FROM coverage_manifest WHERE snapshot_id = ?")
      .get(first.validation.snapshotId);
    assert.equal(manifest.source_sha256, "fixture-source");
  } finally {
    candidate.close();
  }

  const replay = await enrich(candidatePath, replayPath);
  assert.equal(replay.status, "UNCHANGED");
  assert.equal(replay.sync.sqliteChanges, 0);
  await assert.rejects(readFile(replayPath), { code: "ENOENT" });
});

test("enriches canonical mangabaka works in-place from --cohort while preserving canonical rating and source_sha256", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "yomirra-cohort-enrich-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const basePath = join(dir, "base.sqlite");
  const cohortPath = join(dir, "cohort.json");
  const outPath = join(dir, "enriched.sqlite");
  const replayPath = join(dir, "replay.sqlite");

  const base = new DatabaseSync(basePath);
  applyV3Schema(base);
  base.exec(`
    INSERT INTO works (work_id, provider, external_id, title, normalized_title, aliases_json, authors_json,
      format, status, content_rating, is_nsfw, taxonomy_known, updated_at, snapshot_id)
    VALUES ('mangabaka:77', 'mangabaka', 77, 'Canonical Work', 'canonical work', '["Old Alias"]', '["Auth A"]',
      'manhua', 'ongoing', 'suggestive', 0, 1, '2026-01-01T00:00:00.000Z', 'base-snap');
    INSERT INTO taxonomy_terms (term_id, label, category, aliases_json)
    VALUES ('canonical:action', 'Action', 'genre', '[]');
    INSERT INTO work_taxonomy (work_id, term_id, source_provenance)
    VALUES ('mangabaka:77', 'canonical:action', 'mangabaka');
    INSERT INTO coverage_manifest (snapshot_id, schema_version, created_at, source_sha256,
      license, provider, works_count, bindings_count, chapters_count, taxonomy_known_count, verified_synopsis_count)
    VALUES ('base-snap', 3, '2026-01-01T00:00:00.000Z', 'canonical-sha-77', 'CC-BY-NC-SA-4.0', 'mangabaka', 1, 0, 0, 1, 0);
  `);
  base.close();

  await writeFile(cohortPath, JSON.stringify({
    syncCandidates: [
      {
        hasNewUpdate: true,
        isHot: false,
        work: {
          workId: "mangabaka:77",
          provider: "mangabaka",
          externalId: 77,
          title: "Scanlator Alternate Title",
          aliases: ["New Alias"],
          authors: ["Auth A"],
          format: "manhwa",
          status: "ongoing",
          contentRating: "safe",
          taxonomyKnown: true,
          updatedAt: "2026-01-02T00:00:00.000Z",
          latestChapterAt: "2026-01-02T00:00:00.000Z",
          latestChapterNum: 5,
          chapterCount: 1,
        },
        taxonomyTerms: [{ termId: "canonical:fantasy", label: "Fantasy", category: "genre", sourceProvenance: "shinigami" }],
        bindings: [{ sourceId: "shinigami", sourceMangaId: "sh-77", confidence: "CONFIRMED", isAvailable: true, lastSyncedAt: "2026-01-02T00:00:00.000Z" }],
        chapters: [{ sourceId: "shinigami", sourceChapterId: "ch-5", chapterNumber: 5, language: "id", publishedAt: "2026-01-02T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z" }],
      },
      {
        hasNewUpdate: false,
        isHot: true,
        work: {
          workId: "asurascans:native-work",
          provider: "asurascans",
          title: "Source Native Work",
          aliases: [],
          authors: ["Creator B"],
          format: "manhwa",
          status: "ongoing",
          contentRating: "unknown",
          taxonomyKnown: true,
          updatedAt: "2026-01-02T00:00:00.000Z",
          latestChapterAt: "2026-01-02T00:00:00.000Z",
          latestChapterNum: 1,
          chapterCount: 1,
        },
        taxonomyTerms: [{ termId: "canonical:action", label: "Action", category: "genre", sourceProvenance: "asurascans" }],
        bindings: [{ sourceId: "asurascans", sourceMangaId: "native-work", confidence: "CONFIRMED", isAvailable: true, lastSyncedAt: "2026-01-02T00:00:00.000Z" }],
        chapters: [{ sourceId: "asurascans", sourceChapterId: "native-work::1", chapterNumber: 1, language: "en", publishedAt: "2026-01-02T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z" }],
      },
    ],
  }));

  const enrichCohort = async (baseFile, outFile) => JSON.parse((await run(process.execPath, [
    "scripts/enrich-catalog-v3.mjs",
    "--base", baseFile,
    "--out", outFile,
    "--cohort", cohortPath,
  ])).stdout);

  const first = await enrichCohort(basePath, outPath);
  assert.equal(first.status, "LOCAL_CANDIDATE_VERIFIED");
  assert.equal(first.coverage.baseAndSourceWorks, 2);
  assert.equal(first.coverage.confirmedBindings, 2);

  const enriched = new DatabaseSync(outPath, { readOnly: true });
  try {
    const w = enriched.prepare("SELECT title, provider, format, content_rating, taxonomy_known, synopsis_verified FROM works WHERE work_id = 'mangabaka:77'").get();
    assert.equal(w.title, "Canonical Work");
    assert.equal(w.provider, "mangabaka");
    assert.equal(w.format, "manhua");
    assert.equal(w.content_rating, "suggestive");
    assert.equal(w.taxonomy_known, 1);
    assert.equal(w.synopsis_verified, null);
    const terms = enriched.prepare("SELECT term_id, source_provenance FROM work_taxonomy WHERE work_id = 'mangabaka:77'").all();
    assert.ok(terms.some((row) => row.term_id === "canonical:action" && row.source_provenance === "mangabaka"));
    assert.ok(terms.some((row) => row.term_id === "canonical:fantasy" && row.source_provenance === "shinigami"));
    const manifest = enriched.prepare("SELECT source_sha256 FROM coverage_manifest WHERE snapshot_id = ?").get(first.validation.snapshotId);
    assert.equal(manifest.source_sha256, "canonical-sha-77");
  } finally {
    enriched.close();
  }

  const replay = await enrichCohort(outPath, replayPath);
  assert.equal(replay.status, "UNCHANGED");
  assert.equal(replay.sync.sqliteChanges, 0);
});
