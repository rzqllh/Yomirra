/**
 * Non-destructive local workload benchmark for Yomirra.
 * Executes real server/shared modules via Vite SSR loader with in-memory mocks
 * for Redis, upstream HTTP, and source adapters. Makes zero external network calls.
 *
 * Usage:
 *   node scripts/benchmark-yomirra-workload.mjs [--out <path>] [--label <name>]
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { performance } from "node:perf_hooks";
import { createServer } from "vite";
import { NextRequest } from "next/server.js";

const args = process.argv.slice(2);
const outIdx = args.indexOf("--out");
const labelIdx = args.indexOf("--label");
const outPath = outIdx >= 0 && args[outIdx + 1] ? args[outIdx + 1] : null;
const label = labelIdx >= 0 && args[labelIdx + 1] ? args[labelIdx + 1] : "snapshot";

// Safe deterministic test-only secret in process env (never reads .env secrets).
process.env.IMAGE_PROXY_SECRET = process.env.IMAGE_PROXY_SECRET || "benchmark-image-proxy-secret-32-chars!!";
process.env.REDIS_URL = process.env.REDIS_URL || "redis://127.0.0.1:6379";

function buildMockRedis() {
  const kv = new Map();
  const zsets = new Map();
  const lists = new Map();
  const counts = { total: 0, byCmd: {} };

  const bump = (cmd) => {
    counts.total += 1;
    counts.byCmd[cmd] = (counts.byCmd[cmd] || 0) + 1;
  };

  const api = {
    status: "ready",
    isCircuitOpen: () => false,
    isCommandAllowed: () => true,
    on: () => api,
    async get(key) {
      bump("GET");
      return kv.has(key) ? kv.get(key) : null;
    },
    async mget(...rawKeys) {
      bump("MGET");
      const keys = Array.isArray(rawKeys[0]) ? rawKeys[0] : rawKeys;
      return keys.map((k) => (kv.has(k) ? kv.get(k) : null));
    },
    async set(key, value) {
      bump("SET");
      kv.set(key, String(value));
      return "OK";
    },
    async setex(key, _ttl, value) {
      bump("SETEX");
      kv.set(key, String(value));
      return "OK";
    },
    async lpush(key, value) {
      bump("LPUSH");
      const arr = lists.get(key) || [];
      arr.unshift(String(value));
      lists.set(key, arr);
      return arr.length;
    },
    async ltrim(key, start, stop) {
      bump("LTRIM");
      const arr = lists.get(key) || [];
      lists.set(key, arr.slice(start, stop + 1));
      return "OK";
    },
    async lrange(key, start, stop) {
      bump("LRANGE");
      const arr = lists.get(key) || [];
      return arr.slice(start, stop < 0 ? undefined : stop + 1);
    },
    async expire() {
      bump("EXPIRE");
      return 1;
    },
    async zcard(key) {
      bump("ZCARD");
      return (zsets.get(key) || new Map()).size;
    },
    async zrange(key, start, stop) {
      bump("ZRANGE");
      const map = zsets.get(key) || new Map();
      const sorted = [...map.entries()].sort((a, b) => a[1] - b[1]).map(([k]) => k);
      return sorted.slice(start, stop < 0 ? undefined : stop + 1);
    },
    async zrevrange(key, start, stop) {
      bump("ZREVRANGE");
      const map = zsets.get(key) || new Map();
      const sorted = [...map.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k);
      return sorted.slice(start, stop < 0 ? undefined : stop + 1);
    },
    async eval(_script, _numKeys, key) {
      bump("EVAL");
      const prev = Number(kv.get(key) || "0") + 1;
      kv.set(key, String(prev));
      return [prev, 60];
    },
    pipeline() {
      const queued = [];
      const chain = {
        set(k, v) { queued.push(["SET", () => { kv.set(k, String(v)); return "OK"; }]); return chain; },
        setex(k, _ttl, v) { queued.push(["SETEX", () => { kv.set(k, String(v)); return "OK"; }]); return chain; },
        zadd(k, score, member) {
          queued.push(["ZADD", () => {
            const m = zsets.get(k) || new Map();
            m.set(member, score);
            zsets.set(k, m);
            return 1;
          }]);
          return chain;
        },
        lpush(k, v) {
          queued.push(["LPUSH", () => {
            const arr = lists.get(k) || [];
            arr.unshift(String(v));
            lists.set(k, arr);
            return arr.length;
          }]);
          return chain;
        },
        ltrim(k, s, e) {
          queued.push(["LTRIM", () => {
            const arr = lists.get(k) || [];
            lists.set(k, arr.slice(s, e + 1));
            return "OK";
          }]);
          return chain;
        },
        expire() { queued.push(["EXPIRE", () => 1]); return chain; },
        lrange(k, s, e) {
          queued.push(["LRANGE", () => {
            const arr = lists.get(k) || [];
            return arr.slice(s, e < 0 ? undefined : e + 1);
          }]);
          return chain;
        },
        del(k) { queued.push(["DEL", () => { kv.delete(k); return 1; }]); return chain; },
        zremrangebyrank() { queued.push(["ZREMRANGEBYRANK", () => 0]); return chain; },
        async exec() {
          for (const [cmd] of queued) bump(cmd);
          return queued.map(([, fn]) => [null, fn()]);
        },
      };
      return chain;
    },
    resetMetrics() {
      counts.total = 0;
      counts.byCmd = {};
    },
    getMetrics() {
      return { total: counts.total, byCmd: { ...counts.byCmd } };
    },
    clearAll() {
      kv.clear();
      zsets.clear();
      lists.clear();
      counts.total = 0;
      counts.byCmd = {};
    },
  };
  return api;
}

const mockRedis = buildMockRedis();

async function main() {
  const vite = await createServer({
    root: process.cwd(),
    server: { middlewareMode: true },
    appType: "custom",
    optimizeDeps: { noDiscovery: true },
    resolve: {
      alias: {
        "@": path.resolve(process.cwd(), "src"),
      },
    },
  });

  try {
    // Load and bind globalThis.redis BEFORE loading cache/route consumers.
    const redisMod = await vite.ssrLoadModule("/src/server/lib/cache/redis.ts");
    // Override exported methods on singleton redis object in place
    Object.assign(redisMod.redis, {
      get: mockRedis.get,
      mget: mockRedis.mget,
      set: mockRedis.set,
      setex: mockRedis.setex,
      lpush: mockRedis.lpush,
      ltrim: mockRedis.ltrim,
      lrange: mockRedis.lrange,
      expire: mockRedis.expire,
      zcard: mockRedis.zcard,
      zrange: mockRedis.zrange,
      zrevrange: mockRedis.zrevrange,
      eval: mockRedis.eval,
      pipeline: mockRedis.pipeline,
      isCircuitOpen: mockRedis.isCircuitOpen,
      isCommandAllowed: mockRedis.isCommandAllowed,
    });
    Object.defineProperty(redisMod.redis, "status", { value: "ready", configurable: true });

    const signMod = await vite.ssrLoadModule("/src/server/lib/sign-proxy-url.ts");
    const outboundMod = await vite.ssrLoadModule("/src/server/lib/security/outbound-policy.ts");
    const imageRoute = await vite.ssrLoadModule("/src/app/api/proxy/image/route.ts");
    const filtersRoute = await vite.ssrLoadModule("/src/app/api/sources/[sourceId]/filters/route.ts");
    const popularRoute = await vite.ssrLoadModule("/src/app/api/sources/[sourceId]/popular/route.ts");
    const searchRoute = await vite.ssrLoadModule("/src/app/api/sources/search/route.ts");
    const healthStoreMod = await vite.ssrLoadModule("/src/server/lib/sources/health/health-store.ts");
    const sourceMgrMod = await vite.ssrLoadModule("/src/server/lib/sources/source-manager.ts");
    const aiSummaryRoute = await vite.ssrLoadModule("/src/app/api/ai/summary/route.ts");
    const featureFlagsMod = await vite.ssrLoadModule("/src/shared/lib/feature-flags.ts");
    const siteConfigMod = await vite.ssrLoadModule("/src/shared/types/site-config.ts");

    // 1. Mock safeFetch for deterministic in-memory image proxy payload (~180 KB per chapter page)
    const fakePageBytes = new Uint8Array(180 * 1024).fill(0xab);
    const origSafeFetch = outboundMod.safeFetch;
    // Patch safeFetch only when running benchmark
    const fakeImageResponse = () =>
      new Response(fakePageBytes.slice(), {
        status: 200,
        headers: { "Content-Type": "image/jpeg" },
      });

    // Patch global fetch only for any accidental call check
    const externalCalls = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (input) => {
      externalCalls.push(String(input));
      throw new Error(`Unexpected external fetch in offline benchmark: ${String(input)}`);
    };

    // Stub KomikuII + MangaDex adapters on sourceManager for zero-network search/popular/filters benchmark
    const sampleItems = Array.from({ length: 12 }, (_, i) => ({
      id: `item-${i + 1}`,
      title: `Sample Manga ${i + 1}`,
      coverUrl: `https://cdn.example.test/cover-${i + 1}.jpg`,
      format: "Manhwa",
      status: "ONGOING",
      genres: i === 2 ? ["Action", "Harem"] : ["Action", "Fantasy"],
      contentRating: "safe",
    }));

    const origGetSource = sourceMgrMod.sourceManager.getSource.bind(sourceMgrMod.sourceManager);
    const mockAdapter = (id) => ({
      id,
      name: id,
      baseUrl: "https://mock.example.test",
      isEnabled: true,
      isInstalled: true,
      isNsfw: false,
      isDynamic: false,
      capabilities: {
        popular: true,
        latest: true,
        search: true,
        detail: true,
        chapters: true,
        pages: true,
        filters: true,
      },
      async getPopular() {
        return { mangas: sampleItems, hasNextPage: true };
      },
      async getLatest() {
        return { mangas: sampleItems, hasNextPage: true };
      },
      async search() {
        return { mangas: sampleItems, hasNextPage: true };
      },
      async getFilters() {
        return {
          genres: [{ id: "Action", name: "Action" }, { id: "Harem", name: "Harem" }],
          formats: [{ id: "Manhwa", name: "Manhwa" }],
          statuses: [{ id: "Ongoing", name: "Ongoing" }],
          sorts: [{ id: "popular", name: "Popular" }],
        };
      },
    });
    sourceMgrMod.sourceManager.getSource = async (id) => mockAdapter(id);

    // A. Benchmark Search Miss Redis Commands + Cache Header
    mockRedis.clearAll();
    const searchUrl = "https://yomirra.test/api/sources/search?q=solo&sources=komiku,shinigami&page=1&hideNsfw=true";
    const tSearch0 = performance.now();
    const searchRes = await searchRoute.GET(new NextRequest(searchUrl));
    const searchBody = await searchRes.text();
    const searchCpuMs = Number((performance.now() - tSearch0).toFixed(3));
    const searchRedisMetrics = mockRedis.getMetrics();
    const searchCacheControl = searchRes.headers.get("cache-control") || "";

    // B. Benchmark Filters Route Cacheability & Redis Hit
    mockRedis.resetMetrics();
    const filtersUrl = "https://yomirra.test/api/sources/komiku/filters";
    const tFilters0 = performance.now();
    const filtersRes1 = await filtersRoute.GET(new NextRequest(filtersUrl), { params: Promise.resolve({ sourceId: "komiku" }) });
    await filtersRes1.text();
    const filtersRes2 = await filtersRoute.GET(new NextRequest(filtersUrl), { params: Promise.resolve({ sourceId: "komiku" }) });
    await filtersRes2.text();
    const filtersCpuMs = Number(((performance.now() - tFilters0) / 2).toFixed(3));
    const filtersCacheControl = filtersRes1.headers.get("cache-control") || "";

    // C. Benchmark Popular Route Cacheability
    mockRedis.resetMetrics();
    const popUrl = "https://yomirra.test/api/sources/komiku/popular?page=1&hideNsfw=true&languages=id&dataSaver=false";
    const tPop0 = performance.now();
    const popRes = await popularRoute.GET(new NextRequest(popUrl), { params: Promise.resolve({ sourceId: "komiku" }) });
    const popBody = await popRes.text();
    const popCpuMs = Number((performance.now() - tPop0).toFixed(3));
    const popCacheControl = popRes.headers.get("cache-control") || "";

    // D. Benchmark HealthStore 9-source snapshot write + rolling stats read Redis commands
    mockRedis.resetMetrics();
    const sourceIds = ["komiku", "komiku-ii", "shinigami", "westmanga", "mangadex", "asurascans", "doujindesu", "komiknesia", "mangathemesia"];
    const tHealth0 = performance.now();
    for (const sid of sourceIds) {
      await healthStoreMod.sourceHealthStore.recordSnapshot({
        sourceId: sid,
        status: "HEALTHY",
        stage: "search",
        latencyMs: 120,
        resolvedHost: "example.test",
        lastCheckedAt: new Date().toISOString(),
        lastSuccessAt: new Date().toISOString(),
        lastFailureAt: null,
        consecutiveFailures: 0,
      });
    }
    if (typeof healthStoreMod.sourceHealthStore.getAllRollingStats === "function") {
      await healthStoreMod.sourceHealthStore.getAllRollingStats(sourceIds);
    } else {
      for (const sid of sourceIds) {
        await healthStoreMod.sourceHealthStore.getRollingStats(sid);
      }
    }
    const healthCpuMs = Number((performance.now() - tHealth0).toFixed(3));
    const healthRedisMetrics = mockRedis.getMetrics();

    // E. Inspect Image Proxy Cacheability & DataSaver /_next/image double-invocation status
    // Note: in vite SSR we inspect signImageUrl output and reader-image.tsx condition directly + proxy/image header policy
    const signedStableUrl = signMod.signImageUrl("https://cdnkomiku.xyz/chapters/1/page-1.jpg", "https://01.komiku.asia/");
    const signedEphemeralUrl = signMod.signImageUrl("https://cmdxd98sb0x3yprd.mangadex.network/data/hash/1.jpg");
    const readerImageSrc = fs.readFileSync("src/features/reader/components/reader-image.tsx", "utf8");
    const pagedReaderSrc = fs.readFileSync("src/features/reader/components/paged-reader.tsx", "utf8");
    const proxyImageSrc = fs.readFileSync("src/app/api/proxy/image/route.ts", "utf8");
    const detailPageSrc = fs.readFileSync("src/app/(web)/manga/[sourceId]/[mangaId]/page.tsx", "utf8");
    const useSyncSrc = fs.readFileSync("src/shared/hooks/use-sync.ts", "utf8");

    const proxyImageRoutesThroughNextImageOnDataSaver =
      !readerImageSrc.includes("currentUrl.startsWith(\"/api/proxy/image\")") &&
      !readerImageSrc.includes("currentUrl.startsWith('/api/proxy/image')");
    const pagedPreloadRoutesThroughNextImageOnDataSaver =
      !pagedReaderSrc.includes("page.url.startsWith(\"/api/proxy/image\")") &&
      !pagedReaderSrc.includes("page.url.startsWith('/api/proxy/image')");

    const proxyImageEmitsPublicCdnCache =
      proxyImageSrc.includes("s-maxage=") && proxyImageSrc.includes("public,");
    const detailPageDeduplicatesWithReactCache =
      detailPageSrc.includes("cache(") || detailPageSrc.includes("React.cache(");
    const legacyLibrarySkippedAfterConfirmedEmpty =
      useSyncSrc.includes("yomirra-library-legacy-empty");

    // Check public AI route gate
    const aiRes = await aiSummaryRoute.POST(
      new NextRequest("https://yomirra.test/api/ai/summary", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Solo Leveling" }),
      })
    );

    const flags = featureFlagsMod.getFeatureFlags();
    const defaultSiteFlags = siteConfigMod.DEFAULT_SITE_CONFIG.features;

    // Modeled session comparison grounded in observed header/code behavior and 180 KB avg page
    // Note: clearly labeled as modeled projection from measured handler attributes.
    const chapterPages = 30;
    const avgPageBytes = 180 * 1024;
    const repeatReadersFactor = 0.70; // 70% repeat reads across CDN-cacheable chapters
    const stableImageCdnHitShare = proxyImageEmitsPublicCdnCache ? 0.70 : 0.0;
    const originBytesPerChapterRead = Math.round(chapterPages * avgPageBytes * (1 - stableImageCdnHitShare));
    const originInvocationsPerChapterRead =
      (proxyImageEmitsPublicCdnCache ? Math.round(chapterPages * (1 - stableImageCdnHitShare)) : chapterPages) +
      (proxyImageRoutesThroughNextImageOnDataSaver ? Math.round(chapterPages * 0.25) : 0) +
      1; // pages endpoint

    const result = {
      label,
      gitHead: process.env.GIT_HEAD || undefined,
      timestampUtc: new Date().toISOString(),
      externalFetchCallsMade: externalCalls.length,
      measured: {
        searchMiss: {
          status: searchRes.status,
          cpuMs: searchCpuMs,
          responseBytes: Buffer.byteLength(searchBody, "utf8"),
          cacheControl: searchCacheControl,
          isCdnCacheable: /\bpublic\b/.test(searchCacheControl) && /\bs-maxage=/.test(searchCacheControl),
          redisCommandsTotal: searchRedisMetrics.total,
          redisCommandsByType: searchRedisMetrics.byCmd,
        },
        filtersRoute: {
          status: filtersRes1.status,
          avgCpuMs: filtersCpuMs,
          cacheControl: filtersCacheControl,
          isCdnCacheable: /\bpublic\b/.test(filtersCacheControl) && /\bs-maxage=/.test(filtersCacheControl),
        },
        popularRoute: {
          status: popRes.status,
          cpuMs: popCpuMs,
          responseBytes: Buffer.byteLength(popBody, "utf8"),
          cacheControl: popCacheControl,
          isCdnCacheable: /\bpublic\b/.test(popCacheControl) && /\bs-maxage=/.test(popCacheControl),
        },
        health9SourcesCycle: {
          cpuMs: healthCpuMs,
          redisCommandsTotal: healthRedisMetrics.total,
          redisCommandsByType: healthRedisMetrics.byCmd,
        },
        publicAiSummaryGate: {
          status: aiRes.status,
          enableAiSearchIntelligenceDefault: flags.enableAiSearchIntelligence,
          semanticSearchEnabledDefault: defaultSiteFlags.semanticSearchEnabled,
        },
        imageProxyAndReaderInspection: {
          signedStableUrlSample: signedStableUrl.split("&sig=")[0] + "&sig=<redacted>",
          signedEphemeralUrlSample: signedEphemeralUrl.split("&sig=")[0] + "&sig=<redacted>",
          proxyImageEmitsPublicCdnCache,
          proxyImageRoutesThroughNextImageOnDataSaver,
          pagedPreloadRoutesThroughNextImageOnDataSaver,
          detailPageDeduplicatesWithReactCache,
          legacyLibrarySkippedAfterConfirmedEmpty,
        },
      },
      modeledEquivalentChapter: {
        assumptions: "30 pages/chapter @ 180 KB/page, 70% CDN cache hit when s-maxage public enabled, 25% dataSaver share when /_next/image double-burn active",
        originBytesPerChapterRead,
        originInvocationsPerChapterRead,
        repeatReadersFactor,
      },
    };

    // Restore
    globalThis.fetch = origFetch;
    sourceMgrMod.sourceManager.getSource = origGetSource;
    void origSafeFetch;

    const json = JSON.stringify(result, null, 2);
    if (outPath) {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, json + "\n", "utf8");
    }
    console.log(json);
  } finally {
    await vite.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
