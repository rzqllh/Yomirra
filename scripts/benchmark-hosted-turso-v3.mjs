import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { createServer } from "vite";

const ALLOWED_DATABASE = "yomirra-catalog-76aa8abcf1d9-557b061677e8";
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
      if (!(key in env) || !env[key]) env[key] = val;
    }
  }
  return env;
}

function decodeJwtAccess(token) {
  try {
    return JSON.parse(Buffer.from(String(token ?? "").trim().split(".")[1] ?? "", "base64url").toString("utf8")).a ?? null;
  } catch {
    return null;
  }
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

function summarizeLatencies(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  return {
    count: sorted.length,
    minMs: sorted.length ? Number(sorted[0].toFixed(2)) : 0,
    avgMs: sorted.length ? Number((sum / sorted.length).toFixed(2)) : 0,
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    maxMs: sorted.length ? Number(sorted[sorted.length - 1].toFixed(2)) : 0,
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      namespace: { type: "string", default: "yv3stage_b_" },
      out: { type: "string", default: "artifacts/assessment-2026-12-01/evidence/final-hosted-turso-benchmark.json" },
      concurrency: { type: "string", default: "4" },
    },
  });

  const namespace = values.namespace.trim();
  assert(ALLOWED_NAMESPACE_RE.test(namespace), `Disallowed namespace: ${namespace}`);
  const concurrency = Math.max(1, Math.min(8, Number(values.concurrency)));

  const env = loadDotEnv();
  const originUrl = new URL((env.YOMIRRA_TURSO_URL || env.YOMIRRA_TURSO_STAGING_URL || "").replace(/^(?:libsql|turso):\/\//, "https://"));
  assert(
    new RegExp(`^${ALLOWED_DATABASE}(?:-[a-z0-9]+)?(?:\\.[a-z0-9-]+)+\\.turso\\.io$`).test(originUrl.hostname),
    "Unauthorized Turso host",
  );
  const readToken = env.YOMIRRA_TURSO_READ_TOKEN || env.YOMIRRA_TURSO_STAGING_READ_TOKEN || "";
  assert.equal(decodeJwtAccess(readToken), "ro", "Benchmark MUST run with read-only (a==='ro') token");

  const vite = await createServer({
    configFile: false,
    appType: "custom",
    server: { middlewareMode: true, ws: false },
    optimizeDeps: { noDiscovery: true },
    resolve: { alias: { "@": resolve("src") } },
  });

  const originalFetch = globalThis.fetch;
  try {
    const { queryCatalogIndex } = await vite.ssrLoadModule("/src/server/lib/catalog/catalog-index.ts");
    const { clearDiscoveredSchemaCacheForTests } = await vite.ssrLoadModule("/src/server/lib/catalog/indexed-query.ts");

    // Probe snapshot metadata via read-only pipeline + explain plans.
    const metaRes = await fetch(new URL("/v2/pipeline", originUrl), {
      method: "POST",
      headers: { Authorization: `Bearer ${readToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        requests: [
          {
            type: "execute",
            stmt: {
              sql: `SELECT snapshot_id, schema_version, source_sha256, works_count, bindings_count, chapters_count, taxonomy_known_count FROM "${namespace}coverage_manifest" ORDER BY created_at DESC LIMIT 1`,
            },
          },
          {
            type: "execute",
            stmt: {
              sql: `EXPLAIN QUERY PLAN SELECT w."work_id" FROM "${namespace}works" w WHERE w."is_nsfw" = 0 AND w."content_rating" COLLATE NOCASE = 'safe' ORDER BY w."popular_score" DESC, w."work_id" ASC LIMIT 24`,
            },
          },
          {
            type: "execute",
            stmt: {
              sql: `EXPLAIN QUERY PLAN SELECT w."format" AS val, COUNT(*) AS cnt FROM "${namespace}works" w WHERE w."is_nsfw" = 0 AND w."content_rating" COLLATE NOCASE = 'safe' GROUP BY w."format"`,
            },
          },
          { type: "close" },
        ],
      }),
    }).then((r) => r.json());

    const mRow = metaRes.results[0].response.result;
    const manifest = Object.fromEntries(
      mRow.rows[0].map((cell, i) => [mRow.cols[i].name, cell.type === "integer" ? Number(cell.value) : cell.value]),
    );
    const snapshot = manifest.snapshot_id;
    assert(snapshot, "Missing hosted snapshot_id");

    const tursoSlot = {
      origin: originUrl.origin,
      token: readToken,
      snapshot,
      namespace,
    };

    const categories = [
      { category: "exact-and-partial", name: "exact Solo Leveling", req: { q: "Solo Leveling", sort: "relevance", page: 1, pageSize: 24 } },
      { category: "exact-and-partial", name: "partial Solo", req: { q: "Solo", sort: "relevance", page: 1, pageSize: 24 } },
      { category: "typo-and-fuzzy", name: "typo Solo Levling", req: { q: "Solo Levling", sort: "relevance", page: 1, pageSize: 24 } },
      { category: "aliases-and-accents", name: "alias Na Honjaman Level Up", req: { q: "Na Honjaman Level Up", sort: "relevance", page: 1, pageSize: 24 } },
      { category: "aliases-and-accents", name: "author Chugong", req: { q: "Chugong", sort: "relevance", page: 1, pageSize: 24 } },
      { category: "id-and-en", name: "ID source shinigami", req: { sources: ["shinigami"], sort: "latest", page: 1, pageSize: 24 } },
      { category: "id-and-en", name: "EN source mangadex+asura", req: { sources: ["mangadex", "asurascans"], sort: "popular", page: 1, pageSize: 24 } },
      { category: "broad-single-char", name: "single-char q=a", req: { q: "a", sort: "relevance", page: 1, pageSize: 24 } },
      { category: "broad-single-char", name: "broad q=the hero", req: { q: "the hero", sort: "relevance", page: 1, pageSize: 24 } },
      { category: "include-exclude-q13", name: "include Action exclude Harem", req: { genres: ["action"], excludedGenres: ["harem"], onlyAvailable: false, page: 1, pageSize: 24 } },
      { category: "include-exclude-q13", name: "q=the hero exclude Harem (Q13)", req: { q: "the hero", excludedGenres: ["harem"], sort: "relevance", page: 1, pageSize: 24 } },
      { category: "combined-sort", name: "manhwa ongoing fantasy sort=latest", req: { genres: ["fantasy"], formats: ["manhwa"], statuses: ["ongoing"], sort: "latest", page: 1, pageSize: 24 } },
      { category: "multi-page", name: "browse page 3", req: { sort: "popular", page: 3, pageSize: 24 } },
      { category: "empty-and-available", name: "onlyAvailable=true latest", req: { onlyAvailable: true, sort: "latest", page: 1, pageSize: 24 } },
      { category: "empty-and-available", name: "empty nonexistent query", req: { q: "zzzzzz_nonexistent_comic_12345", page: 1, pageSize: 24 } },
    ];

    async function measureOne(item, clearSchemaFirst) {
      if (clearSchemaFirst) clearDiscoveredSchemaCacheForTests();
      let httpRequests = 0;
      let netAndDbMs = 0;
      let rowsRead = 0;
      let rowsWritten = 0;
      let dbDurationMs = 0;

      // Wrap fetch temporarily per isolated sequential/cold measurement when not concurrent.
      const prevFetch = globalThis.fetch;
      const trackMetrics = clearSchemaFirst !== undefined;
      if (trackMetrics && concurrency === 1) {
        // Not used during concurrent phase because global fetch is shared.
      }

      const tStart = performance.now();
      const res = await queryCatalogIndex(item.req, { tursoSlot });
      const e2eMs = performance.now() - tStart;
      return { res, e2eMs };
    }

    // Instrument fetch globally using AsyncLocalStorage-style request tracking is cleaner;
    // since Turso pipeline always hits `${originUrl.origin}/v2/pipeline`, track total telemetry cleanly!
    const metricsTracker = { active: null };
    globalThis.fetch = async (input, init) => {
      const t0 = performance.now();
      const response = await originalFetch(input, init);
      const elapsed = performance.now() - t0;
      const urlStr = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (urlStr.includes("/v2/pipeline") && metricsTracker.active) {
        metricsTracker.active.requests += 1;
        metricsTracker.active.httpMs += elapsed;
        const cloned = response.clone();
        try {
          const json = await cloned.json();
          for (const entry of json.results ?? []) {
            if (entry?.type === "ok") {
              const r = entry.response.result;
              metricsTracker.active.rowsRead += Number.isFinite(r.rows_read) ? r.rows_read : 0;
              metricsTracker.active.rowsWritten += Number.isFinite(r.rows_written) ? r.rows_written : 0;
            }
          }
        } catch {
          // ignore metrics decode failures
        }
      }
      return response;
    };

    const runSample = async (item, cold) => {
      if (cold) clearDiscoveredSchemaCacheForTests();
      const tracker = { requests: 0, httpMs: 0, rowsRead: 0, rowsWritten: 0 };
      metricsTracker.active = tracker;
      const t0 = performance.now();
      let res;
      let timedOutOrError = null;
      try {
        res = await queryCatalogIndex(item.req, { tursoSlot });
        if (!res.available) timedOutOrError = res.reason;
      } catch (err) {
        timedOutOrError = err instanceof Error ? err.message : String(err);
      }
      const e2eMs = performance.now() - t0;
      metricsTracker.active = null;
      return {
        category: item.category,
        name: item.name,
        available: Boolean(res?.available),
        reason: timedOutOrError,
        totalMatched: res?.available ? res.result.totalMatched : null,
        itemCount: res?.available ? res.result.items.length : 0,
        e2eMs: Number(e2eMs.toFixed(2)),
        httpRequests: tracker.requests,
        networkAndDbMs: Number(tracker.httpMs.toFixed(2)),
        appProcessingMs: Number(Math.max(0, e2eMs - tracker.httpMs).toFixed(2)),
        rowsRead: tracker.rowsRead,
        rowsWritten: tracker.rowsWritten,
      };
    };

    console.error("Running COLD queries...");
    const coldResults = [];
    for (const item of categories) {
      const r = await runSample(item, true);
      console.error(`[COLD] ${r.name}: ${r.e2eMs}ms av=${r.available} reason=${r.reason} rr=${r.rowsRead}`);
      coldResults.push(r);
    }

    console.error("Warming schema cache + running WARM queries...");
    await runSample(categories[12], false);
    const warmResults = [];
    for (const item of categories) {
      const r = await runSample(item, false);
      console.error(`[WARM] ${r.name}: ${r.e2eMs}ms av=${r.available} reason=${r.reason} rr=${r.rowsRead}`);
      warmResults.push(r);
    }

    console.error(`Running CONCURRENT (${concurrency} workers x 24 requests)...`);
    metricsTracker.active = { requests: 0, httpMs: 0, rowsRead: 0, rowsWritten: 0 };
    const concurrentPool = [
      categories[0],
      categories[1],
      categories[5],
      categories[7],
      categories[9],
      categories[12],
      categories[13],
      categories[11],
    ];
    const concurrentWork = Array.from({ length: 24 }, (_, idx) => concurrentPool[idx % concurrentPool.length]);
    const concurrentResults = new Array(concurrentWork.length);
    let nextIdx = 0;
    const concStart = performance.now();
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (nextIdx < concurrentWork.length) {
          const i = nextIdx++;
          const qItem = concurrentWork[i];
          const t0 = performance.now();
          let available = false;
          let reason = null;
          try {
            const res = await queryCatalogIndex(qItem.req, { tursoSlot });
            available = Boolean(res.available);
            reason = res.available ? null : res.reason;
          } catch (err) {
            reason = err instanceof Error ? err.message : String(err);
          }
          concurrentResults[i] = {
            name: qItem.name,
            available,
            reason,
            e2eMs: Number((performance.now() - t0).toFixed(2)),
          };
        }
      }),
    );
    const concurrentWallMs = Number((performance.now() - concStart).toFixed(2));
    const concurrentStats = metricsTracker.active;
    metricsTracker.active = null;

    const extractPlan = (resEntry) =>
      resEntry.response.result.rows.map((r) => r.at(-1)?.value ?? "");

    const warmOk = warmResults.filter((r) => r.available);
    const coldOk = coldResults.filter((r) => r.available);
    const concOk = concurrentResults.filter((r) => r.available);

    const report = {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      target: {
        origin: originUrl.origin,
        namespace,
        snapshotId: snapshot,
        sourceSha256: manifest.source_sha256,
        worksCount: manifest.works_count,
        bindingsCount: manifest.bindings_count,
        chaptersCount: manifest.chapters_count,
        taxonomyKnownCount: manifest.taxonomy_known_count,
        credentialScope: "ro",
      },
      workloadAssumptions: {
        providerTimeoutBudgetMs: 2500,
        targetP95Ms: 2000,
        concurrencyWorkers: concurrency,
        concurrentRequests: concurrentResults.length,
        concurrentMix: "browse, single-char search, title search, source filter, taxonomy filter, available filter",
      },
      queryPlans: {
        popularBrowse: extractPlan(metaRes.results[1]),
        formatFacets: extractPlan(metaRes.results[2]),
      },
      summary: {
        cold: {
          ...summarizeLatencies(coldResults.map((r) => r.e2eMs)),
          successRatePct: Number(((coldOk.length / coldResults.length) * 100).toFixed(2)),
          timeoutOrErrorCount: coldResults.length - coldOk.length,
          totalRowsRead: coldResults.reduce((s, r) => s + r.rowsRead, 0),
        },
        warm: {
          ...summarizeLatencies(warmResults.map((r) => r.e2eMs)),
          successRatePct: Number(((warmOk.length / warmResults.length) * 100).toFixed(2)),
          timeoutOrErrorCount: warmResults.length - warmOk.length,
          totalRowsRead: warmResults.reduce((s, r) => s + r.rowsRead, 0),
          meetsP95Under2000ms:
            warmOk.length === warmResults.length &&
            summarizeLatencies(warmResults.map((r) => r.e2eMs)).p95Ms <= 2000,
        },
        concurrent: {
          ...summarizeLatencies(concurrentResults.map((r) => r.e2eMs)),
          wallMs: concurrentWallMs,
          successRatePct: Number(((concOk.length / concurrentResults.length) * 100).toFixed(2)),
          timeoutOrErrorCount: concurrentResults.length - concOk.length,
          totalRowsRead: concurrentStats.rowsRead,
          meetsP95Under2000ms:
            concOk.length === concurrentResults.length &&
            summarizeLatencies(concurrentResults.map((r) => r.e2eMs)).p95Ms <= 2000,
        },
      },
      cold: coldResults,
      warm: warmResults,
      concurrent: concurrentResults,
    };

    await mkdir(dirname(resolve(values.out)), { recursive: true });
    await writeFile(resolve(values.out), `${JSON.stringify(report, null, 2)}\n`, "utf8");
    console.log(JSON.stringify({ out: values.out, summary: report.summary }, null, 2));
  } finally {
    globalThis.fetch = originalFetch;
    await vite.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
