import { readRuntimeEnv } from "@/server/config/runtime-env.schema";
import { createHash } from "node:crypto";
import { env } from "@/server/config/env";
import { redis } from "@/server/lib/cache/redis";

const DIMENSIONS = 768;
const MAX_ACTIVE_EMBEDDINGS = 8;
const activeEmbeddings = new Map<string, Promise<number[] | null>>();

function cacheKey(text: string): string {
  const hash = createHash("sha256").update(text).digest("hex");
  return `yomirra:search:embedding:${hash}`;
}

export function isSemanticEmbeddingConfigured(): boolean {
  return (
    Boolean(env.GEMINI_API_KEY) &&
    readRuntimeEnv("YOMIRRA_GEMINI_FREE_CONFIRMED", process.env.YOMIRRA_GEMINI_FREE_CONFIRMED) === "yes" &&
    readRuntimeEnv("YOMIRRA_PUBLIC_GEMINI_ALLOWED", process.env.YOMIRRA_PUBLIC_GEMINI_ALLOWED) === "yes"
  );
}

export async function embedSearchText(text: string): Promise<number[] | null> {
  const clean = text.trim();
  if (!clean || !isSemanticEmbeddingConfigured() || clean.length>12000) return null;

  const key = cacheKey(clean);
  const active = activeEmbeddings.get(key);
  if (active) return active;
  if (activeEmbeddings.size >= MAX_ACTIVE_EMBEDDINGS) return null;

  const pending = loadEmbedding(key).finally(() => activeEmbeddings.delete(key));
  activeEmbeddings.set(key, pending);
  return pending;
}

/** Embeddings have no V1 gateway task. Reuse valid vectors, otherwise rank lexically. */
async function loadEmbedding(key: string): Promise<number[] | null> {
  try {
    const cached = await redis.get(key);
    if (!cached) return null;
    const values: unknown = JSON.parse(cached);
    return Array.isArray(values) && values.length === DIMENSIONS && values.every(Number.isFinite) ? values : null;
  } catch {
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
