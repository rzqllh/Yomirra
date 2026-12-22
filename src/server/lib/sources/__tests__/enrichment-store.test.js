// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { DEFAULT_MOCK_AI_RESPONSES } from "@/server/lib/ai/gemini-gateway";
import { CANONICAL_SCHEMA_SQL, canonicalSeriesSchema } from "../canonical-schema";
import { TursoCanonicalStore } from "../canonical-store";

it("rotates failed claims and atomically saves only newer enrichment fields on SQLite", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(CANONICAL_SCHEMA_SQL);
    const store = new TursoCanonicalStore({
      query: async (sql, args = []) => db.prepare(sql).all(...args).map(Object.values),
      execute: async (sql, args = []) => ({ rowsAffected: db.prepare(sql).run(...args).changes }),
    });
    const createdAt = "2026-01-01T00:00:00Z";
    const at = "2026-02-01T00:00:00Z";
    for (const canonicalId of ["a", "b"]) {
      await store.upsertSeries(canonicalSeriesSchema.parse({
        canonicalId, primaryTitle: "Hunter", createdAt, updatedAt: createdAt,
      }));
    }
    expect(await store.takePendingEnrichment(1, 1, at)).toEqual([{ canonicalId: "a", primaryTitle: "Hunter" }]);
    expect(await store.takePendingEnrichment(1, 1, at)).toEqual([{ canonicalId: "b", primaryTitle: "Hunter" }]);
    const patch = { ...DEFAULT_MOCK_AI_RESPONSES.metadata_enrichment, enrichedAt: at, enrichmentVersion: 1 };
    db.prepare("UPDATE canonical_series SET author = ? WHERE canonical_id = ?").run("New author", "b");
    expect(await store.saveEnrichment("b", patch)).toBe(true);
    expect(await store.saveEnrichment("b", { ...patch, cleanedSynopsis: "stale" })).toBe(false);
    expect(await store.getSeries("b")).toMatchObject({ ...patch, author: "New author" });
    db.prepare(`INSERT INTO source_mappings
      (id, canonical_id, source_id, source_slug, source_url, source_title, last_verified_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run("s", "b", "source", "slug", "", "Hunter", at);
    expect(await store.listEnrichedPage("", 10)).toMatchObject([
      { canonicalId: "b", bindings: [["source", "slug"]], readerRadar: patch.readerRadar, vibeTags: patch.vibeTags },
    ]);
    expect(await store.listEnrichedPage("b", 10)).toEqual([]);
    expect(await store.takePendingEnrichment(1, 2, at)).toEqual([{ canonicalId: "a", primaryTitle: "Hunter" }]);
  } finally {
    db.close();
  }
});
