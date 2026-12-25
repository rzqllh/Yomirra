import { readRuntimeEnv } from "@/server/config/runtime-env.schema";
import { logger } from "@/server/config/logger";

/**
 * Thin parameterized write/read client for the Turso HTTP pipeline.
 * Mirrors the request/response framing in `turso-catalog.ts` so write-side
 * tickets reuse one protocol instead of adding a second DB client.
 */

export type TursoScalar = string | number | null;

export interface TursoStatement {
  sql: string;
  args?: TursoScalar[];
}

export interface TursoStatementResult {
  rows: TursoScalar[][];
  rowsAffected: number;
  lastInsertRowid: number | null;
}

export interface TursoPipelineClientOptions {
  origin: string;
  authToken: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

const DEFAULT_TIMEOUT_MS = 4500;
const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

type PipelineValue = {
  type?: string;
  value?: string | number;
  base64?: string;
};

type PipelineEntry = {
  type?: string;
  response?: {
    type?: string;
    result?: {
      rows?: PipelineValue[][];
      rows_affected?: number;
      last_insert_rowid?: number;
    };
  };
  error?: unknown;
};

function encodeArg(value: TursoScalar): { type: string; value?: string | number } {
  if (value === null) return { type: "null" };
  if (typeof value === "string") return { type: "text", value };
  if (typeof value === "number" && Number.isFinite(value)) {
    return Number.isInteger(value)
      ? { type: "integer", value: String(value) }
      : { type: "float", value };
  }
  throw new Error("Unsupported Turso parameter value");
}

function decodeCell(cell: PipelineValue): TursoScalar {
  if (!cell || typeof cell !== "object") throw new Error("Invalid Turso cell");
  if (cell.type === "null") return null;
  if (cell.type === "text") {
    if (typeof cell.value !== "string") throw new Error("Invalid Turso text cell");
    return cell.value;
  }
  if (cell.type === "integer" || cell.type === "float") {
    const value = typeof cell.value === "number" ? cell.value : Number(cell.value);
    if (!Number.isFinite(value)) throw new Error("Invalid Turso numeric cell");
    return value;
  }
  throw new Error("Unsupported Turso cell type");
}

export function normalizeTursoOrigin(raw: string): string | null {
  try {
    const normalized = raw.trim().replace(/^(?:libsql|turso):\/\//, "https://");
    const url = new URL(normalized);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
    if (url.pathname !== "/" && url.pathname !== "") return null;
    return url.origin;
  } catch {
    return null;
  }
}

export class TursoPipelineClient {
  private readonly origin: string;
  private readonly authToken: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;

  constructor(options: TursoPipelineClientOptions) {
    const origin = normalizeTursoOrigin(options.origin);
    if (!origin) throw new Error("Invalid Turso origin");
    if (!options.authToken.trim()) throw new Error("Missing Turso auth token");
    this.origin = origin;
    this.authToken = options.authToken.trim();
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = Math.max(1, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    this.maxResponseBytes = Math.max(1024, options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES);
  }

  private async run(statements: TursoStatement[]): Promise<TursoStatementResult[]> {
    const response = await this.fetchImpl(`${this.origin}/v2/pipeline`, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(this.timeoutMs),
      headers: {
        Authorization: `Bearer ${this.authToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        requests: [
          ...statements.map((statement) => ({
            type: "execute",
            stmt: {
              sql: statement.sql,
              args: (statement.args ?? []).map(encodeArg),
            },
          })),
          { type: "close" },
        ],
      }),
    });

    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => {});
      throw new Error(`Turso pipeline request failed (${response.status})`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let size = 0;
    let body = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > this.maxResponseBytes) throw new Error("Turso response exceeds limit");
        body += decoder.decode(value, { stream: true });
      }
      body += decoder.decode();
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }

    const parsed = JSON.parse(body) as { results?: PipelineEntry[] };
    if (
      !Array.isArray(parsed?.results) ||
      parsed.results.length !== statements.length + 1 ||
      parsed.results.at(-1)?.type !== "ok" ||
      parsed.results.at(-1)?.response?.type !== "close"
    ) {
      throw new Error("Turso pipeline protocol mismatch");
    }

    return statements.map((statement, index) => {
      const entry = parsed.results?.[index];
      if (
        entry?.type !== "ok" ||
        entry.response?.type !== "execute" ||
        !entry.response.result
      ) {
        throw new Error("Turso statement execution failed");
      }
      const result = entry.response.result;
      const rawRows = result.rows;
      if (rawRows !== undefined && (!Array.isArray(rawRows) || rawRows.some((row) => !Array.isArray(row)))) {
        throw new Error("Turso statement returned invalid rows");
      }
      const rows = (rawRows ?? []).map((row) => row.map(decodeCell));
      if (rows.some((row) => row.length !== rows[0]?.length && rows[0] !== undefined)) {
        logger.debug("Turso row width mismatch ignored for single-statement query", { statement: statement.sql.slice(0, 80) });
      }
      const rowsAffected = Number(result.rows_affected ?? 0);
      const lastInsertRowid = result.last_insert_rowid === undefined
        ? null
        : Number(result.last_insert_rowid);
      return {
        rows,
        rowsAffected: Number.isFinite(rowsAffected) ? rowsAffected : 0,
        lastInsertRowid: lastInsertRowid !== null && Number.isFinite(lastInsertRowid) ? lastInsertRowid : null,
      };
    });
  }

  async query(sql: string, args: TursoScalar[] = []): Promise<TursoScalar[][]> {
    const [result] = await this.run([{ sql, args }]);
    return result?.rows ?? [];
  }

  async execute(sql: string, args: TursoScalar[] = []): Promise<{ rowsAffected: number }> {
    const [result] = await this.run([{ sql, args }]);
    return { rowsAffected: result?.rowsAffected ?? 0 };
  }

  async batch(statements: TursoStatement[]): Promise<TursoStatementResult[]> {
    if (statements.length === 0) return [];
    return this.run(statements);
  }
}

const TURSO_HOST_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)?\.turso\.io$/;

export function createTursoWriteClientFromEnv(
  env: Record<string, string | undefined> = process.env,
  options: { fetchImpl?: typeof fetch } = {},
): TursoPipelineClient | null {
  const rawUrl = readRuntimeEnv("YOMIRRA_TURSO_URL", env.YOMIRRA_TURSO_URL)?.trim();
  const token = readRuntimeEnv("YOMIRRA_TURSO_WRITE_TOKEN", env.YOMIRRA_TURSO_WRITE_TOKEN)?.trim();
  if (!rawUrl || !token) return null;

  const origin = normalizeTursoOrigin(rawUrl);
  if (!origin) return null;
  const hostname = new URL(origin).hostname;
  if (!TURSO_HOST_RE.test(hostname)) return null;

  return new TursoPipelineClient({ origin, authToken: token, fetchImpl: options.fetchImpl });
}
