import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";
import {
  EGRESS_RELAY_SECRET_HEADER,
  EGRESS_RELAY_TARGET_HEADER,
  resolveEgressRelayConfig,
  shouldRelayTarget,
  type EgressRelayTargetOptions,
} from "./egress-relay";
import {
  assertAllowedHost,
  isSafeHostname,
  isSafeIp,
  parseSafeOutboundUrl,
  unbracketHostname,
} from "./outbound-url";

export { assertAllowedHost, isSafeHostname, isSafeIp, parseSafeOutboundUrl };

const safeLookup = (
  hostname: string,
  options: dns.LookupOptions,
  callback: (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[] | any, family?: number) => void
) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, []);
    
    for (const addr of addresses) {
      if (!isSafeIp(addr.address)) {
        return callback(new Error(`SECURITY_REJECTED: Unsafe IP address resolved for ${hostname}`), []);
      }
    }
    
    if (options.all) {
      return callback(null, addresses);
    }
    return callback(null, addresses[0].address, addresses[0].family);
  });
};

const safeHttpAgent = new http.Agent({ lookup: safeLookup as any, keepAlive: false });
const safeHttpsAgent = new https.Agent({ lookup: safeLookup as any, keepAlive: false });

export interface SafeFetchOptions extends Omit<RequestInit, "window"> {
  maxRedirects?: number;
  maxSize?: number;
  allowedOrigins?: readonly string[];
  allowedHosts?: readonly string[];
  relay?: EgressRelayTargetOptions;
}

const CROSS_ORIGIN_STRIPPED_HEADERS = [
  "authorization",
  "cookie",
  "proxy-authorization",
  "referer",
  "origin",
  "x-api-key",
  EGRESS_RELAY_SECRET_HEADER,
  EGRESS_RELAY_TARGET_HEADER,
] as const;

export async function safeFetch(url: string, options: SafeFetchOptions = {}): Promise<Response> {
  const maxRedirects = options.maxRedirects ?? 5;
  const maxSize = options.maxSize;
  const currentHeaders = new Headers(options.headers);
  let currentUrl = url;
  let redirects = 0;

  while (redirects <= maxRedirects) {
    const parsedUrl = parseSafeOutboundUrl(currentUrl);
    const isHttps = parsedUrl.protocol === "https:";
    if (options.allowedOrigins && (!isHttps || !options.allowedOrigins.includes(parsedUrl.origin))) {
      throw new Error("SECURITY_REJECTED: Origin is not in allowedOrigins list");
    }
    assertAllowedHost(parsedUrl.hostname, options.allowedHosts);

    const relayConfig = options.relay?.enabled ? resolveEgressRelayConfig() : null;
    const useRelay = shouldRelayTarget(parsedUrl, options.relay, relayConfig);
    const relayUrl = useRelay && relayConfig ? parseSafeOutboundUrl(relayConfig.relayUrl) : null;
    if (relayUrl && relayUrl.protocol !== "https:") {
      throw new Error("SECURITY_REJECTED: Egress relay must use HTTPS");
    }

    const requestIsHttps = relayUrl ? true : isHttps;
    const agent = requestIsHttps ? safeHttpsAgent : safeHttpAgent;
    const requestFn = requestIsHttps ? https.request : http.request;

    const reqHeaders: http.OutgoingHttpHeaders = {};
    currentHeaders.forEach((value, key) => {
      if (relayUrl && key.toLowerCase() === "host") return;
      reqHeaders[key] = value;
    });
    if (relayUrl && relayConfig) {
      reqHeaders[EGRESS_RELAY_SECRET_HEADER] = relayConfig.secret;
      reqHeaders[EGRESS_RELAY_TARGET_HEADER] = currentUrl;
    }

    const targetEndpoint = relayUrl ?? parsedUrl;
    const requestOptions: http.RequestOptions = {
      protocol: targetEndpoint.protocol,
      hostname: unbracketHostname(targetEndpoint),
      port: targetEndpoint.port || (requestIsHttps ? 443 : 80),
      path: targetEndpoint.pathname + targetEndpoint.search,
      method: options.method || "GET",
      headers: reqHeaders,
      agent,
      signal: options.signal as AbortSignal,
    };

    const response = await new Promise<{ res: http.IncomingMessage, req: http.ClientRequest }>((resolve, reject) => {
      const req = requestFn(requestOptions, (res) => {
        resolve({ res, req });
      });
      req.on("error", (err) => {
        if (err.message.includes("SECURITY_REJECTED")) {
          reject(new Error(err.message));
        } else if (options.signal?.aborted || err.name === "AbortError" || err.message.includes("aborted")) {
          reject(new Error("Request timeout: Permintaan ke server sumber melebihi batas waktu (timeout)."));
        } else {
          reject(new Error(`Fetch error: ${err.message}`));
        }
      });
      if (options.body) {
        req.write(options.body);
      }
      req.end();
    });

    const res = response.res;

    if (relayUrl && res.statusCode && res.statusCode >= 300 && res.statusCode < 400) {
      res.destroy();
      throw new Error("SECURITY_REJECTED: Egress relay redirects are not allowed");
    }

    if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      res.destroy();
      let resolvedRedirect: URL;
      try {
        resolvedRedirect = new URL(res.headers.location, currentUrl);
      } catch {
        throw new Error(`SECURITY_REJECTED: Invalid redirect URL ${res.headers.location}`);
      }
      if (resolvedRedirect.origin !== parsedUrl.origin) {
        for (const headerName of CROSS_ORIGIN_STRIPPED_HEADERS) {
          currentHeaders.delete(headerName);
        }
      }
      currentUrl = resolvedRedirect.toString();
      redirects++;
      continue;
    }

    const headers = new Headers();
    Object.entries(res.headers).forEach(([key, value]) => {
      if (Array.isArray(value)) {
        value.forEach(v => headers.append(key, v));
      } else if (value !== undefined) {
        headers.set(key, value);
      }
    });

    const status = res.statusCode || 200;
    const hasBody = options.method?.toUpperCase() !== "HEAD" && ![204, 205, 304].includes(status);
    let stream: ReadableStream<Uint8Array> | null = null;

    if (hasBody) {
      const upstream = Readable.toWeb(res) as ReadableStream<Uint8Array>;
      if (maxSize) {
        let totalSize = 0;
        stream = upstream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            totalSize += chunk.byteLength;
            if (totalSize > maxSize) {
              throw new Error(`SECURITY_REJECTED: Payload exceeded maximum size of ${maxSize} bytes`);
            }
            controller.enqueue(chunk);
          },
        }));
      } else {
        stream = upstream;
      }
    } else {
      res.resume();
    }

    const standardResponse = new Response(stream, {
      status,
      statusText: res.statusMessage || "OK",
      headers
    });
    
    Object.defineProperty(standardResponse, "url", { get: () => currentUrl });
    Object.defineProperty(standardResponse, "redirected", { get: () => redirects > 0 });

    return standardResponse;
  }

  throw new Error(`SECURITY_REJECTED: Too many redirects`);
}
