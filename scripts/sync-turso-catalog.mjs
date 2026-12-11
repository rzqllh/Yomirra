import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  computeAsciiCharMasks,
  serializeCatalogFlatFields,
  serializeCatalogSearchText,
} from "../src/server/lib/catalog/schema-v3.mjs";
import {
  CATALOG_POINTER_KEY,
  resolveCatalogPointerKey,
} from "../src/server/lib/metadata/catalog-slots.mjs";
import { normalizeTitle } from "../src/shared/lib/normalize-title.mjs";

const PRIMARY_ALLOWED_HOST_RE =
  /^yomirra-catalog-76aa8abcf1d9-557b061677e8(?:-[a-z0-9]+)?(?:\.[a-z0-9-]+)+\.turso\.io$/;
const STANDBY_ALLOWED_HOST_RE = /^yomirra-rzqllh(?:\.[a-z0-9-]+)+\.turso\.io$/;
const ALLOWED_NAMESPACE_RE = /^(?:yv3stage_[ab]_|yv3_[ab]_)$/;

function loadDotEnv() {
  const env = { ...process.env };
  const envPath = resolve(".env");
  if (existsSync(envPath)) {
    for (const rawLine of readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!(key in env) || !env[key]) {
        env[key] = val;
      }
    }
  }
  return env;
}

function decodeJwtAccess(token) {
  try {
    const parts = String(token ?? "").trim().split(".");
    if (parts.length !== 3) return null;
    return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")).a ?? null;
  } catch {
    return null;
  }
}

function encodeArg(value) {
  if (value === null || value === undefined) return { type: "null" };
  if (typeof value === "string") return { type: "text", value };
  if (Number.isSafeInteger(value)) return { type: "integer", value: String(value) };
  if (typeof value === "number" && Number.isFinite(value)) return { type: "float", value };
  throw new Error(`Unsupported SQL value: ${typeof value}`);
}

function decodeCell(cell) {
  if (!cell || cell.type === "null") return null;
  if (cell.type === "integer") return Number(cell.value);
  return cell.value ?? null;
}

export function createDefaultHranaTransport({ originUrl, writeToken, readToken }) {
  async function execute(specs, { write = false, maxRetries = 3, timeoutMs = 15_000 } = {}) {
    const token = write ? writeToken : readToken;
    const body = JSON.stringify({
      requests: [
        ...specs.map(({ sql, args = [] }) => ({
          type: "execute",
          stmt: { sql, args: args.map(encodeArg) },
        })),
        { type: "close" },
      ],
    });
    let lastErr;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const res = await fetch(new URL("/v2/pipeline", originUrl), {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body,
        });
        if (res.status === 429 || res.status >= 500) throw new Error(`HTTP_${res.status}`);
        if (!res.ok) {
          const err = new Error(`Turso HTTP ${res.status}`);
          err.statusCode = res.status;
          err.nonRetryable = true;
          throw err;
        }
        const json = await res.json();
        return specs.map((_, idx) => {
          const entry = json.results?.[idx];
          if (entry?.type !== "ok") {
            throw new Error(`Turso stmt ${idx} error: ${entry?.error?.code ?? "unknown"}`);
          }
          const r = entry.response.result;
          return {
            changes: r.affected_row_count ?? 0,
            rowsRead: Number.isFinite(r.rows_read) ? r.rows_read : 0,
            rowsWritten: Number.isFinite(r.rows_written) ? r.rows_written : 0,
            rows: r.rows.map((row) =>
              Object.fromEntries(row.map((cell, ci) => [r.cols[ci].name, decodeCell(cell)])),
            ),
          };
        });
      } catch (err) {
        lastErr = err;
        if (err?.nonRetryable || attempt === maxRetries) break;
        await new Promise((r) => setTimeout(r, 250 * (attempt + 1) ** 2));
      }
    }
    throw lastErr;
  }
  return { execute };
}

function tierWeight(candidate) {
  if (candidate.hasNewUpdate) return 1;
  if (candidate.isHot) return 2;
  return 3;
}

const RESTRICTED_RATING_RANK = {
  suggestive: 1,
  erotica: 2,
  pornographic: 3,
};

function restrictedRatingRankSql(column) {
  const ranks = Object.entries(RESTRICTED_RATING_RANK)
    .map(([rating, rank]) => `WHEN '${rating}' THEN ${rank}`)
    .join(" ");
  return `CASE lower(trim(${column})) ${ranks} ELSE 0 END`;
}

const RATING_TIGHTENS_SQL = `${restrictedRatingRankSql("excluded.content_rating")} > ${restrictedRatingRankSql("works.content_rating")}`;

/**
 * Monotonically tightens `content_rating` when a restricted rating arrives,
 * never weakening an existing stricter rating and never turning `safe` into `unknown`.
 */
export function resolveMonotonicContentRating(currentRating, incomingRating) {
  const current = typeof currentRating === "string" ? currentRating.trim().toLowerCase() : "";
  const incoming = typeof incomingRating === "string" ? incomingRating.trim().toLowerCase() : "";
  if (!current) {
    return incoming || "unknown";
  }
  const incomingRank = RESTRICTED_RATING_RANK[incoming] ?? 0;
  const currentRank = RESTRICTED_RATING_RANK[current] ?? 0;
  if (incomingRank > currentRank) {
    return incoming;
  }
  return current;
}

/**
 * Runs a bounded, resumable Q12 incremental catalog synchronization batch against a namespaced Turso v3 slot.
 */
export async function runIncrementalTursoSync({
  namespace,
  candidates = [],
  withdrawals = [],
  providerErrors = {},
  checkpointState = {},
  protectedSnapshots = [],
  maxWorksPerRun = 50,
  maxRowWritesPerRun = 15_000,
  transport,
  nowIso = new Date().toISOString(),
}) {
  assert(ALLOWED_NAMESPACE_RE.test(namespace), `Disallowed sync namespace: ${namespace}`);
  const ns = namespace;

  const protectedSnapshotSet = new Set(
    [...(protectedSnapshots ?? [])].map((s) => String(s ?? "").trim()).filter(Boolean),
  );
  const perSourceCheckpoints = { ...(checkpointState.sources ?? {}) };
  const skippedCompleted = [];
  const staleRejected = [];
  const conflictRejected = [];
  const withdrawalsApplied = [];
  const sourceStatus = {};

  // Record transient provider errors without modifying any existing verified binding.
  for (const [sid, errorCode] of Object.entries(providerErrors)) {
    sourceStatus[sid] = { ok: false, transientError: errorCode, existingBindingsPreserved: true };
    perSourceCheckpoints[sid] = {
      ...(perSourceCheckpoints[sid] ?? {}),
      lastFailureAt: nowIso,
      lastError: errorCode,
    };
  }

  // Q12 ordering: Tier 1 (latest update) -> Tier 2 (popular) -> Tier 3 (metadata/backfill), deterministic tie-break.
  const ordered = [...candidates].sort((a, b) => {
    const tDiff = tierWeight(a) - tierWeight(b);
    if (tDiff !== 0) return tDiff;
    const ua = String(a.work?.updatedAt ?? "");
    const ub = String(b.work?.updatedAt ?? "");
    if (ua !== ub) return ub.localeCompare(ua);
    return String(a.work?.workId ?? "").localeCompare(String(b.work?.workId ?? ""));
  });

  const priorProcessedKeys = new Set(Array.isArray(checkpointState.processedKeys) ? checkpointState.processedKeys : []);
  const currentRunProcessedKeys = new Set();
  let worksConsidered = 0;
  let worksApplied = 0;
  let totalChanges = 0;
  let observationChanges = 0;
  let totalRowsRead = 0;
  let totalRowsWritten = 0;
  let interruptedByBudget = false;

  const track = (resArray) => {
    for (const r of resArray) {
      totalChanges += r.changes ?? 0;
      totalRowsRead += r.rowsRead ?? 0;
      totalRowsWritten += r.rowsWritten ?? 0;
    }
  };

  // Read current active manifest so we strictly preserve canonical source_sha256/license/provider.
  const [manifestRes] = await transport.execute(
    [
      {
        sql: `SELECT snapshot_id, schema_version, created_at, source_sha256, license, provider, works_count, bindings_count, chapters_count, taxonomy_known_count, verified_synopsis_count, notes FROM "${ns}coverage_manifest" ORDER BY created_at DESC, snapshot_id DESC LIMIT 1`,
      },
    ],
    { write: false },
  );
  track([manifestRes]);
  const prevManifest = manifestRes.rows[0];
  assert(prevManifest && Number(prevManifest.schema_version) === 3, "Target slot must have a schema_version=3 manifest");
  if (protectedSnapshotSet.has(String(prevManifest.snapshot_id ?? "").trim())) {
    throw new Error(`Refusing incremental sync against active protected snapshot: ${prevManifest.snapshot_id}`);
  }
  if (prevManifest.notes === "readable-only-v1") {
    throw new Error("Refusing legacy sync against a published-readable snapshot or its rollback copy");
  }

  const trackedWorkStates = new Map();
  let worksDelta = 0;
  let taxonomyKnownDelta = 0;
  let verifiedSynopsisDelta = 0;

  for (const cand of ordered) {
    const work = cand.work;
    if (!work?.workId) continue;
    const itemKey = `${work.workId}@${work.updatedAt ?? ""}:${(cand.bindings ?? []).map((b) => `${b.sourceId}:${b.sourceMangaId}`).join(",")}`;
    if (priorProcessedKeys.has(itemKey) && checkpointState.resumeFromInterrupted === true) {
      skippedCompleted.push(work.workId);
      continue;
    }

    if (worksConsidered >= maxWorksPerRun || totalRowsWritten >= maxRowWritesPerRun) {
      interruptedByBudget = true;
      break;
    }
    worksConsidered += 1;

    const targetProvider = work.provider ?? "mangabaka";
    const bindings = cand.bindings ?? [];
    const readSpecs = [
      {
        sql: `SELECT work_id, provider, title, normalized_title, format, status, content_rating, aliases_json, authors_json, taxonomy_known, synopsis_verified, cover_url, popular_score, chapter_count, latest_chapter_num, latest_chapter_at, updated_at, snapshot_id FROM "${ns}works" WHERE work_id = ? LIMIT 1`,
        args: [work.workId],
      },
      {
        sql: `SELECT term_id FROM "${ns}work_taxonomy" WHERE work_id = ?`,
        args: [work.workId],
      },
    ];
    if (bindings.length > 0) {
      const pairPreds = bindings.map(() => "(b.source_id = ? AND b.source_manga_id = ?)").join(" OR ");
      readSpecs.push({
        sql: `SELECT b.source_id, b.source_manga_id, b.work_id, w.provider AS owner_provider, w.taxonomy_known AS owner_taxonomy_known, w.synopsis_verified AS owner_synopsis_verified, w.content_rating AS owner_content_rating
          FROM "${ns}source_bindings" b
          LEFT JOIN "${ns}works" w ON w.work_id = b.work_id
          WHERE ${pairPreds}`,
        args: bindings.flatMap((b) => [b.sourceId, b.sourceMangaId]),
      });
    }
    const readRes = await transport.execute(readSpecs, { write: false });
    track(readRes);
    const current = readRes[0].rows[0];
    const existingTermIds = new Set(readRes[1].rows.map((r) => r.term_id));
    const bindingRows = bindings.length > 0 ? (readRes[2]?.rows ?? []) : [];

    let hasBindingConflict = Boolean(current && current.provider !== targetProvider);
    const promotableOwners = new Map();
    if (!hasBindingConflict) {
      for (const own of bindingRows) {
        if (!own.work_id || own.work_id === work.workId) continue;
        const canPromoteSourceNative =
          targetProvider === "mangabaka" &&
          typeof own.owner_provider === "string" &&
          own.owner_provider !== "" &&
          own.owner_provider !== "mangabaka";
        if (!canPromoteSourceNative) {
          hasBindingConflict = true;
          break;
        }
        promotableOwners.set(own.work_id, {
          taxonomyKnown: own.owner_taxonomy_known === 1 ? 1 : 0,
          synopsisKnown: own.owner_synopsis_verified !== null && own.owner_synopsis_verified !== undefined ? 1 : 0,
          contentRating: own.owner_content_rating,
        });
      }
    }
    if (hasBindingConflict) {
      conflictRejected.push(work.workId);
      continue;
    }

    if (current) {
      const incomingUpd = String(work.updatedAt ?? "");
      const incomingCh = String(work.latestChapterAt ?? "");
      const curUpd = String(current.updated_at ?? "");
      const curCh = String(current.latest_chapter_at ?? "");
      if (incomingUpd && curUpd && incomingUpd < curUpd && (!incomingCh || (curCh && incomingCh <= curCh))) {
        staleRejected.push(work.workId);
        continue;
      }
    }

    const mergedAliases = current
      ? [...new Set([...JSON.parse(current.aliases_json || "[]"), ...(work.aliases ?? [])])].slice(0, 100)
      : [...new Set(work.aliases ?? [])].slice(0, 100);
    const mergedAuthors = current
      ? [...new Set([...JSON.parse(current.authors_json || "[]"), ...(work.authors ?? [])])].slice(0, 20)
      : [...new Set(work.authors ?? [])].slice(0, 20);
    const title = current?.provider === "mangabaka" ? current.title : work.title;
    const normTitle = normalizeTitle(title) || current?.normalized_title || title.toLowerCase();
    const searchJson = serializeCatalogSearchText(title, mergedAliases, mergedAuthors);
    const flat = serializeCatalogFlatFields(mergedAliases, mergedAuthors);
    const masks = computeAsciiCharMasks(title, mergedAliases, mergedAuthors);
    const format = current && current.format !== "unknown" ? current.format : (work.format ?? "unknown");
    const status = current && current.status !== "unknown" && !work.status ? current.status : (work.status ?? current?.status ?? "unknown");
    let contentRating = resolveMonotonicContentRating(current?.content_rating, work.contentRating);
    for (const owner of promotableOwners.values()) {
      contentRating = resolveMonotonicContentRating(contentRating, owner.contentRating);
    }
    const isNsfw = contentRating === "safe" ? 0 : 1;
    const synopsisVerified = current?.synopsis_verified ?? (work.verifiedFirstPartyDescription ? work.synopsisVerified ?? null : null);
    const anyPromotedTaxonomyKnown = [...promotableOwners.values()].some((m) => m.taxonomyKnown === 1);
    const taxonomyKnown = (current?.taxonomy_known === 1 || Boolean(work.taxonomyKnown) || anyPromotedTaxonomyKnown) ? 1 : 0;
    const latestAt =
      current?.latest_chapter_at && (!work.latestChapterAt || current.latest_chapter_at > work.latestChapterAt)
        ? current.latest_chapter_at
        : (work.latestChapterAt ?? current?.latest_chapter_at ?? null);
    const latestNum = work.latestChapterNum ?? current?.latest_chapter_num ?? null;
    const coverUrl = current?.cover_url || work.coverUrl || null;
    const popularScore = current?.popular_score ?? work.popularScore ?? 0;
    const chapterCount = Math.max(current?.chapter_count ?? 0, (cand.chapters ?? []).length, work.chapterCount ?? 0);
    const updatedAt = work.updatedAt ?? current?.updated_at ?? nowIso;
    const workSnap = current?.snapshot_id ?? prevManifest.snapshot_id;

    const writeSpecs = [
      {
        sql: `INSERT INTO "${ns}works" (
          work_id, provider, external_id, title, normalized_title, search_text_json,
          norm_aliases_flat, norm_authors_flat, ascii_char_mask, exact_1char_mask,
          aliases_json, authors_json, format, status,
          content_rating, is_nsfw, synopsis_verified, cover_url, popular_score,
          chapter_count, latest_chapter_num, latest_chapter_at, taxonomy_known, updated_at, snapshot_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(work_id) DO UPDATE SET
          provider = excluded.provider,
          title = excluded.title,
          normalized_title = excluded.normalized_title,
          search_text_json = excluded.search_text_json,
          norm_aliases_flat = excluded.norm_aliases_flat,
          norm_authors_flat = excluded.norm_authors_flat,
          ascii_char_mask = excluded.ascii_char_mask,
          exact_1char_mask = excluded.exact_1char_mask,
          aliases_json = excluded.aliases_json,
          authors_json = excluded.authors_json,
          format = excluded.format,
          status = excluded.status,
          content_rating = CASE WHEN ${RATING_TIGHTENS_SQL} THEN excluded.content_rating ELSE works.content_rating END,
          is_nsfw = MAX(works.is_nsfw, excluded.is_nsfw),
          cover_url = excluded.cover_url,
          popular_score = excluded.popular_score,
          chapter_count = excluded.chapter_count,
          latest_chapter_num = excluded.latest_chapter_num,
          latest_chapter_at = excluded.latest_chapter_at,
          taxonomy_known = excluded.taxonomy_known,
          updated_at = MAX(works.updated_at, excluded.updated_at)
        WHERE
          works.title IS NOT excluded.title OR
          works.norm_aliases_flat IS NOT excluded.norm_aliases_flat OR
          works.norm_authors_flat IS NOT excluded.norm_authors_flat OR
          works.ascii_char_mask IS NOT excluded.ascii_char_mask OR
          works.exact_1char_mask IS NOT excluded.exact_1char_mask OR
          works.aliases_json IS NOT excluded.aliases_json OR
          works.authors_json IS NOT excluded.authors_json OR
          works.format IS NOT excluded.format OR
          works.status IS NOT excluded.status OR
          (${RATING_TIGHTENS_SQL}) OR
          works.is_nsfw < excluded.is_nsfw OR
          works.cover_url IS NOT excluded.cover_url OR
          works.popular_score IS NOT excluded.popular_score OR
          works.chapter_count IS NOT excluded.chapter_count OR
          works.latest_chapter_num IS NOT excluded.latest_chapter_num OR
          works.latest_chapter_at IS NOT excluded.latest_chapter_at OR
          works.taxonomy_known IS NOT excluded.taxonomy_known`.replace(/\bworks\./g, `${ns}works.`),
        args: [
          work.workId,
          work.provider ?? "mangabaka",
          work.externalId ?? null,
          title,
          normTitle,
          searchJson,
          flat.normAliasesFlat,
          flat.normAuthorsFlat,
          masks.asciiCharMask,
          masks.exact1CharMask,
          JSON.stringify(mergedAliases),
          JSON.stringify(mergedAuthors),
          format,
          status,
          contentRating,
          isNsfw,
          synopsisVerified,
          coverUrl,
          popularScore,
          chapterCount,
          latestNum,
          latestAt,
          taxonomyKnown,
          updatedAt,
          workSnap,
        ],
      },
    ];

    for (const term of cand.taxonomyTerms ?? []) {
      writeSpecs.push({
        sql: `INSERT INTO "${ns}taxonomy_terms" (term_id, label, category, aliases_json)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(term_id) DO UPDATE SET label=excluded.label, category=excluded.category
          WHERE label IS NOT excluded.label OR category IS NOT excluded.category`,
        args: [term.termId, term.label, term.category, JSON.stringify(term.aliases ?? [])],
      });
      if (!existingTermIds.has(term.termId)) {
        writeSpecs.push({
          sql: `INSERT INTO "${ns}work_taxonomy" (work_id, term_id, source_provenance) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`,
          args: [work.workId, term.termId, term.sourceProvenance ?? "canonical"],
        });
      }
    }

    for (const b of cand.bindings ?? []) {
      const bindingId = b.bindingId ?? `${b.sourceId}:${b.sourceMangaId}`;
      writeSpecs.push({
        sql: `INSERT INTO "${ns}source_bindings" (binding_id, work_id, source_id, source_manga_id, confidence, title_match_score, last_synced_at, is_available)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(source_id, source_manga_id) DO UPDATE SET work_id=excluded.work_id, confidence=excluded.confidence, title_match_score=excluded.title_match_score, last_synced_at=excluded.last_synced_at, is_available=excluded.is_available
          WHERE work_id IS NOT excluded.work_id OR confidence IS NOT excluded.confidence OR title_match_score IS NOT excluded.title_match_score OR is_available IS NOT excluded.is_available`,
        args: [bindingId, work.workId, b.sourceId, b.sourceMangaId, b.confidence, b.titleMatchScore ?? 0, b.lastSyncedAt ?? updatedAt, b.isAvailable === false ? 0 : 1],
      });
      perSourceCheckpoints[b.sourceId] = {
        ...(perSourceCheckpoints[b.sourceId] ?? {}),
        lastSuccessAt: nowIso,
        lastWorkId: work.workId,
      };
    }

    for (const ch of cand.chapters ?? []) {
      const chapterPk = ch.chapterPk ?? `${ch.sourceId}:${work.workId}:${ch.sourceChapterId}`;
      writeSpecs.push({
        sql: `INSERT INTO "${ns}chapters" (chapter_pk, work_id, source_id, source_chapter_id, chapter_number, chapter_label, language, published_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(chapter_pk) DO UPDATE SET chapter_number=excluded.chapter_number, chapter_label=excluded.chapter_label, published_at=excluded.published_at, updated_at=excluded.updated_at
          WHERE chapter_number IS NOT excluded.chapter_number OR chapter_label IS NOT excluded.chapter_label OR published_at IS NOT excluded.published_at`,
        args: [chapterPk, work.workId, ch.sourceId, ch.sourceChapterId, ch.chapterNumber ?? null, ch.chapterLabel ?? null, ch.language ?? "en", ch.publishedAt ?? null, ch.updatedAt ?? updatedAt],
      });
    }

    const cleanupIndexes = [];
    for (const [oldWorkId, ownerMeta] of promotableOwners.entries()) {
      writeSpecs.push(
        {
          sql: `INSERT OR IGNORE INTO "${ns}work_taxonomy" (work_id, term_id, source_provenance)
            SELECT ?, term_id, source_provenance FROM "${ns}work_taxonomy" WHERE work_id = ?`,
          args: [work.workId, oldWorkId],
        },
        {
          sql: `UPDATE "${ns}chapters" SET work_id = ?
            WHERE work_id = ? AND NOT EXISTS (
              SELECT 1 FROM "${ns}chapters" c2
              WHERE c2.work_id = ? AND c2.source_id = "${ns}chapters".source_id AND c2.source_chapter_id = "${ns}chapters".source_chapter_id
            )`,
          args: [work.workId, oldWorkId, work.workId],
        },
      );
      cleanupIndexes.push({
        idx: writeSpecs.length,
        oldWorkId,
        ownerMeta,
      });
      writeSpecs.push({
        sql: `DELETE FROM "${ns}works"
          WHERE work_id = ? AND provider != 'mangabaka'
            AND NOT EXISTS (SELECT 1 FROM "${ns}source_bindings" b WHERE b.work_id = ?)`,
        args: [oldWorkId, oldWorkId],
      });
    }

    if (!trackedWorkStates.has(work.workId)) {
      trackedWorkStates.set(work.workId, {
        exists: Boolean(current),
        taxonomyKnown: current?.taxonomy_known === 1 ? 1 : 0,
        synopsisKnown: current?.synopsis_verified !== null && current?.synopsis_verified !== undefined ? 1 : 0,
      });
    }

    // The work timestamp is the durable observation watermark. Binding and
    // chapter timestamps are visible to readers, so identical material keeps
    // those values and the public snapshot identity stable.
    const watermarkIndex = writeSpecs.length;
    if (current && updatedAt > current.updated_at) {
      writeSpecs.push({
        sql: `UPDATE "${ns}works" SET updated_at = ? WHERE work_id = ? AND updated_at < ?`,
        args: [updatedAt, work.workId, updatedAt],
      });
    }
    const writeRes = await transport.execute(writeSpecs, { write: true });
    track(writeRes);
    observationChanges += writeRes[watermarkIndex]?.changes ?? 0;
    if ((writeRes[0]?.changes ?? 0) > 0) {
      const prev = trackedWorkStates.get(work.workId);
      const nextSyn = synopsisVerified !== null && synopsisVerified !== undefined ? 1 : 0;
      if (!prev.exists) {
        worksDelta += 1;
      }
      taxonomyKnownDelta += taxonomyKnown - prev.taxonomyKnown;
      verifiedSynopsisDelta += nextSyn - prev.synopsisKnown;
      trackedWorkStates.set(work.workId, {
        exists: true,
        taxonomyKnown,
        synopsisKnown: nextSyn,
      });
    }
    for (const c of cleanupIndexes) {
      if ((writeRes[c.idx]?.changes ?? 0) > 0) {
        worksDelta -= 1;
        taxonomyKnownDelta -= c.ownerMeta.taxonomyKnown;
        verifiedSynopsisDelta -= c.ownerMeta.synopsisKnown;
        trackedWorkStates.set(c.oldWorkId, { exists: false, taxonomyKnown: 0, synopsisKnown: 0 });
      }
    }
    worksApplied += 1;
    currentRunProcessedKeys.add(itemKey);
  }

  // Verified deletions/withdrawals (explicit 404/gone only, never transient errors!).
  for (const w of withdrawals) {
    if (!w?.sourceId || !w?.sourceMangaId || w.verifiedWithdrawn !== true) continue;
    const wRes = await transport.execute(
      [
        {
          sql: `UPDATE "${ns}source_bindings" SET is_available = 0, last_synced_at = ? WHERE source_id = ? AND source_manga_id = ? AND is_available <> 0`,
          args: [nowIso, w.sourceId, w.sourceMangaId],
        },
      ],
      { write: true },
    );
    track(wRes);
    if ((wRes[0].changes ?? 0) > 0) {
      withdrawalsApplied.push(`${w.sourceId}:${w.sourceMangaId}`);
    }
  }

  // Observation-only writes must not invalidate reader-facing catalog data.
  const materialChanges = totalChanges - observationChanges;
  let nextSnapshotId = prevManifest.snapshot_id;
  if (materialChanges > 0) {
    const hasPrevWorkCounts =
      Number.isSafeInteger(prevManifest.works_count) &&
      Number.isSafeInteger(prevManifest.taxonomy_known_count) &&
      Number.isSafeInteger(prevManifest.verified_synopsis_count);
    const [countRes] = await transport.execute(
      [
        {
          sql: hasPrevWorkCounts
            ? `SELECT
                (SELECT COUNT(*) FROM "${ns}source_bindings") AS bindings_count,
                (SELECT COUNT(*) FROM "${ns}chapters") AS chapters_count`
            : `SELECT
                (SELECT COUNT(*) FROM "${ns}works") AS works_count,
                (SELECT COUNT(*) FROM "${ns}source_bindings") AS bindings_count,
                (SELECT COUNT(*) FROM "${ns}chapters") AS chapters_count,
                (SELECT COUNT(*) FROM "${ns}works" WHERE taxonomy_known = 1) AS taxonomy_known_count,
                (SELECT COUNT(*) FROM "${ns}works" WHERE synopsis_verified IS NOT NULL) AS verified_synopsis_count`,
        },
      ],
      { write: false },
    );
    track([countRes]);
    const c = countRes.rows[0];
    const nextWorksCount = hasPrevWorkCounts ? Number(prevManifest.works_count) + worksDelta : Number(c.works_count);
    const nextTaxonomyKnownCount = hasPrevWorkCounts
      ? Number(prevManifest.taxonomy_known_count) + taxonomyKnownDelta
      : Number(c.taxonomy_known_count);
    const nextVerifiedSynopsisCount = hasPrevWorkCounts
      ? Number(prevManifest.verified_synopsis_count) + verifiedSynopsisDelta
      : Number(c.verified_synopsis_count);
    nextSnapshotId = createHash("sha256")
      .update(JSON.stringify([prevManifest.snapshot_id, materialChanges, nowIso]))
      .digest("hex");
    const [mRes] = await transport.execute(
      [
        {
          sql: `INSERT INTO "${ns}coverage_manifest" (
            snapshot_id, schema_version, created_at, source_sha256, license, provider,
            works_count, bindings_count, chapters_count, taxonomy_known_count, verified_synopsis_count, notes
          ) VALUES (?, 3, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          args: [
            nextSnapshotId,
            nowIso,
            prevManifest.source_sha256,
            prevManifest.license,
            prevManifest.provider,
            nextWorksCount,
            Number(c.bindings_count),
            Number(c.chapters_count),
            nextTaxonomyKnownCount,
            nextVerifiedSynopsisCount,
            "Updated via hosted incremental sync",
          ],
        },
      ],
      { write: true },
    );
    track([mRes]);
  }

  return {
    status: materialChanges === 0 && !interruptedByBudget ? "UNCHANGED" : interruptedByBudget ? "PARTIAL_BUDGET_REACHED" : "SYNCED",
    namespace: ns,
    previousSnapshotId: prevManifest.snapshot_id,
    snapshotId: nextSnapshotId,
    sourceSha256Preserved: prevManifest.source_sha256,
    worksConsidered,
    worksApplied,
    skippedCompleted,
    staleRejected,
    conflictRejected,
    withdrawalsApplied,
    providerErrors: sourceStatus,
    totalChanges,
    observationChanges,
    totalRowsRead,
    totalRowsWritten,
    interruptedByBudget,
    checkpoint: {
      resumeFromInterrupted: interruptedByBudget,
      processedKeys: interruptedByBudget
        ? [...new Set([...priorProcessedKeys, ...currentRunProcessedKeys])]
        : [...currentRunProcessedKeys],
      sources: perSourceCheckpoints,
    },
  };
}

export async function readProtectedSnapshotsFromUpstash({
  env = process.env,
  fetchImpl = fetch,
} = {}) {
  const restUrl = String(env.UPSTASH_REDIS_REST_URL ?? "").trim();
  const restToken = String(env.UPSTASH_REDIS_REST_TOKEN ?? "").trim();
  if (!restUrl || !restToken) {
    throw new Error("Active-pointer protection requires UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN");
  }
  const parsedUrl = new URL(restUrl);
  if (parsedUrl.protocol !== "https:" || parsedUrl.username || parsedUrl.password || parsedUrl.search || parsedUrl.hash) {
    throw new Error("Invalid UPSTASH_REDIS_REST_URL");
  }

  const keys = [CATALOG_POINTER_KEY];
  if (env.YOMIRRA_CATALOG_POINTER_KEY !== undefined && String(env.YOMIRRA_CATALOG_POINTER_KEY).trim() !== "") {
    const customKey = resolveCatalogPointerKey(env);
    if (!customKey) {
      throw new Error("Invalid YOMIRRA_CATALOG_POINTER_KEY");
    }
    if (!keys.includes(customKey)) {
      keys.push(customKey);
    }
  }

  const snapshots = new Set();
  for (const key of keys) {
    const res = await fetchImpl(new URL(`/get/${encodeURIComponent(key)}`, parsedUrl.origin), {
      method: "GET",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
      headers: {
        Authorization: `Bearer ${restToken}`,
        Accept: "application/json",
      },
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(`Upstash active-pointer read failed: HTTP_${res.status}`);
    }
    const payload = await res.json();
    if (!payload || typeof payload !== "object" || payload.error || !("result" in payload)) {
      throw new Error("Malformed Upstash active-pointer response");
    }
    if (payload.result === null || payload.result === undefined) continue;
    if (typeof payload.result !== "string") {
      throw new Error("Unexpected Upstash active-pointer value type");
    }
    const snap = payload.result.trim();
    if (snap) snapshots.add(snap);
  }
  return [...snapshots];
}

export function inferTursoSlotFromNamespace(namespace) {
  const cleanNs = String(namespace ?? "").trim();
  if (!ALLOWED_NAMESPACE_RE.test(cleanNs)) {
    throw new Error(`Disallowed namespace: ${cleanNs}`);
  }
  return cleanNs.endsWith("_b_") ? "standby" : "primary";
}

export function resolveAllowedTursoOrigin(rawUrl, slot = "primary") {
  const originUrl = new URL(String(rawUrl ?? "").replace(/^(?:libsql|turso):\/\//, "https://"));
  const matchesHost =
    slot === "standby"
      ? STANDBY_ALLOWED_HOST_RE.test(originUrl.hostname)
      : slot === "any"
        ? PRIMARY_ALLOWED_HOST_RE.test(originUrl.hostname) || STANDBY_ALLOWED_HOST_RE.test(originUrl.hostname)
        : PRIMARY_ALLOWED_HOST_RE.test(originUrl.hostname);
  if (
    originUrl.protocol !== "https:" ||
    originUrl.username ||
    originUrl.password ||
    originUrl.port ||
    originUrl.search ||
    originUrl.hash ||
    originUrl.pathname !== "/" ||
    !matchesHost
  ) {
    throw new Error("Unauthorized Turso origin");
  }
  return originUrl;
}

export function resolveTursoSlotCredentialsFromEnv({
  namespace,
  env = loadDotEnv(),
  requireWrite = false,
  requireDistinctFromOtherSlot = true,
  allowMissingUrl = false,
} = {}) {
  const cleanNs = String(namespace ?? "").trim();
  const slot = inferTursoSlotFromNamespace(cleanNs);
  const isStandby = slot === "standby";

  const rawUrl = String(
    (isStandby
      ? env.YOMIRRA_TURSO_STANDBY_URL
      : env.YOMIRRA_TURSO_URL || env.YOMIRRA_TURSO_STAGING_URL) ?? "",
  ).trim();
  if (!rawUrl) {
    if (allowMissingUrl) return null;
    throw new Error(`Missing Turso ${slot} URL for namespace ${cleanNs}`);
  }

  const readToken = String(
    (isStandby
      ? env.YOMIRRA_TURSO_STANDBY_READ_TOKEN
      : env.YOMIRRA_TURSO_READ_TOKEN || env.YOMIRRA_TURSO_STAGING_READ_TOKEN) ?? "",
  ).trim();
  if (decodeJwtAccess(readToken) !== "ro") {
    throw new Error(`Turso ${slot} read access requires a read-only (ro) token`);
  }

  let writeToken = "";
  if (requireWrite) {
    writeToken = String(
      (isStandby
        ? env.YOMIRRA_TURSO_STANDBY_WRITE_TOKEN
        : env.YOMIRRA_TURSO_WRITE_TOKEN || env.YOMIRRA_TURSO_STAGING_WRITE_TOKEN) ?? "",
    ).trim();
    if (decodeJwtAccess(writeToken) !== "rw") {
      throw new Error(`Turso ${slot} sync requires a read-write (rw) token`);
    }
    assert.notEqual(writeToken, readToken, "Write and read tokens must be distinct credentials");
  }

  if (requireDistinctFromOtherSlot) {
    const oppositeRawUrl = String(
      (isStandby
        ? env.YOMIRRA_TURSO_URL || env.YOMIRRA_TURSO_STAGING_URL
        : env.YOMIRRA_TURSO_STANDBY_URL) ?? "",
    ).trim();
    if (oppositeRawUrl) {
      const normalizedSelf = new URL(rawUrl.replace(/^(?:libsql|turso):\/\//, "https://")).origin;
      const normalizedOpposite = new URL(oppositeRawUrl.replace(/^(?:libsql|turso):\/\//, "https://")).origin;
      assert.notEqual(normalizedSelf, normalizedOpposite, "Primary and standby Turso origins must be distinct");
    }
    const oppositeReadToken = String(
      (isStandby
        ? env.YOMIRRA_TURSO_READ_TOKEN || env.YOMIRRA_TURSO_STAGING_READ_TOKEN
        : env.YOMIRRA_TURSO_STANDBY_READ_TOKEN) ?? "",
    ).trim();
    if (oppositeReadToken) {
      assert.notEqual(readToken, oppositeReadToken, "Primary and standby read tokens must be distinct credentials");
    }
    if (writeToken) {
      const oppositeWriteToken = String(
        (isStandby
          ? env.YOMIRRA_TURSO_WRITE_TOKEN || env.YOMIRRA_TURSO_STAGING_WRITE_TOKEN
          : env.YOMIRRA_TURSO_STANDBY_WRITE_TOKEN) ?? "",
      ).trim();
      if (oppositeWriteToken) {
        assert.notEqual(writeToken, oppositeWriteToken, "Primary and standby write tokens must be distinct credentials");
      }
    }
  }

  const originUrl = resolveAllowedTursoOrigin(rawUrl, slot);
  return {
    namespace: cleanNs,
    slot,
    originUrl,
    readToken,
    writeToken,
  };
}

export function createReadOnlyTursoTransportFromEnv({
  namespace,
  env = loadDotEnv(),
} = {}) {
  const creds = resolveTursoSlotCredentialsFromEnv({
    namespace,
    env,
    requireWrite: false,
    requireDistinctFromOtherSlot: true,
    allowMissingUrl: true,
  });
  if (!creds) return null;
  const transport = createDefaultHranaTransport({
    originUrl: creds.originUrl,
    writeToken: "",
    readToken: creds.readToken,
  });
  return {
    namespace: creds.namespace,
    slot: creds.slot,
    host: creds.originUrl.hostname,
    execute: (specs) => transport.execute(specs, { write: false }),
  };
}

export async function isolateCollector(sourceId, transport, fn) {
  try {
    return await fn();
  } catch (err) {
    return {
      sourceId,
      transport,
      observedAt: new Date().toISOString(),
      sampledTarget: 0,
      items: [],
      providerError: err instanceof Error ? err.message : String(err ?? "UPSTREAM_UNAVAILABLE"),
    };
  }
}

export async function resolveStandbySyncNamespace({
  requestedNamespace = "auto",
  candidateNamespaces = ["yv3stage_b_", "yv3stage_a_"],
  transport,
  transportsByNamespace,
  protectedSnapshots = [],
} = {}) {
  assert(
    Array.isArray(candidateNamespaces) && candidateNamespaces.length > 0,
    "candidateNamespaces must be a non-empty array",
  );
  for (const ns of candidateNamespaces) {
    assert(
      typeof ns === "string" && ALLOWED_NAMESPACE_RE.test(ns),
      `Disallowed candidate sync namespace: ${ns}`,
    );
  }

  const cleanRequested = String(requestedNamespace ?? "auto").trim();
  if (cleanRequested !== "auto") {
    assert(ALLOWED_NAMESPACE_RE.test(cleanRequested), `Disallowed sync namespace: ${cleanRequested}`);
    return {
      namespace: cleanRequested,
      autoSelected: false,
      slotSnapshots: {},
    };
  }

  const protectedSnapshotSet = new Set(
    [...(protectedSnapshots ?? [])].map((s) => String(s ?? "").trim()).filter(Boolean),
  );
  const slotSnapshots = {};
  for (const ns of candidateNamespaces) {
    const nsTransport = transportsByNamespace?.[ns] ?? transport;
    assert(
      nsTransport && typeof nsTransport.execute === "function",
      "Auto namespace resolution requires a read-only transport",
    );
    const [res] = await nsTransport.execute(
      [
        {
          sql: `SELECT snapshot_id, created_at FROM "${ns}coverage_manifest" ORDER BY created_at DESC, snapshot_id DESC LIMIT 1`,
        },
      ],
      { write: false },
    );
    const rawSnap = res?.rows?.[0]?.snapshot_id;
    slotSnapshots[ns] = typeof rawSnap === "string" && rawSnap.trim() ? rawSnap.trim() : null;
  }

  let selectedNamespace = null;
  for (const ns of candidateNamespaces) {
    const snap = slotSnapshots[ns];
    if (snap && !protectedSnapshotSet.has(snap)) {
      selectedNamespace = ns;
      break;
    }
  }
  if (!selectedNamespace) {
    throw new Error("All candidate staging namespaces are currently protected/active; refusing incremental sync");
  }

  return {
    namespace: selectedNamespace,
    autoSelected: true,
    slotSnapshots,
  };
}

async function runCli() {
  const { values } = parseArgs({
    options: {
      namespace: { type: "string", default: "auto" },
      cohort: { type: "string", default: "artifacts/assessment-2026-12-01/evidence/final-multi-source-cohort.json" },
      checkpoint: { type: "string" },
      "protect-active-snapshot": { type: "string", multiple: true, default: [] },
      "protect-active-pointer": { type: "boolean", default: false },
      "resolve-target-namespace": { type: "boolean", default: false },
      "max-works": { type: "string", default: "120" },
      "max-row-writes": { type: "string", default: "15000" },
      out: { type: "string" },
    },
  });

  const requestedNamespace = values.namespace.trim();
  assert(
    requestedNamespace === "auto" || ALLOWED_NAMESPACE_RE.test(requestedNamespace),
    `Disallowed namespace: ${requestedNamespace}`,
  );
  const resolveOnly = values["resolve-target-namespace"] === true;

  const env = loadDotEnv();
  const protectedSnapshots = new Set(
    (values["protect-active-snapshot"] ?? []).map((s) => String(s).trim()).filter(Boolean),
  );
  if (values["protect-active-pointer"]) {
    for (const snap of await readProtectedSnapshotsFromUpstash({ env })) {
      protectedSnapshots.add(snap);
    }
  }

  let resolution;
  if (requestedNamespace === "auto") {
    const primaryCreds = resolveTursoSlotCredentialsFromEnv({
      namespace: "yv3stage_a_",
      env,
      requireWrite: false,
      requireDistinctFromOtherSlot: true,
    });
    const standbyCreds = resolveTursoSlotCredentialsFromEnv({
      namespace: "yv3stage_b_",
      env,
      requireWrite: false,
      requireDistinctFromOtherSlot: true,
    });
    const transportsByNamespace = {
      yv3stage_a_: createDefaultHranaTransport({
        originUrl: primaryCreds.originUrl,
        writeToken: "",
        readToken: primaryCreds.readToken,
      }),
      yv3stage_b_: createDefaultHranaTransport({
        originUrl: standbyCreds.originUrl,
        writeToken: "",
        readToken: standbyCreds.readToken,
      }),
    };
    resolution = await resolveStandbySyncNamespace({
      requestedNamespace,
      transportsByNamespace,
      protectedSnapshots: [...protectedSnapshots],
    });
  } else {
    resolution = await resolveStandbySyncNamespace({
      requestedNamespace,
      protectedSnapshots: [...protectedSnapshots],
    });
  }

  const namespace = resolution.namespace;
  assert(ALLOWED_NAMESPACE_RE.test(namespace), `Disallowed namespace: ${namespace}`);
  const targetCreds = resolveTursoSlotCredentialsFromEnv({
    namespace,
    env,
    requireWrite: !resolveOnly,
    requireDistinctFromOtherSlot: true,
  });

  if (resolveOnly) {
    console.log(
      JSON.stringify(
        {
          namespace: resolution.namespace,
          slot: targetCreds.slot,
          targetHost: targetCreds.originUrl.hostname,
          autoSelected: resolution.autoSelected,
          slotSnapshots: resolution.slotSnapshots,
          distinctOrigins: true,
          protectedSnapshotsCount: protectedSnapshots.size,
        },
        null,
        2,
      ),
    );
    return;
  }

  const transport = createDefaultHranaTransport({
    originUrl: targetCreds.originUrl,
    writeToken: targetCreds.writeToken,
    readToken: targetCreds.readToken,
  });
  const cohort = JSON.parse((await readFile(resolve(values.cohort), "utf8")).replace(/^\uFEFF/, ""));
  const cpPath = resolve(values.checkpoint ?? `scratch/sync-checkpoint-${targetCreds.slot}-${namespace.slice(0, -1)}.json`);
  const checkpointState = existsSync(cpPath) ? JSON.parse(await readFile(cpPath, "utf8")) : {};

  const result = await runIncrementalTursoSync({
    namespace,
    candidates: Array.isArray(cohort.syncCandidates) ? cohort.syncCandidates : [],
    providerErrors: cohort.providerErrors && typeof cohort.providerErrors === "object" ? cohort.providerErrors : {},
    checkpointState,
    protectedSnapshots: [...protectedSnapshots],
    maxWorksPerRun: Number(values["max-works"]),
    maxRowWritesPerRun: Number(values["max-row-writes"]),
    transport,
  });

  const cliReport = {
    ...result,
    targetSlot: targetCreds.slot,
    targetHost: targetCreds.originUrl.hostname,
  };

  await mkdir(dirname(cpPath), { recursive: true });
  await writeFile(cpPath, `${JSON.stringify(result.checkpoint, null, 2)}\n`);
  if (values.out) {
    await mkdir(dirname(resolve(values.out)), { recursive: true });
    await writeFile(resolve(values.out), `${JSON.stringify(cliReport, null, 2)}\n`);
  }
  console.log(JSON.stringify(cliReport, null, 2));
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop() || "")) {
  runCli().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
