import { EventEmitter } from "node:events";
import http from "node:http";
import https from "node:https";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KIRYUU_ORIGIN, KOMIKINDO_ORIGIN, WESTMANGA_ORIGIN } from "@/shared/sources/source-origins";
import {
  EGRESS_RELAY_SECRET_HEADER,
  EGRESS_RELAY_TARGET_HEADER,
  resolveEgressRelayConfig,
  shouldRelayTarget,
} from "../security/egress-relay";
import { safeFetch } from "../security/outbound-policy";

const VALID_SECRET = "relay-secret-token-minimum-16-chars";
const VALID_RELAY_URL = "https://egress-worker.example.test/proxy";

describe("Outbound Egress Relay Security", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  describe("resolveEgressRelayConfig", () => {
    it("is disabled by default and rejects insecure, short-secret, private, or ineligible configs", () => {
      expect(resolveEgressRelayConfig({})).toBeNull();

      expect(
        resolveEgressRelayConfig({
          SOURCE_EGRESS_RELAY_URL: "http://egress-worker.example.test/proxy",
          SOURCE_EGRESS_RELAY_SECRET: VALID_SECRET,
          SOURCE_EGRESS_RELAY_SOURCES: "kiryuu",
        }),
      ).toBeNull();

      expect(
        resolveEgressRelayConfig({
          SOURCE_EGRESS_RELAY_URL: VALID_RELAY_URL,
          SOURCE_EGRESS_RELAY_SECRET: "too-short-12345",
          SOURCE_EGRESS_RELAY_SOURCES: "kiryuu",
        }),
      ).toBeNull();

      for (const badHostUrl of [
        "https://127.0.0.1/proxy",
        "https://localhost/proxy",
        "https://169.254.169.254/latest",
        "https://worker.internal/proxy",
      ]) {
        expect(
          resolveEgressRelayConfig({
            SOURCE_EGRESS_RELAY_URL: badHostUrl,
            SOURCE_EGRESS_RELAY_SECRET: VALID_SECRET,
            SOURCE_EGRESS_RELAY_SOURCES: "komikindo",
          }),
        ).toBeNull();
      }

      // Only non-eligible sources returns null
      expect(
        resolveEgressRelayConfig({
          SOURCE_EGRESS_RELAY_URL: VALID_RELAY_URL,
          SOURCE_EGRESS_RELAY_SECRET: VALID_SECRET,
          SOURCE_EGRESS_RELAY_SOURCES: "mangadex,shinigami,custom",
        }),
      ).toBeNull();

      // Rejects wildcards, ports, slashes, or private hosts in explicit host allowlist
      for (const badHosts of ["*.komikindo.sh", "komikindo.sh:8443", "komikindo.sh/path", "127.0.0.1", "mangadex.org"]) {
        expect(
          resolveEgressRelayConfig({
            SOURCE_EGRESS_RELAY_URL: VALID_RELAY_URL,
            SOURCE_EGRESS_RELAY_SECRET: VALID_SECRET,
            SOURCE_EGRESS_RELAY_SOURCES: "kiryuu",
            SOURCE_EGRESS_RELAY_HOSTS: badHosts,
          }),
        ).toBeNull();
      }
    });

    it("enables only eligible blocked sources and derives canonical target hosts", () => {
      const config = resolveEgressRelayConfig({
        SOURCE_EGRESS_RELAY_URL: VALID_RELAY_URL,
        SOURCE_EGRESS_RELAY_SECRET: VALID_SECRET,
        SOURCE_EGRESS_RELAY_SOURCES: "kiryuu, komikindo, westmanga, komiku, mangadex, shinigami, custom",
        SOURCE_EGRESS_RELAY_HOSTS: "cdn.example.test",
      });

      expect(config).not.toBeNull();
      expect(Array.from(config!.sources).sort()).toEqual(["kiryuu", "komikindo", "komiku", "westmanga"]);
      expect(config!.allowedTargetHosts).toContain(new URL(KIRYUU_ORIGIN).hostname.toLowerCase());
      expect(config!.allowedTargetHosts).toContain(new URL(KOMIKINDO_ORIGIN).hostname.toLowerCase());
      expect(config!.allowedTargetHosts).toContain(new URL(WESTMANGA_ORIGIN).hostname.toLowerCase());
      expect(config!.allowedTargetHosts).toContain("komiku.org");
      expect(config!.allowedTargetHosts).toContain("api.komiku.org");
      expect(config!.allowedTargetHosts).toContain("cdn.example.test");

      // Non-eligible sources never pass shouldRelayTarget
      expect(
        shouldRelayTarget(new URL("https://api.mangadex.org/manga"), { enabled: true, sourceId: "mangadex" }, config),
      ).toBe(false);
      expect(
        shouldRelayTarget(new URL("https://uploads.mangadex.org/covers/a/b.jpg"), { enabled: true }, config),
      ).toBe(false);
      expect(
        shouldRelayTarget(new URL("https://cdn.example.test/img.jpg"), { enabled: true, sourceId: "custom" }, config),
      ).toBe(false);
      expect(
        shouldRelayTarget(new URL(VALID_RELAY_URL), { enabled: true }, config),
      ).toBe(false);
    });
  });

  describe("safeFetch relay behavior", () => {
    it("relays eligible source requests via HTTPS with secret and target headers", async () => {
      vi.stubEnv("SOURCE_EGRESS_RELAY_URL", VALID_RELAY_URL);
      vi.stubEnv("SOURCE_EGRESS_RELAY_SECRET", VALID_SECRET);
      vi.stubEnv("SOURCE_EGRESS_RELAY_SOURCES", "kiryuu,komikindo,westmanga,komiku");

      const calls: Array<{ options: https.RequestOptions }> = [];
      vi.spyOn(https, "request").mockImplementation(((
        options: https.RequestOptions,
        callback: (res: http.IncomingMessage) => void,
      ) => {
        calls.push({ options });
        const upstream = Object.assign(new PassThrough(), {
          statusCode: 200,
          headers: { "content-type": "text/html" },
        });
        const req = Object.assign(new EventEmitter(), { end: vi.fn() });
        queueMicrotask(() => {
          callback(upstream as unknown as http.IncomingMessage);
          upstream.end("<html>relayed</html>");
        });
        return req as unknown as http.ClientRequest;
      }) as typeof https.request);

      const targetUrl = `${KOMIKINDO_ORIGIN}/komik-terbaru/page/1/`;
      const response = await safeFetch(targetUrl, {
        headers: { Host: "komikindo.sh", Accept: "text/html" },
        allowedHosts: [new URL(KOMIKINDO_ORIGIN).hostname],
        relay: { enabled: true, sourceId: "komikindo" },
      });

      expect(await response.text()).toBe("<html>relayed</html>");
      expect(response.url).toBe(targetUrl);
      expect(calls).toHaveLength(1);
      expect(calls[0].options.hostname).toBe("egress-worker.example.test");
      expect(calls[0].options.path).toBe("/proxy");
      const reqHeaders = calls[0].options.headers as Record<string, string>;
      expect(reqHeaders[EGRESS_RELAY_SECRET_HEADER]).toBe(VALID_SECRET);
      expect(reqHeaders[EGRESS_RELAY_TARGET_HEADER]).toBe(targetUrl);
      expect(reqHeaders.host).toBeUndefined();
    });

    it("enforces target SSRF, allowedOrigins, and allowedHosts BEFORE relaying", async () => {
      vi.stubEnv("SOURCE_EGRESS_RELAY_URL", VALID_RELAY_URL);
      vi.stubEnv("SOURCE_EGRESS_RELAY_SECRET", VALID_SECRET);
      vi.stubEnv("SOURCE_EGRESS_RELAY_SOURCES", "komiku");
      const httpsSpy = vi.spyOn(https, "request");

      await expect(
        safeFetch("http://127.0.0.1/internal", { relay: { enabled: true, sourceId: "komiku" } }),
      ).rejects.toThrow(/SECURITY_REJECTED: Unsafe IP/);

      await expect(
        safeFetch(`${KOMIKINDO_ORIGIN}/komik/`, {
          allowedHosts: ["komiku.org"],
          relay: { enabled: true, sourceId: "komiku" },
        }),
      ).rejects.toThrow(/SECURITY_REJECTED: Host/);

      await expect(
        safeFetch("https://komiku.org/manga/a/", {
          allowedOrigins: ["https://other.example.test"],
          relay: { enabled: true, sourceId: "komiku" },
        }),
      ).rejects.toThrow(/SECURITY_REJECTED: Origin/);

      expect(httpsSpy).not.toHaveBeenCalled();
    });

    it("refuses 3xx redirects returned by the egress relay", async () => {
      vi.stubEnv("SOURCE_EGRESS_RELAY_URL", VALID_RELAY_URL);
      vi.stubEnv("SOURCE_EGRESS_RELAY_SECRET", VALID_SECRET);
      vi.stubEnv("SOURCE_EGRESS_RELAY_SOURCES", "kiryuu");

      const upstream = Object.assign(new PassThrough(), {
        statusCode: 302,
        headers: { location: "https://attacker.example.test/steal" },
      });
      vi.spyOn(https, "request").mockImplementationOnce(((
        _options: unknown,
        callback?: (res: http.IncomingMessage) => void,
      ) => {
        const req = Object.assign(new EventEmitter(), { end: vi.fn() });
        const cb = typeof _options === "function" ? (_options as (res: http.IncomingMessage) => void) : callback;
        queueMicrotask(() => cb?.(upstream as unknown as http.IncomingMessage));
        return req as unknown as http.ClientRequest;
      }) as typeof https.request);

      await expect(
        safeFetch(`${KIRYUU_ORIGIN}/`, { relay: { enabled: true, sourceId: "kiryuu" } }),
      ).rejects.toThrow("SECURITY_REJECTED: Egress relay redirects are not allowed");
      expect(upstream.destroyed).toBe(true);
    });

    it("does not relay when relay option is omitted or disabled, and strips relay headers on cross-origin direct redirects", async () => {
      vi.stubEnv("SOURCE_EGRESS_RELAY_URL", VALID_RELAY_URL);
      vi.stubEnv("SOURCE_EGRESS_RELAY_SECRET", VALID_SECRET);
      vi.stubEnv("SOURCE_EGRESS_RELAY_SOURCES", "komikindo");

      const seen: Array<{ hostname?: string | null; headers: http.OutgoingHttpHeaders }> = [];
      vi.spyOn(https, "request").mockImplementation(((
        options: https.RequestOptions,
        callback: (res: http.IncomingMessage) => void,
      ) => {
        const hop = seen.length + 1;
        seen.push({
          hostname: options.hostname,
          headers: (options.headers as http.OutgoingHttpHeaders) ?? {},
        });
        const upstream = Object.assign(new PassThrough(), {
          statusCode: hop === 1 ? 302 : 200,
          headers: hop === 1 ? { location: "https://other.example.test/final" } : {},
        });
        const req = Object.assign(new EventEmitter(), { end: vi.fn() });
        queueMicrotask(() => {
          callback(upstream as unknown as http.IncomingMessage);
          if (hop === 2) upstream.end("direct");
        });
        return req as unknown as http.ClientRequest;
      }) as typeof https.request);

      const res = await safeFetch(`${KOMIKINDO_ORIGIN}/start`, {
        relay: { enabled: false, sourceId: "komikindo" },
        headers: {
          [EGRESS_RELAY_SECRET_HEADER]: "caller-supplied",
          [EGRESS_RELAY_TARGET_HEADER]: "https://caller.test",
          "x-safe-header": "yes",
        },
      });

      expect(await res.text()).toBe("direct");
      expect(seen).toHaveLength(2);
      expect(seen[0].hostname).toBe(new URL(KOMIKINDO_ORIGIN).hostname);
      expect(seen[1].hostname).toBe("other.example.test");
      expect(seen[1].headers[EGRESS_RELAY_SECRET_HEADER]).toBeUndefined();
      expect(seen[1].headers[EGRESS_RELAY_TARGET_HEADER]).toBeUndefined();
      expect(seen[1].headers["x-safe-header"]).toBe("yes");
    });
  });
});
