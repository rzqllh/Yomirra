// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { aliasQueryHash, createTitleAliasStore, TITLE_ALIAS_SCHEMA_STATEMENTS, TursoTitleAliasStore } from "../title-alias-store";

const at = "2026-12-19T00:00:00.000Z";
const later = "2027-01-01T00:00:00.000Z";
const row = {
  queryHash: aliasQueryHash("orv"), normalizedQuery: "orv",
  resolvedTitles: ["Omniscient Reader's Viewpoint"], canonicalIds: ["one"], resolutionType: "alias",
  hitCount: 1, createdAt: at, lastHitAt: at, expiresAt: later,
};

it("persists parameterized aliases, increments hits atomically, and respects expiry in SQLite", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    for (const ddl of TITLE_ALIAS_SCHEMA_STATEMENTS) db.exec(ddl);
    const store = new TursoTitleAliasStore({
      query: async (sql, args) => db.prepare(sql).all(...args).map(Object.values),
      execute: async (sql, args) => db.prepare(sql).run(...args),
    });
    expect(row.queryHash).toHaveLength(64);
    await store.save(row);
    expect(await store.hit(row.queryHash, at)).toEqual({ ...row, hitCount: 2 });
    expect(await store.hit(row.queryHash, later)).toBeNull();
    await store.save({ ...row, expiresAt: null });
    expect(await store.hit(row.queryHash, later)).toMatchObject({ hitCount: 4, lastHitAt: later, expiresAt: null });
  } finally {
    db.close();
  }
});

it("shares a Redis-backed cache and supports memory alone without Turso credentials", async () => {
  const data = new Map();
  const kv = { get: async (k) => data.get(k), set: async (k, v) => data.set(k, v) };
  await createTitleAliasStore({}, kv).save(row);
  expect(await createTitleAliasStore({}, kv).hit(row.queryHash, at)).toMatchObject({ hitCount: 2 });
  const memory = createTitleAliasStore({}, null);
  await memory.save(row);
  expect(await memory.hit(row.queryHash, later)).toBeNull();
});
