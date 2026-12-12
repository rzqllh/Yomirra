import http from "node:http";
import https from "node:https";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, it, expect, vi } from 'vitest';
import { isSafeHostname, isSafeIp, safeFetch } from '../security/outbound-policy';

describe('Outbound Policy Security Regression Suite', () => {
  describe('isSafeIp', () => {
    it('rejects private IPv4 ranges', () => {
      expect(isSafeIp('10.0.0.1')).toBe(false);
      expect(isSafeIp('172.16.0.1')).toBe(false);
      expect(isSafeIp('192.168.1.1')).toBe(false);
    });

    it('rejects loopback addresses', () => {
      expect(isSafeIp('127.0.0.1')).toBe(false);
      expect(isSafeIp('::1')).toBe(false);
    });

    it('rejects link-local addresses', () => {
      expect(isSafeIp('169.254.169.254')).toBe(false);
    });

    it('rejects IPv6 private/local/documentation/transition addresses', () => {
      expect(isSafeIp('::')).toBe(false);
      expect(isSafeIp('fc00::1')).toBe(false);
      expect(isSafeIp('fd12:3456::1')).toBe(false);
      expect(isSafeIp('fe80::1')).toBe(false);
      expect(isSafeIp('ff02::1')).toBe(false);
      expect(isSafeIp('[::1]')).toBe(false);
      expect(isSafeIp('::ffff:7f00:1')).toBe(false);
      expect(isSafeIp('::FFFF:127.0.0.1')).toBe(false);
      expect(isSafeIp('0:0:0:0:0:ffff:10.0.0.1')).toBe(false);
      expect(isSafeIp('64:ff9b::a9fe:a9fe')).toBe(false);
      expect(isSafeIp('64:ff9b:1::1')).toBe(false);
      expect(isSafeIp('100::1')).toBe(false);
      expect(isSafeIp('2001:2::1')).toBe(false);
      expect(isSafeIp('2001:10::1')).toBe(false);
      expect(isSafeIp('2001:db8::1')).toBe(false);
      expect(isSafeIp('2001:0db8:85a3::8a2e:370:7334')).toBe(false);
      expect(isSafeIp('3fff::1')).toBe(false);
      expect(isSafeIp('3fff:0fff::1')).toBe(false);
      expect(isSafeIp('2002:7f00:1::')).toBe(false);
      expect(isSafeIp('2001:0::1')).toBe(false);
    });

    it('allows safe external IPs', () => {
      expect(isSafeIp('8.8.8.8')).toBe(true);
      expect(isSafeIp('1.1.1.1')).toBe(true);
      expect(isSafeIp('2001:4860:4860::8888')).toBe(true);
      expect(isSafeIp('3fff:1000::1')).toBe(true);
      expect(isSafeIp('::ffff:8.8.8.8')).toBe(true);
    });
  });

  describe('isSafeHostname', () => {
    it('blocks localhost, local, internal, and empty hostnames including trailing dots', () => {
      for (const unsafe of [
        '',
        '   ',
        'localhost',
        'LOCALHOST.',
        'sub.localhost',
        'sub.localhost.',
        'localhost.localdomain',
        'printer.local',
        'printer.local.',
        'metadata.google.internal',
        'metadata.google.internal.',
      ]) {
        expect(isSafeHostname(unsafe)).toBe(false);
      }
    });

    it('allows public hostnames', () => {
      expect(isSafeHostname('example.com')).toBe(true);
      expect(isSafeHostname('api.mangabaka.org')).toBe(true);
      expect(isSafeHostname('sub.example.test')).toBe(true);
    });
  });

  describe('safeFetch', () => {
    function mockUpstream(transport: typeof http | typeof https = http, location?: string) {
      const upstream = Object.assign(new PassThrough(), {
        statusCode: location ? 302 : 200,
        headers: location ? { location } : {},
      });
      const request = Object.assign(new EventEmitter(), { end: vi.fn() });
      vi.spyOn(transport, "request").mockImplementation(() => {
        throw new Error("Unexpected outbound request in test");
      }).mockImplementationOnce(((_options: http.RequestOptions, callback: (response: http.IncomingMessage) => void) => {
        queueMicrotask(() => callback(upstream as unknown as http.IncomingMessage));
        return request as unknown as http.ClientRequest;
      }) as typeof http.request);
      return upstream;
    }

    it("allows only configured HTTPS origins through a redirect chain", async () => {
      mockUpstream(https, "/next");
      mockUpstream(https, "https://cdn.example.test/asset");
      const upstream = mockUpstream(https);
      try {
        const response = await safeFetch("https://api.example.test/start", {
          allowedOrigins: ["https://api.example.test", "https://cdn.example.test"],
        });
        upstream.end("image");
        expect(await response.text()).toBe("image");
        expect(https.request).toHaveBeenCalledTimes(3);
      } finally {
        vi.restoreAllMocks();
      }
    });

    it.each([
      "https://cdn.example.test/asset",
      "https://api.example.test:8443/asset",
      "http://api.example.test/asset",
    ])("blocks an unlisted exact HTTPS origin before opening a connection: %s", async (destination) => {
      const upstream = mockUpstream(https, destination);
      const httpRequest = vi.spyOn(http, "request").mockImplementation(() => {
        throw new Error("Unexpected HTTP request in test");
      });
      const policy = { allowedOrigins: ["https://api.example.test"] };
      try {
        await expect(safeFetch(destination, policy)).rejects.toThrow("SECURITY_REJECTED: Origin");
        expect(https.request).not.toHaveBeenCalled();
        await expect(safeFetch("https://api.example.test/start", policy)).rejects.toThrow("SECURITY_REJECTED: Origin");
        expect(upstream.destroyed).toBe(true);
        expect(https.request).toHaveBeenCalledTimes(1);
        expect(httpRequest).not.toHaveBeenCalled();
      } finally {
        vi.restoreAllMocks();
      }
    });

    it("applies the host allowlist to every hop, including after an allowed subdomain", async () => {
      mockUpstream(https, "https://cdn.example.test/next");
      mockUpstream(https, "https://unlisted.test/asset");
      try {
        await expect(safeFetch("https://api.example.test/start", { allowedHosts: ["EXAMPLE.TEST"] }))
          .rejects.toThrow('SECURITY_REJECTED: Host "unlisted.test" is not in allowedHosts list');
        expect(https.request).toHaveBeenCalledTimes(2);
        expect(https.request).toHaveBeenNthCalledWith(2, expect.objectContaining({ hostname: "cdn.example.test" }), expect.any(Function));
      } finally {
        vi.restoreAllMocks();
      }
    });

    it("cancels the upstream when the client stops reading", async () => {
      const upstream = mockUpstream();
      try {
        const response = await safeFetch("http://example.test/", { maxSize: 32 });
        const reader = response.body!.getReader();
        upstream.write(Buffer.from("data"));
        expect((await reader.read()).value).toHaveLength(4);
        await reader.cancel();
        await vi.waitFor(() => expect(upstream.destroyed).toBe(true));
      } finally {
        vi.restoreAllMocks();
      }
    });

    it("rejects an oversized stream and closes the upstream", async () => {
      const upstream = mockUpstream();
      try {
        const response = await safeFetch("http://example.test/", { maxSize: 3 });
        upstream.write(Buffer.from("1234"));
        await expect(response.arrayBuffer()).rejects.toThrow("Payload exceeded maximum size");
        await vi.waitFor(() => expect(upstream.destroyed).toBe(true));
      } finally {
        vi.restoreAllMocks();
      }
    });
    it('rejects unsupported protocols (ftp, file, gopher)', async () => {
      await expect(safeFetch('ftp://example.com/')).rejects.toThrowError('SECURITY_REJECTED: Unsupported protocol');
      await expect(safeFetch('file:///etc/passwd')).rejects.toThrowError('SECURITY_REJECTED: Unsupported protocol');
      await expect(safeFetch('gopher://example.com')).rejects.toThrowError('SECURITY_REJECTED: Unsupported protocol');
    });

    it('rejects URLs with credentials', async () => {
      await expect(safeFetch('https://user:pass@example.com/')).rejects.toThrowError('SECURITY_REJECTED: URL credentials are not allowed');
    });

    it('rejects direct private IP literals and numeric representations (dword, hex, octal)', async () => {
      await expect(safeFetch('http://127.0.0.1/')).rejects.toThrowError('SECURITY_REJECTED: Unsafe IP address 127.0.0.1');
      await expect(safeFetch('http://169.254.169.254/')).rejects.toThrowError('SECURITY_REJECTED: Unsafe IP address 169.254.169.254');
      await expect(safeFetch('http://2130706433/')).rejects.toThrowError('SECURITY_REJECTED: Unsafe IP address 127.0.0.1');
      await expect(safeFetch('http://0x7f000001/')).rejects.toThrowError('SECURITY_REJECTED: Unsafe IP address 127.0.0.1');
      await expect(safeFetch('http://0177.0.0.1/')).rejects.toThrowError('SECURITY_REJECTED: Unsafe IP address 127.0.0.1');
      await expect(safeFetch('http://[::1]/')).rejects.toThrowError('SECURITY_REJECTED: Unsafe IP address');
      await expect(safeFetch('http://[::ffff:7f00:1]/')).rejects.toThrowError('SECURITY_REJECTED: Unsafe IP address');
    });

    it('rejects unsafe hostnames immediately before opening sockets', async () => {
      const requestSpy = vi.spyOn(http, 'request');
      try {
        await expect(safeFetch('http://localhost:9/')).rejects.toThrowError('SECURITY_REJECTED: Unsafe hostname localhost');
        await expect(safeFetch('http://sub.localhost./test')).rejects.toThrowError('SECURITY_REJECTED: Unsafe hostname');
        await expect(safeFetch('http://metadata.google.internal/computeMetadata/v1/')).rejects.toThrowError('SECURITY_REJECTED: Unsafe hostname');
        await expect(safeFetch('http://printer.local/')).rejects.toThrowError('SECURITY_REJECTED: Unsafe hostname');
        expect(requestSpy).not.toHaveBeenCalled();
      } finally {
        vi.restoreAllMocks();
      }
    });

    it('strips sensitive headers on cross-origin redirects while keeping same-origin headers', async () => {
      const seenHeaders: Array<http.OutgoingHttpHeaders> = [];
      const requestSpy = vi.spyOn(http, 'request').mockImplementation(((
        options: http.RequestOptions,
        callback: (res: http.IncomingMessage) => void
      ) => {
        seenHeaders.push(
          options.headers && !Array.isArray(options.headers)
            ? (options.headers as http.OutgoingHttpHeaders)
            : {}
        );
        const hop = seenHeaders.length;
        const upstream = Object.assign(new PassThrough(), {
          statusCode: hop < 3 ? 302 : 200,
          headers: hop === 1
            ? { location: '/same-origin-hop' }
            : hop === 2
              ? { location: 'http://other-origin.test/final' }
              : {},
        });
        const req = Object.assign(new EventEmitter(), { end: vi.fn() });
        queueMicrotask(() => {
          callback(upstream as unknown as http.IncomingMessage);
          if (hop === 3) upstream.end('ok');
        });
        return req as unknown as http.ClientRequest;
      }) as typeof http.request);

      try {
        const res = await safeFetch('http://origin-a.test/start', {
          headers: {
            Authorization: 'Bearer secret-token',
            Cookie: 'session=abc',
            'Proxy-Authorization': 'Basic xyz',
            Referer: 'https://origin-a.test/ref',
            Origin: 'https://origin-a.test',
            'X-Api-Key': 'api-key-123',
            'X-Custom-Safe': 'keep-me',
          },
        });
        expect(await res.text()).toBe('ok');
        expect(requestSpy).toHaveBeenCalledTimes(3);

        // Hop 2 (same-origin) keeps sensitive headers
        expect(seenHeaders[1]).toMatchObject({
          authorization: 'Bearer secret-token',
          cookie: 'session=abc',
          'proxy-authorization': 'Basic xyz',
          referer: 'https://origin-a.test/ref',
          origin: 'https://origin-a.test',
          'x-api-key': 'api-key-123',
          'x-custom-safe': 'keep-me',
        });

        // Hop 3 (cross-origin) strips sensitive headers while keeping safe headers
        expect(seenHeaders[2]).toMatchObject({ 'x-custom-safe': 'keep-me' });
        expect(seenHeaders[2]?.authorization).toBeUndefined();
        expect(seenHeaders[2]?.cookie).toBeUndefined();
        expect(seenHeaders[2]?.['proxy-authorization']).toBeUndefined();
        expect(seenHeaders[2]?.referer).toBeUndefined();
        expect(seenHeaders[2]?.origin).toBeUndefined();
        expect(seenHeaders[2]?.['x-api-key']).toBeUndefined();
      } finally {
        vi.restoreAllMocks();
      }
    });
  });
});
