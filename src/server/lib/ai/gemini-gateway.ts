import { readRuntimeEnv } from "@/server/config/runtime-env.schema";
import { logger } from "@/server/config/logger";
import { AI_TASK_SCHEMAS, getGeminiResponseSchema, parseAiTaskOutput, type AiTaskData, type AiTaskType } from "./schemas";
import { RateLimiter, type RateLimiterOptions } from "./rate-limiter";
import { CacheManager, MemoryAiCacheStore } from "@/server/lib/cache/cache-manager";
import {
  buildCacheKey,
  buildHiatusCatchupKey,
  sanitizePrompt,
} from "@/server/lib/cache/normalizer";
import {
  getAiTaskPolicy,
  type AiTaskMode,
  type GeminiModelTier,
} from "@/server/lib/cache/ttl-policy";

export type AiGatewayFailureReason =
  | "rate_limited"
  | "budget_exhausted"
  | "circuit_open"
  | "timeout"
  | "invalid_output"
  | "disabled";

export type AiGatewayResult<T> =
  | { ok: true; data: T; source: "cache" | "live"; latencyMs: number }
  | { ok: false; fallback: true; reason: AiGatewayFailureReason };

export interface GeminiGatewayRequest<K extends AiTaskType = AiTaskType> {
  taskType: K;
  prompt: string;
  cacheInput: unknown;
  clientId: string;
  systemInstruction?: string;
  /** Worker pacing applies to actual upstream attempts, including a 503 retry. */
  beforeUpstreamAttempt?: () => Promise<void>;
  /** Check constraints specific to the submitted data, e.g. catalog membership. */
  acceptOutput?: (data: AiTaskData<K>) => boolean;
}

export interface GeminiUpstreamRequest {
  taskType: AiTaskType;
  model: string;
  prompt: string;
  systemInstruction?: string;
  maxOutputTokens: number;
  timeoutMs: number;
  responseMimeType: "application/json";
  responseSchema: Record<string, unknown>;
}

export type GeminiUpstreamResponse =
  | { ok: true; text: string }
  | { ok: false; kind: "rate_limited" | "timeout" | "unavailable" | "invalid_output" };

export interface GeminiUpstream {
  generate(request: GeminiUpstreamRequest): Promise<GeminiUpstreamResponse>;
}

export type GeminiEndpointMode = "auto" | "ai-studio" | "vertex-express";
export type GeminiEndpointFamily = "ai-studio" | "vertex-express";

export const DEFAULT_GEMINI_MODELS: Record<GeminiModelTier, string> = {
  flash: "gemini-3.8-flash",
  "flash-lite": "gemini-3.5-flash-lite",
};

export function resolveGeminiEndpointMode(
  override?: GeminiEndpointMode,
  envValue = readRuntimeEnv("YOMIRRA_GEMINI_ENDPOINT_MODE", process.env.YOMIRRA_GEMINI_ENDPOINT_MODE),
): GeminiEndpointMode {
  const candidate = (override ?? envValue ?? "auto").trim().toLowerCase();
  if (candidate === "vertex-express" || candidate === "ai-studio") {
    return candidate;
  }
  return "auto";
}

export function resolveGeminiEndpoint(
  _apiKey: string,
  model: string,
  mode: GeminiEndpointMode = "auto",
): { family: GeminiEndpointFamily; url: string } {
  const encodedModel = encodeURIComponent(model);
  // AI Studio also issues AQ. keys, so the prefix cannot identify the endpoint.
  if (mode === "vertex-express") {
    return {
      family: "vertex-express",
      url: `https://aiplatform.googleapis.com/v1/publishers/google/models/${encodedModel}:generateContent`,
    };
  }
  return {
    family: "ai-studio",
    url: `https://generativelanguage.googleapis.com/v1beta/models/${encodedModel}:generateContent`,
  };
}

export function resolveGeminiModels(
  overrides: Partial<Record<GeminiModelTier, string>> = {},
): Record<GeminiModelTier, string> {
  return {
    flash:
      overrides.flash?.trim() ||
      readRuntimeEnv("YOMIRRA_GEMINI_FLASH_MODEL", process.env.YOMIRRA_GEMINI_FLASH_MODEL)?.trim() ||
      DEFAULT_GEMINI_MODELS.flash,
    "flash-lite":
      overrides["flash-lite"]?.trim() ||
      readRuntimeEnv("YOMIRRA_GEMINI_FLASH_LITE_MODEL", process.env.YOMIRRA_GEMINI_FLASH_LITE_MODEL)?.trim() ||
      DEFAULT_GEMINI_MODELS["flash-lite"],
  };
}

const MAX_ERROR_BODY_BYTES = 4096;
const MAX_ERROR_MESSAGE_CHARS = 160;

function sanitizeUpstreamText(raw: string, apiKey: string): string {
  let text = raw;
  const trimmedKey = apiKey.trim();
  if (trimmedKey) text = text.split(trimmedKey).join("[redacted]");
  return text
    .replace(/AIza[A-Za-z0-9_-]+/g, "[redacted]")
    .replace(/AQ\.[A-Za-z0-9._-]+/g, "[redacted]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/([?&]key=)[^&\s"']+/gi, "$1[redacted]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_ERROR_MESSAGE_CHARS);
}

async function readBoundedErrorText(response: Response): Promise<string> {
  try {
    if (response.body && typeof response.body.getReader === "function") {
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        while (total < MAX_ERROR_BODY_BYTES) {
          const { done, value } = await reader.read();
          if (done || !value) break;
          const take = Math.min(value.byteLength, MAX_ERROR_BODY_BYTES - total);
          chunks.push(take === value.byteLength ? value : value.subarray(0, take));
          total += take;
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return new TextDecoder().decode(merged);
    }
    if (typeof response.text === "function") {
      const text = await response.text();
      return text.slice(0, MAX_ERROR_BODY_BYTES);
    }
  } catch {
    // Error body parsing is diagnostic only.
  }
  await response.body?.cancel?.().catch(() => {});
  return "";
}

async function readSanitizedErrorSummary(
  response: Response,
  apiKey: string,
): Promise<{ upstreamStatus?: string; upstreamCode?: number; upstreamMessage?: string }> {
  const raw = await readBoundedErrorText(response);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as {
      error?: { status?: unknown; code?: unknown; message?: unknown };
    };
    const err = parsed?.error;
    if (err && typeof err === "object") {
      return {
        ...(typeof err.status === "string"
          ? { upstreamStatus: sanitizeUpstreamText(err.status, apiKey).slice(0, 64) }
          : {}),
        ...(typeof err.code === "number" && Number.isFinite(err.code)
          ? { upstreamCode: err.code }
          : {}),
        ...(typeof err.message === "string"
          ? { upstreamMessage: sanitizeUpstreamText(err.message, apiKey) }
          : {}),
      };
    }
  } catch {
    // Non-JSON upstream error body; fall through to sanitized snippet.
  }
  const snippet = sanitizeUpstreamText(raw, apiKey);
  return snippet ? { upstreamMessage: snippet } : {};
}

export interface GeminiRestUpstreamOptions {
  apiKey: string;
  endpointMode?: GeminiEndpointMode;
  fetchImpl?: typeof fetch;
}

/** Bounded REST transport. The only place in the gateway that talks to Gemini. */
export class GeminiRestUpstream implements GeminiUpstream {
  private readonly apiKey: string;
  private readonly endpointMode: GeminiEndpointMode;
  private readonly fetchImpl: typeof fetch;

  constructor(options: GeminiRestUpstreamOptions) {
    this.apiKey = options.apiKey;
    this.endpointMode = resolveGeminiEndpointMode(options.endpointMode);
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async generate(request: GeminiUpstreamRequest): Promise<GeminiUpstreamResponse> {
    const endpoint = resolveGeminiEndpoint(this.apiKey, request.model, this.endpointMode);
    const startedAt = Date.now();
    const body = {
      contents: [{ role: "user", parts: [{ text: request.prompt }] }],
      ...(request.systemInstruction
        ? { systemInstruction: { parts: [{ text: request.systemInstruction.slice(0, 1000) }] } }
        : {}),
      generationConfig: {
        maxOutputTokens: request.maxOutputTokens,
        temperature: 0.2,
        responseMimeType: request.responseMimeType,
        responseSchema: request.responseSchema,
      },
    };

    try {
      const response = await this.fetchImpl(endpoint.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": this.apiKey,
        },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(request.timeoutMs),
      });

      if (response.status === 429) {
        const summary = await readSanitizedErrorSummary(response, this.apiKey);
        logger.warn("Gemini upstream request failed", {
          status: response.status,
          model: request.model,
          endpointFamily: endpoint.family,
          taskType: request.taskType,
          ...summary,
        });
        return { ok: false, kind: "rate_limited" };
      }

      if (!response.ok) {
        const summary = await readSanitizedErrorSummary(response, this.apiKey);
        logger.warn("Gemini upstream request failed", {
          status: response.status,
          model: request.model,
          endpointFamily: endpoint.family,
          taskType: request.taskType,
          ...summary,
        });
        return { ok: false, kind: "unavailable" };
      }

      const json = (await response.json()) as {
        candidates?: Array<{
          finishReason?: string;
          content?: { parts?: Array<{ text?: unknown; thought?: boolean }> };
        }>;
        usageMetadata?: { thoughtsTokenCount?: unknown; candidatesTokenCount?: unknown };
      };
      const candidate = json?.candidates?.[0];
      if (candidate?.finishReason === "MAX_TOKENS") {
        const { thoughtsTokenCount, candidatesTokenCount } = json.usageMetadata ?? {};
        logger.warn("AI output limit reached", {
          taskType: request.taskType, limit: request.maxOutputTokens,
          thoughts: typeof thoughtsTokenCount === "number" ? thoughtsTokenCount : undefined,
          answer: typeof candidatesTokenCount === "number" ? candidatesTokenCount : undefined,
        });
        return { ok: false, kind: "invalid_output" };
      }
      const parts = candidate?.content?.parts;
      const text = Array.isArray(parts)
        ? parts.map((part) => !part?.thought && typeof part?.text === "string" ? part.text : "").join("")
        : "";
      return { ok: true, text };
    } catch (error) {
      const name = error instanceof Error ? error.name : "";
      logger.warn("Gemini upstream transport error", {
        model: request.model,
        endpointFamily: endpoint.family,
        taskType: request.taskType,
        errorType: name || "Unknown",
        elapsedMs: Date.now() - startedAt,
        timeoutMs: request.timeoutMs,
      });
      if (name === "TimeoutError" || name === "AbortError") {
        return { ok: false, kind: "timeout" };
      }
      return { ok: false, kind: "unavailable" };
    }
  }
}

export interface GeminiGatewayOptions {
  upstream?: GeminiUpstream | null;
  cacheManager?: CacheManager;
  rateLimiter?: RateLimiter;
  rateLimiterOptions?: RateLimiterOptions;
  models?: Partial<Record<GeminiModelTier, string>>;
  endpointMode?: GeminiEndpointMode;
  apiKey?: string | null;
  enabled?: boolean;
  now?: () => number;
  circuitBreakerMs?: number;
}

const DEFAULT_CIRCUIT_BREAKER_MS = 60_000;
const MAX_FOLDER_ITEMS = 200;

function parseTaskPayload<K extends AiTaskType>(
  taskType: K,
  value: unknown,
): AiTaskData<K> | null {
  let candidate = value;
  if (typeof candidate === "string") {
    try {
      candidate = JSON.parse(candidate);
    } catch {
      return null;
    }
  }
  const parsed = AI_TASK_SCHEMAS[taskType].safeParse(candidate);
  return parsed.success ? (parsed.data as AiTaskData<K>) : null;
}

function boundCacheInput(taskType: AiTaskType, cacheInput: unknown): unknown {
  if (taskType !== "folder_autosuggest" || !cacheInput || typeof cacheInput !== "object") {
    return cacheInput;
  }
  const record = cacheInput as Record<string, unknown>;
  if (Array.isArray(record.items) && record.items.length > MAX_FOLDER_ITEMS) {
    return { ...record, items: record.items.slice(0, MAX_FOLDER_ITEMS) };
  }
  if (Array.isArray(record.ids) && record.ids.length > MAX_FOLDER_ITEMS) {
    return { ...record, ids: record.ids.slice(0, MAX_FOLDER_ITEMS) };
  }
  return cacheInput;
}

function isHiatusKeyInput(
  value: unknown,
): value is { canonicalId: string; chapterNumber: number } {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.canonicalId === "string" &&
    record.canonicalId.length > 0 &&
    typeof record.chapterNumber === "number" &&
    Number.isFinite(record.chapterNumber)
  );
}

function buildTaskCacheKey(taskType: AiTaskType, cacheInput: unknown): string {
  if (taskType === "hiatus_catchup" && isHiatusKeyInput(cacheInput)) {
    return buildHiatusCatchupKey(cacheInput.canonicalId, cacheInput.chapterNumber);
  }
  return buildCacheKey(taskType, cacheInput);
}

function fallback<T>(reason: AiGatewayFailureReason): AiGatewayResult<T> {
  return { ok: false, fallback: true, reason };
}

/**
 * Single entrypoint for all server-side Gemini calls.
 * Strict order: sanitize -> L1/L2 cache -> budget/rate limit -> timeout upstream ->
 * Zod validation -> cache write -> typed silent fallback on any failure.
 */
export class GeminiGateway {
  private readonly upstream: GeminiUpstream | null;
  private readonly cacheManager: CacheManager;
  private readonly rateLimiter: RateLimiter;
  private readonly models: Record<GeminiModelTier, string>;
  private readonly enabled: boolean;
  private readonly now: () => number;
  private readonly circuitBreakerMs: number;
  private circuitOpenUntil = 0;

  constructor(options: GeminiGatewayOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.cacheManager = options.cacheManager ?? new CacheManager({ now: this.now });
    this.rateLimiter =
      options.rateLimiter ?? new RateLimiter({ now: this.now, ...options.rateLimiterOptions });
    this.models = resolveGeminiModels(options.models);
    const apiKey =
      options.apiKey !== undefined ? options.apiKey : readRuntimeEnv("GEMINI_API_KEY", process.env.GEMINI_API_KEY)?.trim() || null;
    if (options.upstream !== undefined) {
      this.upstream = options.upstream;
    } else if (apiKey) {
      this.upstream = new GeminiRestUpstream({ apiKey, endpointMode: options.endpointMode });
    } else {
      this.upstream = null;
    }
    this.enabled = options.enabled ?? Boolean(this.upstream);
    this.circuitBreakerMs = Math.max(1, options.circuitBreakerMs ?? DEFAULT_CIRCUIT_BREAKER_MS);
  }

  private async safeUpstreamGenerate(
    request: GeminiUpstreamRequest,
  ): Promise<GeminiUpstreamResponse> {
    if (!this.upstream) return { ok: false, kind: "unavailable" };
    try {
      return await this.upstream.generate(request);
    } catch (error) {
      const name = error instanceof Error ? error.name : "";
      if (name === "TimeoutError" || name === "AbortError") {
        return { ok: false, kind: "timeout" };
      }
      return { ok: false, kind: "unavailable" };
    }
  }

  private async callUpstream(
    taskType: AiTaskType,
    prompt: string,
    systemInstruction: string | undefined,
    mode: AiTaskMode,
    model: string,
    clientId: string,
    beforeAttempt?: () => Promise<void>,
  ): Promise<GeminiUpstreamResponse | { ok: false; kind: "budget_exhausted" }> {
    const policy = getAiTaskPolicy(taskType);
    const request: GeminiUpstreamRequest = {
      taskType,
      model,
      prompt,
      ...(systemInstruction ? { systemInstruction } : {}),
      maxOutputTokens: policy.maxOutputTokens,
      timeoutMs: policy.timeoutMs,
      responseMimeType: "application/json",
      responseSchema: getGeminiResponseSchema(taskType),
    };

    await beforeAttempt?.();
    let result = await this.safeUpstreamGenerate(request);
    if (!result.ok && result.kind === "unavailable" && mode === "background") {
      const retry = this.rateLimiter.consume(clientId, mode);
      if (!retry.allowed) return { ok: false, kind: retry.reason ?? "rate_limited" };
      await beforeAttempt?.();
      result = await this.safeUpstreamGenerate(request);
    }
    if (!result.ok && result.kind === "rate_limited") {
      this.circuitOpenUntil = this.now() + this.circuitBreakerMs;
    }
    return result;
  }

  async generate<K extends AiTaskType>(
    request: GeminiGatewayRequest<K>,
  ): Promise<AiGatewayResult<AiTaskData<K>>> {
    const startedAt = this.now();
    const { taskType, clientId } = request;
    const policy = getAiTaskPolicy(taskType);

    const sanitizedPrompt = sanitizePrompt(request.prompt, policy.maxInputChars);
    if (!sanitizedPrompt) return fallback("invalid_output");

    const boundedInput = boundCacheInput(taskType, request.cacheInput);
    const cacheKey = buildTaskCacheKey(taskType, boundedInput);

    const cached = await this.cacheManager.get<AiTaskData<K>>(cacheKey, (value) => {
      const data = parseTaskPayload(taskType, value);
      return data && request.acceptOutput && !request.acceptOutput(data) ? null : data;
    });
    if (cached !== null) {
      return {
        ok: true,
        data: cached,
        source: "cache",
        latencyMs: Math.max(0, this.now() - startedAt),
      };
    }

    if (!this.enabled || !this.upstream) return fallback("disabled");
    if (this.now() < this.circuitOpenUntil) return fallback("circuit_open");

    const decision = this.rateLimiter.consume(clientId, policy.mode);
    if (!decision.allowed) {
      return fallback(decision.reason ?? "rate_limited");
    }

    const model = this.models[policy.modelTier];
    const upstreamResult = await this.callUpstream(
      taskType,
      sanitizedPrompt,
      request.systemInstruction,
      policy.mode,
      model,
      clientId,
      request.beforeUpstreamAttempt,
    );

    if (!upstreamResult.ok) {
      if (upstreamResult.kind === "budget_exhausted") return fallback("budget_exhausted");
      if (upstreamResult.kind === "rate_limited") return fallback("rate_limited");
      if (upstreamResult.kind === "timeout") return fallback("timeout");
      if (upstreamResult.kind === "invalid_output") return fallback("invalid_output");
      return fallback("disabled");
    }

    const parsed = parseAiTaskOutput(taskType, upstreamResult.text);
    if (!parsed.ok || (request.acceptOutput && !request.acceptOutput(parsed.data))) {
      logger.warn("AI gateway rejected invalid model output", { taskType });
      return fallback("invalid_output");
    }

    await this.cacheManager.set(
      cacheKey,
      taskType,
      parsed.data,
      policy.ttlSeconds,
      model,
    );

    return {
      ok: true,
      data: parsed.data,
      source: "live",
      latencyMs: Math.max(0, this.now() - startedAt),
    };
  }
}

const globalForGateway = globalThis as unknown as {
  __yomirraGeminiGateway?: GeminiGateway;
};

/** Shared production gateway instance (shared cache, budget and circuit state). */
export function getGeminiGateway(): GeminiGateway {
  if (!globalForGateway.__yomirraGeminiGateway) {
    const mock = process.env.NODE_ENV === "test" ||
      (process.env.NODE_ENV === "development" && readRuntimeEnv("YOMIRRA_E2E_MOCK_GEMINI", process.env.YOMIRRA_E2E_MOCK_GEMINI) === "1");
    globalForGateway.__yomirraGeminiGateway = mock
      ? new MockGeminiGateway({ cacheManager: new CacheManager({ store: new MemoryAiCacheStore() }) })
      : new GeminiGateway();
  }
  return globalForGateway.__yomirraGeminiGateway;
}

export function resetGeminiGatewayForTesting(): void {
  globalForGateway.__yomirraGeminiGateway = undefined;
}

export const DEFAULT_MOCK_AI_RESPONSES: { [K in AiTaskType]: AiTaskData<K> } = {
  legacy_text: { text: "Teks uji." },
  vibe_search: {
    genres: ["action"],
    vibeTags: ["dark-fantasy"],
    excludedTags: [],
    keywords: ["revenge"],
    format: "any",
  },
  alias_rescue: { resolvedTitles: ["Solo Leveling"] },
  plot_detective: {
    candidates: [
      { title: "Solo Leveling", confidence: 0.8, aliases: [], reason: "Gates and hunters." },
    ],
  },
  dna_blender: { vibeTags: ["dark-fantasy"], excludedTags: [], keywords: ["party"] },
  folder_autosuggest: { suggestions: [{ id: "item-1", rationale: "Matches the folder vibe." }] },
  backlog_picker: { picks: [{ id: "item-1", reason: "Shortest unread backlog." }] },
  hiatus_catchup: {
    recap: "The hero returns from training to face the next arc.",
    keyMoments: ["Training arc ends"],
  },
  term_glossary: { term: "Murim", explanation: "The martial arts world in murim stories." },
  metadata_enrichment: {
    cleanedSynopsis: "A hunter rises after a life-changing awakening.",
    vibeTags: ["action"],
    readerRadar: {
      mcArchetype: "underdog",
      tone: ["dark"],
      pacing: "fast",
      flags: [],
    },
  },
  micro_shelves: {
    shelves: [
      { slug: "shelf-1", title: "Shelf One", canonicalIds: ["series-1"] },
      { slug: "shelf-2", title: "Shelf Two", canonicalIds: ["series-2"] },
      { slug: "shelf-3", title: "Shelf Three", canonicalIds: ["series-3"] },
      { slug: "shelf-4", title: "Shelf Four", canonicalIds: ["series-4"] },
    ],
  },
  arc_dividers: { arcs: [{ title: "Awakening", startChapter: 1, endChapter: 10 }] },
  canonical_verification: {
    isSameSeries: true,
    confidence: 0.8,
    reason: "Same normalized title and compatible metadata.",
  },
};

export type MockGeminiFailure = "429" | "timeout" | "invalid_json" | "invalid_schema" | "503";

export interface MockGeminiGatewayOptions {
  response?: unknown;
  responses?: Partial<Record<AiTaskType, unknown>>;
  failure?: MockGeminiFailure | null;
  remainingFailures?: number;
  now?: () => number;
  cacheManager?: CacheManager;
  rateLimiter?: RateLimiter;
  rateLimiterOptions?: RateLimiterOptions;
  enabled?: boolean;
  models?: Partial<Record<GeminiModelTier, string>>;
  circuitBreakerMs?: number;
}

class MockGeminiUpstream implements GeminiUpstream {
  readonly requests: GeminiUpstreamRequest[] = [];
  response: unknown;
  responses?: Partial<Record<AiTaskType, unknown>>;
  failure: MockGeminiFailure | null;
  remainingFailures: number;

  constructor(options: MockGeminiGatewayOptions) {
    this.response = options.response;
    this.responses = options.responses;
    this.failure = options.failure ?? null;
    this.remainingFailures = options.remainingFailures ?? Number.POSITIVE_INFINITY;
  }

  async generate(request: GeminiUpstreamRequest): Promise<GeminiUpstreamResponse> {
    this.requests.push(request);

    if (this.failure && this.remainingFailures > 0) {
      const activeFailure = this.failure;
      this.remainingFailures -= 1;
      if (this.remainingFailures <= 0) {
        this.failure = null;
      }
      if (activeFailure === "429") return { ok: false, kind: "rate_limited" };
      if (activeFailure === "timeout") return { ok: false, kind: "timeout" };
      if (activeFailure === "503") return { ok: false, kind: "unavailable" };
      if (activeFailure === "invalid_json") return { ok: true, text: '{"unterminated":' };
      return { ok: true, text: JSON.stringify({ unexpected: true }) };
    }

    const scripted = this.responses?.[request.taskType] ?? this.response;
    const value = scripted ?? DEFAULT_MOCK_AI_RESPONSES[request.taskType];
    const text = typeof value === "string" ? value : JSON.stringify(value);
    return { ok: true, text };
  }
}

/** Deterministic in-memory gateway for Vitest/Playwright. Never performs network I/O. */
export class MockGeminiGateway extends GeminiGateway {
  private readonly mockUpstream: MockGeminiUpstream;

  constructor(options: MockGeminiGatewayOptions = {}) {
    const upstream = new MockGeminiUpstream(options);
    super({ ...options, upstream });
    this.mockUpstream = upstream;
  }

  get upstreamCalls(): number {
    return this.mockUpstream.requests.length;
  }

  get upstreamRequests(): readonly GeminiUpstreamRequest[] {
    return this.mockUpstream.requests;
  }

  setResponse(response: unknown): void {
    this.mockUpstream.response = response;
  }

  setFailure(failure: MockGeminiFailure | null, remainingFailures = Number.POSITIVE_INFINITY): void {
    this.mockUpstream.failure = failure;
    this.mockUpstream.remainingFailures = failure ? remainingFailures : 0;
  }

  resetUpstream(): void {
    this.mockUpstream.requests.length = 0;
    this.mockUpstream.failure = null;
    this.mockUpstream.remainingFailures = 0;
  }
}
