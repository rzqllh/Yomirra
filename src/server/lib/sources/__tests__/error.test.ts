import { describe, it, expect } from "vitest";
import { SourceError, getFriendlyErrorMessage } from "../error";

describe("SourceError and Error Normalization", () => {
  it("classifies rate limiting errors correctly", () => {
    const err429 = { statusCode: 429, message: "Too many requests" };
    const classified = SourceError.classify(err429, "mangadex", "search");

    expect(classified.code).toBe("RATE_LIMITED");
    expect(classified.sourceId).toBe("mangadex");
    expect(classified.stage).toBe("search");
    expect(getFriendlyErrorMessage(classified.code)).toBe("mencapai batas permintaan (rate limited)");
  });

  it("classifies Cloudflare and 403 blocks correctly", () => {
    const cfErr = new Error("Cloudflare challenge page presented (HTTP 403)");
    const classified = SourceError.classify(cfErr, "shinigami", "transport");

    expect(classified.code).toBe("UPSTREAM_BLOCKED");
    expect(classified.statusCode).toBeUndefined();
    expect(classified.upstreamHttpStatus).toBe(403);
    expect(getFriendlyErrorMessage(classified.code)).toBe("akses ke sumber ditolak");
  });

  it("classifies 404 on search as ROUTE_CHANGED", () => {
    const routeErr = { statusCode: 404, message: "Not Found: /manga/page/1/" };
    const classified = SourceError.classify(routeErr, "komikindo", "search");

    expect(classified.code).toBe("ROUTE_CHANGED");
    expect(getFriendlyErrorMessage(classified.code)).toBe("perubahan struktur alamat URL pada sumber");
  });

  it("classifies timeouts correctly", () => {
    const timeoutErr = new Error("The operation was aborted due to timeout");
    const classified = SourceError.classify(timeoutErr, "komiku", "search");

    expect(classified.code).toBe("UPSTREAM_TIMEOUT");
    expect(getFriendlyErrorMessage(classified.code)).toBe("tidak dapat dijangkau (koneksi lambat/timeout)");
  });

  it("classifies connection and DNS failures as SOURCE_DOWN", () => {
    const connErr = new Error("fetch failed: ECONNREFUSED");
    const classified = SourceError.classify(connErr, "asurascans", "transport");

    expect(classified.code).toBe("SOURCE_DOWN");
    expect(getFriendlyErrorMessage(classified.code)).toBe("server sumber sedang tidak dapat dihubungi");
  });

  it.each([
    "Fetch error: getaddrinfo EAI_AGAIN api.mangadex.org",
    "Fetch error: getaddrinfo EAI_FAIL upstream.example",
    "Fetch error: connect ENETUNREACH",
    "Fetch error: connect EHOSTUNREACH",
    "Fetch error: read ECONNRESET",
    "Fetch error: write EPIPE",
    "Fetch error: socket hang up",
  ])("classifies wrapped DNS/connection failures without losing the actionable transport state: %s", (message) => {
    const classified = SourceError.classify(new Error(message), "fixture", "transport");
    expect(classified.code).toBe("SOURCE_DOWN");
    expect(classified.upstreamHttpStatus).toBeUndefined();
  });

  it("preserves explicit admission and timeout precedence over transport text", () => {
    expect(SourceError.classify(Object.assign(new Error("HTTP Error 403: EAI_AGAIN"), { status: 403 }), "fixture", "transport").code).toBe("UPSTREAM_BLOCKED");
    expect(SourceError.classify(Object.assign(new Error("HTTP Error 429: ECONNRESET"), { status: 429 }), "fixture", "transport").code).toBe("RATE_LIMITED");
    expect(SourceError.classify(new Error("Request timeout: EAI_AGAIN"), "fixture", "transport").code).toBe("UPSTREAM_TIMEOUT");
  });

  it("classifies decryption failures correctly", () => {
    const decryptErr = new Error("Decryption cipher error: invalid padding / bad key");
    const classified = SourceError.classify(decryptErr, "komiknesia", "detail");

    expect(classified.code).toBe("DECRYPT_FAILURE");
    expect(getFriendlyErrorMessage(classified.code)).toBe("gagal mendekripsi respon data dari sumber");
  });

  it("classifies cheerio and empty parse results as PARSER_BROKEN", () => {
    const parserErr = new Error("cheerio empty unexpected parse: no animepost matched");
    const classified = SourceError.classify(parserErr, "komikindo", "search");

    expect(classified.code).toBe("PARSER_BROKEN");
    expect(getFriendlyErrorMessage(classified.code)).toBe("sedang bermasalah (perubahan struktur situs)");
  });

  it("classifies schema mismatches as SCHEMA_CHANGED", () => {
    const schemaErr = new Error("Zod validation failed: cannot read properties of undefined");
    const classified = SourceError.classify(schemaErr, "komiku-ii", "chapters");

    expect(classified.code).toBe("SCHEMA_CHANGED");
    expect(getFriendlyErrorMessage(classified.code)).toBe("format data sumber telah berubah");
  });

  it("passes through existing SourceError without double-wrapping", () => {
    const original = new SourceError("Custom message", {
      code: "DECRYPT_FAILURE",
      sourceId: "komiknesia",
      stage: "detail",
    });

    const reclassified = SourceError.classify(original, "komiknesia");
    expect(reclassified).toBe(original);
  });

  it("classifies missing restricted credentials as NOT_CONFIGURED", () => {
    const missingCredErr = new Error("Restricted source credential is not configured");
    const classified = SourceError.classify(missingCredErr, "doujindesu", "search");

    expect(classified.code).toBe("NOT_CONFIGURED");
    expect(classified.sourceId).toBe("doujindesu");
    expect(classified.stage).toBe("search");
    expect(getFriendlyErrorMessage(classified.code)).toBe("kredensial sumber belum dikonfigurasi");
  });

  it("classifies Cloudflare HTTP 525 / origin SSL handshake failures as SOURCE_DOWN", () => {
    const cf525 = Object.assign(new Error("HTTP Error 525: Cloudflare SSL handshake failed"), { status: 525 });
    const classified = SourceError.classify(cf525, "komiknesia", "search");

    expect(classified.code).toBe("SOURCE_DOWN");
    expect(classified.statusCode).toBe(525);

    const text525 = new Error("Cloudflare 525 origin error");
    expect(SourceError.classify(text525, "komiknesia", "search").code).toBe("SOURCE_DOWN");
  });

  it.each([
    [502, "HTTP 502 Cloudflare Bad Gateway", "SOURCE_DOWN"],
    [503, "HTTP 503 Cloudflare unavailable", "SOURCE_DOWN"],
    [404, "HTTP 404 Cloudflare response", "ROUTE_CHANGED"],
    [403, "HTTP 403 Forbidden for item 429", "UPSTREAM_BLOCKED"],
  ])("uses the observed HTTP status %s over incidental response text", (status, message, code) => {
    const error = Object.assign(new Error(message), { status });
    const classified = SourceError.classify(error, "fixture", "search");
    expect(classified.code).toBe(code);
    expect(classified.upstreamHttpStatus).toBe(status);
  });

  it("classifies a textual HTTP 502 response as unavailable rather than blocked", () => {
    expect(SourceError.classify(new Error("HTTP 502 Cloudflare Bad Gateway"), "fixture", "search").code).toBe("SOURCE_DOWN");
  });

  it("keeps an actual 403 blocked even if its error text mentions a Cloudflare 525", () => {
    const blocked = Object.assign(new Error("Access denied: Cloudflare 525"), { status: 403 });
    expect(SourceError.classify(blocked, "westmanga", "search").code).toBe("UPSTREAM_BLOCKED");
  });

  it.each([
    ["popular", "ROUTE_CHANGED"],
    ["health_sample", "ROUTE_CHANGED"],
    ["search", "ROUTE_CHANGED"],
    ["detail", "CONTENT_NOT_FOUND"],
  ] as const)("classifies HTTP 404 on stage %s as %s", (stage, expected) => {
    const err = Object.assign(new Error("HTTP 404 Not Found"), { status: 404 });
    expect(SourceError.classify(err, "komikindo", stage).code).toBe(expected);
  });
});
