import {
  ensureRedisReady,
  isRedisCommandAllowed,
  isRedisConfigured,
  redis,
} from "@/server/lib/cache/redis";
import { getWorkersEnv, isCloudflareWorkersRuntime } from "../runtime/cloudflare";
import type { UnifiedCatalogMode } from "@/shared/catalog/discovery-adapter";

export const SEMANTIC_MODEL_ID = "Xenova/multilingual-e5-small";
export const SEMANTIC_MODEL_LICENSE = "MIT (weights) / Apache-2.0 (@huggingface/transformers)";
export const SEMANTIC_MODEL_DIMS = 384;
export const SEMANTIC_DEFAULT_TIMEOUT_MS = 1500;
export const SEMANTIC_MAX_CONCURRENT = 4;
export const SEMANTIC_MIN_LOCAL_ONNX_MEMORY_MB = 768;
export const MAX_QUERY_CHARS = 512;
export const QUERY_CACHE_MAX = 256;
export const WORKERS_AI_REST_ORIGIN = "https://api.cloudflare.com";
export const CLOUDFLARE_FREE_DAILY_NEURONS = 10_000;
export const SEMANTIC_DEFAULT_DAILY_NEURON_BUDGET = 8_000;
export const SEMANTIC_DEFAULT_RPM_LIMIT = 60;
export const SEMANTIC_DEFAULT_CIRCUIT_COOLDOWN_MS = 60_000;
export const BGE_M3_NEURONS_PER_MILLION_TOKENS = 1075;

const QUERY_CACHE_TTL_MS = 10 * 60 * 1000;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RPM_REDIS_TTL_SEC = 90;
const MAX_CIRCUIT_COOLDOWN_MS = 15 * 60_000;
const ACCOUNT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
const REDIS_KEY_PREFIX = "yomirra:semantic:ai";

export type SemanticProvider = "local-e5" | "workers-ai";

export interface SemanticAbstentionThresholds {
  strongAbs: number;
  minAbs: number;
  minZ: number;
}

export interface SemanticModelProfile {
  modelId: string;
  provider: SemanticProvider;
  license: string;
  dims: number;
  metaFilename: string;
  binFilename: string;
  queryFormat: "e5-prefix" | "raw";
  neuronsPerMillionTokens?: number;
  thresholds: SemanticAbstentionThresholds;
}

export const SEMANTIC_MODEL_PROFILES: Readonly<Record<string, SemanticModelProfile>> = {
  "Xenova/multilingual-e5-small": {
    modelId: "Xenova/multilingual-e5-small",
    provider: "local-e5",
    license: SEMANTIC_MODEL_LICENSE,
    dims: 384,
    metaFilename: "embeddings-v1.json",
    binFilename: "embeddings-v1.bin",
    queryFormat: "e5-prefix",
    thresholds: {
      strongAbs: 0.828,
      minAbs: 0.795,
      minZ: 2.7,
    },
  },
  "@cf/baai/bge-m3": {
    modelId: "@cf/baai/bge-m3",
    provider: "workers-ai",
    license: "MIT (BAAI/bge-m3 via Cloudflare Workers AI)",
    dims: 1024,
    metaFilename: "embeddings-bge-m3-v1.json",
    binFilename: "embeddings-bge-m3-v1.bin",
    queryFormat: "raw",
    neuronsPerMillionTokens: BGE_M3_NEURONS_PER_MILLION_TOKENS,
    thresholds: {
      strongAbs: 0.5,
      minAbs: 0.435,
      minZ: 2.7,
    },
  },
  "@cf/qwen/qwen3-embedding-0.6b": {
    modelId: "@cf/qwen/qwen3-embedding-0.6b",
    provider: "workers-ai",
    license: "Apache-2.0 (Qwen/Qwen3-Embedding-0.6B via Cloudflare Workers AI)",
    dims: 1024,
    metaFilename: "embeddings-qwen3-v1.json",
    binFilename: "embeddings-qwen3-v1.bin",
    queryFormat: "raw",
    neuronsPerMillionTokens: 2000,
    thresholds: {
      strongAbs: 0.48,
      minAbs: 0.39,
      minZ: 2.7,
    },
  },
};

function nowMs(): number {
  return globalThis.performance?.now?.() ?? Date.now();
}

function getUtcDayKey(tsMs: number = Date.now()): string {
  return new Date(tsMs).toISOString().slice(0, 10);
}

function readSemanticEnv(name: string): string | undefined {
  const fromProcess = process.env[name];
  if (typeof fromProcess === "string" && fromProcess.trim().length > 0) {
    return fromProcess.trim();
  }
  const fromWorker = getWorkersEnv()?.[name];
  if (typeof fromWorker === "string" && fromWorker.trim().length > 0) {
    return fromWorker.trim();
  }
  return undefined;
}

export function isKnownSemanticModel(modelId: string): boolean {
  return Object.prototype.hasOwnProperty.call(SEMANTIC_MODEL_PROFILES, modelId);
}

export function resolveSemanticModelConfig(): SemanticModelProfile {
  const explicitModelId = readSemanticEnv("YOMIRRA_SEMANTIC_MODEL_ID");
  const explicitProvider = readSemanticEnv("YOMIRRA_SEMANTIC_PROVIDER")?.toLowerCase();

  if (explicitModelId) {
    if (isKnownSemanticModel(explicitModelId)) {
      return SEMANTIC_MODEL_PROFILES[explicitModelId];
    }
    return {
      modelId: explicitModelId,
      provider: explicitProvider === "workers-ai" || isCloudflareWorkersRuntime() ? "workers-ai" : "local-e5",
      license: "uncalibrated",
      dims: -1,
      metaFilename: "",
      binFilename: "",
      queryFormat: "raw",
      thresholds: { strongAbs: 0.828, minAbs: 0.795, minZ: 2.7 },
    };
  }

  if (explicitProvider === "workers-ai") {
    return SEMANTIC_MODEL_PROFILES["@cf/baai/bge-m3"];
  }
  if (explicitProvider === "local-e5") {
    return SEMANTIC_MODEL_PROFILES["Xenova/multilingual-e5-small"];
  }
  if (isCloudflareWorkersRuntime()) {
    return SEMANTIC_MODEL_PROFILES["@cf/baai/bge-m3"];
  }
  return SEMANTIC_MODEL_PROFILES["Xenova/multilingual-e5-small"];
}

type FeatureExtractor = (
  text: string | readonly string[],
  options?: { pooling: "mean"; normalize: boolean },
) => Promise<{ data: Float32Array | number[]; dims?: number[] }>;

export type SemanticEmbedFailureReason =
  | "disabled"
  | "empty-query"
  | "concurrency-limit"
  | "rate-limited"
  | "budget-exceeded"
  | "memory-budget-exceeded"
  | "circuit-open"
  | "quota-exhausted"
  | "credentials-missing"
  | "timeout"
  | "runtime-error";

export type SemanticEmbedOutcome =
  | {
      ok: true;
      vector: Float32Array;
      inferMs: number;
      cacheHit: boolean;
      modelLoadedCold: boolean;
      estimatedNeurons?: number;
    }
  | {
      ok: false;
      reason: SemanticEmbedFailureReason;
      inferMs: number;
    };

class WorkersAiInferenceError extends Error {
  readonly kind: "quota-exhausted" | "server-error" | "network-error" | "credentials-missing" | "bad-response";
  readonly status?: number;
  readonly retryAfterMs?: number;

  constructor(
    kind: WorkersAiInferenceError["kind"],
    message: string,
    opts?: { status?: number; retryAfterMs?: number },
  ) {
    super(message);
    this.name = "WorkersAiInferenceError";
    this.kind = kind;
    this.status = opts?.status;
    this.retryAfterMs = opts?.retryAfterMs;
  }
}

const queryCache = new Map<string, { expiresAt: number; vector: Float32Array }>();
let singletonPromise: Promise<FeatureExtractor> | null = null;
let loadedExtractor: FeatureExtractor | null = null;
let testEmbedder: ((prefixedText: string) => Promise<Float32Array | null>) | null = null;
let activeInferences = 0;
let lastLoadMs: number | null = null;
let lastLoadError: string | null = null;

// Quota, rate-limit, and cooldown circuit breaker state (process-local)
const recentWorkersAiTimestamps: number[] = [];
let budgetUtcDay = getUtcDayKey();
let dailyNeuronsUsed = 0;
let dailyRequestsCount = 0;
let circuitOpenUntilMs = 0;
let lastCircuitReason: string | null = null;

function getUtcMinuteKey(tsMs: number = Date.now()): string {
  return new Date(tsMs).toISOString().slice(0, 16);
}

function secondsUntilUtcMidnight(nowEpochMs: number = Date.now()): number {
  const d = new Date(nowEpochMs);
  const nextMidnightMs = Date.UTC(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate() + 1,
    0,
    0,
    0,
    0,
  );
  return Math.max(1, Math.ceil((nextMidnightMs - nowEpochMs) / 1000));
}

export function semanticNeuronsRedisKey(nowEpochMs: number = Date.now()): string {
  return `${REDIS_KEY_PREFIX}:neurons:${getUtcDayKey(nowEpochMs)}`;
}

export function semanticRpmRedisKey(nowEpochMs: number = Date.now()): string {
  return `${REDIS_KEY_PREFIX}:rpm:${getUtcMinuteKey(nowEpochMs)}`;
}

export const SEMANTIC_CIRCUIT_REDIS_KEY = `${REDIS_KEY_PREFIX}:circuit`;

function resolveSemanticEvalKey(logicalKey: string): string {
  const client = redis as unknown as {
    options?: { keyPrefix?: string };
    sendCommand?: unknown;
  };
  const keyPrefix = typeof client?.options?.keyPrefix === "string" ? client.options.keyPrefix : "";
  if (!keyPrefix || typeof client.sendCommand === "function") {
    return logicalKey;
  }
  return logicalKey.startsWith(keyPrefix) ? logicalKey : `${keyPrefix}${logicalKey}`;
}

const REDIS_ADMIT_WORKERS_AI_SCRIPT = String.raw`
local circuitRaw = redis.call('GET', KEYS[1])
if circuitRaw then
  local sep = string.find(circuitRaw, '|', 1, true)
  local untilMs = tonumber(sep and string.sub(circuitRaw, 1, sep - 1) or circuitRaw) or 0
  if tonumber(ARGV[1]) < untilMs then
    return {0, 'circuit-open', untilMs}
  end
end

local rpmCount = tonumber(redis.call('GET', KEYS[2]) or '0') or 0
local rpmLimit = tonumber(ARGV[2])
if rpmCount >= rpmLimit then
  return {0, 'rate-limited', rpmCount}
end

local usedMicro = tonumber(redis.call('GET', KEYS[3]) or '0') or 0
local estMicro = tonumber(ARGV[4])
local budgetMicro = tonumber(ARGV[5])
if usedMicro + estMicro > budgetMicro then
  return {0, 'budget-exceeded', usedMicro}
end

local nextRpm = redis.call('INCR', KEYS[2])
if nextRpm == 1 then
  redis.call('EXPIRE', KEYS[2], tonumber(ARGV[3]))
end

local nextNeurons = redis.call('INCRBY', KEYS[3], estMicro)
if redis.call('TTL', KEYS[3]) < 0 then
  redis.call('EXPIRE', KEYS[3], tonumber(ARGV[6]))
end

return {1, 'ok', nextNeurons}
`;

const REDIS_ADD_NEURONS_DELTA_SCRIPT = String.raw`
local deltaMicro = tonumber(ARGV[1])
if not deltaMicro or deltaMicro <= 0 then
  return tonumber(redis.call('GET', KEYS[1]) or '0') or 0
end
local nextVal = redis.call('INCRBY', KEYS[1], deltaMicro)
if redis.call('TTL', KEYS[1]) < 0 then
  redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2]))
end
return nextVal
`;

const REDIS_OPEN_CIRCUIT_SCRIPT = String.raw`
local existing = redis.call('GET', KEYS[1])
local newUntil = tonumber(ARGV[2])
if existing then
  local sep = string.find(existing, '|', 1, true)
  local oldUntil = tonumber(sep and string.sub(existing, 1, sep - 1) or existing) or 0
  if oldUntil >= newUntil then
    return oldUntil
  end
end
redis.call('SET', KEYS[1], ARGV[1], 'PX', tonumber(ARGV[3]))
return newUntil
`;

function parseBooleanEnvFlag(raw: string | undefined): boolean | null {
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (lower === "yes" || lower === "true" || lower === "1") return true;
  if (lower === "no" || lower === "false" || lower === "0") return false;
  return null;
}

export function resolveHostMemoryLimitMb(): number | null {
  const limits: number[] = [];
  const envRaw = readSemanticEnv("YOMIRRA_MEMORY_LIMIT_MB");
  if (envRaw !== undefined) {
    const parsed = Number(envRaw);
    if (Number.isFinite(parsed) && parsed > 0) {
      limits.push(parsed);
    }
  }
  const constrainedFn = (process as NodeJS.Process & { constrainedMemory?: () => number | undefined })
    .constrainedMemory;
  if (typeof constrainedFn === "function") {
    try {
      const bytes = constrainedFn();
      if (typeof bytes === "number" && Number.isFinite(bytes) && bytes > 0) {
        limits.push(bytes / (1024 * 1024));
      }
    } catch {
      // Ignore if unsupported by runtime
    }
  }
  if (limits.length === 0) return null;
  return Number(Math.min(...limits).toFixed(2));
}

export function resolveSemanticMemoryBudgetAllowLocalOnnx(): boolean {
  if (isCloudflareWorkersRuntime()) return false;
  const explicit = parseBooleanEnvFlag(readSemanticEnv("YOMIRRA_SEMANTIC_ALLOW_LOCAL_ONNX"));
  if (explicit === false) return false;
  if (explicit === true) return true;
  if (readSemanticEnv("VERCEL") === "1" || readSemanticEnv("AWS_LAMBDA_FUNCTION_NAME")) return false;

  const explicitProvider = readSemanticEnv("YOMIRRA_SEMANTIC_PROVIDER")?.toLowerCase();
  if (explicitProvider === "workers-ai") return false;

  const memoryLimitMb = resolveHostMemoryLimitMb();
  if (memoryLimitMb !== null && memoryLimitMb <= SEMANTIC_MIN_LOCAL_ONNX_MEMORY_MB) {
    return false;
  }
  return true;
}

export function isSemanticModelEnabled(): boolean {
  const enabled = readSemanticEnv("YOMIRRA_SEMANTIC_MODEL_ENABLED");
  return enabled === "yes" || enabled === "true";
}

export function isSemanticDiscoveryEnabled(mode: UnifiedCatalogMode): boolean {
  if (mode !== "active" || !isSemanticModelEnabled()) return false;

  const profile = resolveSemanticModelConfig();
  const provider = readSemanticEnv("YOMIRRA_SEMANTIC_PROVIDER")?.toLowerCase();
  if (!isKnownSemanticModel(profile.modelId) || (provider && provider !== profile.provider)) return false;
  if (profile.provider === "local-e5") return resolveSemanticMemoryBudgetAllowLocalOnnx();

  const credentials = resolveWorkersAiRestCredentials();
  return Boolean(resolveWorkersAiBinding() || (credentials && ACCOUNT_ID_PATTERN.test(credentials.accountId)));
}

export function resolveSemanticTimeoutMs(): number {
  const parsed = Number(readSemanticEnv("YOMIRRA_SEMANTIC_TIMEOUT_MS"));
  if (Number.isFinite(parsed) && parsed >= 50 && parsed <= 30_000) {
    return Math.floor(parsed);
  }
  return SEMANTIC_DEFAULT_TIMEOUT_MS;
}

export function resolveSemanticRpmLimit(): number {
  const parsed = Number(readSemanticEnv("YOMIRRA_SEMANTIC_RPM_LIMIT"));
  if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 10_000) {
    return Math.floor(parsed);
  }
  return SEMANTIC_DEFAULT_RPM_LIMIT;
}

export function resolveSemanticDailyNeuronBudget(): number {
  const raw = readSemanticEnv("YOMIRRA_SEMANTIC_DAILY_NEURON_BUDGET");
  if (raw !== undefined) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 100_000) {
      return parsed;
    }
  }
  return SEMANTIC_DEFAULT_DAILY_NEURON_BUDGET;
}

export function resolveSemanticCircuitCooldownMs(): number {
  const parsed = Number(readSemanticEnv("YOMIRRA_SEMANTIC_CIRCUIT_COOLDOWN_MS"));
  if (Number.isFinite(parsed) && parsed >= 50 && parsed <= MAX_CIRCUIT_COOLDOWN_MS) {
    return Math.floor(parsed);
  }
  return SEMANTIC_DEFAULT_CIRCUIT_COOLDOWN_MS;
}

export function estimateWorkersAiQueryNeurons(text: string, profile: SemanticModelProfile): number {
  const ratePerMillion = profile.neuronsPerMillionTokens ?? BGE_M3_NEURONS_PER_MILLION_TOKENS;
  // Conservative multilingual subword estimate (~3 chars/token)
  const estTokens = Math.max(1, Math.ceil(text.length / 3));
  return Number(((estTokens * ratePerMillion) / 1_000_000).toFixed(6));
}

function rollDailyBudgetIfNeeded(nowEpochMs: number = Date.now()): void {
  const today = getUtcDayKey(nowEpochMs);
  if (today !== budgetUtcDay) {
    budgetUtcDay = today;
    dailyNeuronsUsed = 0;
    dailyRequestsCount = 0;
  }
}

function pruneRecentRequests(nowEpochMs: number = Date.now()): void {
  const cutoff = nowEpochMs - RATE_LIMIT_WINDOW_MS;
  while (recentWorkersAiTimestamps.length > 0 && recentWorkersAiTimestamps[0] <= cutoff) {
    recentWorkersAiTimestamps.shift();
  }
}

function resolveWorkersAiBinding(): { run(model: string, input: unknown): Promise<unknown> } | null {
  const ai = getWorkersEnv()?.AI;
  return ai && typeof ai.run === "function" ? ai : null;
}

function resolveWorkersAiRestCredentials(): { accountId: string; apiToken: string } | null {
  const accountId = readSemanticEnv("CLOUDFLARE_ACCOUNT_ID");
  const apiToken = readSemanticEnv("CLOUDFLARE_API_TOKEN") ?? readSemanticEnv("CF_API_TOKEN");
  if (!accountId || !apiToken) return null;
  return { accountId, apiToken };
}

/**
 * Builds and validates the strict Cloudflare Workers AI REST endpoint URL.
 * Rejects non-HTTPS targets, custom hosts, or path/query injection in accountId/modelId.
 */
export function buildWorkersAiRestUrl(accountId: string, modelId: string): URL {
  if (!ACCOUNT_ID_PATTERN.test(accountId)) {
    throw new WorkersAiInferenceError("credentials-missing", "Invalid Cloudflare account ID format");
  }
  const profile = isKnownSemanticModel(modelId) ? SEMANTIC_MODEL_PROFILES[modelId] : null;
  if (
    !profile ||
    profile.provider !== "workers-ai" ||
    modelId.includes("..") ||
    modelId.includes("?") ||
    modelId.includes("#")
  ) {
    throw new WorkersAiInferenceError("bad-response", `Unsupported Workers AI model: ${modelId}`);
  }
  const expectedPath = `/client/v4/accounts/${accountId}/ai/run/${modelId}`;
  const url = new URL(expectedPath, WORKERS_AI_REST_ORIGIN);
  if (
    url.origin !== WORKERS_AI_REST_ORIGIN ||
    url.protocol !== "https:" ||
    url.hostname !== "api.cloudflare.com" ||
    url.pathname !== expectedPath
  ) {
    throw new WorkersAiInferenceError("bad-response", "Blocked non-Cloudflare Workers AI endpoint");
  }
  return url;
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

export function resetSemanticModelGuardsForTests(): void {
  recentWorkersAiTimestamps.length = 0;
  budgetUtcDay = getUtcDayKey();
  dailyNeuronsUsed = 0;
  dailyRequestsCount = 0;
  circuitOpenUntilMs = 0;
  lastCircuitReason = null;
}

export function setSemanticEmbedderForTests(
  fn: ((prefixedText: string) => Promise<Float32Array | null>) | null,
): void {
  testEmbedder = fn;
  queryCache.clear();
  activeInferences = 0;
  resetSemanticModelGuardsForTests();
}

export function clearSemanticModelCacheForTests(): void {
  queryCache.clear();
  resetSemanticModelGuardsForTests();
}

export function resolveSemanticCacheDir(): string | undefined {
  return process.env.YOMIRRA_SEMANTIC_CACHE_DIR?.trim() || process.env.HF_HOME?.trim() || undefined;
}

function extractWorkersAiEmbeddingVector(raw: unknown, expectedDims: number): Float32Array {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new WorkersAiInferenceError("bad-response", "Workers AI returned empty embedding payload");
  }
  const data = (raw as { data?: unknown }).data;
  let vecLike: ArrayLike<number> | null = null;
  if (Array.isArray(data)) {
    if (data.length > 0 && Array.isArray(data[0])) {
      vecLike = data[0] as number[];
    } else if (data.length > 0 && ArrayBuffer.isView(data[0])) {
      vecLike = data[0] as Float32Array;
    } else if (data.length === expectedDims && typeof data[0] === "number") {
      vecLike = data as number[];
    }
  } else if (ArrayBuffer.isView(data) && !(data instanceof DataView)) {
    vecLike = data as unknown as ArrayLike<number>;
  }
  if (!vecLike || vecLike.length !== expectedDims) {
    throw new WorkersAiInferenceError(
      "bad-response",
      `Workers AI embedding dimension mismatch: expected ${expectedDims}, got ${vecLike?.length ?? 0}`,
    );
  }
  let sumSq = 0;
  for (let i = 0; i < expectedDims; i += 1) {
    const val = vecLike[i];
    if (typeof val !== "number" || !Number.isFinite(val)) {
      throw new WorkersAiInferenceError("bad-response", `Workers AI returned non-finite vector value at index ${i}`);
    }
    sumSq += val * val;
  }
  if (sumSq <= 0) {
    throw new WorkersAiInferenceError("bad-response", "Workers AI returned zero-norm embedding vector");
  }
  return l2Normalize(vecLike);
}

function parseRetryAfterMs(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined;
  const seconds = Number(headerValue.trim());
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(MAX_CIRCUIT_COOLDOWN_MS, Math.floor(seconds * 1000));
  }
  return undefined;
}

function isAbortLikeError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (error instanceof Error) {
    if (error.message === "SEMANTIC_TIMEOUT" || error.name === "AbortError" || error.name === "TimeoutError") {
      return true;
    }
  }
  return false;
}

async function runWorkersAiRestInference(
  text: string,
  profile: SemanticModelProfile,
  signal: AbortSignal,
): Promise<{ vector: Float32Array; promptTokens: number | null }> {
  const creds = resolveWorkersAiRestCredentials();
  if (!creds) {
    throw new WorkersAiInferenceError(
      "credentials-missing",
      "Cloudflare Workers AI REST credentials unavailable",
    );
  }
  const url = buildWorkersAiRestUrl(creds.accountId, profile.modelId);

  let res: Response;
  try {
    res = await fetch(url.toString(), {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${creds.apiToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ text: [text] }),
      signal,
    });
  } catch (error) {
    if (isAbortLikeError(error, signal)) {
      throw new Error("SEMANTIC_TIMEOUT");
    }
    throw new WorkersAiInferenceError(
      "network-error",
      "Workers AI REST request failed due to network or redirect error",
    );
  }

  if (res.status === 429) {
    throw new WorkersAiInferenceError("quota-exhausted", "Workers AI REST quota or rate limit exceeded (429)", {
      status: 429,
      retryAfterMs: parseRetryAfterMs(res.headers.get("retry-after")),
    });
  }
  if (res.status >= 500 && res.status <= 599) {
    throw new WorkersAiInferenceError("server-error", `Workers AI REST upstream error (${res.status})`, {
      status: res.status,
    });
  }

  let payload: unknown;
  try {
    payload = await res.json();
  } catch {
    throw new WorkersAiInferenceError("bad-response", `Workers AI REST returned invalid JSON (${res.status})`, {
      status: res.status,
    });
  }

  if (!res.ok) {
    throw new WorkersAiInferenceError("bad-response", `Workers AI REST rejected request (${res.status})`, {
      status: res.status,
    });
  }

  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new WorkersAiInferenceError("bad-response", "Workers AI REST returned malformed JSON envelope");
  }
  const envelope = payload as { success?: unknown; result?: unknown };
  if (envelope.success !== true || !envelope.result || typeof envelope.result !== "object" || Array.isArray(envelope.result)) {
    throw new WorkersAiInferenceError("bad-response", "Workers AI REST response missing success=true or result object");
  }

  const vector = extractWorkersAiEmbeddingVector(envelope.result, profile.dims);
  const usage = (envelope.result as { usage?: unknown }).usage;
  const rawPromptTokens =
    usage && typeof usage === "object" && !Array.isArray(usage)
      ? Number((usage as { prompt_tokens?: unknown }).prompt_tokens)
      : NaN;
  const promptTokens = Number.isFinite(rawPromptTokens) && rawPromptTokens > 0 ? rawPromptTokens : null;
  return { vector, promptTokens };
}

async function runWorkersAiInference(
  text: string,
  profile: SemanticModelProfile,
  signal: AbortSignal,
): Promise<{ vector: Float32Array; promptTokens: number | null }> {
  if (!isKnownSemanticModel(profile.modelId) || profile.dims <= 0) {
    throw new WorkersAiInferenceError("bad-response", `Unsupported Workers AI semantic model: ${profile.modelId}`);
  }
  const ai = resolveWorkersAiBinding();
  if (ai) {
    const result = await ai.run(profile.modelId, { text: [text] });
    return {
      vector: extractWorkersAiEmbeddingVector(result, profile.dims),
      promptTokens: null,
    };
  }
  return runWorkersAiRestInference(text, profile, signal);
}

async function canUseRedisEnforcement(): Promise<boolean> {
  if (!isRedisConfigured || isCloudflareWorkersRuntime() || !isRedisCommandAllowed()) {
    return false;
  }
  try {
    if (typeof ensureRedisReady === "function") {
      await ensureRedisReady();
    }
    return typeof redis?.eval === "function";
  } catch {
    return false;
  }
}

async function tryAdmitWorkersAiViaRedis(
  epochNow: number,
  rpmLimit: number,
  estimatedNeurons: number,
  dailyBudget: number,
): Promise<
  | { usedRedis: false }
  | { usedRedis: true; allowed: true }
  | { usedRedis: true; allowed: false; reason: "circuit-open" | "rate-limited" | "budget-exceeded"; untilMs?: number }
> {
  if (!(await canUseRedisEnforcement())) {
    return { usedRedis: false };
  }
  const estimatedMicro = Math.max(1, Math.round(estimatedNeurons * 1_000_000));
  const budgetMicro = Math.max(0, Math.round(dailyBudget * 1_000_000));
  const dayTtlSec = secondsUntilUtcMidnight(epochNow);
  try {
    const raw = await redis.eval(
      REDIS_ADMIT_WORKERS_AI_SCRIPT,
      3,
      resolveSemanticEvalKey(SEMANTIC_CIRCUIT_REDIS_KEY),
      resolveSemanticEvalKey(semanticRpmRedisKey(epochNow)),
      resolveSemanticEvalKey(semanticNeuronsRedisKey(epochNow)),
      epochNow,
      rpmLimit,
      RPM_REDIS_TTL_SEC,
      estimatedMicro,
      budgetMicro,
      dayTtlSec,
    );
    if (!Array.isArray(raw) || raw.length < 2) {
      return { usedRedis: false };
    }
    const okFlag = Number(raw[0]);
    const status = String(raw[1]);
    if (okFlag === 1) {
      return { usedRedis: true, allowed: true };
    }
    if (status === "circuit-open") {
      const untilMs = Number(raw[2]);
      return {
        usedRedis: true,
        allowed: false,
        reason: "circuit-open",
        ...(Number.isFinite(untilMs) && untilMs > 0 ? { untilMs } : {}),
      };
    }
    if (status === "rate-limited" || status === "budget-exceeded") {
      return { usedRedis: true, allowed: false, reason: status };
    }
    return { usedRedis: false };
  } catch {
    return { usedRedis: false };
  }
}

async function reconcileActualNeuronsViaRedis(
  epochNow: number,
  deltaNeurons: number,
): Promise<void> {
  if (deltaNeurons <= 0 || !(await canUseRedisEnforcement())) return;
  const deltaMicro = Math.round(deltaNeurons * 1_000_000);
  if (deltaMicro <= 0) return;
  try {
    await redis.eval(
      REDIS_ADD_NEURONS_DELTA_SCRIPT,
      1,
      resolveSemanticEvalKey(semanticNeuronsRedisKey(epochNow)),
      deltaMicro,
      secondsUntilUtcMidnight(epochNow),
    );
  } catch {
    // Graceful best-effort reconciliation
  }
}

async function openWorkersAiCircuit(cooldownMs: number, reason: string): Promise<void> {
  const untilMs = Date.now() + cooldownMs;
  if (untilMs > circuitOpenUntilMs) {
    circuitOpenUntilMs = untilMs;
    lastCircuitReason = reason;
  }
  if (!(await canUseRedisEnforcement())) return;
  try {
    await redis.eval(
      REDIS_OPEN_CIRCUIT_SCRIPT,
      1,
      resolveSemanticEvalKey(SEMANTIC_CIRCUIT_REDIS_KEY),
      `${untilMs}|${reason}`,
      untilMs,
      Math.max(1, Math.ceil(cooldownMs)),
    );
  } catch {
    // Process-local circuit remains active
  }
}

export async function getSemanticExtractor(): Promise<FeatureExtractor> {
  if (isCloudflareWorkersRuntime()) {
    throw new Error("Local ONNX semantic extractor is unsupported in Cloudflare Workers runtime");
  }
  if (!resolveSemanticMemoryBudgetAllowLocalOnnx()) {
    throw new Error(
      "memory-budget-exceeded: Local ONNX semantic extractor disabled on memory-constrained or Workers AI host",
    );
  }
  if (loadedExtractor) return loadedExtractor;
  if (singletonPromise) return singletonPromise;

  const t0 = nowMs();
  singletonPromise = (async () => {
    try {
      const transformers = (await import("@huggingface/transformers")) as unknown as {
        env: { cacheDir?: string };
        pipeline: (task: string, model: string, options?: { dtype?: string }) => Promise<unknown>;
      };
      const cacheDir = resolveSemanticCacheDir();
      if (cacheDir) {
        transformers.env.cacheDir = cacheDir;
      }
      const extractor = (await transformers.pipeline("feature-extraction", SEMANTIC_MODEL_ID, {
        dtype: "q8",
      })) as unknown as FeatureExtractor;
      loadedExtractor = extractor;
      lastLoadMs = Number((nowMs() - t0).toFixed(2));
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

async function runSingleInference(
  formattedText: string,
  profile: SemanticModelProfile,
  signal: AbortSignal,
): Promise<{ vector: Float32Array; promptTokens: number | null }> {
  if (testEmbedder) {
    const res = await testEmbedder(formattedText);
    if (!res || res.length === 0) throw new Error("Test embedder returned empty vector");
    return { vector: l2Normalize(res), promptTokens: null };
  }
  if (profile.provider === "workers-ai") {
    return runWorkersAiInference(formattedText, profile, signal);
  }
  if (!isKnownSemanticModel(profile.modelId)) {
    throw new Error(`Unsupported local semantic model: ${profile.modelId}`);
  }
  const extractor = await getSemanticExtractor();
  const output = await extractor(formattedText, { pooling: "mean", normalize: true });
  return { vector: l2Normalize(output.data), promptTokens: null };
}

/**
 * Explicitly warm up the ONNX feature-extraction pipeline outside latency-sensitive request paths.
 */
export async function warmupSemanticModel(): Promise<{ ready: boolean; loadMs: number | null; error?: string }> {
  if (!isSemanticModelEnabled()) {
    return { ready: false, loadMs: null, error: "disabled" };
  }
  const profile = resolveSemanticModelConfig();
  if (profile.provider === "workers-ai") {
    const hasBackend = Boolean(resolveWorkersAiBinding() || resolveWorkersAiRestCredentials());
    const ready = isKnownSemanticModel(profile.modelId) && hasBackend;
    return ready
      ? { ready: true, loadMs: 0 }
      : { ready: false, loadMs: null, error: "workers-ai-unavailable" };
  }
  if (!resolveSemanticMemoryBudgetAllowLocalOnnx()) {
    return { ready: false, loadMs: null, error: "memory-budget-exceeded" };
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
  const start = nowMs();
  if (!isSemanticModelEnabled()) {
    return { ok: false, reason: "disabled", inferMs: 0 };
  }
  const clean = prefixedText.trim().slice(0, MAX_QUERY_CHARS);
  if (!clean) {
    return { ok: false, reason: "empty-query", inferMs: 0 };
  }

  const profile = resolveSemanticModelConfig();
  const isLiveLocalOnnx = !testEmbedder && profile.provider === "local-e5";
  if (isLiveLocalOnnx && !resolveSemanticMemoryBudgetAllowLocalOnnx()) {
    return { ok: false, reason: "memory-budget-exceeded", inferMs: 0 };
  }

  const cacheKey = `${profile.modelId}::${clean}`;

  if (!options.skipCache) {
    const hit = getCachedQueryVector(cacheKey);
    if (hit) {
      return {
        ok: true,
        vector: hit,
        inferMs: Number((nowMs() - start).toFixed(2)),
        cacheHit: true,
        modelLoadedCold: false,
      };
    }
  }

  const isLiveWorkersAi = !testEmbedder && profile.provider === "workers-ai";
  const epochNow = Date.now();
  let estimatedNeurons = 0;

  if (isLiveWorkersAi) {
    if (!resolveWorkersAiBinding() && !resolveWorkersAiRestCredentials()) {
      return { ok: false, reason: "credentials-missing", inferMs: 0 };
    }
    if (epochNow < circuitOpenUntilMs) {
      return { ok: false, reason: "circuit-open", inferMs: 0 };
    }
  }

  if (activeInferences >= SEMANTIC_MAX_CONCURRENT) {
    return { ok: false, reason: "concurrency-limit", inferMs: 0 };
  }

  const wasCold = isLiveLocalOnnx && !loadedExtractor;
  const timeoutMs = options.timeoutMs ?? resolveSemanticTimeoutMs();
  activeInferences += 1;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let admittedViaRedis = false;

  try {
    if (isLiveWorkersAi) {
      const rpmLimit = resolveSemanticRpmLimit();
      const dailyBudget = resolveSemanticDailyNeuronBudget();
      estimatedNeurons = estimateWorkersAiQueryNeurons(clean, profile);

      const redisDecision = await tryAdmitWorkersAiViaRedis(
        epochNow,
        rpmLimit,
        estimatedNeurons,
        dailyBudget,
      );

      if (redisDecision.usedRedis) {
        if (!redisDecision.allowed) {
          if (redisDecision.reason === "circuit-open" && redisDecision.untilMs) {
            circuitOpenUntilMs = Math.max(circuitOpenUntilMs, redisDecision.untilMs);
            lastCircuitReason = lastCircuitReason ?? "redis-circuit";
          }
          return { ok: false, reason: redisDecision.reason, inferMs: 0 };
        }
        admittedViaRedis = true;
      } else {
        pruneRecentRequests(epochNow);
        if (recentWorkersAiTimestamps.length >= rpmLimit) {
          return { ok: false, reason: "rate-limited", inferMs: 0 };
        }
        rollDailyBudgetIfNeeded(epochNow);
        if (dailyNeuronsUsed + estimatedNeurons > dailyBudget) {
          return { ok: false, reason: "budget-exceeded", inferMs: 0 };
        }
      }

      recentWorkersAiTimestamps.push(epochNow);
      rollDailyBudgetIfNeeded(epochNow);
      dailyNeuronsUsed = Number((dailyNeuronsUsed + estimatedNeurons).toFixed(6));
      dailyRequestsCount += 1;
    }

    const inferPromise = runSingleInference(clean, profile, controller.signal);
    inferPromise.catch(() => {});
    const { vector, promptTokens } = await Promise.race([
      inferPromise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort(new Error("SEMANTIC_TIMEOUT"));
          reject(new Error("SEMANTIC_TIMEOUT"));
        }, timeoutMs);
      }),
    ]);
    const elapsedMs = nowMs() - start;
    if (elapsedMs > timeoutMs) {
      return {
        ok: false,
        reason: "timeout",
        inferMs: Number(elapsedMs.toFixed(2)),
      };
    }

    if (isLiveWorkersAi && promptTokens !== null) {
      const ratePerMillion = profile.neuronsPerMillionTokens ?? BGE_M3_NEURONS_PER_MILLION_TOKENS;
      const actualNeurons = Number(((promptTokens * ratePerMillion) / 1_000_000).toFixed(6));
      if (actualNeurons > estimatedNeurons) {
        const delta = actualNeurons - estimatedNeurons;
        dailyNeuronsUsed = Number((dailyNeuronsUsed + delta).toFixed(6));
        if (admittedViaRedis) {
          await reconcileActualNeuronsViaRedis(epochNow, delta);
        }
        estimatedNeurons = actualNeurons;
      }
    }

    if (!options.skipCache) {
      setCachedQueryVector(cacheKey, vector);
    }
    return {
      ok: true,
      vector,
      inferMs: Number(elapsedMs.toFixed(2)),
      cacheHit: false,
      modelLoadedCold: wasCold,
      ...(isLiveWorkersAi ? { estimatedNeurons } : {}),
    };
  } catch (error) {
    const elapsedMs = Number((nowMs() - start).toFixed(2));
    if (isAbortLikeError(error, controller.signal)) {
      return {
        ok: false,
        reason: "timeout",
        inferMs: elapsedMs,
      };
    }
    if (error instanceof WorkersAiInferenceError) {
      const cooldownBase = resolveSemanticCircuitCooldownMs();
      if (error.kind === "quota-exhausted") {
        const cooldown = Math.max(cooldownBase, error.retryAfterMs ?? cooldownBase);
        await openWorkersAiCircuit(cooldown, "http-429");
        return { ok: false, reason: "quota-exhausted", inferMs: elapsedMs };
      }
      if (error.kind === "server-error") {
        await openWorkersAiCircuit(cooldownBase, `http-${error.status ?? 500}`);
        return { ok: false, reason: "runtime-error", inferMs: elapsedMs };
      }
      if (error.kind === "network-error") {
        await openWorkersAiCircuit(cooldownBase, "network-error");
        return { ok: false, reason: "runtime-error", inferMs: elapsedMs };
      }
      if (error.kind === "credentials-missing") {
        return { ok: false, reason: "credentials-missing", inferMs: elapsedMs };
      }
    }
    return {
      ok: false,
      reason: "runtime-error",
      inferMs: elapsedMs,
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
  const trimmed = query.trim().slice(0, MAX_QUERY_CHARS);
  if (!trimmed) {
    return { ok: false, reason: "empty-query", inferMs: 0 };
  }
  const profile = resolveSemanticModelConfig();
  const formatted = profile.queryFormat === "e5-prefix" ? formatE5Query(trimmed) : trimmed;
  return embedSemanticText(formatted, options);
}

export function getSemanticModelStatus() {
  const profile = resolveSemanticModelConfig();
  const bindingAvailable = Boolean(resolveWorkersAiBinding());
  const restConfigured = Boolean(resolveWorkersAiRestCredentials());
  const loaded = Boolean(
    testEmbedder ||
      (profile.provider === "workers-ai"
        ? isKnownSemanticModel(profile.modelId) && (bindingAvailable || restConfigured)
        : loadedExtractor),
  );
  const nowEpoch = Date.now();
  pruneRecentRequests(nowEpoch);
  rollDailyBudgetIfNeeded(nowEpoch);
  const circuitOpen = nowEpoch < circuitOpenUntilMs;

  return {
    modelId: profile.modelId,
    provider: profile.provider,
    license: profile.license,
    dims: profile.dims,
    enabled: isSemanticModelEnabled(),
    loaded,
    bindingAvailable,
    restConfigured,
    localOnnxAllowed: resolveSemanticMemoryBudgetAllowLocalOnnx(),
    memoryLimitMb: resolveHostMemoryLimitMb(),
    redisEnforcementConfigured: isRedisConfigured,
    lastLoadMs,
    lastLoadError,
    activeInferences,
    cacheSize: queryCache.size,
    rpmLimit: resolveSemanticRpmLimit(),
    recentRpmCount: recentWorkersAiTimestamps.length,
    dailyNeuronBudget: resolveSemanticDailyNeuronBudget(),
    dailyNeuronsUsed,
    dailyRequestsCount,
    budgetUtcDay,
    circuitOpen,
    circuitOpenUntil: circuitOpen ? new Date(circuitOpenUntilMs).toISOString() : null,
    lastCircuitReason,
  };
}
