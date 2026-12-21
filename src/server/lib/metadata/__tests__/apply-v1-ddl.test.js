// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { beforeAll, expect, it, vi } from "vitest";
import { loadV1Schema, runV1Ddl } from "../../../../../scripts/apply-v1-ddl.mjs";

let schema;
beforeAll(async () => {
  schema = await loadV1Schema();
});

function token(claims) {
  return ["header", JSON.stringify(claims), "signature"]
    .map(part => Buffer.from(part).toString("base64url")).join(".");
}

const env = {
  GEMINI_API_KEY: "k".repeat(39),
  YOMIRRA_TURSO_URL: "libsql://example-test.turso.io",
  YOMIRRA_TURSO_WRITE_TOKEN: token({ a: "rw" }),
  CRON_SECRET: "c".repeat(32),
};

async function run(args, values = env, fetchImpl = vi.fn()) {
  const lines = [];
  const code = await runV1Ddl(args, values, { schema, fetchImpl, log: line => lines.push(line) });
  const output = lines.join("\n");
  for (const value of Object.values(values)) {
    if (value) expect(output).not.toContain(value);
  }
  return { code, output, fetchImpl };
}

it("creates all five V1 tables and five indexes twice without losing data", () => {
  const db = new DatabaseSync(":memory:");
  try {
    expect(schema.statements).toHaveLength(10);
    for (const sql of schema.statements) db.exec(sql);
    db.exec("INSERT INTO canonical_series(canonical_id,primary_title,created_at,updated_at) VALUES ('id','title','a','b')");
    for (const sql of schema.statements) db.exec(sql);
    const names = type => db.prepare("SELECT name FROM sqlite_master WHERE type=? AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all(type).map(row => row.name);
    expect(names("table")).toEqual([
      "ai_cache_entries", "canonical_series", "editorial_shelves", "source_mappings", "title_alias_cache",
    ]);
    expect(names("index")).toEqual([
      "idx_ai_cache_expires", "idx_alias_normalized", "idx_canonical_franchise",
      "idx_canonical_unenriched", "idx_source_mappings_canonical",
    ]);
    expect(db.prepare("SELECT primary_title FROM canonical_series").get()).toEqual({ primary_title: "title" });
  } finally {
    db.close();
  }
});

it("defaults to dry run and lists statements without network activity", async () => {
  for (const args of [[], ["--dry-run"]]) {
    const { code, output, fetchImpl } = await run(args);
    expect(code).toBe(0);
    for (const sql of schema.statements) expect(output).toContain(sql);
    for (const name of Object.keys(env)) expect(output).toContain(name + " ready");
    expect(fetchImpl).not.toHaveBeenCalled();
  }
});

it("rejects unknown, duplicate or conflicting arguments", async () => {
  for (const args of [["--force"], ["--apply", "--apply"], ["--dry-run", "--apply"]]) {
    const { code, fetchImpl } = await run(args);
    expect(code).toBe(2);
    expect(fetchImpl).not.toHaveBeenCalled();
  }
});

it("fails closed on missing or malformed credentials, expired or read-only tokens", async () => {
  for (const [name, value] of [
    ["GEMINI_API_KEY", "invalid key"],
    ["YOMIRRA_TURSO_URL", "https://username:password@demo.turso.io"],
    ["YOMIRRA_TURSO_URL", "https://demo.turso.io.example.test"],
    ["YOMIRRA_TURSO_WRITE_TOKEN", "malformed.jwt.token"],
    ["YOMIRRA_TURSO_WRITE_TOKEN", token({ a: "ro" })],
    ["YOMIRRA_TURSO_WRITE_TOKEN", token({ a: "rw", exp: 1 })],
    ["CRON_SECRET", "bad secret"],
  ]) {
    for (const input of [value, ""]) {
      const { code, output, fetchImpl } = await run(["--apply"], { ...env, [name]: input });
      expect(code).toBe(1);
      expect(output).toContain(name + (input ? " invalid" : " missing"));
      expect(fetchImpl).not.toHaveBeenCalled();
    }
  }
});

it("applies only the listed SQL through one authenticated Turso pipeline", async () => {
  const results = schema.statements.map(() => ({ type: "ok", response: { type: "execute", result: {} } }));
  results.push({ type: "ok", response: { type: "close" } });
  const fetchImpl = vi.fn(async () => Response.json({ results }));
  expect((await run(["--apply"], env, fetchImpl)).code).toBe(0);
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  const [url, options] = fetchImpl.mock.calls[0];
  expect(url).toBe("https://example-test.turso.io/v2/pipeline");
  expect(options.headers.Authorization).toBe("Bearer " + env.YOMIRRA_TURSO_WRITE_TOKEN);
  expect(JSON.parse(options.body).requests).toEqual([
    ...schema.statements.map(sql => ({ type: "execute", stmt: { sql, args: [] } })),
    { type: "close" },
  ]);
});

it("redacts upstream error details and reports a failed apply", async () => {
  const fetchImpl = vi.fn().mockRejectedValue(new Error(JSON.stringify(env)));
  const result = await run(["--apply"], env, fetchImpl);
  expect(result.code).toBe(1);
  expect(result.output).toContain("pipeline failed");
});
