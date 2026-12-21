import { fileURLToPath, pathToFileURL } from "node:url";
import { createServer } from "vite";

const MIN_LIMIT = 1;
const MAX_LIMIT = 50;
const DEFAULT_LIMIT = 20;
const SOURCE_CONCURRENCY = 2;

export function parseSeedArgs(args) {
  let mode = null;
  let limit = DEFAULT_LIMIT;
  let sources = null;
  let seenLimit = false;
  let seenSources = false;

  for (const arg of args) {
    if (arg === "--dry-run" || arg === "--apply") {
      if (mode !== null) {
        return { ok: false, error: "Conflicting or duplicate mode flag" };
      }
      mode = arg === "--apply" ? "apply" : "dry-run";
    } else if (arg.startsWith("--limit=")) {
      if (seenLimit) {
        return { ok: false, error: "Duplicate --limit flag" };
      }
      seenLimit = true;
      const raw = arg.slice("--limit=".length);
      if (!/^\d+$/.test(raw)) {
        return { ok: false, error: "--limit must be an integer between 1 and 50" };
      }
      const parsed = Number(raw);
      if (parsed < MIN_LIMIT || parsed > MAX_LIMIT) {
        return { ok: false, error: "--limit must be an integer between 1 and 50" };
      }
      limit = parsed;
    } else if (arg.startsWith("--sources=")) {
      if (seenSources) {
        return { ok: false, error: "Duplicate --sources flag" };
      }
      seenSources = true;
      const list = arg
        .slice("--sources=".length)
        .split(",")
        .map((id) => id.trim().toLowerCase())
        .filter(Boolean);
      if (list.length === 0) {
        return { ok: false, error: "--sources must include at least one source id" };
      }
      sources = [...new Set(list)];
    } else {
      return { ok: false, error: `Unknown argument: ${arg}` };
    }
  }

  return { ok: true, mode: mode ?? "dry-run", limit, sources };
}

function isWriteToken(token) {
  if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return false;
  try {
    const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
    return claims.a === "rw" && (claims.exp == null || claims.exp > Date.now() / 1000);
  } catch {
    return false;
  }
}

function parseLatestChapterNumber(value) {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  if (typeof value !== "string") return null;
  const match = value.match(/(\d+(?:\.\d+)?)/);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function toCandidate(sourceId, language, manga) {
  const sourceSlug = typeof manga?.id === "string" ? manga.id.trim() : "";
  const title = typeof manga?.title === "string" ? manga.title.trim() : "";
  if (!sourceSlug || !title) return null;
  return {
    sourceId,
    sourceSlug,
    title,
    coverUrl: typeof manga.coverUrl === "string" && manga.coverUrl.trim() ? manga.coverUrl.trim() : null,
    format: typeof manga.format === "string" && manga.format.trim() ? manga.format.trim() : null,
    status: typeof manga.status === "string" && manga.status.trim() ? manga.status.trim() : null,
    language: language || "id",
    alternativeTitles: Array.isArray(manga.alternativeTitles) ? manga.alternativeTitles : undefined,
    author: typeof manga.author === "string" && manga.author.trim() ? manga.author.trim() : null,
    latestChapterNum: parseLatestChapterNumber(manga.latestChapter),
  };
}

function roundRobinCandidates(perSource, limit) {
  const seen = new Set();
  const output = [];
  let cursor = 0;

  while (output.length < limit) {
    let addedInRound = false;
    for (const bucket of perSource) {
      if (cursor >= bucket.items.length) continue;
      addedInRound = true;
      const candidate = bucket.items[cursor];
      const key = `${candidate.sourceId}::${candidate.sourceSlug}`;
      if (!seen.has(key)) {
        seen.add(key);
        output.push(candidate);
        if (output.length >= limit) break;
      }
    }
    if (!addedInRound) break;
    cursor += 1;
  }

  return output;
}

async function mapWithConcurrency(items, concurrency, fn) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      results[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return results;
}

export async function loadSeedRuntime() {
  const vite = await createServer({
    root: fileURLToPath(new URL("../", import.meta.url)),
    configFile: false,
    envFile: false,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    resolve: { alias: { "@": fileURLToPath(new URL("../src", import.meta.url)) } },
  });
  try {
    const loadServer = (name) => vite.ssrLoadModule(`/src/server/lib/${name}.ts`);
    const loadShared = (name) => vite.ssrLoadModule(`/src/shared/${name}.ts`);
    const { getEnabledSourceManifests } = await loadServer("sources/manifest-registry");
    const { sourceManager } = await loadServer("sources/source-manager");
    const { resolveCanonicalCandidate } = await loadServer("sources/canonical-matcher");
    const { TursoCanonicalStore } = await loadServer("sources/canonical-store");
    const { createTursoWriteClientFromEnv } = await loadServer("metadata/turso-write");
    const { GeminiGateway } = await loadServer("ai/gemini-gateway");
    const { sourceRegistry } = await loadShared("sources/source-registry");
    return {
      getEnabledSourceManifests,
      sourceManager,
      resolveCanonicalCandidate,
      TursoCanonicalStore,
      createTursoWriteClientFromEnv,
      GeminiGateway,
      sourceRegistry,
    };
  } finally {
    await vite.close();
  }
}

export async function runSeedCanonical(
  args,
  env,
  { log = console.log, fetchImpl, runtime, createStore } = {},
) {
  const parsed = parseSeedArgs(args);
  if (!parsed.ok) {
    log(`Usage: node scripts/seed-canonical.mjs [--dry-run | --apply] [--limit=20] [--sources=id1,id2]`);
    log(parsed.error);
    return 2;
  }

  const rt = runtime ?? (await loadSeedRuntime());
  const apply = parsed.mode === "apply";

  const tursoUrlOk = Boolean(
    rt.createTursoWriteClientFromEnv({
      YOMIRRA_TURSO_URL: env.YOMIRRA_TURSO_URL,
      YOMIRRA_TURSO_WRITE_TOKEN: "format-check",
    }),
  );
  const tursoTokenOk = isWriteToken(env.YOMIRRA_TURSO_WRITE_TOKEN ?? "");
  log(`YOMIRRA_TURSO_URL ${tursoUrlOk ? "ready" : env.YOMIRRA_TURSO_URL?.trim() ? "invalid" : "missing"}`);
  log(`YOMIRRA_TURSO_WRITE_TOKEN ${tursoTokenOk ? "ready" : env.YOMIRRA_TURSO_WRITE_TOKEN?.trim() ? "invalid" : "missing"}`);

  if (apply && (!tursoUrlOk || !tursoTokenOk)) {
    log("Preflight failed. No rows written.");
    return 1;
  }

  const metadataById = new Map(rt.sourceRegistry.map((entry) => [entry.id.toLowerCase(), entry]));
  const filterSet = parsed.sources ? new Set(parsed.sources) : null;
  const targets = rt.getEnabledSourceManifests().filter((manifest) => {
    const meta = metadataById.get(manifest.id.toLowerCase());
    if (!meta || meta.isNsfw || meta.maintenance) return false;
    if (filterSet && !filterSet.has(manifest.id.toLowerCase())) return false;
    return true;
  });

  const failedSources = [];
  const fetchedBuckets = await mapWithConcurrency(targets, SOURCE_CONCURRENCY, async (manifest) => {
    const sourceId = manifest.id.toLowerCase();
    const collected = [];
    let anySuccess = false;
    try {
      const adapter = await rt.sourceManager.getSource(sourceId);
      for (const method of ["getPopular", "getLatest"]) {
        if (typeof adapter[method] !== "function") continue;
        try {
          const page = await adapter[method](1);
          anySuccess = true;
          const mangas = Array.isArray(page?.mangas) ? page.mangas : [];
          for (const manga of mangas) {
            const candidate = toCandidate(sourceId, manifest.language, manga);
            if (candidate) collected.push(candidate);
          }
        } catch {
          // One failing feed must not block the other feed on the same source.
        }
      }
      if (!anySuccess) {
        failedSources.push(sourceId);
      }
    } catch {
      failedSources.push(sourceId);
    }
    return { sourceId, items: collected };
  });

  const candidates = roundRobinCandidates(fetchedBuckets, parsed.limit);
  const summary = {
    mode: parsed.mode,
    sourcesAttempted: targets.length,
    failedSources: failedSources.length,
    scanned: candidates.length,
    created: 0,
    matched: 0,
    existing: 0,
    skipped: 0,
  };

  if (!apply) {
    log(JSON.stringify(summary));
    return 0;
  }

  const store =
    createStore?.(env) ??
    new rt.TursoCanonicalStore(rt.createTursoWriteClientFromEnv(env, { fetchImpl }));
  // Explicitly disabled gateway guarantees zero live Gemini calls during seeding.
  const disabledGateway = new rt.GeminiGateway({ upstream: null, enabled: false });

  for (const candidate of candidates) {
    try {
      const resolution = await rt.resolveCanonicalCandidate(candidate, {
        store,
        gateway: disabledGateway,
        awaitBackgroundVerification: true,
      });
      if (resolution.decision === "created" || resolution.decision === "verification_unavailable" || resolution.decision === "rejected_verification") {
        summary.created += 1;
      } else if (resolution.decision === "existing_mapping") {
        summary.existing += 1;
      } else if (resolution.decision === "matched_high_confidence" || resolution.decision === "matched_verified") {
        summary.matched += 1;
      } else {
        summary.skipped += 1;
      }
    } catch {
      summary.skipped += 1;
    }
  }

  log(JSON.stringify(summary));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await runSeedCanonical(process.argv.slice(2), process.env);
  } catch {
    console.error("Unable to run canonical seeder. Check local dependencies and environment.");
    process.exitCode = 1;
  }
}
