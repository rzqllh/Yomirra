import { readRuntimeEnv } from "@/server/config/runtime-env.schema";
import { createHash } from "node:crypto";

const APP_KEY_PREFIX = "yomirra:";
const PREVIEW_KEY_PREFIX = `${APP_KEY_PREFIX}preview:`;
const DEVELOPMENT_KEY_PREFIX = `${APP_KEY_PREFIX}development:`;

export interface RedisRuntimeIdentity {
  vercelEnv?: string;
  branch?: string;
}

/**
 * Production uses its existing, unprefixed keys, so no production migration
 * occurs when this protection is released. Preview builds on *every branch*
 * get a distinct namespace, while successive deployments of a branch reuse it.
 *
 * Important: a Redis key prefix is accidental-write isolation, NOT a security
 * boundary between principals with the same Redis credentials. Preview should
 * use a key-restricted ACL user or separately provisioned credentials.
 */
export function getRedisKeyNamespace({ vercelEnv, branch }: RedisRuntimeIdentity): string {
  if (vercelEnv === "preview") {
    const digest = createHash("sha256")
      .update(branch || "unknown-preview-branch")
      .digest("hex")
      .slice(0, 16);
    return `${PREVIEW_KEY_PREFIX}${digest}:`;
  }
  if (vercelEnv === "development") return DEVELOPMENT_KEY_PREFIX;
  return "";
}

export const redisKeyNamespace = getRedisKeyNamespace({
  vercelEnv: readRuntimeEnv("VERCEL_ENV", process.env.VERCEL_ENV),
  branch: readRuntimeEnv("VERCEL_GIT_COMMIT_REF", process.env.VERCEL_GIT_COMMIT_REF),
});

function hasApplicationKeyPrefix(value: string): boolean {
  return (
    value.startsWith(APP_KEY_PREFIX) &&
    !value.startsWith(PREVIEW_KEY_PREFIX) &&
    !value.startsWith(DEVELOPMENT_KEY_PREFIX)
  );
}

/** Admin Redis tooling must never operate outside keys owned by this app. */
export function isApplicationRedisKey(key: string): boolean {
  return (
    hasApplicationKeyPrefix(key) &&
    key.length > APP_KEY_PREFIX.length &&
    key.length <= 256 &&
    !/[\u0000-\u001f\u007f*?\[\]\\]/.test(key)
  );
}

/** Limit SCAN input to app-owned patterns and avoid Redis glob escape syntax. */
export function isApplicationRedisPattern(pattern: string): boolean {
  return (
    hasApplicationKeyPrefix(pattern) &&
    pattern.length <= 256 &&
    !/[\u0000-\u001f\u007f?\[\]\\]/.test(pattern)
  );
}

/** Redis SCAN/KEYS patterns are not automatically prefixed by ioredis. */
export function physicalScanPattern(pattern: string, namespace = redisKeyNamespace): string {
  return namespace + pattern;
}

/** Strip only *this* environment's physical namespace; never return keys from others. */
export function physicalToLogicalRedisKey(
  physicalKey: string,
  namespace = redisKeyNamespace
): string | null {
  if (!namespace) return physicalKey;
  return physicalKey.startsWith(namespace) ? physicalKey.slice(namespace.length) : null;
}
