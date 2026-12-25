import { readRuntimeEnv } from "@/server/config/runtime-env.schema";
export interface CloudflareAiBinding {
  run(model: string, input: unknown): Promise<unknown>;
}

export interface CloudflareAssetsBinding {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface CloudflareWorkerEnv extends Record<string, unknown> {
  AI?: CloudflareAiBinding;
  ASSETS?: CloudflareAssetsBinding;
}

export interface CloudflareWorkerContext {
  env?: CloudflareWorkerEnv;
  cf?: Record<string, unknown>;
  ctx?: unknown;
}

const CLOUDFLARE_CONTEXT_SYMBOL = Symbol.for("__cloudflare-context__");

/**
 * Reads OpenNext's request-scoped Cloudflare Workers context from globalThis
 * without taking a static runtime dependency on `@opennextjs/cloudflare`.
 */
export function getCloudflareContextSafe(): CloudflareWorkerContext | null {
  const ctx = (globalThis as Record<symbol, unknown>)[CLOUDFLARE_CONTEXT_SYMBOL];
  if (!ctx || typeof ctx !== "object") return null;
  return ctx as CloudflareWorkerContext;
}

export function getWorkersEnv(): CloudflareWorkerEnv | null {
  return getCloudflareContextSafe()?.env ?? null;
}

/**
 * Returns true when running inside Cloudflare Workers (`workerd`),
 * or when Workers mode is explicitly selected via `YOMIRRA_CF_WORKERS=1`.
 */
export function isCloudflareWorkersRuntime(): boolean {
  if (getCloudflareContextSafe() !== null) return true;
  if (
    typeof navigator !== "undefined" &&
    navigator.userAgent === "Cloudflare-Workers"
  ) {
    return true;
  }
  return readRuntimeEnv("YOMIRRA_CF_WORKERS", process.env.YOMIRRA_CF_WORKERS)?.trim() === "1";
}
