import { createHash } from "node:crypto";
import type { AiTaskType } from "@/server/lib/ai/schemas";
import { getAiTaskPolicy } from "./ttl-policy";

const EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const BEARER_TOKEN_PATTERN = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi;
const PHONE_CANDIDATE_PATTERN = /(?:\+?\d[\d\s().-]{7,}\d)/g;

/** Lowercase, NFKC, strip punctuation/symbols, collapse whitespace. */
export function normalizeQuery(input: string): string {
  return input
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function hashCacheKey(material: string): string {
  return createHash("sha256").update(material).digest("hex").slice(0, 32);
}

function canonicalize(value: unknown): unknown {
  if (typeof value === "string") return normalizeQuery(value);
  if (value === null || typeof value !== "object") return value;

  if (Array.isArray(value)) {
    const items = value.map(canonicalize);
    const comparable = items.every(
      (item) => item === null || ["string", "number", "boolean"].includes(typeof item),
    );
    if (comparable) {
      return [...items].sort((a, b) => String(a).localeCompare(String(b)));
    }
    return [...items].sort((a, b) =>
      JSON.stringify(a).localeCompare(JSON.stringify(b)),
    );
  }

  const record = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, canonicalize(record[key])]),
  );
}

export function canonicalCacheMaterial(input: unknown): string {
  if (typeof input === "string") return normalizeQuery(input);
  return JSON.stringify(canonicalize(input));
}

/** Deterministic namespaced cache key: `<version>:<namespace>:<hash>`. */
export function buildCacheKey(taskType: AiTaskType, cacheInput: unknown): string {
  const policy = getAiTaskPolicy(taskType);
  const material = canonicalCacheMaterial(cacheInput);
  return `${policy.keyPrefix}:${hashCacheKey(material)}`;
}

export function buildHiatusCatchupKey(canonicalId: string, chapterNumber: number): string {
  const bucket = Math.floor(Math.max(0, chapterNumber) / 10) * 10;
  return `v2:catchup:${canonicalId}:b${bucket}`;
}

export function stripPii(input: string): string {
  return input
    .replace(EMAIL_PATTERN, " ")
    .replace(BEARER_TOKEN_PATTERN, "$1[redacted]")
    .replace(PHONE_CANDIDATE_PATTERN, (candidate) => {
      const digits = candidate.replace(/\D/g, "");
      return digits.length >= 9 ? " " : candidate;
    });
}

/** Sanitize and bound a prompt before it can reach cache keys or Gemini. */
export function sanitizePrompt(input: string, maxChars: number): string {
  if (typeof input !== "string") return "";
  const cleaned = stripPii(input).trim();
  if (!cleaned) return "";
  return cleaned.slice(0, Math.max(1, maxChars)).trim();
}
