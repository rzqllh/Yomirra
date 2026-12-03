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
