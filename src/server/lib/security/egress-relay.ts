import { readRuntimeEnv } from "@/server/config/runtime-env.schema";
import { isIP } from "node:net";
import { KIRYUU_ORIGIN, KOMIKINDO_ORIGIN, WESTMANGA_ORIGIN } from "@/shared/sources/source-origins";
import { isSafeHostname, isSafeIp, parseSafeOutboundUrl, unbracketHostname } from "./outbound-url";

export const EGRESS_RELAY_SECRET_HEADER = "x-yomirra-relay-secret";
export const EGRESS_RELAY_TARGET_HEADER = "x-yomirra-relay-target";
export const RELAY_ELIGIBLE_SOURCE_IDS = new Set(["kiryuu", "komikindo", "westmanga", "komiku"]);

const DEFAULT_SOURCE_HOSTS: Record<string, readonly string[]> = {
  kiryuu: [new URL(KIRYUU_ORIGIN).hostname.toLowerCase()],
  komikindo: [new URL(KOMIKINDO_ORIGIN).hostname.toLowerCase()],
  westmanga: [new URL(WESTMANGA_ORIGIN).hostname.toLowerCase()],
  komiku: ["komiku.org", "www.komiku.org", "api.komiku.org"],
};

const RELAY_FORBIDDEN_HOST_SUFFIXES = ["mangadex.org", "mangadex.network"] as const;

export interface EgressRelayTargetOptions {
  enabled: boolean;
  sourceId?: string;
}

export interface EgressRelayConfig {
  relayUrl: string;
  relayHostname: string;
  secret: string;
  sources: ReadonlySet<string>;
  allowedTargetHosts: readonly string[];
}

function isForbiddenRelayHost(hostname: string): boolean {
  return RELAY_FORBIDDEN_HOST_SUFFIXES.some(
    (suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`),
  );
}

function normalizeHostAllowlistEntry(rawHost: string): string | null {
  const host = rawHost.trim().toLowerCase().replace(/\.+$/, "");
  if (
    !host ||
    /[*:/\\?#@\s]/.test(host) ||
    host.startsWith(".") ||
    host.endsWith(".") ||
    host.includes("..")
  ) {
    return null;
  }
  if (!isSafeHostname(host) || isForbiddenRelayHost(host)) {
    return null;
  }
  if (isIP(host) && !isSafeIp(host)) {
    return null;
  }
  return host;
}

export function resolveEgressRelayConfig(
  env: Record<string, string | undefined> = process.env,
): EgressRelayConfig | null {
  const rawUrl = readRuntimeEnv("SOURCE_EGRESS_RELAY_URL", env.SOURCE_EGRESS_RELAY_URL)?.trim();
  const rawSecret = readRuntimeEnv("SOURCE_EGRESS_RELAY_SECRET", env.SOURCE_EGRESS_RELAY_SECRET)?.trim();
  const rawSources = readRuntimeEnv("SOURCE_EGRESS_RELAY_SOURCES", env.SOURCE_EGRESS_RELAY_SOURCES)?.trim();

  if (!rawUrl || !rawSecret || rawSecret.length < 16 || !rawSources) {
    return null;
  }

  let parsedRelay: URL;
  try {
    parsedRelay = parseSafeOutboundUrl(rawUrl);
  } catch {
    return null;
  }

  if (parsedRelay.protocol !== "https:" || parsedRelay.search || parsedRelay.hash) {
    return null;
  }

  const relayHostname = unbracketHostname(parsedRelay).toLowerCase().replace(/\.+$/, "");
  if (isForbiddenRelayHost(relayHostname)) {
    return null;
  }

  const sources = new Set<string>();
  for (const part of rawSources.split(",")) {
    const id = part.trim().toLowerCase();
    if (id && RELAY_ELIGIBLE_SOURCE_IDS.has(id)) {
      sources.add(id);
    }
  }
  if (sources.size === 0) {
    return null;
  }

  const hostSet = new Set<string>();
  for (const sourceId of sources) {
    for (const host of DEFAULT_SOURCE_HOSTS[sourceId] ?? []) {
      hostSet.add(host);
    }
  }

  const rawHosts = readRuntimeEnv("SOURCE_EGRESS_RELAY_HOSTS", env.SOURCE_EGRESS_RELAY_HOSTS)?.trim();
  if (rawHosts) {
    for (const part of rawHosts.split(",")) {
      const normalized = normalizeHostAllowlistEntry(part);
      if (!normalized) {
        return null;
      }
      hostSet.add(normalized);
    }
  }

  return Object.freeze({
    relayUrl: parsedRelay.toString(),
    relayHostname,
    secret: rawSecret,
    sources,
    allowedTargetHosts: Object.freeze(Array.from(hostSet)),
  });
}

export function shouldRelayTarget(
  targetUrl: URL,
  relay: EgressRelayTargetOptions | undefined,
  config: EgressRelayConfig | null,
): boolean {
  if (!relay?.enabled || !config) return false;
  if (targetUrl.protocol !== "https:") return false;

  const hostname = unbracketHostname(targetUrl).toLowerCase().replace(/\.+$/, "");
  if (!hostname || hostname === config.relayHostname || isForbiddenRelayHost(hostname)) {
    return false;
  }

  if (relay.sourceId !== undefined && !config.sources.has(relay.sourceId.toLowerCase())) {
    return false;
  }

  return config.allowedTargetHosts.some(
    (allowed) => hostname === allowed || hostname.endsWith(`.${allowed}`),
  );
}
