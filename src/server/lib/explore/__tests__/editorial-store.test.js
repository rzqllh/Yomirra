// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { CANONICAL_SCHEMA_SQL } from "@/server/lib/sources/canonical-schema";
import { TursoCanonicalStore } from "@/server/lib/sources/canonical-store";
import { createEditorialStore, EDITORIAL_SHELVES_TABLE_SQL, TursoEditorialStore } from "../editorial-store";

const edition = {
  activeFrom: "2026-12-19T00:00:00.000Z", activeUntil: "2026-12-26T00:00:00.000Z",
  shelves: ["c", "d", "b", "a"].map((slug) => ({
    slug, title: "A reader's choice " + slug, description: "Pilihan", canonicalIds: [slug],
  })),
};

it("uses an atomic conditional SQLite write and reloads only the ordered active edition", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(CANONICAL_SCHEMA_SQL);
    db.exec(EDITORIAL_SHELVES_TABLE_SQL);
    const client = { query: async (sql, args) => db.prepare(sql).all(...args).map(Object.values) };
    const store = new TursoEditorialStore(client);
    const insert = db.prepare(`INSERT INTO canonical_series
      (canonical_id,primary_title,enrichment_version,created_at,updated_at) VALUES (?,?,1,?,?)`);
    for (const id of ["a", "b", "c"]) insert.run(id, id, edition.activeFrom, edition.activeFrom);
    await expect(store.publish(edition)).rejects.toThrow("rejected");
    expect(db.prepare("SELECT count(*) AS n FROM editorial_shelves").get().n).toBe(0);
    insert.run("d", "d", edition.activeFrom, edition.activeFrom);
    await store.publish(edition);
    await expect(store.publish(edition)).rejects.toThrow("rejected");
    const fresh = new TursoEditorialStore(client);
    expect(await fresh.active(edition.activeFrom)).toEqual(edition);
    expect(await fresh.active(edition.activeUntil)).toBeNull();
    const selected = await new TursoCanonicalStore(client).listEnrichedPage("", 2, ["a", "d"]);
    expect(selected.map((row) => row.canonicalId)).toEqual(["a", "d"]);
    const next = { ...edition, activeFrom: edition.activeUntil, activeUntil: "2027-01-02T00:00:00.000Z",
      shelves: edition.shelves.slice().reverse() };
    await fresh.publish(next);
    expect(await new TursoEditorialStore(client).active(next.activeFrom)).toEqual(next);
  } finally {
    db.close();
  }
});

it("shares an expiring edition over Redis and works with memory alone", async () => {
  let raw;
  const kv = { get: async () => raw, set: async (_key, data, mode, ttl) => {
    expect([mode, ttl]).toEqual(["EX", 604800]);
    raw = data;
  } };
  await createEditorialStore({}, kv).publish(edition);
  expect(await createEditorialStore({}, kv).active(edition.activeFrom)).toEqual(edition);
  const local = createEditorialStore({}, null);
  await local.publish(edition);
  expect(await local.active(edition.activeFrom)).toEqual(edition);
  expect(await local.active(edition.activeUntil)).toBeNull();
});
