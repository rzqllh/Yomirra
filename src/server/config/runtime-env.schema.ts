import { z } from "zod";

const text = z.string().optional();
const nonBlank = z.string().refine(value => value.trim().length > 0).optional();
const integer = z.string().refine(value => Number.isSafeInteger(Number(value)) && Number(value) > 0).optional();
const finite = z.string().refine(value => Number.isFinite(Number(value))).optional();
const enable = z.enum(["yes", "no"]).optional();
const permit = z.enum(["permitted", "denied"]).optional();
const one = z.enum(["1", "0"]).optional();

// Keep the raw string for existing readers that normalize, default or clamp it.
const runtimeEnvSchema = z.object({
  ADMIN_EMAILS: text,
  ADMIN_KEY: nonBlank,
  ADMIN_SECRET: nonBlank,
  ADMIN_SESSION_SECRET: nonBlank,
  FIREBASE_SERVICE_ACCOUNT_KEY: text,
  GEMINI_API_KEY: nonBlank,
  HF_HOME: nonBlank,
  MAL_CLIENT_ID: nonBlank,
  RESTRICTED_SOURCE_APP_SECRET: nonBlank,
  TRUSTED_PROXY_PROVIDER: text,
  TRUSTED_PROXY_SECRET: nonBlank,
  TURNSTILE_SECRET_KEY: nonBlank,
  UPSTASH_REDIS_REST_TOKEN: text,
  UPSTASH_REDIS_REST_URL: text, // Redis client validates URL; do not reinterpret invalid config as disabled.
  VERCEL: one,
  VERCEL_ENV: text, // Includes custom deployment environments.
  VERCEL_GIT_COMMIT_REF: text,
  VERCEL_GIT_COMMIT_SHA: text,
  YOMIRRA_CATALOG_V3_PATH: text,
  YOMIRRA_CF_WORKERS: z.string().refine(value => ["1", "0"].includes(value.trim())).optional(),
  YOMIRRA_E2E_MOCK_GEMINI: one,
  YOMIRRA_ENRICHMENT_RPM: finite,
  YOMIRRA_GEMINI_DAILY_BUDGET: integer,
  YOMIRRA_GEMINI_ENDPOINT_MODE: z.string().refine(value => ["auto", "vertex-express", "ai-studio"].includes(value.trim().toLowerCase())).optional(),
  YOMIRRA_GEMINI_FLASH_LITE_MODEL: nonBlank,
  YOMIRRA_GEMINI_FLASH_MODEL: nonBlank,
  YOMIRRA_GEMINI_FREE_CONFIRMED: enable,
  YOMIRRA_MANGABAKA_INDEX_PATH: text,
  YOMIRRA_MANGABAKA_METADATA: permit,
  YOMIRRA_MANGAUPDATES_METADATA: permit,
  YOMIRRA_PRIVATE_BETA_EMAIL: nonBlank,
  YOMIRRA_PRIVATE_BETA_SOURCE_IDS: text,
  YOMIRRA_PUBLIC_GEMINI_ALLOWED: enable,
  YOMIRRA_REPORT_TURNSTILE_REQUIRED: enable,
  YOMIRRA_REVIEWED_CHAPTER_EVIDENCE: text,
  YOMIRRA_REVIEWED_CHAPTER_EVIDENCE_SHA256: text,
  YOMIRRA_SEARCH_CATALOG_WRITE: z.enum(["true", "false"]).optional(),
  YOMIRRA_SEMANTIC_BIN_PATH: nonBlank,
  YOMIRRA_SEMANTIC_CACHE_DIR: nonBlank,
  YOMIRRA_SEMANTIC_META_PATH: nonBlank,
  YOMIRRA_TURSO_FREE_CONFIRMED: enable,
  YOMIRRA_TURSO_URL: text,
  YOMIRRA_TURSO_WRITE_TOKEN: nonBlank,
  SOURCE_EGRESS_RELAY_URL: text,
  SOURCE_EGRESS_RELAY_SECRET: nonBlank,
  SOURCE_EGRESS_RELAY_SOURCES: nonBlank,
  SOURCE_EGRESS_RELAY_HOSTS: text,
});

export type RuntimeEnvKey = keyof typeof runtimeEnvSchema.shape;

export function readRuntimeEnv<K extends RuntimeEnvKey>(key: K, raw: unknown): string | undefined {
  const parsed = runtimeEnvSchema.shape[key].safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

const semanticBindingSchema = z.string().trim().min(1);
export function readSemanticBinding(raw: unknown): string | undefined {
  const parsed = semanticBindingSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

const sourceDomainSchema = z.string().trim().url().refine(value => {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
});
export function readSourceDomain(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const parsed = sourceDomainSchema.safeParse(raw);
  // Invalid explicit overrides must not fall through to another provider or host.
  if (!parsed.success) throw new Error("Invalid configured source domain");
  return parsed.data.replace(/\/+$/, "");
}

export function readRedisConfigured(raw: unknown): boolean {
  return z.string().url().safeParse(raw).success;
}
