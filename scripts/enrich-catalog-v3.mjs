import { migrateV3Schema, backfillCatalogSearchText } from "../src/server/lib/catalog/schema-v3.mjs";
import { createHash, randomUUID } from "node:crypto";
import { link, readFile, realpath, stat, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { createServer } from "vite";

function coverage(db) {
  return db.prepare(`
    SELECT
      (SELECT count(*) FROM works) AS baseAndSourceWorks,
      (SELECT count(*) FROM works WHERE authors_json <> '[]') AS withAuthors,
      (SELECT count(*) FROM works WHERE format IN ('manga', 'manhwa', 'manhua')) AS withFormat,
      (SELECT count(*) FROM works WHERE status <> 'unknown') AS withStatus,
      (SELECT count(*) FROM works WHERE taxonomy_known = 1) AS withCompleteTaxonomy,
      (SELECT count(DISTINCT work_id) FROM work_taxonomy) AS withObservedTags,
      (SELECT count(*) FROM works WHERE synopsis_verified IS NOT NULL) AS withVerifiedSynopsis,
      (SELECT count(*) FROM chapters) AS observedChapters,
      (SELECT count(DISTINCT work_id) FROM chapters) AS withChapter,
      (SELECT count(*) FROM source_bindings WHERE confidence = 'CONFIRMED') AS confirmedBindings,
      (SELECT count(DISTINCT work_id) FROM source_bindings
        WHERE confidence = 'CONFIRMED' AND is_available = 1) AS withAvailableConfirmedBinding
  `).get();
}

async function enrich(source, out, cohort) {
  const outDir = await realpath(dirname(out));
  const target = resolve(outDir, basename(out));
  const canonicalPath = resolve("data/canonical");
  const canonicalDir = await realpath(canonicalPath).catch((error) => {
    if (error.code === "ENOENT") return canonicalPath;
    throw error;
  });
  const fromCanonical = relative(canonicalDir, target);
  if (!isAbsolute(fromCanonical) && fromCanonical !== ".." && !fromCanonical.startsWith(`..${sep}`)) {
    throw new Error("Target must be outside the protected canonical directory");
  }

  const vite = await createServer({ configFile: false, appType: "custom",
    server: { middlewareMode: true, ws: false },
    optimizeDeps: { noDiscovery: true }, resolve: { alias: { "@": resolve("src") } } });
  const temporary = resolve(outDir, `.catalog-${randomUUID()}.sqlite`);
  let staged;
  try {
    const { collectActiveCatalogCandidates, fetchCatalogObservation, readPreviewCatalogObservation } =
      await vite.ssrLoadModule("/src/server/lib/catalog/source-enrichment.ts");
    const { openCatalogV3Database, planIncrementalSync, applyIncrementalSyncBatch, validateSlotSnapshot } =
      await vite.ssrLoadModule("/src/server/lib/catalog/incremental-sync.ts");
    const before = validateSlotSnapshot(source, { integrityCheck: "quick" });
    if (!before.valid) throw new Error(`Invalid base snapshot. ${before.reason}`);

    if (cohort.cohortFile && (await stat(cohort.cohortFile)).size > 16 * 1024 * 1024) {
      throw new Error("Multi-source cohort exceeds the 16 MiB input budget");
    }
    if (cohort.observation && (await stat(cohort.observation)).size > 512 * 1024) {
      throw new Error("Preview observation exceeds the input budget");
    }

    let candidates;
    let sample;
    if (cohort.cohortFile) {
      const parsedCohort = JSON.parse((await readFile(cohort.cohortFile, "utf8")).replace(/^\uFEFF/, ""));
      candidates = Array.isArray(parsedCohort?.syncCandidates) ? parsedCohort.syncCandidates : [];
      sample = {
        provider: "multi-source",
        transport: "cohort-json",
        cohortWorks: candidates.length,
        verifiedReadable: candidates.filter((c) => Array.isArray(c.bindings) && c.bindings.length > 0 && Array.isArray(c.chapters) && c.chapters.length > 0).length,
        withFormat: candidates.filter((c) => ["manga", "manhwa", "manhua"].includes(c.work?.format)).length,
        withStatus: candidates.filter((c) => Boolean(c.work?.status)).length,
        withObservedTags: candidates.filter((c) => Array.isArray(c.taxonomyTerms) && c.taxonomyTerms.length > 0).length,
        withCompleteTaxonomy: candidates.filter((c) => Boolean(c.work?.taxonomyKnown)).length,
        withVerifiedSynopsis: 0,
      };
    } else {
      const observed = cohort.observation
        ? readPreviewCatalogObservation(JSON.parse((await readFile(cohort.observation, "utf8")).replace(/^\uFEFF/, "")), cohort.limit)
        : await collectActiveCatalogCandidates(fetchCatalogObservation, cohort);
      candidates = observed.candidates;
      const readable = candidates.filter((candidate) => candidate.bindings.length > 0);
      sample = {
        provider: "mangadex", limit: cohort.limit, offset: cohort.offset, requests: observed.requests,
        transport: cohort.observation ? "vercel-preview-source-adapter" : "official-api",
        observedWorks: candidates.length, verifiedReadable: readable.length,
        withFormat: candidates.filter((candidate) => candidate.work.format !== "unknown").length,
        withStatus: candidates.filter((candidate) => candidate.work.status).length,
        withObservedTags: candidates.filter((candidate) => candidate.taxonomyTerms.length > 0).length,
        withCompleteTaxonomy: 0, withVerifiedSynopsis: 0, ...(observed.failure ? { failure: observed.failure } : {}),
      };
    }

    const readable = candidates.filter(
      (candidate) =>
        Array.isArray(candidate.bindings) &&
        candidate.bindings.length > 0 &&
        (!cohort.cohortFile || (Array.isArray(candidate.chapters) && candidate.chapters.length > 0)),
    );
    if (readable.length === 0) return { status: "NO_VERIFIED_RELEASES", sample };

    await backup(source, temporary);
    staged = openCatalogV3Database(temporary);
    migrateV3Schema(staged);
    backfillCatalogSearchText(staged);
    const existingWork = staged.prepare(`SELECT provider, title, updated_at, latest_chapter_at, latest_chapter_num,
      snapshot_id, content_rating, format, status, aliases_json, authors_json, taxonomy_known, synopsis_verified,
      cover_url, popular_score, chapter_count FROM works WHERE work_id = ?`);
    const existingBinding = staged.prepare("SELECT work_id FROM source_bindings WHERE source_id = ? AND source_manga_id = ?");
    const existingChapter = staged.prepare("SELECT 1 FROM chapters WHERE work_id = ? AND source_id = ? AND source_chapter_id = ?");
    const existingTaxonomy = staged.prepare("SELECT term_id FROM work_taxonomy WHERE work_id = ?");
    let conflicts = 0;
    let stale = 0;
    const eligible = readable.filter((candidate) => {
      const { work, bindings, chapters } = candidate;
      const current = existingWork.get(work.workId);
      const bindingConflict = bindings.some((b) => {
        const match = existingBinding.get(b.sourceId, b.sourceMangaId);
        return Boolean(match && match.work_id !== work.workId);
      });

      if (cohort.cohortFile) {
        if ((current && current.provider !== work.provider) || bindingConflict) {
          conflicts += 1;
          return false;
        }
        if (current) {
          const hasMissingBinding = bindings.some((b) => !existingBinding.get(b.sourceId, b.sourceMangaId));
          const hasMissingChapter = chapters.some((ch) => !existingChapter.get(work.workId, ch.sourceId, ch.sourceChapterId));
          if (
            !hasMissingBinding &&
            !hasMissingChapter &&
            ((current.updated_at && work.updatedAt && current.updated_at > work.updatedAt) ||
              (current.latest_chapter_at && work.latestChapterAt && current.latest_chapter_at > work.latestChapterAt))
          ) {
            stale += 1;
            return false;
          }
          // Preserve canonical provenance, rating, title, format, and existing verified metadata on in-place update.
          work.snapshotId = current.snapshot_id;
          work.provider = current.provider;
          if (current.provider === "mangabaka" && current.title) {
            work.title = current.title;
          }
          work.contentRating = current.content_rating;
          if (current.format && current.format !== "unknown") {
            work.format = current.format;
          }
          if (current.status && current.status !== "unknown") {
            work.status = current.status;
          } else {
            work.status ??= current.status;
          }
          work.taxonomyKnown = Boolean(work.taxonomyKnown || current.taxonomy_known === 1);
          work.aliases = [...new Set([...JSON.parse(current.aliases_json), ...(work.aliases ?? [])])].slice(0, 100);
          work.authors = [...new Set([...JSON.parse(current.authors_json), ...(work.authors ?? [])])].slice(0, 20);
          work.coverUrl = current.cover_url || work.coverUrl;
          work.popularScore = current.popular_score ?? work.popularScore;
          work.chapterCount = Math.max(current.chapter_count ?? 0, chapters.length);
          if (current.latest_chapter_at && (!work.latestChapterAt || current.latest_chapter_at > work.latestChapterAt)) {
            work.latestChapterAt = current.latest_chapter_at;
            work.latestChapterNum = current.latest_chapter_num ?? work.latestChapterNum;
          }
          if (current.synopsis_verified) {
            work.verifiedFirstPartyDescription = true;
            work.synopsisVerified = current.synopsis_verified;
          } else {
            delete work.synopsisVerified;
            delete work.verifiedFirstPartyDescription;
          }
          const existingTermIds = new Set(existingTaxonomy.all(work.workId).map((row) => row.term_id));
          candidate.taxonomyTerms = (candidate.taxonomyTerms ?? []).filter(
            (term) => !existingTermIds.has(term.termId),
          );
        } else {
          delete work.synopsisVerified;
          delete work.verifiedFirstPartyDescription;
        }
        return true;
      }

      const binding = existingBinding.get(bindings[0].sourceId, bindings[0].sourceMangaId);
      if ((current && (current.provider !== work.provider || current.content_rating !== "safe" || current.taxonomy_known === 1)) ||
          (binding && binding.work_id !== work.workId)) {
        conflicts += 1;
        return false;
      }
      if (current && (current.updated_at > work.updatedAt || current.latest_chapter_at > work.latestChapterAt)) {
        stale += 1;
        return false;
      }
      if (current) {
        work.snapshotId = current.snapshot_id;
        if (work.format === "unknown") work.format = current.format;
        work.status ??= current.status;
        work.aliases = [...new Set([...JSON.parse(current.aliases_json), ...work.aliases])].slice(0, 100);
        work.authors = [...new Set([...JSON.parse(current.authors_json), ...work.authors])].slice(0, 20);
        work.coverUrl = current.cover_url;
        work.popularScore = current.popular_score;
        work.chapterCount = current.chapter_count;
        if (current.synopsis_verified) {
          work.verifiedFirstPartyDescription = true;
          work.synopsisVerified = current.synopsis_verified;
        }
      }
      return true;
    });
    if (eligible.length === 0) return { status: "NO_ELIGIBLE_UPDATES", sample, conflicts, stale };

    const snapshotId = createHash("sha256").update(JSON.stringify([before.snapshotId, eligible])).digest("hex");
    const plan = planIncrementalSync(eligible, {
      maxWorks: cohort.maxWorks,
      maxRowWrites: cohort.maxRowWrites,
      maxChapters: cohort.maxChapters,
    });
    const sync = applyIncrementalSyncBatch(staged, plan, { snapshotId, createManifestOnlyOnChanges: true });
    if (sync.sqliteChanges === 0) return { status: "UNCHANGED", sample, conflicts, stale, sync };

    const validation = validateSlotSnapshot(staged, { expectedSnapshotId: snapshotId });
    if (!validation.valid) throw new Error(`Invalid enriched snapshot. ${validation.reason}`);
    const after = coverage(staged);
    staged.close();
    staged = undefined;
    await link(temporary, target);
    return { status: "LOCAL_CANDIDATE_VERIFIED", sample, conflicts, stale, sync, validation, coverage: after };
  } finally {
    staged?.close();
    await unlink(temporary).catch((error) => { if (error.code !== "ENOENT") throw error; });
    await vite.close();
  }
}

const { values } = parseArgs({ options: { base: { type: "string" }, out: { type: "string" },
  limit: { type: "string", default: "24" }, offset: { type: "string", default: "0" },
  "preview-observation": { type: "string" },
  cohort: { type: "string" },
  "max-works": { type: "string", default: "120" },
  "max-row-writes": { type: "string", default: "25000" },
  "max-chapters": { type: "string", default: "250" } } });
if (!values.base) throw new Error("Provide --base <v3-sqlite> and optionally --out <new-v3-sqlite>");
const maxWorks = values.cohort ? Number(values["max-works"]) : 24;
const maxRowWrites = values.cohort ? Number(values["max-row-writes"]) : 3100;
const maxChapters = values.cohort ? Number(values["max-chapters"]) : 24;
if (!Number.isInteger(maxWorks) || maxWorks < 1 || !Number.isInteger(maxRowWrites) || maxRowWrites < 100 || !Number.isInteger(maxChapters) || maxChapters < 1) {
  throw new Error("Invalid sync budget bounds");
}
const source = new DatabaseSync(await realpath(values.base), { readOnly: true });
try {
  console.log(JSON.stringify({ baseline: coverage(source), ...(values.out
    ? await enrich(source, values.out, {
      limit: Number(values.limit),
      offset: Number(values.offset),
      observation: values["preview-observation"],
      cohortFile: values.cohort,
      maxWorks,
      maxRowWrites,
      maxChapters,
    })
    : { status: "COVERAGE_ONLY" }) }, null, 2));
} finally {
  source.close();
}
