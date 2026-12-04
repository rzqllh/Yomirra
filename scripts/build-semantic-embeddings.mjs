import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { pipeline } from "@huggingface/transformers";

const MODEL_ID = "Xenova/multilingual-e5-small";
const MODEL_LICENSE = "MIT (weights) / Apache-2.0 (@huggingface/transformers)";
const DIMS = 384;

function l2Normalize(vec) {
  const out = new Float32Array(vec.length);
  let sumSq = 0;
  for (let i = 0; i < vec.length; i += 1) {
    sumSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(sumSq);
  if (norm <= 0) return out;
  for (let i = 0; i < vec.length; i += 1) {
    out[i] = vec[i] / norm;
  }
  return out;
}

function quantizeUnitVectorInt8(vec) {
  const normVec = l2Normalize(vec);
  const out = new Int8Array(normVec.length);
  for (let i = 0; i < normVec.length; i += 1) {
    out[i] = Math.max(-127, Math.min(127, Math.round(normVec[i] * 127)));
  }
  return out;
}

function parseJsonArray(raw) {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((v) => typeof v === "string" && v.trim()).map((v) => v.trim())
      : [];
  } catch {
    return [];
  }
}

export function buildVerifiedPassageText(row, genres = []) {
  const aliases = parseJsonArray(row.aliases_json).filter((a) => a !== row.title).slice(0, 3);
  const authors = parseJsonArray(row.authors_json).slice(0, 2);
  const fmt = row.format && row.format !== "unknown" ? row.format : "comic";
  const st = row.status && row.status !== "unknown" ? `${row.status} ` : "";
  const genrePart =
    row.taxonomy_known === 1 && genres.length > 0 ? ` Genres and themes: ${genres.join(", ")}.` : "";
  const aliasPart = aliases.length > 0 ? ` Also known as: ${aliases.join(", ")}.` : "";
  const authorPart = authors.length > 0 ? ` By ${authors.join(", ")}.` : "";
  const synPart =
    typeof row.synopsis_verified === "string" && row.synopsis_verified.trim()
      ? ` ${row.synopsis_verified.trim()}`
      : "";
  return `passage: ${row.title} (${st}${fmt} comic).${genrePart}${aliasPart}${authorPart}${synPart}`;
}

async function main() {
  const { values } = parseArgs({
    options: {
      db: { type: "string", default: "scratch/slot-b.sqlite" },
      "out-bin": { type: "string", default: "data/semantic/embeddings-v1.bin" },
      "out-meta": { type: "string", default: "data/semantic/embeddings-v1.json" },
      limit: { type: "string", default: "1500" },
    },
  });

  const dbPath = resolve(values.db);
  const limit = Math.max(100, Math.min(5000, Number(values.limit)));
  const db = new DatabaseSync(dbPath, { readOnly: true });

  const startMs = performance.now();
  try {
    const manifest = db
      .prepare("SELECT snapshot_id, schema_version, works_count, source_sha256 FROM coverage_manifest ORDER BY created_at DESC LIMIT 1")
      .get();
    assert(manifest && Number(manifest.schema_version) === 3, "Database must be schema_version 3");

    // 1. Always include all safe enriched works (with bindings or known taxonomy), plus top safe diverse works up to `limit`.
    const enrichedRows = db
      .prepare(`
        SELECT w.work_id, w.title, w.aliases_json, w.authors_json, w.format, w.status,
               w.content_rating, w.is_nsfw, w.taxonomy_known, w.synopsis_verified, w.popular_score
        FROM works w
        WHERE w.is_nsfw = 0 AND w.content_rating COLLATE NOCASE = 'safe'
          AND (w.taxonomy_known = 1 OR EXISTS (SELECT 1 FROM source_bindings b WHERE b.work_id = w.work_id))
        ORDER BY w.popular_score DESC, w.work_id ASC
      `)
      .all();

    const selected = [...enrichedRows];
    const seenIds = new Set(selected.map((r) => r.work_id));

    const remaining = Math.max(0, limit - selected.length);
    if (remaining > 0) {
      // Sample balanced top safe works across manhwa/manhua/manga so semantic recall covers all formats.
      const quotas = [
        ["manhwa", Math.ceil(remaining * 0.35)],
        ["manhua", Math.ceil(remaining * 0.2)],
        ["manga", remaining],
      ];
      for (const [fmt, q] of quotas) {
        if (selected.length >= limit) break;
        const rows = db
          .prepare(`
            SELECT work_id, title, aliases_json, authors_json, format, status,
                   content_rating, is_nsfw, taxonomy_known, synopsis_verified, popular_score
            FROM works
            WHERE is_nsfw = 0 AND content_rating COLLATE NOCASE = 'safe' AND format = ?
            ORDER BY popular_score DESC, work_id ASC
            LIMIT ?
          `)
          .all(fmt, Math.min(q + seenIds.size, limit));
        let addedForFmt = 0;
        for (const r of rows) {
          if (seenIds.has(r.work_id)) continue;
          seenIds.add(r.work_id);
          selected.push(r);
          addedForFmt += 1;
          if (addedForFmt >= q || selected.length >= limit) break;
        }
      }
    }

    const workIds = selected.map((r) => r.work_id);
    const termsByWork = new Map();
    const genreIdsByWork = new Map();
    if (workIds.length > 0) {
      for (let i = 0; i < workIds.length; i += 400) {
        const chunk = workIds.slice(i, i + 400);
        const ph = chunk.map(() => "?").join(", ");
        const taxRows = db
          .prepare(`
            SELECT wt.work_id, tt.term_id, tt.label, tt.category
            FROM work_taxonomy wt
            JOIN taxonomy_terms tt ON tt.term_id = wt.term_id
            WHERE wt.work_id IN (${ph})
          `)
          .all(...chunk);
        for (const t of taxRows) {
          if (!["genre", "theme", "demographic"].includes(String(t.category ?? "").toLowerCase())) continue;
          const labels = termsByWork.get(t.work_id) ?? [];
          labels.push(t.label);
          termsByWork.set(t.work_id, labels);

          const rawId = String(t.term_id);
          const canonId = rawId.includes(":") ? rawId.slice(rawId.indexOf(":") + 1) : rawId;
          const ids = genreIdsByWork.get(t.work_id) ?? [];
          ids.push(canonId.toLowerCase());
          genreIdsByWork.set(t.work_id, ids);
        }
      }
    }

    const bindingsByWork = new Map();
    const languagesByWork = new Map();
    if (workIds.length > 0) {
      for (let i = 0; i < workIds.length; i += 400) {
        const chunk = workIds.slice(i, i + 400);
        const ph = chunk.map(() => "?").join(", ");
        const bRows = db
          .prepare(`SELECT work_id, source_id, is_available FROM source_bindings WHERE work_id IN (${ph})`)
          .all(...chunk);
        for (const b of bRows) {
          const sourceId = String(b.source_id).toLowerCase();
          const isAvailable = b.is_available === 1;
          const cur = bindingsByWork.get(b.work_id) ?? {
            sources: new Set(),
            hasAvailable: false,
            bindingsMap: new Map(),
          };
          cur.sources.add(sourceId);
          if (isAvailable) cur.hasAvailable = true;
          cur.bindingsMap.set(sourceId, Boolean(cur.bindingsMap.get(sourceId) || isAvailable));
          bindingsByWork.set(b.work_id, cur);
        }

        const cRows = db
          .prepare(
            `SELECT DISTINCT work_id, LOWER(TRIM(language)) AS lang FROM chapters WHERE work_id IN (${ph}) AND language IS NOT NULL AND TRIM(language) <> ''`,
          )
          .all(...chunk);
        for (const c of cRows) {
          const lang = String(c.lang).trim().toLowerCase();
          if (!lang) continue;
          const set = languagesByWork.get(c.work_id) ?? new Set();
          set.add(lang);
          languagesByWork.set(c.work_id, set);
        }
      }
    }

    const passages = [];
    const entries = [];
    let verifiedSynopsisCount = 0;

    for (const row of selected) {
      assert.equal(row.is_nsfw, 0, `Safe-mode guard failed on ${row.work_id}`);
      assert.equal(String(row.content_rating).toLowerCase(), "safe", `Safe-mode rating failed on ${row.work_id}`);
      if (row.synopsis_verified) verifiedSynopsisCount += 1;

      const genres = row.taxonomy_known === 1 ? [...new Set(termsByWork.get(row.work_id) ?? [])] : [];
      const genreIds = row.taxonomy_known === 1 ? [...new Set(genreIdsByWork.get(row.work_id) ?? [])] : [];
      const bInfo = bindingsByWork.get(row.work_id);

      passages.push(buildVerifiedPassageText(row, genres));
      entries.push({
        workId: row.work_id,
        format: String(row.format || "unknown").toLowerCase(),
        status: String(row.status || "unknown").toLowerCase(),
        contentRating: String(row.content_rating || "unknown").toLowerCase(),
        isNsfw: false,
        taxonomyKnown: row.taxonomy_known === 1,
        genreIds,
        hasAvailableBinding: Boolean(bInfo?.hasAvailable),
        sources: bInfo ? Array.from(bInfo.sources).sort() : [],
        bindings: bInfo
          ? Array.from(bInfo.bindingsMap.entries())
              .sort((a, b) => a[0].localeCompare(b[0]))
              .map(([sourceId, isAvailable]) => ({ sourceId, isAvailable }))
          : [],
        languages: Array.from(languagesByWork.get(row.work_id) ?? []).sort(),
      });
    }

    console.error(`Loading ${MODEL_ID} (q8) to encode ${passages.length} verified works...`);
    const tLoad = performance.now();
    const extractor = await pipeline("feature-extraction", MODEL_ID, { dtype: "q8" });
    const modelLoadMs = performance.now() - tLoad;

    const binBuf = Buffer.allocUnsafe(entries.length * DIMS);
    const tEncode = performance.now();
    const BATCH = 32;
    for (let i = 0; i < passages.length; i += BATCH) {
      const slice = passages.slice(i, i + BATCH);
      const output = await extractor(slice, { pooling: "mean", normalize: true });
      const data = output.data;
      for (let j = 0; j < slice.length; j += 1) {
        const sub = data.subarray(j * DIMS, (j + 1) * DIMS);
        const qVec = quantizeUnitVectorInt8(sub);
        Buffer.from(qVec.buffer, qVec.byteOffset, qVec.byteLength).copy(binBuf, (i + j) * DIMS);
      }
      if ((i + slice.length) % 320 === 0 || i + slice.length >= passages.length) {
        console.error(`Encoded ${i + slice.length}/${passages.length} works`);
      }
    }
    const encodeMs = performance.now() - tEncode;

    const outBin = resolve(values["out-bin"]);
    const outMeta = resolve(values["out-meta"]);
    await mkdir(dirname(outBin), { recursive: true });
    await mkdir(dirname(outMeta), { recursive: true });
    await writeFile(outBin, binBuf);

    const meta = {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      modelId: MODEL_ID,
      license: MODEL_LICENSE,
      dims: DIMS,
      quantization: "int8-unit-127",
      snapshotId: manifest.snapshot_id,
      sourceSha256: manifest.source_sha256,
      verifiedMetadataOnly: true,
      unverifiedSynopsisCount: 0,
      verifiedSynopsisCount,
      safeOnly: true,
      entriesCount: entries.length,
      enrichedCount: enrichedRows.length,
      binaryBytes: binBuf.byteLength,
      timingsMs: {
        modelLoad: Number(modelLoadMs.toFixed(1)),
        encodePassages: Number(encodeMs.toFixed(1)),
        total: Number((performance.now() - startMs).toFixed(1)),
      },
      entries,
    };
    await writeFile(outMeta, `${JSON.stringify(meta, null, 2)}\n`, "utf8");
    console.log(JSON.stringify({
      outBin: values["out-bin"],
      outMeta: values["out-meta"],
      entriesCount: entries.length,
      enrichedCount: enrichedRows.length,
      verifiedMetadataOnly: true,
      unverifiedSynopsisCount: 0,
      binaryBytes: binBuf.byteLength,
      timingsMs: meta.timingsMs,
    }, null, 2));
  } finally {
    db.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
