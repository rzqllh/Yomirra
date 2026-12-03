import { describe, expect, it, vi } from "vitest";
import { collectActiveCatalogCandidates, readPreviewCatalogObservation } from "../source-enrichment";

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
