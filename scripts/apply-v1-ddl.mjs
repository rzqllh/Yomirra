import { fileURLToPath, pathToFileURL } from "node:url";
import { createServer } from "vite";
import {
  AI_CACHE_ENTRIES_TABLE_SQL,
  AI_CACHE_ENTRIES_INDEX_SQL,
} from "../src/server/lib/cache/ai-cache-schema.mjs";

// Load the application's TypeScript exports with the same alias as Next.
// Middleware mode, no watchers or sockets, no implicit .env loading.
export async function loadV1Schema() {
  const vite = await createServer({
    root: fileURLToPath(new URL("../", import.meta.url)),
    configFile: false,
    envFile: false,
    logLevel: "silent",
    appType: "custom",
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    resolve: { alias: { "@": fileURLToPath(new URL("../src", import.meta.url)) } },
  });
  try {
    const load = (name) => vite.ssrLoadModule(`/src/server/lib/${name}.ts`);
    const { CANONICAL_SCHEMA_STATEMENTS } = await load("sources/canonical-schema");
    const { TITLE_ALIAS_SCHEMA_STATEMENTS } = await load("search/title-alias-store");
    const { EDITORIAL_SHELVES_TABLE_SQL } = await load("explore/editorial-store");
    const { createTursoWriteClientFromEnv } = await load("metadata/turso-write");
    const statements = [
      AI_CACHE_ENTRIES_TABLE_SQL, AI_CACHE_ENTRIES_INDEX_SQL,
      ...CANONICAL_SCHEMA_STATEMENTS, ...TITLE_ALIAS_SCHEMA_STATEMENTS,
      EDITORIAL_SHELVES_TABLE_SQL,
    ];
    if (!statements.every(sql => /^CREATE (TABLE|INDEX) IF NOT EXISTS [^;]+$/i.test(sql))) {
      throw new Error("Unexpected V1 schema statement");
    }
    return { statements, createTursoWriteClientFromEnv };
  } finally {
    await vite.close();
  }
}

// Format check only. Turso authenticates the token on apply.
function isWriteToken(token) {
  if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return false;
  try {
    const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
    return claims.a === "rw" && (claims.exp == null || claims.exp > Date.now() / 1000);
  } catch {
    return false;
  }
}

export async function runV1Ddl(args, env, { log = console.log, fetchImpl, schema } = {}) {
  if (args.length > 1 || (args.length && !["--dry-run", "--apply"].includes(args[0]))) {
    log("Usage: node scripts/apply-v1-ddl.mjs [--dry-run | --apply]");
    return 2;
  }
  const { statements, createTursoWriteClientFromEnv } = schema ?? await loadV1Schema();
  const apply = args[0] === "--apply";
  log(`${apply ? "Apply" : "Dry run"} — ${statements.length} V1 statements`);
  for (const sql of statements) log(sql + ";");

  const valid = {
    GEMINI_API_KEY: /^[A-Za-z0-9._-]{32,256}$/.test(env.GEMINI_API_KEY ?? ""),
    YOMIRRA_TURSO_URL: !!createTursoWriteClientFromEnv({
      YOMIRRA_TURSO_URL: env.YOMIRRA_TURSO_URL, YOMIRRA_TURSO_WRITE_TOKEN: "format-check",
    }),
    YOMIRRA_TURSO_WRITE_TOKEN: isWriteToken(env.YOMIRRA_TURSO_WRITE_TOKEN ?? ""),
    CRON_SECRET: /^[!-~]{16,}$/.test(env.CRON_SECRET ?? ""),
  };
  for (const [name, ok] of Object.entries(valid)) {
    log(`${name} ${ok ? "ready" : env[name]?.trim() ? "invalid" : "missing"}`);
  }
  if (!Object.values(valid).every(Boolean)) {
    log("Preflight failed. No statements sent.");
    return 1;
  }
  if (!apply) {
    log("Preflight passed. No statements sent.");
    return 0;
  }

  const client = createTursoWriteClientFromEnv(env, { fetchImpl });
  try {
    await client.batch(statements.map(sql => ({ sql })));
    log("V1 schema applied.");
    return 0;
  } catch {
    log("Turso pipeline failed. Some statements may have applied. Check access and rerun.");
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await runV1Ddl(process.argv.slice(2), process.env);
  } catch {
    console.error("Unable to load V1 schema. Check local dependencies and environment.");
    process.exitCode = 1;
  }
}
