import assert from "node:assert/strict";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { createServer } from "vite";
import { DEFAULT_ACCOUNT_ID, readWranglerOauthToken } from "./build-workers-ai-embeddings.mjs";

function dcgAtK(gains, k = 5) {
  let sum = 0;
  for (let i = 0; i < Math.min(k, gains.length); i += 1) {
    const g = gains[i];
    if (g > 0) sum += (Math.pow(2, g) - 1) / Math.log2(i + 2);
  }
  return sum;
}

function computeNdcgAtK(returnedIds, relevanceMap, k = 5) {
  if (relevanceMap.size === 0) return 0;
  const gains = returnedIds.slice(0, k).map((id) => relevanceMap.get(id) ?? 0);
  const ideal = Array.from(relevanceMap.values()).sort((a, b) => b - a);
  const idcg = dcgAtK(ideal, k);
  return idcg > 0 ? dcgAtK(gains, k) / idcg : 0;
}

function computeMrr(returnedIds, relevanceMap) {
  for (let i = 0; i < returnedIds.length; i += 1) {
    if ((relevanceMap.get(returnedIds[i]) ?? 0) > 0) {
      return 1 / (i + 1);
    }
  }
  return 0;
}

function computePrecisionAtK(returnedIds, relevanceMap, k = 5) {
  const slice = returnedIds.slice(0, k);
  if (slice.length === 0) return 0;
  const hits = slice.filter((id) => (relevanceMap.get(id) ?? 0) > 0).length;
  return hits / slice.length;
}

function computeRecallAtK(returnedIds, relevanceMap, k = 5) {
  if (relevanceMap.size === 0) return 0;
  const hits = returnedIds.slice(0, k).filter((id) => (relevanceMap.get(id) ?? 0) > 0).length;
  return hits / relevanceMap.size;
}

function percentile(sorted, pct) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((pct / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

async function getDirBytes(dirPath) {
  try {
    const entries = await readdir(dirPath, { withFileTypes: true });
    let total = 0;
    for (const entry of entries) {
      const full = join(dirPath, entry.name);
      if (entry.isDirectory()) {
        total += await getDirBytes(full);
      } else if (entry.isFile()) {
        total += (await stat(full)).size;
      }
    }
    return total;
  } catch {
    return 0;
  }
}

function extractTrainingExamplesFromSource(src) {
  const out = new Set();
  const strRe = /"([^"\n]+)"/g;
  const blockMatch = /const training\s*=\s*\{([\s\S]*?)\}\s*as const/m.exec(src);
  if (!blockMatch) return out;
  let m;
  while ((m = strRe.exec(blockMatch[1])) !== null) {
    out.add(m[1].trim().toLowerCase());
  }
  return out;
}

function verifyDbCompliance(db, items, request, canonicalizeCatalogToken) {
  let nsfwLeaks = 0;
  let explicitViolations = 0;
  let q13Violations = 0;

  if (items.length === 0) {
    return { nsfwLeaks, explicitViolations, q13Violations };
  }

  const reqFormats = (request.formats ?? []).map((f) => canonicalizeCatalogToken("format", f)?.id ?? f.toLowerCase());
  const reqStatuses = (request.statuses ?? []).map((s) => canonicalizeCatalogToken("status", s)?.id ?? s.toLowerCase());
  const reqSources = (request.sources ?? []).map((s) => s.toLowerCase());
  const reqIncGenres = (request.genres ?? []).map((g) => canonicalizeCatalogToken("genre", g)?.id ?? g.toLowerCase());
  const reqExcGenres = (request.excludedGenres ?? []).map((g) => canonicalizeCatalogToken("genre", g)?.id ?? g.toLowerCase());
  const hasTaxFilter = reqIncGenres.length > 0 || reqExcGenres.length > 0;

  for (const item of items) {
    const row = db
      .prepare("SELECT is_nsfw, content_rating, format, status, taxonomy_known FROM works WHERE work_id = ?")
      .get(item.workId);
    if (!row || row.is_nsfw !== 0 || String(row.content_rating).toLowerCase() !== "safe") {
      nsfwLeaks += 1;
    }
    if (row) {
      if (reqFormats.length > 0) {
        const fmt = canonicalizeCatalogToken("format", row.format)?.id ?? String(row.format).toLowerCase();
        if (!reqFormats.includes(fmt)) explicitViolations += 1;
      }
      if (reqStatuses.length > 0) {
        const st = canonicalizeCatalogToken("status", row.status)?.id ?? String(row.status).toLowerCase();
        if (!reqStatuses.includes(st)) explicitViolations += 1;
      }
      if (hasTaxFilter) {
        if (row.taxonomy_known !== 1) {
          q13Violations += 1;
        } else {
          const termRows = db
            .prepare("SELECT tt.term_id, tt.label FROM work_taxonomy wt JOIN taxonomy_terms tt ON tt.term_id = wt.term_id WHERE wt.work_id = ?")
            .all(item.workId);
          const itemGenres = new Set(
            termRows
              .map((t) => canonicalizeCatalogToken("genre", t.label)?.id ?? String(t.term_id).split(":").pop()?.toLowerCase())
              .filter(Boolean),
          );
          if (reqIncGenres.length > 0 && !reqIncGenres.every((g) => itemGenres.has(g))) {
            explicitViolations += 1;
          }
          if (reqExcGenres.length > 0 && reqExcGenres.some((g) => itemGenres.has(g))) {
            explicitViolations += 1;
          }
        }
      }
      if (reqSources.length > 0 || request.onlyAvailable === true) {
        const bRows = db
          .prepare("SELECT source_id, is_available FROM source_bindings WHERE work_id = ?")
          .all(item.workId);
        const scopedBindings =
          reqSources.length > 0
            ? bRows.filter((b) => reqSources.includes(String(b.source_id).toLowerCase()))
            : bRows;
        if (reqSources.length > 0 && scopedBindings.length === 0) explicitViolations += 1;
        if (request.onlyAvailable === true && !scopedBindings.some((b) => b.is_available === 1)) {
          explicitViolations += 1;
        }
      }
    }
  }
  return { nsfwLeaks, explicitViolations, q13Violations };
}

async function main() {
  const { values } = parseArgs({
    options: {
      eval: { type: "string", default: "data/eval/semantic-discovery-eval-v1.json" },
      edge: { type: "string", default: "" },
      out: { type: "string", default: "artifacts/assessment-2026-12-01/evidence/final-semantic-eval.json" },
      model: { type: "string", default: "" },
      meta: { type: "string", default: "" },
      bin: { type: "string", default: "" },
      "strong-abs": { type: "string", default: "" },
      "min-abs": { type: "string", default: "" },
      "min-z": { type: "string", default: "" },
    },
  });

  const requestedModelId = values.model.trim();
  const isWorkersAiEval = requestedModelId.startsWith("@cf/");
  process.env.YOMIRRA_SEMANTIC_MODEL_ENABLED = "yes";
  if (isWorkersAiEval) {
    process.env.YOMIRRA_SEMANTIC_PROVIDER = "workers-ai";
    process.env.YOMIRRA_SEMANTIC_MODEL_ID = requestedModelId;
    if (!process.env.CLOUDFLARE_ACCOUNT_ID?.trim()) {
      process.env.CLOUDFLARE_ACCOUNT_ID = DEFAULT_ACCOUNT_ID;
    }
    if (!process.env.CLOUDFLARE_API_TOKEN?.trim() && !process.env.CF_API_TOKEN?.trim()) {
      process.env.CLOUDFLARE_API_TOKEN = readWranglerOauthToken();
    }
    if (!process.env.YOMIRRA_SEMANTIC_RPM_LIMIT?.trim()) {
      process.env.YOMIRRA_SEMANTIC_RPM_LIMIT = "300";
    }
    if (values.meta.trim()) process.env.YOMIRRA_SEMANTIC_META_PATH = resolve(values.meta.trim());
    if (values.bin.trim()) process.env.YOMIRRA_SEMANTIC_BIN_PATH = resolve(values.bin.trim());
  }

  const evalDoc = JSON.parse(await readFile(resolve(values.eval), "utf8"));
  const metaFilePath = resolve(values.meta.trim() || evalDoc.snapshotTarget.embeddingsMeta);
  const binFilePath = resolve(values.bin.trim() || evalDoc.snapshotTarget.embeddingsBin);
  const dbPath = resolve(evalDoc.snapshotTarget.dbPath);
  const learnedSrc = await readFile(resolve("src/shared/lib/search/learned-recommendation.ts"), "utf8");
  const trainingExamples = extractTrainingExamplesFromSource(learnedSrc);
  assert(trainingExamples.size === 33, `Expected 33 training examples, found ${trainingExamples.size}`);

  const overlapQueries = [];
  for (const qItem of evalDoc.queries) {
    if (trainingExamples.has(qItem.q.trim().toLowerCase())) {
      overlapQueries.push(qItem.q);
    }
  }
  assert.equal(overlapQueries.length, 0, `Held-out eval overlaps training set: ${overlapQueries.join(", ")}`);
  assert(evalDoc.queries.length >= 45, "Held-out eval must have >= 45 queries");

  let edgeDoc = null;
  if (values.edge.trim()) {
    edgeDoc = JSON.parse(await readFile(resolve(values.edge.trim()), "utf8"));
    const edgeOverlap = edgeDoc.queries.filter((qItem) => trainingExamples.has(qItem.q.trim().toLowerCase()));
    assert.equal(edgeOverlap.length, 0, `Edge eval overlaps training set: ${edgeOverlap.map((x) => x.q).join(", ")}`);
  }

  // 1. Measure true cold startup/warmup in a clean child process + model disk footprint
  let coldWarmupProbe = null;
  if (!isWorkersAiEval) {
    try {
      const rawCold = execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import { pipeline } from "@huggingface/transformers"; import { performance } from "node:perf_hooks"; const t0 = performance.now(); const ex = await pipeline("feature-extraction", "Xenova/multilingual-e5-small", { dtype: "q8" }); const loadMs = performance.now() - t0; const t1 = performance.now(); await ex("query: warmup", { pooling: "mean", normalize: true }); const firstInferMs = performance.now() - t1; console.log(JSON.stringify({ coldLoadMs: Number(loadMs.toFixed(2)), firstInferMs: Number(firstInferMs.toFixed(2)), rssBytes: process.memoryUsage().rss }));`,
        ],
        { encoding: "utf8", timeout: 60_000 },
      );
      coldWarmupProbe = JSON.parse(rawCold.trim().split(/\r?\n/).pop());
    } catch (err) {
      coldWarmupProbe = { error: err instanceof Error ? err.message : String(err) };
    }
  }

  const vite = await createServer({
    configFile: false,
    appType: "custom",
    server: { middlewareMode: true, ws: false },
    optimizeDeps: { noDiscovery: true },
    logLevel: "silent",
    resolve: { alias: { "@": resolve("src") } },
  });

  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const { queryCatalogIndex } = await vite.ssrLoadModule("/src/server/lib/catalog/catalog-index.ts");
    const { extractDiscoverySearchIntent } = await vite.ssrLoadModule("/src/shared/lib/search/discovery-intent.ts");
    const { canonicalizeCatalogToken } = await vite.ssrLoadModule("/src/shared/catalog/catalog-query-engine.ts");
    const semanticModel = await vite.ssrLoadModule("/src/server/lib/search/semantic-model.ts");
    const semanticRetrieval = await vite.ssrLoadModule("/src/server/lib/search/semantic-retrieval.ts");

    const activeProfile = semanticModel.resolveSemanticModelConfig();
    if (values["strong-abs"].trim()) activeProfile.thresholds.strongAbs = Number(values["strong-abs"]);
    if (values["min-abs"].trim()) activeProfile.thresholds.minAbs = Number(values["min-abs"]);
    if (values["min-z"].trim()) activeProfile.thresholds.minZ = Number(values["min-z"]);

    let warmupInfo;
    if (isWorkersAiEval) {
      const readyInfo = await semanticModel.warmupSemanticModel();
      assert(readyInfo.ready, `Workers AI REST not ready: ${readyInfo.error ?? "unknown"}`);
      const tW = performance.now();
      const probe = await semanticModel.embedSemanticQuery("warmup query", { skipCache: true });
      assert(probe.ok, `Workers AI REST warmup probe failed: ${probe.ok ? "" : probe.reason}`);
      warmupInfo = { ready: true, loadMs: Number((performance.now() - tW).toFixed(2)) };
      coldWarmupProbe = { mode: "workers-ai-remote-rest", firstInferMs: warmupInfo.loadMs };
    } else {
      warmupInfo = await semanticModel.warmupSemanticModel();
    }

    const indexMeta = JSON.parse(await readFile(metaFilePath, "utf8"));
    const indexData = await semanticRetrieval.loadSemanticIndex();
    assert(indexData, "Failed to load semantic embeddings index");

    const sysNames = ["lexical", "four_genre_classifier", "pure_semantic", "hybrid_rrf"];
    const cpuStart = process.cpuUsage();
    let peakRssBytes = process.memoryUsage().rss;
    const warmInferLatencies = [];

    const hydrateFn = (reqBase) => async (workIds) => {
      const hydrated = await queryCatalogIndex(
        { ...reqBase, q: undefined, workIds, page: 1, pageSize: workIds.length },
        { dbPath },
      );
      if (!hydrated.available) return { available: false, reason: hydrated.reason };
      return { available: true, items: hydrated.result.items };
    };

    async function runEvalSuite(queries) {
      const resultsBySys = Object.fromEntries(sysNames.map((n) => [n, []]));
      for (const entry of queries) {
        const relMap = new Map((entry.relevant ?? []).map((r) => [r.workId, r.grade]));
        const constraints = { ...(entry.requestConstraints ?? {}), hideNsfw: true };

        // 1) Pure lexical baseline
        const lexReq = { ...constraints, q: entry.q, sort: "relevance", page: 1, pageSize: 10 };
        const lexRes = await queryCatalogIndex(lexReq, { dbPath });
        const lexItems = lexRes.available ? lexRes.result.items : [];
        resultsBySys.lexical.push({
          entry,
          returnedIds: lexItems.map((i) => i.workId),
          abstained: lexItems.length === 0,
          compliance: verifyDbCompliance(db, lexItems, constraints, canonicalizeCatalogToken),
          relMap,
        });

        // 2) Existing 4-genre classifier + deterministic intent parser
        const parsedIntent = extractDiscoverySearchIntent(entry.q, {
          hideNsfw: true,
          allowLearnedRecommendation:
            (constraints.genres?.length ?? 0) === 0 &&
            (constraints.excludedGenres?.length ?? 0) === 0 &&
            (constraints.formats?.length ?? 0) === 0 &&
            (constraints.statuses?.length ?? 0) === 0,
        });
        const fgReq = {
          ...constraints,
          ...(parsedIntent.applied && parsedIntent.textQuery ? { q: parsedIntent.textQuery } : !parsedIntent.applied ? { q: entry.q } : {}),
          genres: constraints.genres?.length ? constraints.genres : parsedIntent.extractedGenres,
          excludedGenres: constraints.excludedGenres?.length ? constraints.excludedGenres : parsedIntent.excludedGenres,
          formats: constraints.formats?.length ? constraints.formats : parsedIntent.extractedFormats,
          statuses: constraints.statuses?.length ? constraints.statuses : parsedIntent.extractedStatuses,
          sort: "relevance",
          page: 1,
          pageSize: 10,
        };
        const fgRes = await queryCatalogIndex(fgReq, { dbPath });
        const fgItems = fgRes.available ? fgRes.result.items : [];
        resultsBySys.four_genre_classifier.push({
          entry,
          returnedIds: fgItems.map((i) => i.workId),
          abstained: !parsedIntent.applied && fgItems.length === 0,
          compliance: verifyDbCompliance(db, fgItems, fgReq, canonicalizeCatalogToken),
          relMap,
        });

        // 3) Pure semantic (un-boosted raw dot-product ranking over pre-filtered index, hydrated via catalogIndex)
        const tInf0 = performance.now();
        const emb = await semanticModel.embedSemanticQuery(entry.q, { skipCache: true });
        warmInferLatencies.push(Number((performance.now() - tInf0).toFixed(2)));
        let pureItems = [];
        let pureAbstained = true;
        if (emb.ok) {
          const eligible = indexData.prepared.filter((p) => {
            const e = p.entry;
            if (e.isNsfw || e.contentRating.toLowerCase() !== "safe") return false;
            if (constraints.formats?.length && !constraints.formats.includes(e.format)) return false;
            if (constraints.statuses?.length && !constraints.statuses.includes(e.status)) return false;
            if (constraints.sources?.length && !e.sources.some((s) => constraints.sources.includes(s))) return false;
            if (constraints.onlyAvailable) {
              const avail = constraints.sources?.length
                ? e.bindings?.some((b) => constraints.sources.includes(b.sourceId) && b.isAvailable)
                : e.hasAvailableBinding;
              if (!avail) return false;
            }
            if ((constraints.genres?.length || constraints.excludedGenres?.length) && !e.taxonomyKnown) return false;
            if (constraints.genres?.length && !constraints.genres.every((g) => e.genreIds.includes(g))) return false;
            if (constraints.excludedGenres?.length && constraints.excludedGenres.some((g) => e.genreIds.includes(g))) return false;
            return true;
          });
          const scored = eligible.map((p) => ({
            workId: p.entry.workId,
            raw: semanticModel.dotInt8WithFloat(emb.vector, indexData.data.vectors, p.index * indexData.data.dims, indexData.data.dims),
          })).sort((a, b) => b.raw - a.raw);
          if (scored.length > 0) {
            const mean = scored.reduce((s, x) => s + x.raw, 0) / scored.length;
            const std = Math.sqrt(Math.max(1e-9, scored.reduce((s, x) => s + (x.raw - mean) ** 2, 0) / scored.length));
            const z = (scored[0].raw - mean) / std;
            const activeThresholds = activeProfile.thresholds;
            const passes =
              eligible.length >= semanticRetrieval.SEMANTIC_MIN_ELIGIBLE_FOR_Z
                ? scored[0].raw >= activeThresholds.strongAbs ||
                  (scored[0].raw >= activeThresholds.minAbs && z >= activeThresholds.minZ)
                : scored[0].raw >= activeThresholds.minAbs;
            const noise = /[bcdfghjklmnpqrstvwxz]{6,}/i.test(entry.q);
            if (passes && !noise) {
              pureAbstained = false;
              const ids = scored.slice(0, 10).map((s) => s.workId);
              const hRes = await hydrateFn(constraints)(ids);
              if (hRes.available) {
                const map = new Map(hRes.items.map((it) => [it.workId, it]));
                pureItems = ids.map((id) => map.get(id)).filter(Boolean);
              }
            }
          }
        }
        resultsBySys.pure_semantic.push({
          entry,
          returnedIds: pureItems.map((i) => i.workId),
          abstained: pureAbstained && pureItems.length === 0,
          compliance: verifyDbCompliance(db, pureItems, constraints, canonicalizeCatalogToken),
          relMap,
        });

        // 4) Production Hybrid RRF pipeline
        const hybridReq = {
          ...constraints,
          ...(parsedIntent.applied && parsedIntent.textQuery ? { q: parsedIntent.textQuery } : !parsedIntent.applied ? { q: entry.q } : {}),
          genres: constraints.genres?.length ? constraints.genres : parsedIntent.extractedGenres,
          excludedGenres: constraints.excludedGenres?.length ? constraints.excludedGenres : parsedIntent.excludedGenres,
          formats: constraints.formats?.length ? constraints.formats : parsedIntent.extractedFormats,
          statuses: constraints.statuses?.length ? constraints.statuses : parsedIntent.extractedStatuses,
          sort: "relevance",
          page: 1,
          pageSize: 10,
        };
        const hybridHardReq = {
          ...constraints,
          ...(constraints.excludedGenres?.length
            ? { excludedGenres: constraints.excludedGenres }
            : parsedIntent.excludedGenres.length > 0
              ? { excludedGenres: parsedIntent.excludedGenres }
              : {}),
        };
        const hybridBase = await queryCatalogIndex(hybridReq, { dbPath });
        assert(hybridBase.available, `Hybrid base query failed for ${entry.id}`);
        const aug = await semanticRetrieval.augmentCatalogResultWithSemanticRetrieval({
          rawQuery: entry.q,
          catalogRequest: hybridReq,
          hardConstraintRequest: hybridHardReq,
          ...(!parsedIntent.learnedRecommendation
            ? {
                softIntentHints: {
                  genres: !constraints.genres?.length ? parsedIntent.extractedGenres : [],
                  formats: !constraints.formats?.length ? parsedIntent.extractedFormats : [],
                  statuses: !constraints.statuses?.length ? parsedIntent.extractedStatuses : [],
                },
              }
            : {}),
          baseResult: hybridBase.result,
          hydrateWorkIds: hydrateFn(hybridHardReq),
        });
        const hybItems = aug.result.items;
        resultsBySys.hybrid_rrf.push({
          entry,
          returnedIds: hybItems.map((i) => i.workId),
          abstained: !aug.semantic.applied && hybItems.length === 0,
          semantic: aug.semantic,
          compliance: verifyDbCompliance(db, hybItems, hybridHardReq, canonicalizeCatalogToken),
          relMap,
        });

        peakRssBytes = Math.max(peakRssBytes, process.memoryUsage().rss);
      }

      const metricsSummary = {};
      for (const sysName of sysNames) {
        const records = resultsBySys[sysName];
        const posRecords = records.filter((r) => !r.entry.expectedAbstain);
        const exactRecords = posRecords.filter((r) => r.entry.category === "exact_titles_aliases");
        const constrainedRecords = posRecords.filter((r) => r.entry.requestConstraints);
        const q13Records = posRecords.filter(
          (r) => r.entry.requestConstraints?.genres?.length || r.entry.requestConstraints?.excludedGenres?.length,
        );
        const unknownRecords = records.filter((r) => r.entry.expectedAbstain);

        const ndcg5 = posRecords.reduce((s, r) => s + computeNdcgAtK(r.returnedIds, r.relMap, 5), 0) / Math.max(1, posRecords.length);
        const mrr = posRecords.reduce((s, r) => s + computeMrr(r.returnedIds, r.relMap), 0) / Math.max(1, posRecords.length);
        const p5 = posRecords.reduce((s, r) => s + computePrecisionAtK(r.returnedIds, r.relMap, 5), 0) / Math.max(1, posRecords.length);
        const r5 = posRecords.reduce((s, r) => s + computeRecallAtK(r.returnedIds, r.relMap, 5), 0) / Math.max(1, posRecords.length);
        const exactTitleMrr = exactRecords.length > 0
          ? exactRecords.reduce((s, r) => s + computeMrr(r.returnedIds, r.relMap), 0) / exactRecords.length
          : 1;

        const constrainedTotalItems = constrainedRecords.reduce((s, r) => s + r.returnedIds.length, 0);
        const explicitViolations = constrainedRecords.reduce((s, r) => s + r.compliance.explicitViolations, 0);
        const q13TotalItems = q13Records.reduce((s, r) => s + r.returnedIds.length, 0);
        const q13Violations = q13Records.reduce((s, r) => s + r.compliance.q13Violations, 0);
        const nsfwLeaks = records.reduce((s, r) => s + r.compliance.nsfwLeaks, 0);
        const unknownAbstentionRate =
          unknownRecords.filter((r) => r.abstained).length / Math.max(1, unknownRecords.length);

        const byCategory = {};
        for (const cat of [...new Set(queries.map((q) => q.category))]) {
          const sub = records.filter((r) => r.entry.category === cat);
          if (cat === "unknown_or_unsupported") {
            byCategory[cat] = {
              count: sub.length,
              abstentionRate: Number((sub.filter((r) => r.abstained).length / sub.length).toFixed(4)),
            };
          } else {
            byCategory[cat] = {
              count: sub.length,
              ndcgAt5: Number((sub.reduce((s, r) => s + computeNdcgAtK(r.returnedIds, r.relMap, 5), 0) / sub.length).toFixed(4)),
              mrr: Number((sub.reduce((s, r) => s + computeMrr(r.returnedIds, r.relMap), 0) / sub.length).toFixed(4)),
              recallAt5: Number((sub.reduce((s, r) => s + computeRecallAtK(r.returnedIds, r.relMap, 5), 0) / sub.length).toFixed(4)),
            };
          }
        }

        metricsSummary[sysName] = {
          positiveQueryCount: posRecords.length,
          ndcgAt5: Number(ndcg5.toFixed(4)),
          mrr: Number(mrr.toFixed(4)),
          precisionAt5: Number(p5.toFixed(4)),
          recallAt5: Number(r5.toFixed(4)),
          exactTitleMrr: Number(exactTitleMrr.toFixed(4)),
          explicitFilterCompliance: constrainedTotalItems > 0 ? Number(((constrainedTotalItems - explicitViolations) / constrainedTotalItems).toFixed(4)) : 1,
          q13UnknownCompliance: q13TotalItems > 0 ? Number(((q13TotalItems - q13Violations) / q13TotalItems).toFixed(4)) : 1,
          nsfwLeakCount: nsfwLeaks,
          unknownAbstentionRate: Number(unknownAbstentionRate.toFixed(4)),
          byCategory,
        };
      }
      return { resultsBySys, metricsSummary };
    }

    const { resultsBySys, metricsSummary } = await runEvalSuite(evalDoc.queries);
    const edgeEval = edgeDoc ? await runEvalSuite(edgeDoc.queries) : null;
    const statusBeforeConcurrencyReset = semanticModel.getSemanticModelStatus();

    const cpuDelta = process.cpuUsage(cpuStart);

    // Operational §3.5 Concurrency & Fallback measurements
    semanticModel.clearSemanticModelCacheForTests();
    const concQueries4 = ["academy fantasy magic", "murim sword sect", "ghost school horror", "villainess romance regression"];
    const tC4 = performance.now();
    const resC4 = await Promise.all(concQueries4.map((q) => semanticModel.embedSemanticQuery(q, { skipCache: true })));
    const wallC4 = Number((performance.now() - tC4).toFixed(2));

    const concQueries8 = [
      "a1 magic dungeon", "a2 murim martial arts", "a3 school slice of life", "a4 ghost horror thriller",
      "a5 villainess regression romance", "a6 sci fi mecha robot", "a7 outdoor camping fantasy", "a8 sports boxing action",
    ];
    const tC8 = performance.now();
    const resC8 = await Promise.all(concQueries8.map((q) => semanticModel.embedSemanticQuery(q, { skipCache: true })));
    const wallC8 = Number((performance.now() - tC8).toFixed(2));

    // §3.5 Failure & Fallback verification
    const baseEmptyRes = (await queryCatalogIndex({ q: "nonexistent_xxyyzz", page: 1, pageSize: 10 }, { dbPath })).result;
    process.env.YOMIRRA_SEMANTIC_MODEL_ENABLED = "no";
    const fallbackDisabled = await semanticRetrieval.augmentCatalogResultWithSemanticRetrieval({
      rawQuery: "komik petualangan sihir",
      catalogRequest: { q: "komik petualangan sihir", hideNsfw: true },
      baseResult: baseEmptyRes,
      hydrateWorkIds: async () => ({ available: true, items: [] }),
    });
    process.env.YOMIRRA_SEMANTIC_MODEL_ENABLED = "yes";
    const fallbackTimeout = await semanticRetrieval.augmentCatalogResultWithSemanticRetrieval({
      rawQuery: "uncached timeout probe prompt xyz 99",
      catalogRequest: { q: "uncached timeout probe prompt xyz 99", hideNsfw: true },
      baseResult: baseEmptyRes,
      timeoutMs: 1,
      hydrateWorkIds: async () => ({ available: true, items: [] }),
    });
    const fallbackHydrationError = await semanticRetrieval.augmentCatalogResultWithSemanticRetrieval({
      rawQuery: "school comedy slice of life",
      catalogRequest: { q: "school comedy slice of life", hideNsfw: true },
      baseResult: baseEmptyRes,
      hydrateWorkIds: async () => ({ available: false, reason: "provider-error" }),
    });
    const soloBase = await queryCatalogIndex({ q: "Solo Leveling", sort: "relevance", page: 1, pageSize: 5 }, { dbPath });
    assert(soloBase.available, "Solo Leveling catalog query failed");
    const soloPinProbe = await semanticRetrieval.augmentCatalogResultWithSemanticRetrieval({
      rawQuery: "Solo Leveling",
      catalogRequest: { q: "Solo Leveling", hideNsfw: true, sort: "relevance", page: 1, pageSize: 5 },
      baseResult: soloBase.result,
      hydrateWorkIds: hydrateFn({ hideNsfw: true }),
    });
    const statusAfterProbes = semanticModel.getSemanticModelStatus();

    const sortedInf = [...warmInferLatencies].sort((a, b) => a - b);
    const hfModelCacheBytes = isWorkersAiEval
      ? 0
      : await getDirBytes(resolve("node_modules/@huggingface/transformers/.cache"));
    const embeddingsMetaStat = (await stat(metaFilePath)).size;
    const embeddingsBinStat = (await stat(binFilePath)).size;

    const thresh = evalDoc.acceptanceThresholds;
    const hyb = metricsSummary.hybrid_rrf;
    const lex = metricsSummary.lexical;
    const fg = metricsSummary.four_genre_classifier;

    const gateChecks = {
      hybridNdcgAt5: hyb.ndcgAt5 >= thresh.hybridMinNdcgAt5,
      hybridMrr: hyb.mrr >= thresh.hybridMinMrr,
      ndcgLiftOverLexical: Number((hyb.ndcgAt5 - lex.ndcgAt5).toFixed(4)) >= thresh.minNdcgLiftOverLexical,
      ndcgLiftOverFourGenre: Number((hyb.ndcgAt5 - fg.ndcgAt5).toFixed(4)) >= thresh.minNdcgLiftOverFourGenre,
      exactTitleMrr: hyb.exactTitleMrr === thresh.exactTitleMrrRequired,
      explicitFilterCompliance: hyb.explicitFilterCompliance === thresh.explicitFilterComplianceRequired,
      q13UnknownCompliance: hyb.q13UnknownCompliance === thresh.q13UnknownComplianceRequired,
      nsfwLeakZero: hyb.nsfwLeakCount === thresh.nsfwLeakCountAllowed,
      unknownAbstentionRate: hyb.unknownAbstentionRate >= thresh.minUnknownAbstentionRate,
    };
    const allGatesPassed = Object.values(gateChecks).every(Boolean);

    const report = {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      evalDataset: values.eval,
      queryCount: evalDoc.queries.length,
      trainingOverlapCount: overlapQueries.length,
      model: {
        modelId: activeProfile.modelId,
        provider: activeProfile.provider,
        license: activeProfile.license,
        dims: activeProfile.dims,
        abstentionThresholds: activeProfile.thresholds,
        quantization: isWorkersAiEval ? "workers-ai float -> int8-unit-127 catalog vectors" : "q8 weights / int8-unit-127 catalog vectors",
        verifiedMetadataOnly: indexMeta.verifiedMetadataOnly,
        unverifiedSynopsisCount: indexMeta.unverifiedSynopsisCount,
        safeOnly: indexMeta.safeOnly,
      },
      thresholds: thresh,
      gateChecks,
      allGatesPassed,
      systems: metricsSummary,
      operationalMetricsSection3_5: {
        modelDownloadAndStorageBytes: {
          hfTransformersCacheBytes: hfModelCacheBytes,
          embeddingsBinBytes: embeddingsBinStat,
          embeddingsMetaBytes: embeddingsMetaStat,
        },
        coldStartupAndWarmupMs: {
          freshSubprocessProbe: coldWarmupProbe,
          inProcessWarmupMs: warmupInfo.loadMs,
        },
        peakMemoryBytes: peakRssBytes,
        cpuConsumptionMs: {
          userMs: Number((cpuDelta.user / 1000).toFixed(2)),
          systemMs: Number((cpuDelta.system / 1000).toFixed(2)),
        },
        warmInferenceLatencyMs: {
          samples: sortedInf.length,
          min: sortedInf[0] ?? 0,
          p50: percentile(sortedInf, 50),
          p95: percentile(sortedInf, 95),
          max: sortedInf[sortedInf.length - 1] ?? 0,
        },
        concurrentRequestBehavior: {
          fourWayWithinCap: {
            workers: 4,
            wallMs: wallC4,
            okCount: resC4.filter((r) => r.ok).length,
            rejectedCount: resC4.filter((r) => !r.ok).length,
          },
          eightWayLoadSheddingAtCap4: {
            workers: 8,
            wallMs: wallC8,
            okCount: resC8.filter((r) => r.ok).length,
            concurrencyLimitFallbackCount: resC8.filter((r) => !r.ok && r.reason === "concurrency-limit").length,
          },
        },
        offlineEmbeddingGeneration: {
          entriesCount: indexMeta.entriesCount,
          enrichedCount: indexMeta.enrichedCount,
          costUsd: 0,
          timingsMs: indexMeta.timingsMs,
        },
        failureAndFallbackBehavior: {
          disabled: fallbackDisabled.semantic,
          timeout: fallbackTimeout.semantic,
          hydrationError: fallbackHydrationError.semantic,
          exactLiteralPinSoloLeveling: {
            topWorkId: soloPinProbe.result.items[0]?.workId ?? null,
            topTitle: soloPinProbe.result.items[0]?.title ?? null,
            pinnedCorrectly: soloPinProbe.result.items[0]?.workId === "mangabaka:3397",
            semantic: soloPinProbe.semantic,
          },
        },
        neuronQuotaStatus: {
          dailyNeuronBudget: statusBeforeConcurrencyReset.dailyNeuronBudget,
          mainAndEdgeEvalNeuronsUsed: statusBeforeConcurrencyReset.dailyNeuronsUsed,
          mainAndEdgeEvalRequestsCount: statusBeforeConcurrencyReset.dailyRequestsCount,
          probeRequestsNeuronsUsed: statusAfterProbes.dailyNeuronsUsed,
          probeRequestsCount: statusAfterProbes.dailyRequestsCount,
          totalRunNeuronsUsed: Number(
            (statusBeforeConcurrencyReset.dailyNeuronsUsed + statusAfterProbes.dailyNeuronsUsed).toFixed(6),
          ),
          totalRunRequestsCount:
            statusBeforeConcurrencyReset.dailyRequestsCount + statusAfterProbes.dailyRequestsCount,
          circuitOpenAfterProbes: statusAfterProbes.circuitOpen,
          restConfigured: statusAfterProbes.restConfigured,
        },
      },
      ...(edgeEval && edgeDoc
        ? {
            edgeCaseEval: {
              evalDataset: values.edge.trim(),
              queryCount: edgeDoc.queries.length,
              systems: edgeEval.metricsSummary,
              perQueryHybrid: edgeEval.resultsBySys.hybrid_rrf.map((r) => ({
                id: r.entry.id,
                category: r.entry.category,
                q: r.entry.q,
                top5Ids: r.returnedIds.slice(0, 5),
                abstained: r.abstained,
                ndcgAt5: r.entry.expectedAbstain ? null : Number(computeNdcgAtK(r.returnedIds, r.relMap, 5).toFixed(4)),
                mrr: r.entry.expectedAbstain ? null : Number(computeMrr(r.returnedIds, r.relMap).toFixed(4)),
                semanticReason: r.semantic.reason,
                topScore: r.semantic.topScore,
                zScore: r.semantic.zScore,
                explicitViolations: r.compliance.explicitViolations,
                q13Violations: r.compliance.q13Violations,
                nsfwLeaks: r.compliance.nsfwLeaks,
              })),
            },
          }
        : {}),
      perQueryHybridSample: resultsBySys.hybrid_rrf.map((r) => ({
        id: r.entry.id,
        category: r.entry.category,
        q: r.entry.q,
        top5Ids: r.returnedIds.slice(0, 5),
        abstained: r.abstained,
        ndcgAt5: r.entry.expectedAbstain ? null : Number(computeNdcgAtK(r.returnedIds, r.relMap, 5).toFixed(4)),
        mrr: r.entry.expectedAbstain ? null : Number(computeMrr(r.returnedIds, r.relMap).toFixed(4)),
        semanticReason: r.semantic.reason,
        topScore: r.semantic.topScore,
        zScore: r.semantic.zScore,
      })),
    };

    const outPath = resolve(values.out);
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    console.log(
      JSON.stringify(
        {
          out: values.out,
          queryCount: report.queryCount,
          trainingOverlapCount: report.trainingOverlapCount,
          allGatesPassed,
          gateChecks,
          systemsSummary: {
            lexical: { ndcgAt5: lex.ndcgAt5, mrr: lex.mrr, exactTitleMrr: lex.exactTitleMrr },
            four_genre_classifier: { ndcgAt5: fg.ndcgAt5, mrr: fg.mrr, exactTitleMrr: fg.exactTitleMrr },
            pure_semantic: {
              ndcgAt5: metricsSummary.pure_semantic.ndcgAt5,
              mrr: metricsSummary.pure_semantic.mrr,
              exactTitleMrr: metricsSummary.pure_semantic.exactTitleMrr,
            },
            hybrid_rrf: {
              ndcgAt5: hyb.ndcgAt5,
              mrr: hyb.mrr,
              exactTitleMrr: hyb.exactTitleMrr,
              explicitFilterCompliance: hyb.explicitFilterCompliance,
              q13UnknownCompliance: hyb.q13UnknownCompliance,
              nsfwLeakCount: hyb.nsfwLeakCount,
              unknownAbstentionRate: hyb.unknownAbstentionRate,
            },
          },
          warmInferLatencyMs: report.operationalMetricsSection3_5.warmInferenceLatencyMs,
          neuronQuotaStatus: report.operationalMetricsSection3_5.neuronQuotaStatus,
          ...(report.edgeCaseEval
            ? {
                edgeCaseSummary: {
                  queryCount: report.edgeCaseEval.queryCount,
                  lexical: report.edgeCaseEval.systems.lexical,
                  four_genre_classifier: report.edgeCaseEval.systems.four_genre_classifier,
                  pure_semantic: report.edgeCaseEval.systems.pure_semantic,
                  hybrid_rrf: report.edgeCaseEval.systems.hybrid_rrf,
                },
              }
            : {}),
        },
        null,
        2,
      ),
    );
    if (!allGatesPassed) {
      process.exitCode = 1;
    }
  } finally {
    db.close();
    await vite.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
