import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { Readable } from "node:stream";

function parseIpv6Hextets(ip: string): number[] | null {
  let normalized = ip.toLowerCase();
  const lastColon = normalized.lastIndexOf(":");
  if (lastColon !== -1) {
    const tail = normalized.slice(lastColon + 1);
    if (tail.includes(".")) {
      if (isIP(tail) !== 4) return null;
      const octets = tail.split(".").map(Number);
      const hi = ((octets[0] << 8) | octets[1]).toString(16);
      const lo = ((octets[2] << 8) | octets[3]).toString(16);
      normalized = `${normalized.slice(0, lastColon + 1)}${hi}:${lo}`;
    }
  }

  const halves = normalized.split("::");
  if (halves.length > 2) return null;

  let groups: string[];
  if (halves.length === 2) {
    const left = halves[0] ? halves[0].split(":") : [];
    const right = halves[1] ? halves[1].split(":") : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    groups = [...left, ...Array<string>(missing).fill("0"), ...right];
  } else {
    groups = halves[0].split(":");
    if (groups.length !== 8) return null;
  }

  const hextets = groups.map((group) => Number.parseInt(group, 16));
  if (hextets.length !== 8 || hextets.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) {
    return null;
  }
  return hextets;
}

export function isSafeHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/\.+$/, "");
  if (!normalized) return false;
  if (
    normalized === "localhost" ||
    normalized === "localhost.localdomain" ||
    normalized.endsWith(".localhost") ||
    normalized.endsWith(".local") ||
    normalized.endsWith(".internal") ||
    normalized.endsWith(".localhost.localdomain")
  ) {
    return false;
  }
  return true;
}

export function isSafeIp(ip: string): boolean {
  // WHATWG URL hostnames wrap IPv6 literals in brackets.
  if (ip.startsWith("[") && ip.endsWith("]")) ip = ip.slice(1, -1);
  const family = isIP(ip);
  if (!family) return false;
  ip = ip.toLowerCase();

  if (family === 4) {
    const parts = ip.split(".").map(Number);
    const [a, b] = parts;

    // 0.0.0.0/8 (Current network)
    if (a === 0) return false;
    // 10.0.0.0/8 (Private)
    if (a === 10) return false;
    // 127.0.0.0/8 (Loopback)
    if (a === 127) return false;
    // 169.254.0.0/16 (Link-local)
    if (a === 169 && b === 254) return false;
    // 172.16.0.0/12 (Private)
    if (a === 172 && b >= 16 && b <= 31) return false;
    // 192.168.0.0/16 (Private)
    if (a === 192 && b === 168) return false;
    // 100.64.0.0/10 (CGNAT)
    if (a === 100 && b >= 64 && b <= 127) return false;
    // 198.18.0.0/15 (Network benchmark)
    if (a === 198 && (b === 18 || b === 19)) return false;
    // 224.0.0.0/4 (Multicast)
    if (a >= 224 && a <= 239) return false;
    // 240.0.0.0/4 (Reserved)
    if (a >= 240) return false;
    // 255.255.255.255/32 (Broadcast)
    if (a === 255 && b === 255 && parts[2] === 255 && parts[3] === 255) return false;

    return true;
  }

  if (family === 6) {
    const h = parseIpv6Hextets(ip);
    if (!h) return false;

    // ::/128 (Unspecified) & ::1/128 (Loopback)
    if (h.slice(0, 7).every((v) => v === 0) && (h[7] === 0 || h[7] === 1)) {
      return false;
    }

    // ::ffff:0:0/96 (IPv4-mapped IPv6 — evaluate underlying IPv4)
    if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff) {
      const mappedIpv4 = `${(h[6] >> 8) & 0xff}.${h[6] & 0xff}.${(h[7] >> 8) & 0xff}.${h[7] & 0xff}`;
      return isSafeIp(mappedIpv4);
    }

    // 64:ff9b::/96 (NAT64 well-known) & 64:ff9b:1::/48 (NAT64 local-use)
    if (h[0] === 0x0064 && h[1] === 0xff9b) {
      if (h[2] === 0x0001) return false;
      if (h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) return false;
    }

    // 100::/64 (Discard-only)
    if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return false;

    // fc00::/7 (Unique Local Addresses)
    if ((h[0] & 0xfe00) === 0xfc00) return false;

    // fe80::/10 (Link-local)
    if ((h[0] & 0xffc0) === 0xfe80) return false;

    // ff00::/8 (Multicast)
    if ((h[0] & 0xff00) === 0xff00) return false;

    // Permit only Global Unicast (2000::/3) minus special-purpose / documentation / transition ranges.
    if (h[0] < 0x2000 || h[0] > 0x3fff) return false;

    // 2001::/32 (Teredo)
    if (h[0] === 0x2001 && h[1] === 0x0000) return false;
    // 2001:2::/48 (Benchmarking)
    if (h[0] === 0x2001 && h[1] === 0x0002 && h[2] === 0x0000) return false;
    // 2001:10::/28 (ORCHID) & 2001:20::/28 (ORCHIDv2)
    if (h[0] === 0x2001 && ((h[1] & 0xfff0) === 0x0010 || (h[1] & 0xfff0) === 0x0020)) return false;
    // 2001:db8::/32 (Documentation)
    if (h[0] === 0x2001 && h[1] === 0x0db8) return false;
    // 2002::/16 (6to4)
    if (h[0] === 0x2002) return false;
    // 3fff::/20 (Documentation RFC 9637)
    if (h[0] === 0x3fff && (h[1] & 0xf000) === 0x0000) return false;

    return true;
  }

  return false;
}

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
}

export function assertAllowedHost(hostname: string, allowedHosts?: readonly string[]): void {
  if (allowedHosts?.length && !allowedHosts.some((allowed) => {
    const lowerAllowed = allowed.toLowerCase();
    return hostname === lowerAllowed || hostname.endsWith(`.${lowerAllowed}`);
  })) {
    throw new Error(`SECURITY_REJECTED: Host "${hostname}" is not in allowedHosts list`);
  }
}

const CROSS_ORIGIN_STRIPPED_HEADERS = [
  "authorization",
  "cookie",
  "proxy-authorization",
  "referer",
  "origin",
  "x-api-key",
] as const;

function unbracketHostname(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, "");
}

// Syntactic checks only. The request agent also validates DNS at connect time.
export function parseSafeOutboundUrl(url: string): URL {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new Error("SECURITY_REJECTED: Invalid URL");
  }

  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error(`SECURITY_REJECTED: Unsupported protocol ${parsedUrl.protocol}`);
  }

  if (parsedUrl.username || parsedUrl.password) {
    throw new Error(`SECURITY_REJECTED: URL credentials are not allowed`);
  }

  // If hostname is already an IP literal (or normalized numeric IP e.g. 2130706433 -> 127.0.0.1),
  // validate it immediately because http.Agent lookup is skipped by net.connect for IP literals.
  const literalHost = unbracketHostname(parsedUrl);
  if (!isSafeHostname(literalHost)) {
    throw new Error(`SECURITY_REJECTED: Unsafe hostname ${parsedUrl.hostname}`);
  }
  if (isIP(literalHost) && !isSafeIp(literalHost)) {
    throw new Error(`SECURITY_REJECTED: Unsafe IP address ${parsedUrl.hostname}`);
  }

  // Block any non-standard numeric IP representations that were not normalized
  if (/^(\d+|0x[0-9a-fA-F]+)(\.(\d+|0x[0-9a-fA-F]+))*$/.test(parsedUrl.hostname) && !isIP(parsedUrl.hostname)) {
    throw new Error(`SECURITY_REJECTED: Non-standard numeric IP representation not allowed`);
  }

  return parsedUrl;
}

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

    const agent = isHttps ? safeHttpsAgent : safeHttpAgent;
    const requestFn = isHttps ? https.request : http.request;

    const reqHeaders: http.OutgoingHttpHeaders = {};
    currentHeaders.forEach((value, key) => {
      reqHeaders[key] = value;
    });

    const requestOptions: http.RequestOptions = {
      protocol: parsedUrl.protocol,
      hostname: unbracketHostname(parsedUrl),
      port: parsedUrl.port || (isHttps ? 443 : 80),
      path: parsedUrl.pathname + parsedUrl.search,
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
