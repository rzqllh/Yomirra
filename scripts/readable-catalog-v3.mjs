import { createHash } from "node:crypto";
import { mkdtemp, readFile, link, rm, rmdir, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { applyV3Schema } from "../src/server/lib/catalog/schema-v3.mjs";
import { hasPublicationClearance, READABLE_BASE_PUBLICATION_PROJECTION } from "../src/server/lib/catalog/publication-clearance.mjs";
import {
  catalogFreshnessKey, catalogSlots, encodeReadableCatalogFreshness, isSnapshot,
  MAX_CATALOG_FRESHNESS_MS, parseReadableCatalogEvidence, RENEW_INACTIVE_READABLE_CATALOG_LUA,
  RENEW_READABLE_CATALOG_LUA, resolveCatalogPointerKey, selectCatalogSlot, VALID_TURSO_NAMESPACE_RE,
} from "../src/server/lib/metadata/catalog-slots.mjs";
import { createDefaultHranaTransport } from "./sync-turso-catalog.mjs";

const POLICY = "readable-only-v1";
const MAX_COHORT_BYTES = 16 * 1024 * 1024;
const EVIDENCE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const ROWS_PER_PAGE = 128;
const MATERIAL_TABLES = [
  ["works", ["work_id"], "work_id, provider, external_id, title, normalized_title, search_text_json, norm_aliases_flat, norm_authors_flat, ascii_char_mask, exact_1char_mask, aliases_json, authors_json, format, status, content_rating, is_nsfw, synopsis_verified, cover_url, popular_score, chapter_count, latest_chapter_num, latest_chapter_at, taxonomy_known"],
  ["source_bindings", ["binding_id"], "binding_id, work_id, source_id, source_manga_id, confidence, title_match_score, last_synced_at, is_available"],
  ["chapters", ["chapter_pk"], "chapter_pk, work_id, source_id, source_chapter_id, chapter_number, chapter_label, language, published_at"],
  ["taxonomy_terms", ["term_id"], "term_id, label, category, aliases_json"],
  ["work_taxonomy", ["work_id", "term_id"], "work_id, term_id, source_provenance"],
];
const sha256 = (payload) => createHash("sha256").update(payload).digest("hex");
const validId = (id) => typeof id === "string" && id.length > 0 && id.length <= 256 &&
  !/[\\\x00-\x20\x7f]/.test(id) && id.split("/").every((part) => part && part !== "." && part !== "..");
const normalizeDate = (value) => Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;

const OUTAGE_EXCLUSION_CODES = new Set([
  "UPSTREAM_BLOCKED",
  "SOURCE_DOWN",
  "ROUTE_CHANGED",
  "NOT_CONFIGURED",
]);
const MAX_DIAGNOSTIC_FAILURES = 25;
const SAFE_CODE_RE = /^[A-Z0-9_]{1,40}$/;
const SAFE_STAGE_RE = /^[a-z0-9_]{1,32}$/;

function safeFailureCode(error) {
  return typeof error?.code === "string" && SAFE_CODE_RE.test(error.code)
    ? error.code
    : "UNEXPECTED_ERROR";
}

function safeFailureStage(error) {
  return typeof error?.stage === "string" && SAFE_STAGE_RE.test(error.stage)
    ? error.stage
    : "unknown";
}

export async function collectReadableWorks(candidates, { attest, maxChecks, onSourceOutage = undefined }) {
  if (!Number.isSafeInteger(maxChecks) || maxChecks < 1) throw new Error("Positive --max-checks is required");
  const accepted = new Map();
  const seenBindings = new Map();
  const failures = [];
  const recordFailure = (sourceId, code, stage, chapterId) => {
    if (failures.length < MAX_DIAGNOSTIC_FAILURES) {
      failures.push({ sourceId, code, stage, chapterId });
    }
  };
  let attempted = 0;
  let failed = 0;

  for (const candidate of candidates) {
    const id = candidate.work?.workId;
    if (!validId(id)) continue;
    const bindings = candidate.bindings ?? [];
    for (const binding of bindings) {
      const { sourceId, sourceMangaId: mangaId } = binding;
      if (!validId(sourceId) || !validId(mangaId) || binding.isAvailable !== true || binding.confidence !== "CONFIRMED") continue;
      // V3 chapter rows have a source/work association. Two titles of one
      // source on the same work do not prove which title owns a chapter.
      if (bindings.filter((row) => row.sourceId === sourceId).length !== 1) continue;
      const key = JSON.stringify([sourceId, mangaId]);
      if (seenBindings.has(key)) {
        if (seenBindings.get(key) !== id) throw new Error("A source title has conflicting work identities");
        continue;
      }
      seenBindings.set(key, id);
      if (accepted.get(id)?.bindings.some((row) => row.sourceId === sourceId)) {
        throw new Error("Ambiguous source title relationship for a work");
      }

      for (const chapter of candidate.chapters ?? []) {
        if (chapter.sourceId !== sourceId || !validId(chapter.sourceChapterId)) continue;
        if (attempted >= maxChecks) throw new Error("Observation budget exhausted before all proposed bindings could be checked");
        const target = { sourceId, mangaId, chapterId: chapter.sourceChapterId };
        attempted++;
        let result;
        try {
          result = await attest(target, AbortSignal.timeout(18_000), candidate);
        } catch (error) {
          const code = safeFailureCode(error);
          recordFailure(sourceId, code, safeFailureStage(error), target.chapterId);
          if (OUTAGE_EXCLUSION_CODES.has(code) &&
              (error.sourceId === undefined || error.sourceId === sourceId)) {
            onSourceOutage?.(sourceId, code);
          }
          failed++;
          continue;
        }
        const checkedAt = normalizeDate(result?.checkedAt);
        const age = Date.now() - Date.parse(checkedAt);
        if (result?.sourceId !== sourceId || result.mangaId !== mangaId || result.chapterId !== target.chapterId ||
            !result.title?.trim() || !checkedAt || age < 0 || age > EVIDENCE_MAX_AGE_MS) {
          const code = result == null
            ? "ATTEST_NULL"
            : (result.sourceId !== sourceId || result.mangaId !== mangaId || result.chapterId !== target.chapterId)
              ? "PARENT_MISMATCH"
              : "INVALID_EVIDENCE";
          recordFailure(sourceId, code, "attest", target.chapterId);
          failed++;
          continue;
        }

        const readable = accepted.get(id) ?? {
          work: {
            workId: id,
            provider: candidate.work.provider === "mangabaka" ? "mangabaka" : sourceId,
            title: result.title.trim(),
            format: "unknown",
            contentRating: "safe",
            updatedAt: checkedAt,
          },
          bindings: [],
          chapters: [],
          facetObservations: [],
          displaySource: key,
        };
        if (key < readable.displaySource) {
          readable.displaySource = key;
          readable.work.title = result.title.trim();
        }
        const facets = result.facets?.sourceId === sourceId && result.facets.clearance ? result.facets : null;
        readable.facetObservations.push(facets);
        const publishedAt = normalizeDate(result.publishedAt);
        const chapterNumber = Number.isFinite(result.chapterNumber) ? result.chapterNumber : null;
        readable.bindings.push({
          sourceId, sourceMangaId: mangaId, confidence: "CONFIRMED", lastSyncedAt: null, isAvailable: true,
        });
        readable.chapters.push({
          sourceId, sourceChapterId: result.chapterId, language: result.language,
          chapterNumber, chapterLabel: result.chapterLabel, publishedAt, updatedAt: checkedAt,
        });
        if (publishedAt && (!readable.work.latestChapterAt || publishedAt > readable.work.latestChapterAt)) {
          readable.work.latestChapterAt = publishedAt;
          readable.work.latestChapterNum = chapterNumber;
        }
        accepted.set(id, readable);
        break;
      }
    }
  }
  const readable = [...accepted.values()].map(({ work, bindings, chapters, facetObservations }) => {
    const consensus = (field) => {
      const observations = [...new Set(facetObservations.flatMap((entry) => entry?.[field] ? [entry[field]] : []))];
      return observations.length === 1 ? observations[0] : "unknown";
    };
    const terms = new Map();
    for (const observation of facetObservations) {
      for (const term of observation?.taxonomy?.canonicalTerms ?? []) {
        if (term.sourceProvenance === observation.sourceId && !terms.has(term.termId)) terms.set(term.termId, term);
      }
    }
    return {
      work: {
        ...work,
        format: consensus("format"),
        status: consensus("status"),
        taxonomyKnown: facetObservations.every((entry) => entry?.taxonomy?.taxonomyKnown === true &&
          entry.taxonomy.unmappedRawTags.length === 0),
      },
      bindings,
      chapters,
      taxonomyTerms: [...terms.values()],
    };
  });
  return { readable, attempted, failed, failures };
}

function sqliteTransport(db) {
  return {
    async execute(specs) {
      return specs.map(({ sql, args = [] }) => ({ rows: db.prepare(sql).all(...args) }));
    },
  };
}

function assertPublicationRow(table, row, hasClearance) {
  if (table === "source_bindings" || table === "chapters") {
    if (!hasClearance(row.source_id, READABLE_BASE_PUBLICATION_PROJECTION)) {
      throw new Error("Publication clearance missing for a retained readable source");
    }
  } else if (table !== "works" || row.content_rating !== "safe" || row.is_nsfw !== 0 ||
    row.format !== "unknown" || row.status !== "unknown" ||
    row.taxonomy_known !== 0 || row.synopsis_verified !== null || row.cover_url !== null ||
    row.popular_score !== 0 || row.external_id !== null || row.authors_json !== "[]" ||
    row.aliases_json !== JSON.stringify([row.title])) {
    throw new Error("Publication clearance missing for a non-base readable projection");
  }
}

async function materialFingerprint(transport, namespace, headroom, checkPublicationRow, { collectIntegrity = false } = {}) {
  let rowsSeen = 0;
  let providerRowsRead = 0;
  const hash = createHash("sha256");
  const counts = {};
  const workIds = collectIntegrity ? new Set() : null;
  const confirmedBindings = collectIntegrity ? new Set() : null;
  const chapterPairs = collectIntegrity ? new Set() : null;
  for (const [table, keys, projection] of MATERIAL_TABLES) {
    const keyColumns = keys.join(", ");
    let cursor = null;
    counts[table] = 0;
    for (;;) {
      const pageLimit = Math.min(ROWS_PER_PAGE, headroom - rowsSeen + 1);
      if (pageLimit < 1) throw new Error("Readable candidate exceeds verification read headroom");
      const keyset = cursor ? `WHERE (${keyColumns}) > (${keys.map(() => "?").join(", ")})` : "";
      const [page] = await transport.execute([{
        sql: `SELECT ${projection} FROM "${namespace}${table}" ${keyset} ORDER BY ${keyColumns} LIMIT ?`,
        args: [...(cursor ?? []), pageLimit],
      }], { write: false });
      if (!Array.isArray(page.rows) || page.rows.length > pageLimit) throw new Error("Candidate query exceeded its row limit");
      rowsSeen += page.rows.length;
      providerRowsRead += page.rowsRead ?? 0;
      if (rowsSeen > headroom || providerRowsRead > headroom) throw new Error("Readable candidate exceeds verification read headroom");
      counts[table] += page.rows.length;
      for (const row of page.rows) {
        const line = JSON.stringify([table, ...projection.split(", ").map((column) => row[column])]) + "\n";
        checkPublicationRow?.(table, row, line);
        if (collectIntegrity) {
          if (table === "works") workIds.add(row.work_id);
          else if (table === "source_bindings" && row.is_available === 1 && row.confidence === "CONFIRMED") {
            confirmedBindings.add(`${row.work_id}\0${row.source_id}`);
          } else if (table === "chapters") {
            chapterPairs.add(`${row.work_id}\0${row.source_id}`);
          }
        }
        hash.update(line);
      }
      if (page.rows.length < pageLimit) break;
      cursor = keys.map((key) => page.rows.at(-1)[key]);
    }
  }
  if (collectIntegrity) {
    const readableWorks = new Set();
    for (const pair of confirmedBindings) {
      if (chapterPairs.has(pair)) readableWorks.add(pair.slice(0, pair.indexOf("\0")));
    }
    if (readableWorks.size !== workIds.size) {
      throw new Error("Hosted snapshot contains unreadable works");
    }
  }
  return { digest: hash.digest("hex"), counts, rowsSeen, providerRowsRead };
}

export async function writeReadableSnapshot(db, readable, { apply, plan, createdAt = new Date().toISOString(), onMaterialRow = undefined }) {
  if (readable.length === 0) throw new Error("No exact, decoded reader evidence was accepted");
  applyV3Schema(db);
  const bindings = readable.reduce((sum, work) => sum + work.bindings.length, 0);
  const taxonomyWrites = readable.reduce((sum, work) => sum + (work.taxonomyTerms?.length ?? 0) * 2, 0);
  const maxRows = readable.length + bindings * 2 + taxonomyWrites;
  const selection = plan(readable, { maxWorks: readable.length, maxChapters: bindings, maxRowWrites: maxRows });
  if (selection.skipped.length || selection.totals.truncatedChapters) throw new Error("Snapshot build would omit attested rows");
  apply(db, selection, { updateManifest: false, syncedAt: createdAt, snapshotId: "pending" });
  const { digest, counts } = await materialFingerprint(sqliteTransport(db), "", maxRows, onMaterialRow);
  if (counts.works !== readable.length || counts.source_bindings !== bindings || counts.chapters !== bindings) {
    throw new Error("Snapshot row counts do not match the exact reader observations");
  }
  const snapshot = sha256(JSON.stringify([POLICY, digest]));
  db.prepare("UPDATE works SET snapshot_id = ?").run(snapshot);
  db.prepare(`INSERT INTO coverage_manifest (
    snapshot_id, schema_version, created_at, source_sha256, license, provider,
    works_count, bindings_count, chapters_count, taxonomy_known_count, verified_synopsis_count, notes
  ) VALUES (?, 3, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`).run(
    snapshot, createdAt, digest, "source-factual-fields", "yomirra", counts.works,
    counts.source_bindings, counts.chapters, readable.filter((item) => item.work.taxonomyKnown).length, POLICY,
  );
  return { snapshot, ...counts };
}

function validateRemoteManifest(remote, snapshot, allowExpiredOriginal) {
  const age = Date.now() - Date.parse(remote?.created_at);
  if (!remote || remote.snapshot_id !== snapshot || remote.schema_version !== 3 ||
      remote.provider !== "yomirra" || remote.notes !== POLICY ||
      !Number.isFinite(age) || age < 0 || (!allowExpiredOriginal && age > EVIDENCE_MAX_AGE_MS)) {
    throw new Error("Missing or stale readable snapshot manifest");
  }
}

export async function verifyReadableSnapshot(slot, options, transport, {
  allowExpiredOriginal = false, hasClearance = hasPublicationClearance, onMaterialRow = undefined,
} = {}) {
  if (!VALID_TURSO_NAMESPACE_RE.test(slot.namespace ?? "")) throw new Error("Invalid readable slot namespace");
  if (!Number.isSafeInteger(options?.readHeadroom) || options.readHeadroom < 1) {
    throw new Error("Positive --read-headroom is required");
  }
  const checkPublicationRow = (table, row, line) => {
    assertPublicationRow(table, row, hasClearance);
    onMaterialRow?.(table, row, line);
  };
  const stagePath = typeof options?.stage === "string" && options.stage.trim() ? options.stage.trim() : "";

  if (!stagePath) {
    const [manifests] = await transport.execute([{
      sql: `SELECT * FROM "${slot.namespace}coverage_manifest" ORDER BY created_at DESC, snapshot_id DESC LIMIT 1`,
    }], { write: false });
    const remote = manifests.rows[0];
    validateRemoteManifest(remote, slot.snapshot, allowExpiredOriginal);
    const { digest, counts, providerRowsRead } = await materialFingerprint(
      transport, slot.namespace, options.readHeadroom - 1, checkPublicationRow, { collectIntegrity: true },
    );
    if (digest !== remote.source_sha256 || counts.works !== remote.works_count ||
        counts.source_bindings !== remote.bindings_count || counts.chapters !== remote.chapters_count ||
        sha256(JSON.stringify([POLICY, digest])) !== slot.snapshot || counts.works === 0) {
      throw new Error("Hosted snapshot does not match the decoded reader evidence");
    }
    return {
      status: "REMOTE_READABLE_CANDIDATE_VERIFIED",
      snapshot: slot.snapshot,
      namespace: slot.namespace,
      activation: { YOMIRRA_TURSO_URL: slot.origin, YOMIRRA_TURSO_SNAPSHOT: slot.snapshot },
      productionActivated: false,
      readOnlyTokenVerifiedByOperator: true,
      accepted: counts.works,
      sampled: counts.chapters,
      verifiedAt: new Date().toISOString(),
      providerRowsRead,
      digest,
      createdAt: remote.created_at,
    };
  }

  const db = new DatabaseSync(stagePath, { readOnly: true });
  try {
    const where = "WHERE snapshot_id = ? AND schema_version = 3 AND provider = 'yomirra' AND notes = ?";
    const local = db.prepare(`SELECT * FROM coverage_manifest ${where}`).get(slot.snapshot, POLICY);
    const age = Date.now() - Date.parse(local?.created_at);
    if (!local || !Number.isFinite(age) || age < 0 || (!allowExpiredOriginal && age > EVIDENCE_MAX_AGE_MS)) {
      throw new Error("Missing or stale readable snapshot manifest");
    }
    const invalid = db.prepare(`SELECT 1 FROM works w WHERE w.content_rating <> 'safe' OR w.is_nsfw <> 0 OR NOT EXISTS (
      SELECT 1 FROM source_bindings b JOIN chapters c ON c.work_id = b.work_id AND c.source_id = b.source_id
      WHERE b.work_id = w.work_id AND b.is_available = 1 AND b.confidence = 'CONFIRMED'
    ) LIMIT 1`).get();
    if (invalid) throw new Error("Local snapshot contains unreadable works");
    const sources = db.prepare("SELECT source_id FROM source_bindings UNION SELECT source_id FROM chapters");
    for (const source of sources.iterate()) assertPublicationRow("source_bindings", source, hasClearance);
    const [manifests] = await transport.execute([{
      sql: `SELECT * FROM "${slot.namespace}coverage_manifest" ORDER BY created_at DESC, snapshot_id DESC LIMIT 1`,
    }], { write: false });
    const remote = manifests.rows[0];
    if (!remote || Object.keys(local).some((key) => local[key] !== remote[key])) {
      throw new Error("Hosted readable snapshot manifest differs");
    }
    const { digest, counts, providerRowsRead } = await materialFingerprint(
      transport, slot.namespace, options.readHeadroom - 1, checkPublicationRow,
    );
    if (digest !== local.source_sha256 || counts.works !== local.works_count ||
        counts.source_bindings !== local.bindings_count || counts.chapters !== local.chapters_count ||
        sha256(JSON.stringify([POLICY, digest])) !== slot.snapshot || counts.works === 0) {
      throw new Error("Hosted snapshot does not match the decoded reader evidence");
    }
    return {
      status: "REMOTE_READABLE_CANDIDATE_VERIFIED",
      snapshot: slot.snapshot,
      namespace: slot.namespace,
      activation: { YOMIRRA_TURSO_URL: slot.origin, YOMIRRA_TURSO_SNAPSHOT: slot.snapshot },
      productionActivated: false,
      readOnlyTokenVerifiedByOperator: true,
      accepted: counts.works,
      sampled: counts.chapters,
      verifiedAt: new Date().toISOString(),
      providerRowsRead,
      digest,
      createdAt: local.created_at,
    };
  } finally {
    db.close();
  }
}

function resolveRenewalTargetSlot(slots, options) {
  const rawSlot = typeof options?.slot === "string" ? options.slot.trim().toLowerCase() : "";
  if (rawSlot) {
    const slot = (rawSlot === "a" || rawSlot === "primary")
      ? slots.primary
      : (rawSlot === "b" || rawSlot === "standby")
        ? slots.standby
        : null;
    if (!slot) throw new Error("Requested readable slot is invalid or not configured");
    if (options.expected !== undefined && options.expected !== "" &&
        (!isSnapshot(options.expected) || slot.snapshot !== options.expected)) {
      throw new Error("Configured slot snapshot does not match expected snapshot");
    }
    return slot;
  }
  if (!isSnapshot(options?.expected)) {
    throw new Error("Expected readable snapshot or --slot is required");
  }
  if (slots.primary.snapshot === options.expected) return slots.primary;
  if (slots.standby?.snapshot === options.expected) return slots.standby;
  throw new Error("Expected readable snapshot does not match configured slots");
}

async function loadRenewalTuples(slot, options, upstream, expectedCount) {
  const stagePath = typeof options?.stage === "string" && options.stage.trim() ? options.stage.trim() : "";
  const sqlForPrefix = (prefix) => `SELECT w.work_id, w.provider, b.source_id, b.source_manga_id, c.source_chapter_id
    FROM "${prefix}works" w JOIN "${prefix}source_bindings" b ON b.work_id = w.work_id
    JOIN "${prefix}chapters" c ON c.work_id = w.work_id AND c.source_id = b.source_id
    ORDER BY w.work_id, b.binding_id LIMIT ?`;
  let tuples;
  if (stagePath) {
    const db = new DatabaseSync(stagePath, { readOnly: true });
    try {
      tuples = db.prepare(sqlForPrefix("")).all(options.maxChecks + 1);
    } finally {
      db.close();
    }
  } else {
    const [res] = await upstream.execute([{
      sql: sqlForPrefix(slot.namespace),
      args: [options.maxChecks + 1],
    }], { write: false });
    tuples = res.rows;
  }
  if (tuples.length !== expectedCount || tuples.length > options.maxChecks) {
    throw new Error("All published chapter requests must fit the renewal bound");
  }
  const candidates = new Map();
  for (const row of tuples) {
    const candidate = candidates.get(row.work_id) ?? {
      work: { workId: row.work_id, provider: row.provider }, bindings: [], chapters: [],
    };
    candidate.bindings.push({
      sourceId: row.source_id, sourceMangaId: row.source_manga_id, confidence: "CONFIRMED", isAvailable: true,
    });
    candidate.chapters.push({ sourceId: row.source_id, sourceChapterId: row.source_chapter_id });
    candidates.set(row.work_id, candidate);
  }
  return candidates;
}

// Compare in the same table and primary-key order as the immutable manifest.
// Shared work aggregates can depend on an excluded edition. Its remaining
// bindings and chapters still have to match the hosted rows exactly.
function retainedMaterial(rows, excluded, affectedWorks) {
  const hash = createHash("sha256");
  for (const { table, sourceId, workId, line } of rows) {
    if (excluded.has(sourceId) || (table === "works" && affectedWorks.has(workId))) continue;
    hash.update(line);
  }
  return hash.digest("hex");
}

function recordMaterial(rows) {
  return (table, row, line) => rows.push({ table, sourceId: row.source_id, workId: row.work_id, line });
}

export async function renewReadableCatalog(env, options, { redis, transport, attest, apply, plan }) {
  if (env.YOMIRRA_CATALOG_FRESHNESS_RENEWAL_CONFIRMED !== "yes" ||
      env.YOMIRRA_TURSO_CANDIDATE_READ_ONLY_CONFIRMED !== "yes" ||
      !Number.isSafeInteger(options?.readHeadroom) || options.readHeadroom < 1 ||
      !Number.isSafeInteger(options?.maxChecks) || options.maxChecks < 1) {
    throw new Error("Explicit scoped operator confirmation and bounded verification are required");
  }
  const slots = catalogSlots(env);
  const pointer = resolveCatalogPointerKey(env);
  if (!slots?.pointer || !pointer) {
    throw new Error("Dual-slot readable catalog configuration is required");
  }
  const activeSlot = selectCatalogSlot(slots, await redis.get(pointer));
  const targetSlot = resolveRenewalTargetSlot(slots, options);
  if (!activeSlot || !targetSlot?.namespace?.startsWith("yv3read_")) {
    throw new Error("Expected readable snapshot is not configured");
  }
  const isActive = activeSlot.snapshot === targetSlot.snapshot;
  const slotLabel = targetSlot.snapshot === slots.primary.snapshot ? "A" : "B";
  const upstream = transport ?? createDefaultHranaTransport({ originUrl: targetSlot.origin, readToken: targetSlot.token });

  if (Number.isFinite(options.minRemainingMs) && options.minRemainingMs > 0) {
    const [rawReceipt, manifestRes] = await Promise.all([
      redis.get(catalogFreshnessKey(targetSlot.snapshot)),
      upstream.execute([{
        sql: `SELECT snapshot_id, schema_version, created_at, source_sha256, provider, notes FROM "${targetSlot.namespace}coverage_manifest" ORDER BY created_at DESC, snapshot_id DESC LIMIT 1`,
      }], { write: false }),
    ]);
    const manifest = manifestRes[0]?.rows?.[0];
    validateRemoteManifest(manifest, targetSlot.snapshot, true);
    const now = Date.now();
    let verifiedAt = 0;
    if (typeof rawReceipt === "string" && rawReceipt.trim()) {
      try {
        const evidence = parseReadableCatalogEvidence(rawReceipt, {
          snapshot: targetSlot.snapshot, digest: manifest.source_sha256, createdAt: manifest.created_at, now,
        });
        // Retry degraded sources on the next scheduled run, even with TTL left.
        if (!evidence.scope) verifiedAt = evidence.verifiedAt;
      } catch {
        verifiedAt = 0;
      }
    } else {
      const createdMs = Date.parse(manifest.created_at);
      if (Number.isFinite(createdMs) && createdMs <= now && now - createdMs < MAX_CATALOG_FRESHNESS_MS) {
        verifiedAt = createdMs;
      }
    }
    if (verifiedAt > 0) {
      const expiresAt = verifiedAt + MAX_CATALOG_FRESHNESS_MS;
      const remainingMs = expiresAt - now;
      if (remainingMs >= options.minRemainingMs) {
        return {
          status: "READABLE_FRESHNESS_STILL_FRESH",
          slot: slotLabel,
          snapshot: targetSlot.snapshot,
          active: isActive,
          remainingMs,
          expiresAt: new Date(expiresAt).toISOString(),
        };
      }
    }
  }

  const hosted = [];
  const current = await verifyReadableSnapshot(targetSlot, options, upstream, {
    allowExpiredOriginal: true, onMaterialRow: recordMaterial(hosted),
  });
  const candidates = await loadRenewalTuples(targetSlot, options, upstream, current.sampled);
  const outages = new Map();
  let blocked = 0;
  const { readable: observed, failed, attempted, failures } = await collectReadableWorks(candidates.values(), {
    attest, maxChecks: options.maxChecks,
    onSourceOutage(sourceId, code) {
      outages.set(sourceId, code);
      blocked++;
    },
  });
  const incompleteEvidence = () => new Error(
    `Published reader evidence is incomplete (slot=${slotLabel}; attempted=${attempted}/${current.sampled}; failed=${failed}; outageFailures=${blocked}; failures=${JSON.stringify(failures)})`,
  );
  if (failed !== blocked || attempted !== current.sampled) throw incompleteEvidence();
  // One failed chapter disqualifies the whole source, including earlier successes.
  const readable = outages.size ? observed.map(entry => ({
    ...entry,
    bindings: entry.bindings.filter(binding => !outages.has(binding.sourceId)),
    chapters: entry.chapters.filter(chapter => !outages.has(chapter.sourceId)),
  })).filter(entry => entry.bindings.length) : observed;
  if (!readable.length) throw incompleteEvidence();
  const scope = outages.size ? {
    verifiedSources: [...new Set(readable.flatMap(entry => entry.bindings.map(binding => binding.sourceId)))].sort(),
    excludedSources: [...outages.keys()].sort(),
    worksCount: readable.length,
  } : undefined;
  const proposed = new DatabaseSync(":memory:");
  try {
    const rebuilt = [];
    const reobserved = await writeReadableSnapshot(proposed, readable, {
      apply, plan, onMaterialRow: scope ? recordMaterial(rebuilt) : undefined,
    });
    const affectedWorks = new Set(hosted.flatMap(({ table, sourceId, workId }) =>
      table === "source_bindings" && outages.has(sourceId) ? [workId] : []));
    const matches = scope
      ? retainedMaterial(hosted, outages, affectedWorks) === retainedMaterial(rebuilt, outages, affectedWorks)
      : reobserved.snapshot === current.snapshot;
    if (!matches) throw new Error("Reader material changed; stage a new snapshot");
  } finally {
    proposed.close();
  }
  const verifiedAt = readable.reduce((oldest, entry) => entry.chapters.reduce(
    (time, chapter) => Math.min(time, Date.parse(chapter.updatedAt)), oldest,
  ), Date.now());
  const { json, ttlMs } = encodeReadableCatalogFreshness({
    snapshot: current.snapshot, digest: current.digest, createdAt: current.createdAt, verifiedAt, scope,
  });
  const outcome = isActive
    ? await redis.eval(RENEW_READABLE_CATALOG_LUA, 2, pointer, catalogFreshnessKey(current.snapshot),
        current.snapshot, slots.primary.snapshot, current.digest, current.createdAt, String(verifiedAt), json, String(ttlMs))
    : await redis.eval(RENEW_INACTIVE_READABLE_CATALOG_LUA, 2, pointer, catalogFreshnessKey(current.snapshot),
        current.snapshot, slots.primary.snapshot, activeSlot.snapshot, current.digest, current.createdAt,
        String(verifiedAt), json, String(ttlMs));
  if (Number(outcome) !== 1) throw new Error("Readable freshness renewal conflicted");
  return {
    status: "READABLE_FRESHNESS_RENEWED",
    slot: slotLabel,
    snapshot: current.snapshot,
    active: isActive,
    verifiedAt: new Date(verifiedAt).toISOString(),
    checked: attempted,
    ...(scope ? { verifiedSources: scope.verifiedSources, degradedSources: Object.fromEntries(outages) } : {}),
  };
}

async function createRedisClientFromEnv(env) {
  const restUrl = String(env.UPSTASH_REDIS_REST_URL ?? "").trim();
  const restToken = String(env.UPSTASH_REDIS_REST_TOKEN ?? "").trim();
  const redisUrlRaw = String(env.REDIS_URL ?? "").trim();
  if (redisUrlRaw) {
    const url = new URL(redisUrlRaw);
    const isLoopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "::1";
    if ((url.protocol !== "rediss:" && !(url.protocol === "redis:" && isLoopback)) || !url.hostname) {
      throw new Error("TLS Redis credential or loopback Redis required");
    }
    const { default: Redis } = await import("ioredis");
    const client = new Redis(url.toString(), {
      lazyConnect: true, enableOfflineQueue: false, maxRetriesPerRequest: 0,
      autoResendUnfulfilledCommands: false, connectTimeout: 3000, commandTimeout: 3000, retryStrategy: () => null,
    });
    client.on("error", () => {});
    await client.connect();
    return {
      get: (key) => client.get(key),
      eval: (script, numKeys, ...args) => client.eval(script, numKeys, ...args),
      close: () => client.disconnect(),
    };
  }
  if (restUrl && restToken) {
    const parsed = new URL(restUrl);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw new Error("Invalid UPSTASH_REDIS_REST_URL");
    }
    const execRest = async (command) => {
      const res = await fetch(parsed.origin, {
        method: "POST",
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(8_000),
        headers: { Authorization: `Bearer ${restToken}`, "Content-Type": "application/json" },
        body: JSON.stringify(command),
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        throw new Error(`Upstash REST failed: HTTP_${res.status}`);
      }
      const data = await res.json();
      if (!data || typeof data !== "object" || data.error || !("result" in data)) {
        throw new Error(`Upstash REST command error: ${data?.error ?? "malformed"}`);
      }
      return data.result;
    };
    return {
      get: (key) => execRest(["GET", key]),
      eval: (script, numKeys, ...args) => execRest(["EVAL", script, String(numKeys), ...args.map(String)]),
      close: () => {},
    };
  }
  throw new Error("REDIS_URL or UPSTASH_REDIS_REST_URL/UPSTASH_REDIS_REST_TOKEN is required");
}

async function disconnectViteRedis(vite) {
  try {
    const mod = await vite.ssrLoadModule("/src/server/lib/cache/redis.ts");
    mod?.redis?.disconnect?.();
  } catch {
    // Ignore when redis module was not initialized.
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    renew: { type: "boolean", default: false },
    slot: { type: "string" },
    expected: { type: "string" },
    stage: { type: "string" },
    "read-headroom": { type: "string" },
    "min-remaining-hours": { type: "string" },
    cohort: { type: "string" },
    out: { type: "string" },
    "max-checks": { type: "string" },
  }, allowPositionals: false });
  if (values.renew) {
    const maxChecks = Number(values["max-checks"]);
    const readHeadroom = Number(values["read-headroom"] ?? 2000);
    const minRemainingHours = values["min-remaining-hours"] !== undefined ? Number(values["min-remaining-hours"]) : 0;
    if (!Number.isSafeInteger(maxChecks) || maxChecks < 1) throw new Error("Positive --max-checks is required for --renew");
    if (!Number.isFinite(minRemainingHours) || minRemainingHours < 0) throw new Error("Invalid --min-remaining-hours");
    const { createServer } = await import("vite");
    const vite = await createServer({
      configFile: false, appType: "custom",
      server: { middlewareMode: true, ws: false },
      optimizeDeps: { noDiscovery: true }, resolve: { alias: { "@": resolve("src") } },
    });
    const redis = await createRedisClientFromEnv(process.env);
    try {
      const { attestReadableChapter } = await vite.ssrLoadModule("/src/server/lib/catalog/attest-readable-chapter.ts");
      const { applyIncrementalSyncBatch, planIncrementalSync } = await vite.ssrLoadModule("/src/server/lib/catalog/incremental-sync.ts");
      const result = await renewReadableCatalog(process.env, {
        slot: values.slot,
        expected: values.expected,
        stage: values.stage,
        readHeadroom,
        maxChecks,
        ...(minRemainingHours > 0 ? { minRemainingMs: minRemainingHours * 60 * 60 * 1000 } : {}),
      }, {
        redis,
        attest: (target, signal) => attestReadableChapter(target, signal, { allowUnratedWhenSafeVerified: true }),
        apply: applyIncrementalSyncBatch,
        plan: planIncrementalSync,
      });
      console.log(JSON.stringify(result));
    } finally {
      redis.close();
      await disconnectViteRedis(vite);
      await vite.close();
    }
    return;
  }
  if (!values.cohort || !values.out) throw new Error("Required: --cohort <json> --out <new.sqlite> --max-checks <number>");
  if ((await stat(values.cohort)).size > MAX_COHORT_BYTES) throw new Error("Cohort exceeds the bounded input size");
  const cohort = JSON.parse((await readFile(values.cohort, "utf8")).replace(/^\uFEFF/, ""));
  if (!Array.isArray(cohort.syncCandidates)) throw new Error("Missing proposed source titles and chapters");
  if (!["sqlite", "none"].includes(cohort.canonicalLookupMode)) {
    throw new Error("Readable snapshots require offline SQLite identity resolution or source-native identities");
  }
  const output = resolve(values.out);
  const temporary = await mkdtemp(join(dirname(output), ".readable-catalog-"));
  const path = join(temporary, "catalog.sqlite");
  const { createServer } = await import("vite");
  const vite = await createServer({
    configFile: false, appType: "custom",
    server: { middlewareMode: true, ws: false },
    optimizeDeps: { noDiscovery: true }, resolve: { alias: { "@": resolve("src") } },
  });
  try {
    const { attestReadableChapter } = await vite.ssrLoadModule("/src/server/lib/catalog/attest-readable-chapter.ts");
    const { applyIncrementalSyncBatch, planIncrementalSync } = await vite.ssrLoadModule("/src/server/lib/catalog/incremental-sync.ts");
    const { readable, attempted, failed } = await collectReadableWorks(cohort.syncCandidates, {
      attest: (target, signal, candidate) => attestReadableChapter(target, signal, {
        allowUnratedWhenSafeVerified: candidate?.work?.provider === "mangabaka" && candidate?.work?.contentRating === "safe",
      }),
      maxChecks: Number(values["max-checks"]),
    });
    const db = new DatabaseSync(path);
    let counts;
    try {
      counts = await writeReadableSnapshot(db, readable, { apply: applyIncrementalSyncBatch, plan: planIncrementalSync });
    } finally {
      db.close();
    }
    await link(path, output);
    console.log(JSON.stringify({ ...counts, attempted, failed }));
  } finally {
    await disconnectViteRedis(vite);
    await vite.close();
    await rm(path, { force: true });
    await rmdir(temporary);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
