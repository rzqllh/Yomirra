import { createHash } from "node:crypto";
import { env } from "@/env";
import { redis } from "@/server/lib/cache/redis";
import { reserveOptionalService } from "@/server/lib/cache/optional-service-budget";
import { logger } from "@/shared/logger";

const MODEL = "gemini-embedding-2";
const DIMENSIONS = 768;
const CACHE_TTL_SECONDS = 7 * 24 * 60 * 60;
const MAX_ACTIVE_EMBEDDINGS = 8;
let pausedUntil=0;
const activeEmbeddings = new Map<string, Promise<number[] | null>>();

interface GeminiEmbeddingResponse {
  embedding?: { values?: number[] };
  embeddings?: Array<{ values?: number[] }>;
}

function cacheKey(text: string): string {
  const hash = createHash("sha256").update(text).digest("hex");
  return `yomirra:search:embedding:${hash}`;
}

export function isSemanticEmbeddingConfigured(): boolean {
  return (
    Boolean(env.GEMINI_API_KEY) &&
    process.env.YOMIRRA_GEMINI_FREE_CONFIRMED === "yes" &&
    process.env.YOMIRRA_PUBLIC_GEMINI_ALLOWED === "yes"
  );
}

export async function embedSearchText(text: string): Promise<number[] | null> {
  const clean = text.trim();
  const apiKey = env.GEMINI_API_KEY;
  if (!clean || !apiKey || !isSemanticEmbeddingConfigured() || clean.length>12000) return null;

  const key = cacheKey(clean);
  const active = activeEmbeddings.get(key);
  if (active) return active;
  if (activeEmbeddings.size >= MAX_ACTIVE_EMBEDDINGS) return null;

  const pending = loadEmbedding(clean, key, apiKey).finally(() => activeEmbeddings.delete(key));
  activeEmbeddings.set(key, pending);
  return pending;
}

async function loadEmbedding(text: string, key: string, apiKey: string): Promise<number[] | null> {
  try {
    const cached = await redis.get(key);
    if (cached) {
      const parsed = JSON.parse(cached) as number[];
      if (Array.isArray(parsed) && parsed.length===DIMENSIONS&&parsed.every(Number.isFinite)) return parsed;
    }
  } catch {
    // Redis cache is optional.
  }

  if(Date.now()<pausedUntil||!await reserveOptionalService("gemini"))return null;
  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:embedContent`,
      {
        method: "POST",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          model: `models/${MODEL}`,
          content: { parts: [{ text }] },
          output_dimensionality: DIMENSIONS,
        }),
        signal: AbortSignal.timeout(8000),
      }
    );

    if (!response.ok) {
      if([401,403,429].includes(response.status))pausedUntil=Date.now()+60000;
      await response.body?.cancel();
      logger.warn("Gemini embedding request failed", { status: response.status });
      return null;
    }

    const data = (await response.json()) as GeminiEmbeddingResponse;
    const values = data.embedding?.values ?? data.embeddings?.[0]?.values;
    if (!Array.isArray(values) || values.length!==DIMENSIONS||!values.every(Number.isFinite)) return null;

    try {
      await redis.set(key, JSON.stringify(values), "EX", CACHE_TTL_SECONDS);
    } catch {
      // Redis cache is optional.
    }

    return values;
  } catch (error) {
    logger.debug("Gemini embedding unavailable", {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;

  let dot = 0;
  let magA = 0;
  let magB = 0;

  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }

  if (magA === 0 || magB === 0) return 0;
  return dot / (Math.sqrt(magA) * Math.sqrt(magB));
}
