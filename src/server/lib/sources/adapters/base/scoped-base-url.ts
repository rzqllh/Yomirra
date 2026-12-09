import { isIP } from "node:net";
import { isSafeHostname, isSafeIp } from "@/server/lib/security/outbound-policy";

export interface ValidatedScopedBaseUrl {
  baseUrl: string;
  origin: string;
  hostname: string;
}

/**
 * Validates a request-scoped or environment-supplied base URL override against
 * SSRF boundaries (HTTPS-only, no embedded credentials, no private/reserved IP literals
 * or non-standard numeric IPs, safe hostname). Preserves outbound DNS enforcement in safeFetch.
 */
export function validateScopedBaseUrl(rawUrl: string): ValidatedScopedBaseUrl {
  const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!trimmed) {
    throw new Error("SECURITY_REJECTED: Base URL override cannot be empty");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`SECURITY_REJECTED: Invalid base URL "${trimmed}"`);
  }

  if (parsed.protocol !== "https:") {
    throw new Error(`SECURITY_REJECTED: Unsupported protocol ${parsed.protocol}`);
  }

  if (parsed.username || parsed.password) {
    throw new Error("SECURITY_REJECTED: URL credentials are not allowed");
  }

  const literalHost = parsed.hostname.replace(/^\[|\]$/g, "");
  if (!isSafeHostname(literalHost)) {
    throw new Error(`SECURITY_REJECTED: Unsafe hostname ${parsed.hostname}`);
  }

  if (isIP(literalHost) && !isSafeIp(literalHost)) {
    throw new Error(`SECURITY_REJECTED: Unsafe IP address ${parsed.hostname}`);
  }

  if (/^(\d+|0x[0-9a-fA-F]+)(\.(\d+|0x[0-9a-fA-F]+))*$/.test(parsed.hostname) && !isIP(parsed.hostname)) {
    throw new Error("SECURITY_REJECTED: Non-standard numeric IP representation not allowed");
  }

  return {
    baseUrl: trimmed.replace(/\/+$/, ""),
    origin: parsed.origin,
    hostname: literalHost.toLowerCase(),
  };
}
