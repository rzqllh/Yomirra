import { readRuntimeEnv } from "@/server/config/runtime-env.schema";
import { createHash, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import {
  ensureRedisReady,
  isRedisConfigured,
  redis,
} from "@/server/lib/cache/redis";
import { logger } from "@/server/config/logger";
import { NextResponse } from "next/server";

export interface RateLimitResult {
  success: boolean;
  headers: Record<string, string>;
  unavailable?: boolean;
}

export const RATE_LIMIT_POLICIES = {
  adminMutation: {
    limit: 30,
    window: 60,
    failClosed: true,
    namespace: "admin-mutation",
  },
  adminExpensive: {
    limit: 10,
    window: 60,
    failClosed: true,
    namespace: "admin-expensive",
  },
  publicSearch: {
    limit: 120,
    window: 60,
    failClosed: false,
    namespace: "public-search",
  },
  publicAi: {
    limit: 12,
    window: 60,
    failClosed: true,
    namespace: "public-ai",
  },
  searchIntelligence: {
    limit: 10,
    window: 60,
    failClosed: true,
    namespace: "search-intelligence",
  },
  imageProxy: {
    limit: 600,
    window: 60,
    failClosed: false,
    namespace: "image-proxy",
  },
  userReport: {
    limit: 5,
    window: 10 * 60,
    failClosed: true,
    namespace: "user-report",
  },
} as const;

export type RateLimitPolicyName = keyof typeof RATE_LIMIT_POLICIES;

const INCREMENT_WITH_EXPIRY = `
local count = redis.call("INCR", KEYS[1])
local ttl = redis.call("TTL", KEYS[1])
if ttl < 0 then
  redis.call("EXPIRE", KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {count, ttl}
`;

const MAX_LOCAL_COUNTERS = 4096;
const localCounters = new Map<string, { count: number; expiresAt: number }>();
let nextSweep = 0;
let nextUnavailableLog = 0;

function checkLocalRateLimit(key: string, limit: number, window: number): RateLimitResult {
  const now = Date.now();
  if (now >= nextSweep) {
    for (const [key, counter] of localCounters) {
      if (counter.expiresAt <= now) localCounters.delete(key);
    }
    nextSweep = now + 1000;
  }

  let counter = localCounters.get(key);
  if (!counter || counter.expiresAt <= now) {
    if (counter && counter.expiresAt <= now) {
      localCounters.delete(key);
    }
    if (localCounters.size >= MAX_LOCAL_COUNTERS) {
      for (const [entryKey, entry] of localCounters) {
        if (entry.expiresAt <= now) localCounters.delete(entryKey);
      }
      nextSweep = now + 1000;
      while (localCounters.size >= MAX_LOCAL_COUNTERS) {
        const oldestKey = localCounters.keys().next().value;
        if (oldestKey === undefined) break;
        localCounters.delete(oldestKey);
      }
    }
    counter = { count: 0, expiresAt: now + window * 1000 };
    localCounters.set(key, counter);
  } else {
    localCounters.delete(key);
    localCounters.set(key, counter);
  }
  if (counter.count <= limit) counter.count += 1;

  return {
    success: counter.count <= limit,
    headers: {
      "X-RateLimit-Limit": String(limit),
      "X-RateLimit-Remaining": String(Math.max(0, limit - counter.count)),
      "X-RateLimit-Reset": String(Math.ceil((counter.expiresAt - now) / 1000)),
    },
  };
}

function rightmostHeaderIp(headerValue: string | null): string | undefined {
  return headerValue
    ?.split(",")
    .map((value) => value.trim())
    .filter(Boolean)
    .at(-1);
}

function normalizeValidIp(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let candidate = raw.trim();
  if (!candidate) return undefined;
  if (candidate.startsWith("[") && candidate.includes("]")) {
    const closeIdx = candidate.indexOf("]");
    candidate = candidate.slice(1, closeIdx);
  } else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(candidate)) {
    candidate = candidate.slice(0, candidate.lastIndexOf(":"));
  }
  return isIP(candidate) ? candidate : undefined;
}

function hasValidTrustedProxySecret(request: Request): boolean {
  const configured = readRuntimeEnv("TRUSTED_PROXY_SECRET", process.env.TRUSTED_PROXY_SECRET)?.trim();
  if (!configured) return true;
  const provided = request.headers.get("x-yomirra-proxy-secret")?.trim() ?? "";
  if (!provided) return false;
  const expectedDigest = createHash("sha256").update(configured).digest();
  const providedDigest = createHash("sha256").update(provided).digest();
  return timingSafeEqual(expectedDigest, providedDigest);
}

export function getRateLimitIdentity(request: Request): string {
  const provider =
    readRuntimeEnv("TRUSTED_PROXY_PROVIDER", process.env.TRUSTED_PROXY_PROVIDER)?.toLowerCase().trim() ||
    (readRuntimeEnv("VERCEL", process.env.VERCEL) === "1" ? "vercel" : "");

  if ((provider === "caddy" || provider === "nginx") && !hasValidTrustedProxySecret(request)) {
    return "untrusted-proxy";
  }

  const forwarded = normalizeValidIp(rightmostHeaderIp(request.headers.get("x-forwarded-for")));
  const realIp = normalizeValidIp(request.headers.get("x-real-ip") ?? undefined);

  let identity: string | undefined;
  if (provider === "cloudflare") {
    const cfIp = normalizeValidIp(request.headers.get("cf-connecting-ip") ?? undefined);
    identity = cfIp || realIp || forwarded;
  } else if (provider === "vercel") {
    const vercelIp = normalizeValidIp(rightmostHeaderIp(request.headers.get("x-vercel-forwarded-for")));
    identity = vercelIp || realIp || forwarded;
  } else if (provider === "caddy" || provider === "nginx") {
    // Caddy `{remote_host}` and Nginx `$remote_addr` overwrite X-Real-IP at the TLS edge.
    identity = realIp || forwarded;
  } else {
    identity = forwarded || realIp;
  }

  return (identity || "unknown").slice(0, 64);
}

export async function checkRateLimit(
  request: Request,
  limit: number = process.env.NODE_ENV === "development" ? 1000 : 300,
  window: number = 60,
  failClosed: boolean = false,
  namespace?: string
): Promise<RateLimitResult> {
  try {
    const identity = getRateLimitIdentity(request);
    const key = namespace
      ? `rate-limit:${namespace}:${identity}`
      : `rate-limit:${identity}`;

    if (process.env.NODE_ENV === "development") {
      return {
        success: true,
        headers: {
          "X-RateLimit-Limit": limit.toString(),
          "X-RateLimit-Remaining": limit.toString(),
          "X-RateLimit-Reset": window.toString(),
        },
      };
    }

    if (!failClosed) return checkLocalRateLimit(key, limit, window);

    if (!isRedisConfigured) {
      return {
        success: false,
        unavailable: true,
        headers: {
          "X-RateLimit-Limit": limit.toString(),
          "X-RateLimit-Remaining": limit.toString(),
          "X-RateLimit-Reset": window.toString(),
        },
      };
    }

    await ensureRedisReady();

    const [requests, ttl] = await redis.eval(INCREMENT_WITH_EXPIRY, 1, key, window) as [number, number];

    return {
      success: requests <= limit,
      headers: {
        "X-RateLimit-Limit": limit.toString(),
        "X-RateLimit-Remaining": Math.max(0, limit - requests).toString(),
        "X-RateLimit-Reset": Math.max(0, ttl).toString(),
      },
    };
  } catch (error) {
    const now = Date.now();
    if (now >= nextUnavailableLog) {
      nextUnavailableLog = now + 60_000;
      logger.warn("Rate limit check unavailable", { errorType: error instanceof Error ? error.name : "Unknown" });
    }
    return {
      success: false,
      unavailable: true,
      headers: {
        "X-RateLimit-Limit": limit.toString(),
        "X-RateLimit-Remaining": limit.toString(),
        "X-RateLimit-Reset": window.toString(),
      },
    };
  }
}

export async function checkRateLimitPolicy(
  request: Request,
  policyName: RateLimitPolicyName,
  scope?: string
): Promise<RateLimitResult> {
  const policy = RATE_LIMIT_POLICIES[policyName];
  const namespace = scope
    ? `${policy.namespace}:${scope}`
    : policy.namespace;

  return checkRateLimit(
    request,
    policy.limit,
    policy.window,
    policy.failClosed,
    namespace
  );
}

export function applyRateLimitHeaders<T extends Response>(
  response: T,
  rateLimit: Pick<RateLimitResult, "headers">
): T {
  for (const [key, value] of Object.entries(rateLimit.headers)) {
    response.headers.set(key, value);
  }
  return response;
}

export function createRateLimitRejection(
  rateLimit: RateLimitResult,
  options?: {
    unavailableMessage?: string;
    tooManyMessage?: string;
  }
): NextResponse {
  const unavailable = Boolean(rateLimit.unavailable);
  const headers = {
    ...rateLimit.headers,
    "Cache-Control": "private, no-store",
    "Retry-After":
      rateLimit.headers["X-RateLimit-Reset"] ||
      RATE_LIMIT_POLICIES.adminMutation.window.toString(),
  };

  return NextResponse.json(
    {
      error: {
        message: unavailable
          ? options?.unavailableMessage || "Service temporarily unavailable"
          : options?.tooManyMessage || "Too Many Requests",
      },
    },
    {
      status: unavailable ? 503 : 429,
      headers,
    }
  );
}
