import { performance } from "node:perf_hooks";

export const SEMANTIC_MODEL_ID = "Xenova/multilingual-e5-small";
export const SEMANTIC_MODEL_LICENSE = "MIT (weights) / Apache-2.0 (@huggingface/transformers)";
export const SEMANTIC_MODEL_DIMS = 384;
export const SEMANTIC_DEFAULT_TIMEOUT_MS = 1500;
export const SEMANTIC_MAX_CONCURRENT = 4;

const QUERY_CACHE_MAX = 256;
const QUERY_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_QUERY_CHARS = 512;

type FeatureExtractor = (
  text: string | readonly string[],
  options?: { pooling: "mean"; normalize: boolean },
) => Promise<{ data: Float32Array | number[]; dims?: number[] }>;

export type SemanticEmbedOutcome =
  | {
      ok: true;
      vector: Float32Array;
      inferMs: number;
      cacheHit: boolean;
      modelLoadedCold: boolean;
    }
  | {
      ok: false;
      reason: "disabled" | "empty-query" | "concurrency-limit" | "timeout" | "runtime-error";
      inferMs: number;
    };

const queryCache = new Map<string, { expiresAt: number; vector: Float32Array }>();
let singletonPromise: Promise<FeatureExtractor> | null = null;
let loadedExtractor: FeatureExtractor | null = null;
let testEmbedder: ((prefixedText: string) => Promise<Float32Array | null>) | null = null;
let activeInferences = 0;
let lastLoadMs: number | null = null;
let lastLoadError: string | null = null;

export function isSemanticModelEnabled(): boolean {
  const raw = process.env.YOMIRRA_SEMANTIC_MODEL_ENABLED?.trim().toLowerCase();
  if (raw === "yes" || raw === "true" || raw === "1") return true;
  if (raw === "no" || raw === "false" || raw === "0") return false;
  return process.env.NODE_ENV !== "test";
}

export function resolveSemanticTimeoutMs(): number {
  const parsed = Number(process.env.YOMIRRA_SEMANTIC_TIMEOUT_MS);
  if (Number.isFinite(parsed) && parsed >= 50 && parsed <= 30_000) {
    return Math.floor(parsed);
  }
  return SEMANTIC_DEFAULT_TIMEOUT_MS;
}

export function formatE5Query(query: string): string {
  return `query: ${query.trim()}`;
}

export function formatE5Passage(passage: string): string {
  return `passage: ${passage.trim()}`;
}

export function l2Normalize(vec: ArrayLike<number>): Float32Array {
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

export function quantizeUnitVectorInt8(vec: Float32Array): Int8Array {
  const normalized = l2Normalize(vec);
  const out = new Int8Array(normalized.length);
  for (let i = 0; i < normalized.length; i += 1) {
    const scaled = Math.round(normalized[i] * 127);
    out[i] = Math.max(-127, Math.min(127, scaled));
  }
  return out;
}

export function dotInt8WithFloat(
  queryVec: Float32Array,
  buf: Int8Array,
  offset: number,
  dims: number = SEMANTIC_MODEL_DIMS,
): number {
  if (queryVec.length < dims || offset < 0 || offset + dims > buf.length) return 0;
  let sum = 0;
  for (let i = 0; i < dims; i += 1) {
    sum += queryVec[i] * buf[offset + i];
  }
  return sum / 127;
}

function getCachedQueryVector(key: string): Float32Array | null {
  const entry = queryCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    queryCache.delete(key);
    return null;
  }
  queryCache.delete(key);
  queryCache.set(key, entry);
  return entry.vector;
}

function setCachedQueryVector(key: string, vector: Float32Array): void {
  if (queryCache.has(key)) {
    queryCache.delete(key);
  } else if (queryCache.size >= QUERY_CACHE_MAX) {
    const oldest = queryCache.keys().next().value;
    if (oldest !== undefined) queryCache.delete(oldest);
  }
  queryCache.set(key, { expiresAt: Date.now() + QUERY_CACHE_TTL_MS, vector });
}

export function setSemanticEmbedderForTests(
  fn: ((prefixedText: string) => Promise<Float32Array | null>) | null,
): void {
  testEmbedder = fn;
  queryCache.clear();
  activeInferences = 0;
}

export function clearSemanticModelCacheForTests(): void {
  queryCache.clear();
}

export function resolveSemanticCacheDir(): string | undefined {
  return process.env.YOMIRRA_SEMANTIC_CACHE_DIR?.trim() || process.env.HF_HOME?.trim() || undefined;
}

export async function getSemanticExtractor(): Promise<FeatureExtractor> {
  if (loadedExtractor) return loadedExtractor;
  if (singletonPromise) return singletonPromise;

  const t0 = performance.now();
  singletonPromise = (async () => {
    try {
      const transformers = await import("@huggingface/transformers");
      const cacheDir = resolveSemanticCacheDir();
      if (cacheDir) {
        transformers.env.cacheDir = cacheDir;
      }
      const extractor = (await transformers.pipeline("feature-extraction", SEMANTIC_MODEL_ID, {
        dtype: "q8",
      })) as unknown as FeatureExtractor;
      loadedExtractor = extractor;
      lastLoadMs = Number((performance.now() - t0).toFixed(2));
      lastLoadError = null;
      return extractor;
    } catch (error) {
      lastLoadError = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      singletonPromise = null;
    }
  })();

  return singletonPromise;
}

async function runSingleInference(prefixedText: string): Promise<Float32Array> {
  if (testEmbedder) {
    const res = await testEmbedder(prefixedText);
    if (!res || res.length === 0) throw new Error("Test embedder returned empty vector");
    return l2Normalize(res);
  }
  const extractor = await getSemanticExtractor();
  const output = await extractor(prefixedText, { pooling: "mean", normalize: true });
  return l2Normalize(output.data);
}

/**
 * Explicitly warm up the ONNX feature-extraction pipeline outside latency-sensitive request paths.
 */
export async function warmupSemanticModel(): Promise<{ ready: boolean; loadMs: number | null; error?: string }> {
  if (!isSemanticModelEnabled()) {
    return { ready: false, loadMs: null, error: "disabled" };
  }
  try {
    await getSemanticExtractor();
    return { ready: true, loadMs: lastLoadMs };
  } catch (error) {
    return {
      ready: false,
      loadMs: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function embedSemanticText(
  prefixedText: string,
  options: { timeoutMs?: number; skipCache?: boolean } = {},
): Promise<SemanticEmbedOutcome> {
  const start = performance.now();
  if (!isSemanticModelEnabled()) {
    return { ok: false, reason: "disabled", inferMs: 0 };
  }
  const clean = prefixedText.trim().slice(0, MAX_QUERY_CHARS);
  if (!clean) {
    return { ok: false, reason: "empty-query", inferMs: 0 };
  }

  if (!options.skipCache) {
    const hit = getCachedQueryVector(clean);
    if (hit) {
      return {
        ok: true,
        vector: hit,
        inferMs: Number((performance.now() - start).toFixed(2)),
        cacheHit: true,
        modelLoadedCold: false,
      };
    }
  }

  if (activeInferences >= SEMANTIC_MAX_CONCURRENT) {
    return { ok: false, reason: "concurrency-limit", inferMs: 0 };
  }

  const wasCold = !loadedExtractor && !testEmbedder;
  const timeoutMs = options.timeoutMs ?? resolveSemanticTimeoutMs();
  activeInferences += 1;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const inferPromise = runSingleInference(clean);
    inferPromise.catch(() => {});
    const vec = await Promise.race<Float32Array>([
      inferPromise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("SEMANTIC_TIMEOUT")), timeoutMs);
      }),
    ]);
    const elapsedMs = performance.now() - start;
    if (elapsedMs > timeoutMs) {
      return {
        ok: false,
        reason: "timeout",
        inferMs: Number(elapsedMs.toFixed(2)),
      };
    }
    if (!options.skipCache) {
      setCachedQueryVector(clean, vec);
    }
    return {
      ok: true,
      vector: vec,
      inferMs: Number(elapsedMs.toFixed(2)),
      cacheHit: false,
      modelLoadedCold: wasCold,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      reason: msg === "SEMANTIC_TIMEOUT" ? "timeout" : "runtime-error",
      inferMs: Number((performance.now() - start).toFixed(2)),
    };
  } finally {
    if (timer) clearTimeout(timer);
    activeInferences = Math.max(0, activeInferences - 1);
  }
}

export async function embedSemanticQuery(
  query: string,
  options: { timeoutMs?: number; skipCache?: boolean } = {},
): Promise<SemanticEmbedOutcome> {
  const trimmed = query.trim();
  if (!trimmed) {
    return { ok: false, reason: "empty-query", inferMs: 0 };
  }
  return embedSemanticText(formatE5Query(trimmed), options);
}

export function getSemanticModelStatus() {
  return {
    modelId: SEMANTIC_MODEL_ID,
    license: SEMANTIC_MODEL_LICENSE,
    dims: SEMANTIC_MODEL_DIMS,
    enabled: isSemanticModelEnabled(),
    loaded: Boolean(loadedExtractor || testEmbedder),
    lastLoadMs,
    lastLoadError,
    activeInferences,
    cacheSize: queryCache.size,
  };
}
