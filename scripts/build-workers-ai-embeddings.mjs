import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";

export const DEFAULT_ACCOUNT_ID = "ffdc157d48078fa2141e8e48a02e2864";
const ACCOUNT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

const MODEL_META = {
  "@cf/baai/bge-m3": {
    dims: 1024,
    license: "MIT (BAAI/bge-m3 via Cloudflare Workers AI)",
    defaultBin: "data/semantic/embeddings-bge-m3-v1.bin",
    defaultMeta: "data/semantic/embeddings-bge-m3-v1.json",
  },
  "@cf/qwen/qwen3-embedding-0.6b": {
    dims: 1024,
    license: "Apache-2.0 (Qwen/Qwen3-Embedding-0.6B via Cloudflare Workers AI)",
    defaultBin: "data/semantic/embeddings-qwen3-v1.bin",
    defaultMeta: "data/semantic/embeddings-qwen3-v1.json",
  },
};

export function readWranglerOauthToken() {
  const fromEnv = process.env.CLOUDFLARE_API_TOKEN?.trim() || process.env.CF_API_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  const appData = process.env.APPDATA;
  if (appData) {
    const cfgPath = join(appData, "xdg.config", ".wrangler", "config", "default.toml");
    if (existsSync(cfgPath)) {
      const m = /oauth_token\s*=\s*"([^"]+)"/.exec(readFileSync(cfgPath, "utf8"));
      if (m?.[1]) return m[1];
    }
  }
  const home = process.env.HOME || process.env.USERPROFILE;
  if (home) {
    const linuxCfg = join(home, ".config", ".wrangler", "config", "default.toml");
    if (existsSync(linuxCfg)) {
      const m = /oauth_token\s*=\s*"([^"]+)"/.exec(readFileSync(linuxCfg, "utf8"));
      if (m?.[1]) return m[1];
    }
  }
  throw new Error("Cloudflare OAuth/API token unavailable for Workers AI REST inference");
}

export async function runWorkersAiEmbeddings({
  accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim() || DEFAULT_ACCOUNT_ID,
  token,
  modelId,
  texts,
}) {
  if (!ACCOUNT_ID_PATTERN.test(accountId)) {
    throw new Error("Invalid Cloudflare accountId format");
  }
  if (!Object.prototype.hasOwnProperty.call(MODEL_META, modelId)) {
    throw new Error(`Unsupported Workers AI modelId: ${modelId}`);
  }
  const auth = token || readWranglerOauthToken();
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${modelId}`,
    {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${auth}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text: texts }),
      signal: AbortSignal.timeout(45_000),
    },
  );
  const payload = await res.json();
  if (!res.ok || !payload?.success || !Array.isArray(payload?.result?.data)) {
    throw new Error(
      `Workers AI ${modelId} failed (${res.status}): ${JSON.stringify(payload?.errors ?? payload)}`,
    );
  }
  return {
    vectors: payload.result.data,
    usage: payload.result.usage ?? null,
  };
}

function l2Normalize(vec) {
  const out = new Float32Array(vec.length);
  let sumSq = 0;
  for (let i = 0; i < vec.length; i += 1) {
    const v = Number(vec[i]) || 0;
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (norm <= 0) return out;
  for (let i = 0; i < vec.length; i += 1) {
    out[i] = (Number(vec[i]) || 0) / norm;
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

function buildWorkersAiPassageText(row, genres = []) {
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
  return `${row.title} (${st}${fmt} comic).${genrePart}${aliasPart}${authorPart}${synPart}`;
}

async function main() {
  const { values } = parseArgs({
    options: {
      model: { type: "string", default: "@cf/baai/bge-m3" },
      db: { type: "string", default: "scratch/slot-b.sqlite" },
      "base-meta": { type: "string", default: "data/semantic/embeddings-v1.json" },
      "out-bin": { type: "string" },
      "out-meta": { type: "string" },
      "batch-size": { type: "string", default: "25" },
    },
  });

  const modelId = values.model.trim();
  const modelSpec = MODEL_META[modelId];
  assert(modelSpec, `Unsupported Workers AI model: ${modelId}`);

  const outBinRel = values["out-bin"] || modelSpec.defaultBin;
  const outMetaRel = values["out-meta"] || modelSpec.defaultMeta;
  const batchSize = Math.max(1, Math.min(50, Number(values["batch-size"])));

  const baseMeta = JSON.parse(await readFile(resolve(values["base-meta"]), "utf8"));
  assert(Array.isArray(baseMeta.entries) && baseMeta.entries.length > 0, "base-meta entries missing");
  const baseEntries = baseMeta.entries;

  const db = new DatabaseSync(resolve(values.db), { readOnly: true });
  const t0 = performance.now();
  try {
    const manifest = db
      .prepare(
        "SELECT snapshot_id, schema_version, works_count, source_sha256 FROM coverage_manifest ORDER BY created_at DESC LIMIT 1",
      )
      .get();
    assert(manifest && Number(manifest.schema_version) === 3, "Database must be schema_version 3");

    const workStmt = db.prepare(`
      SELECT work_id, title, aliases_json, authors_json, format, status,
             content_rating, is_nsfw, taxonomy_known, synopsis_verified
      FROM works WHERE work_id = ?
    `);
    const taxStmt = db.prepare(`
      SELECT tt.label, tt.category
      FROM work_taxonomy wt
      JOIN taxonomy_terms tt ON tt.term_id = wt.term_id
      WHERE wt.work_id = ?
    `);

    const passages = [];
    const verifiedEntries = [];
    let unverifiedSynopsisCount = 0;

    for (const entry of baseEntries) {
      const row = workStmt.get(entry.workId);
      assert(row, `Work ${entry.workId} missing in ${values.db}`);
      assert.equal(row.is_nsfw, 0, `Safe-mode guard failed on ${entry.workId}`);
      assert.equal(String(row.content_rating).toLowerCase(), "safe", `Safe-mode rating failed on ${entry.workId}`);
      if (row.synopsis_verified) unverifiedSynopsisCount += 1;

      const genres =
        row.taxonomy_known === 1
          ? [
              ...new Set(
                taxStmt
                  .all(entry.workId)
                  .filter((t) => ["genre", "theme", "demographic"].includes(String(t.category ?? "").toLowerCase()))
                  .map((t) => t.label),
              ),
            ]
          : [];

      passages.push(buildWorkersAiPassageText(row, genres));
      verifiedEntries.push(entry);
    }
    assert.equal(unverifiedSynopsisCount, 0, "Verified metadata contract forbids synopsis text");

    const token = readWranglerOauthToken();
    const binBuf = Buffer.allocUnsafe(verifiedEntries.length * modelSpec.dims);
    let totalPromptTokens = 0;
    const tEncode0 = performance.now();

    for (let i = 0; i < passages.length; i += batchSize) {
      const slice = passages.slice(i, i + batchSize);
      const { vectors, usage } = await runWorkersAiEmbeddings({
        token,
        modelId,
        texts: slice,
      });
      assert.equal(vectors.length, slice.length, "Workers AI batch output count mismatch");
      if (usage && Number.isFinite(Number(usage.prompt_tokens))) {
        totalPromptTokens += Number(usage.prompt_tokens);
      }
      for (let j = 0; j < vectors.length; j += 1) {
        const vec = vectors[j];
        assert.equal(vec.length, modelSpec.dims, `Expected ${modelSpec.dims} dims, got ${vec.length}`);
        const qVec = quantizeUnitVectorInt8(vec);
        Buffer.from(qVec.buffer, qVec.byteOffset, qVec.byteLength).copy(
          binBuf,
          (i + j) * modelSpec.dims,
        );
      }
    }
    const encodeMs = Number((performance.now() - tEncode0).toFixed(1));

    const outBin = resolve(outBinRel);
    const outMeta = resolve(outMetaRel);
    await mkdir(dirname(outBin), { recursive: true });
    await mkdir(dirname(outMeta), { recursive: true });
    await writeFile(outBin, binBuf);

    const meta = {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      modelId,
      license: modelSpec.license,
      dims: modelSpec.dims,
      quantization: "int8-unit-127",
      snapshotId: manifest.snapshot_id,
      sourceSha256: manifest.source_sha256,
      verifiedMetadataOnly: true,
      unverifiedSynopsisCount: 0,
      verifiedSynopsisCount: 0,
      safeOnly: true,
      entriesCount: verifiedEntries.length,
      enrichedCount: baseMeta.enrichedCount ?? verifiedEntries.length,
      binaryBytes: binBuf.byteLength,
      totalPromptTokens: totalPromptTokens || null,
      timingsMs: {
        encodePassages: encodeMs,
        total: Number((performance.now() - t0).toFixed(1)),
      },
      entries: verifiedEntries,
    };
    await writeFile(outMeta, `${JSON.stringify(meta, null, 2)}\n`, "utf8");
    console.log(
      JSON.stringify(
        {
          modelId,
          dims: modelSpec.dims,
          outBin: outBinRel,
          outMeta: outMetaRel,
          entriesCount: verifiedEntries.length,
          binaryBytes: binBuf.byteLength,
          totalPromptTokens: meta.totalPromptTokens,
          timingsMs: meta.timingsMs,
        },
        null,
        2,
      ),
    );
  } finally {
    db.close();
  }
}

if (
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop() || "")
) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
