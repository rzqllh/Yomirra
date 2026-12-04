import { describe, expect, it, vi } from "vitest";
import { encodeCatalogPayload } from "../../metadata/catalog-payload.mjs";
import { getBuiltinSqlite } from "../incremental-sync";
import {
  buildMultiSourceCandidate,
  collectActiveCatalogCandidates,
  evaluateCanonicalCorroboration,
  readPreviewCatalogObservation,
  resolveCanonicalWorkFromSqlite,
} from "../source-enrichment";

const id = "00000000-0000-4000-8000-000000000001";
const chapterId = "00000000-0000-4000-8000-000000000002";
const date = "2026-12-02T00:00:00.000Z";
const work = {
  type: "manga", id,
  attributes: {
    title: { en: "Test work" }, originalLanguage: "ja", contentRating: "safe",
    status: "ongoing", updatedAt: date, description: { en: "Unverified" },
    tags: [{ id: "00000000-0000-4000-8000-000000000003", attributes: { group: "genre", name: { en: "Action" } } }],
  },
};

describe("source-native catalog enrichment", () => {
  it("imports observed preview metadata while keeping taxonomy completeness and synopsis unknown", () => {
    const chapter = { id: chapterId, mangaId: id, language: "id", date, chapterNumber: "12", pageCount: 20 };
    const record = { id, strand: "latest", title: "Observed title", contentRating: "safe", format: "Manhwa",
      status: "ONGOING", description: "Unlicensed synopsis", genres: ["Action"], chapters: [chapter] };
    const observation = { preview: "https://yomirra-fixture-rzqllhs-projects.vercel.app",
      provider: "mangadex", observedAt: date, records: [record] };
    const [verified] = readPreviewCatalogObservation(observation).candidates;
    expect(verified.work).toMatchObject({ format: "manhwa", status: "ongoing", taxonomyKnown: false });
    expect(verified.work.synopsisVerified).toBeUndefined();
    expect(verified.taxonomyTerms).toMatchObject([{ label: "Action", category: "raw", sourceProvenance: "mangadex" }]);
    expect(verified.bindings).toMatchObject([{ sourceMangaId: id, confidence: "CONFIRMED" }]);
    expect(verified.chapters).toMatchObject([{ sourceChapterId: chapterId, chapterNumber: 12 }]);

    const [unverified] = readPreviewCatalogObservation({ ...observation,
      records: [{ ...record, chapters: [{ ...chapter, mangaId: chapterId }] }],
    }).candidates;
    expect(unverified.bindings).toEqual([]);
    expect(() => readPreviewCatalogObservation({ ...observation, preview: "https://unrelated.vercel.app" }))
      .toThrow("INVALID_PREVIEW_OBSERVATION");
  });

  it("keeps priority and confirms a binding only with a matching internal readable release", async () => {
    const request = vi.fn(async (url: URL) => url.pathname === "/manga"
      ? { result: "ok", data: [work] }
      : { result: "ok", data: [{
        type: "chapter", id: chapterId,
        attributes: { pages: 12, translatedLanguage: "en", readableAt: date, chapter: "12", externalUrl: null },
        relationships: [{ type: "manga", id }],
      }] });

    const result = await collectActiveCatalogCandidates(request, { limit: 2 });

    expect(request.mock.calls.map(([url]) => url.pathname)).toEqual(["/manga", "/manga", `/manga/${id}/feed`]);
    expect(request.mock.calls[0][0].searchParams.has("order[latestUploadedChapter]")).toBe(true);
    expect(result.candidates).toHaveLength(1);
    const [candidate] = result.candidates;
    expect(candidate.work).toMatchObject({ workId: `mangadex:${id}`, status: "ongoing", taxonomyKnown: false, format: "unknown", chapterCount: 0 });
    expect(candidate.work.synopsisVerified).toBeUndefined();
    expect(candidate.work.description).toBeUndefined();
    expect(candidate.bindings?.[0]).toMatchObject({ confidence: "CONFIRMED", sourceMangaId: id, isAvailable: true });
    expect(candidate.chapters?.[0]).toMatchObject({ sourceChapterId: chapterId, chapterNumber: 12, language: "en" });
    expect(candidate.taxonomyTerms?.[0]).toMatchObject({ label: "Action", sourceProvenance: "mangadex" });
  });

  it("keeps absent taxonomy unknown and a chapter from another work unavailable", async () => {
    const request = vi.fn(async (url: URL) => url.pathname === "/manga"
      ? { result: "ok", data: [{ ...work, attributes: { ...work.attributes, tags: undefined } }] }
      : { result: "ok", data: [{
        type: "chapter", id: chapterId,
        attributes: { pages: 12, translatedLanguage: "en", readableAt: date, externalUrl: null },
        relationships: [{ type: "manga", id: chapterId }],
      }] });
    const { candidates } = await collectActiveCatalogCandidates(request, { limit: 1 });
    expect(candidates[0].work.taxonomyKnown).toBe(false);
    expect(candidates[0].bindings).toEqual([]);
    expect(candidates[0].chapters).toEqual([]);
  });

  it("stops after upstream denial and preserves previously collected evidence", async () => {
    const request = vi.fn(async (url: URL) => {
      if (url.searchParams.has("order[latestUploadedChapter]")) return { result: "ok", data: [work] };
      throw new Error("HTTP_429");
    });
    const result = await collectActiveCatalogCandidates(request, { limit: 2 });
    expect(request).toHaveBeenCalledTimes(2);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0].bindings).toEqual([]);
    expect(result.failure).toBe("HTTP_429");
  });
});

describe("Q10 canonical corroboration and multi-source candidates", () => {
  const baseCanonical = {
    provider: "mangabaka" as const,
    externalId: 101,
    title: "Top Tier Providence",
    aliases: ["Ding Ji Qi Yun", "顶级气运"],
    authors: ["Bi Yeon", "Ren Wo Xiao"],
    format: "manhua" as const,
    contentRating: "safe" as const,
  };

  it("corroborates via reversed East Asian author name and reconciles scanlator format mismatch", () => {
    const res = evaluateCanonicalCorroboration(
      { title: "Top Tier Providence", authors: ["Yeon-Bi"], format: "manhwa" },
      baseCanonical,
      1,
    );
    expect(res.corroborated).toBe(true);
    expect(res.formatReconciled).toBe(true);
    expect(res.authorConflict).toBe(false);
    expect(res.signals).toContain("author-overlap");
  });

  it("rejects single-title-only matches and conflicting Latin authors", () => {
    const singleTitleOnly = evaluateCanonicalCorroboration(
      { title: "Top Tier Providence", format: "manhua" },
      baseCanonical,
      1,
    );
    expect(singleTitleOnly.corroborated).toBe(false);

    const conflictingAuthor = evaluateCanonicalCorroboration(
      { title: "Top Tier Providence", aliases: ["Ding Ji Qi Yun"], authors: ["Completely Different"], format: "manhua" },
      baseCanonical,
      2,
    );
    expect(conflictingAuthor.corroborated).toBe(false);
    expect(conflictingAuthor.authorConflict).toBe(true);
  });

  it("resolves canonical works from SQLite lookup with strict Q10 checks", () => {
    const sqlite = getBuiltinSqlite();
    if (!sqlite) throw new Error("Builtin node:sqlite unavailable");
    const db = new sqlite.DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE works (id INTEGER PRIMARY KEY, payload BLOB NOT NULL);
      CREATE TABLE lookup (key TEXT NOT NULL, work_id INTEGER NOT NULL);
    `);
    const w1 = {
      provider: "mangabaka" as const,
      externalId: 101,
      title: "Top Tier Providence",
      aliases: ["Ding Ji Qi Yun", "顶级气运"],
      authors: ["Yoo-Hee"],
      format: "manhua" as const,
      contentRating: "suggestive" as const,
    };
    db.prepare("INSERT INTO works (id, payload) VALUES (?, ?)").run(1, encodeCatalogPayload(w1));
    db.prepare("INSERT INTO lookup (key, work_id) VALUES (?, ?)").run("title:top tier providence", 1);
    db.prepare("INSERT INTO lookup (key, work_id) VALUES (?, ?)").run("title:ding ji qi yun", 1);

    // Format mismatch + spaceless author match succeeds with format reconciliation
    const matched = resolveCanonicalWorkFromSqlite(db, {
      title: "Top Tier Providence",
      authors: ["Yoohee"],
      format: "manhwa",
    });
    expect(matched).toMatchObject({
      matched: true,
      workId: "mangabaka:101",
      externalId: 101,
      confidence: "CONFIRMED",
      formatReconciled: true,
    });

    // Author conflict fails closed
    const authorConflict = resolveCanonicalWorkFromSqlite(db, {
      title: "Top Tier Providence",
      aliases: ["Ding Ji Qi Yun"],
      authors: ["Jane Doe"],
      format: "manhua",
    });
    expect(authorConflict).toEqual({ matched: false, reason: "uncorroborated" });

    // Single normalized title only fails closed
    const titleOnly = resolveCanonicalWorkFromSqlite(db, {
      title: "Top Tier Providence",
      format: "manhua",
    });
    expect(titleOnly).toEqual({ matched: false, reason: "uncorroborated" });

    db.close();
  });

  it("builds multi-source candidates with verified taxonomy, adult warning downgrade, and excluded synopsisVerified", () => {
    const candidate = buildMultiSourceCandidate({
      sourceId: "shinigami",
      sourceMangaId: "sh-1",
      strand: "latest",
      observedAt: date,
      title: "Observed Series",
      format: "Manhwa",
      status: "Ongoing",
      contentRating: "safe",
      rawGenres: ["Action", "Smut"],
      fromDetailEndpoint: true,
      canonicalMatch: {
        workId: "mangabaka:555",
        externalId: 555,
        title: "Observed Series",
        aliases: ["Alt"],
        authors: ["Author One"],
        format: "manhwa",
        contentRating: "safe",
      },
      verifiedChapter: {
        sourceChapterId: "ch-10",
        chapterNumber: 10,
        pageCount: 15,
      },
    });

    expect(candidate.work.workId).toBe("mangabaka:555");
    expect(candidate.work.provider).toBe("mangabaka");
    expect(candidate.work.taxonomyKnown).toBe(true);
    expect(candidate.work.contentRating).toBe("suggestive");
    expect(candidate.work.synopsisVerified).toBeUndefined();
    expect(candidate.taxonomyTerms?.some((t) => t.termId === "canonical:action" && t.category === "genre")).toBe(true);
    expect(candidate.chapters).toMatchObject([{ sourceId: "shinigami", sourceChapterId: "ch-10", chapterNumber: 10 }]);
    expect(candidate.bindings).toMatchObject([{ sourceId: "shinigami", sourceMangaId: "sh-1", confidence: "CONFIRMED" }]);
  });
});
