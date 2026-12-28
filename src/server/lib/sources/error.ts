import type { SourceErrorCode, SourceHealthStage } from "@/shared/sources/source-types";

export type { SourceErrorCode, SourceHealthStage };

export interface SourceErrorOptions {
  code: SourceErrorCode;
  sourceId: string;
  stage?: SourceHealthStage;
  statusCode?: number;
  retryAfterSeconds?: number;
  cause?: unknown;
}

export class SourceError extends Error {
  readonly code: SourceErrorCode;
  readonly sourceId: string;
  readonly stage?: SourceHealthStage;
  readonly statusCode?: number;
  readonly retryAfterSeconds?: number;

  constructor(message: string, options: SourceErrorOptions) {
    super(message);
    this.name = "SourceError";
    this.code = options.code;
    this.sourceId = options.sourceId;
    this.stage = options.stage;
    this.statusCode = options.statusCode;
    this.retryAfterSeconds = options.retryAfterSeconds;
    if (options.cause) {
      this.cause = options.cause;
    }
    Object.setPrototypeOf(this, SourceError.prototype);
  }

  static isSourceError(err: unknown): err is SourceError {
    return err instanceof SourceError;
  }

  get upstreamHttpStatus(): number | undefined {
    const reportedStatus = /\bhttp(?: error| status)?\s+([45]\d{2})\b/i.exec(this.message)?.[1];
    return this.statusCode ?? (reportedStatus ? Number(reportedStatus) : undefined);
  }

  /**
   * Classify an arbitrary caught error into a normalized SourceError.
   */
  static classify(err: unknown, sourceId: string, stage?: SourceHealthStage): SourceError {
    if (SourceError.isSourceError(err)) {
      return err;
    }

    const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
    let code: SourceErrorCode = "UNKNOWN";
    let statusCode: number | undefined;

    if (err instanceof Error && err.name === "AbortError") {
      return new SourceError("Permintaan dibatalkan", { code: "UNKNOWN", sourceId, stage, cause: err });
    }

    // Check status code if present on error object
    if (typeof err === "object" && err !== null && "status" in err && typeof err.status === "number") {
      statusCode = err.status;
    } else if (typeof err === "object" && err !== null && "statusCode" in err && typeof err.statusCode === "number") {
      statusCode = err.statusCode;
    }

    // A concrete HTTP response takes precedence over incidental numbers or
    // service branding in the message. Keep inferred statuses out of statusCode.
    const reportedStatus = /\bhttp(?: error| status)?\s+([45]\d{2})\b/i.exec(msg)?.[1];
    const observedStatus = statusCode ?? (reportedStatus ? Number(reportedStatus) : undefined);
    if (observedStatus === 429) {
      code = "RATE_LIMITED";
    } else if (observedStatus === 401 || observedStatus === 403) {
      code = "UPSTREAM_BLOCKED";
    } else if (observedStatus === 404) {
      code = stage === "search" || stage === "popular" || stage === "health_sample" ? "ROUTE_CHANGED"
        : stage === "detail" || stage === "chapters" || stage === "pages"
          ? "CONTENT_NOT_FOUND" : "SOURCE_DOWN";
    } else if (observedStatus !== undefined && observedStatus >= 500 && observedStatus <= 599) {
      code = "SOURCE_DOWN";
    } else if (msg.includes("source_disabled")) {
      code = "SOURCE_DISABLED";
    } else if (
      msg.includes("not_configured") ||
      msg.includes("credential is not configured") ||
      msg.includes("credentials are not configured") ||
      msg.includes("not configured")
    ) {
      code = "NOT_CONFIGURED";
    } else if (/^source .+ not found$/.test(msg)) {
      code = "SOURCE_DOWN";
    } else if (msg.includes("429") || msg.includes("rate limit") || msg.includes("too many requests")) {
      code = "RATE_LIMITED";
    } else if (
      /\b(?:cloudflare|http(?: error)?)\s+52[0-6]\b/.test(msg) || msg.includes("ssl handshake")
    ) {
      code = "SOURCE_DOWN";
    } else if (
      msg.includes("403") ||
      msg.includes("cloudflare") ||
      msg.includes("access denied") ||
      msg.includes("captcha")
    ) {
      code = "UPSTREAM_BLOCKED";
    } else if (
      msg.includes("404") ||
      msg.includes("not found") ||
      msg.includes("route_changed")
    ) {
      code = stage === "search" || stage === "popular" || stage === "health_sample" ? "ROUTE_CHANGED"
        : stage === "detail" || stage === "chapters" || stage === "pages"
          ? "CONTENT_NOT_FOUND" : "SOURCE_DOWN";
    } else if (
      msg.includes("timeout") ||
      msg.includes("aborted") ||
      msg.includes("timed out") ||
      msg.includes("etimedout")
    ) {
      code = "UPSTREAM_TIMEOUT";
    } else if (
      msg.includes("econnrefused") ||
      /\b(?:eai_again|eai_fail|enetunreach|ehostunreach|econnreset|epipe)\b/.test(msg) ||
      msg.includes("socket hang up") ||
      msg.includes("enotfound") ||
      msg.includes("fetch failed") ||
      msg.includes("dns error") ||
      msg.includes("cert_has_expired")
    ) {
      code = "SOURCE_DOWN";
    } else if (msg.includes("decrypt") || msg.includes("cipher") || msg.includes("aes-256")) {
      code = "DECRYPT_FAILURE";
    } else if (
      msg.includes("parser") ||
      msg.includes("cheerio") ||
      msg.includes("selector") ||
      msg.includes("empty unexpected parse")
    ) {
      code = "PARSER_BROKEN";
    } else if (
      msg.includes("schema") ||
      msg.includes("zod") ||
      msg.includes("unexpected json") ||
      msg.includes("cannot read properties of undefined")
    ) {
      code = "SCHEMA_CHANGED";
    } else if (msg.includes("domain") || msg.includes("moved permanently") || msg.includes("redirect loop")) {
      code = "DOMAIN_CHANGED";
    }

    return new SourceError(err instanceof Error ? err.message : String(err), {
      code,
      sourceId,
      stage,
      statusCode,
      retryAfterSeconds: typeof err === "object" && err !== null && "retryAfterSeconds" in err
        && typeof err.retryAfterSeconds === "number" ? err.retryAfterSeconds : undefined,
      cause: err,
    });
  }
}

/**
 * Normalized user-facing message mapping (Indonesian).
 * Kept strictly decoupled from machine-readable error codes.
 */
export function getFriendlyErrorMessage(codeOrMsg: SourceErrorCode | string): string {
  switch (codeOrMsg) {
    case "SOURCE_DISABLED":
      return "dinonaktifkan oleh pengelola";
    case "NOT_CONFIGURED":
      return "kredensial sumber belum dikonfigurasi";
    case "CONTENT_RESTRICTED":
      return "konten ini disembunyikan oleh pengaturan konten";
    case "CONTENT_NOT_FOUND":
      return "konten ini tidak ditemukan pada sumber";
    case "CHAPTER_UNAVAILABLE":
      return "chapter ini belum tersedia untuk dibaca di aplikasi";
    case "MAPPING_UNAVAILABLE":
      return "identitas chapter belum cocok dengan komik ini";
    case "UPSTREAM_TIMEOUT":
      return "tidak dapat dijangkau (koneksi lambat/timeout)";
    case "UPSTREAM_BLOCKED":
      return "akses ke sumber ditolak";
    case "RATE_LIMITED":
      return "mencapai batas permintaan (rate limited)";
    case "SOURCE_DOWN":
      return "server sumber sedang tidak dapat dihubungi";
    case "DOMAIN_CHANGED":
      return "alamat domain sumber telah berpindah";
    case "ROUTE_CHANGED":
      return "perubahan struktur alamat URL pada sumber";
    case "PARSER_BROKEN":
      return "sedang bermasalah (perubahan struktur situs)";
    case "SCHEMA_CHANGED":
      return "format data sumber telah berubah";
    case "DECRYPT_FAILURE":
      return "gagal mendekripsi respon data dari sumber";
    case "IMAGE_CDN_FAILURE":
      return "server gambar sumber tidak dapat diakses";
    case "UNKNOWN":
    default:
      // Fallback inspection if raw message string was passed
      const lower = String(codeOrMsg).toLowerCase();
      if (lower.includes("timeout") || lower.includes("aborted") || lower.includes("fetch failed")) {
        return "tidak dapat dijangkau (koneksi lambat/putus)";
      }
      if (lower.includes("cloudflare") || lower.includes("403") || lower.includes("503")) {
        return "akses ke sumber ditolak";
      }
      if (lower.includes("parser") || lower.includes("cheerio") || lower.includes("selector")) {
        return "sedang bermasalah (perubahan struktur situs)";
      }
      return "gagal dimuat";
  }
}
