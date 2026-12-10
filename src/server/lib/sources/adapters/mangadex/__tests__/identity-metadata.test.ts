import { describe, expect, it } from "vitest";
import { normalizeMangaItem, normalizeMangaDetail } from "../normalizer";
import type { MangaDexManga } from "../types";

describe("MangaDex catalog identity", () => {
  it("ignores malformed cover relationships and uses the first valid filename", () => {
    const fixture: MangaDexManga = {
      id: "manga-id", type: "manga",
      relationships: [
        { id: "missing", type: "cover_art" },
        { id: "invalid", type: "cover_art", attributes: { fileName: "../private.png" } },
        { id: "valid", type: "cover_art", attributes: { fileName: "cover-id.png" } },
      ],
      attributes: {
        title: { en: "Fixture" }, altTitles: [], description: {}, status: "ongoing",
        year: null, contentRating: "safe", tags: [], originalLanguage: "ja",
        publicationDemographic: null, lastChapter: null, lastVolume: null,
      },
    };
    expect(normalizeMangaItem(fixture).coverUrl).toBe("https://uploads.mangadex.org/covers/manga-id/cover-id.png.512.jpg");
    fixture.relationships.pop();
    expect(normalizeMangaDetail(fixture).coverUrl).toBe("");
  });

  it("preserves aliases and namespaced identifiers without extra requests", () => {
    const fixture: MangaDexManga = {
      id:"fixture", type:"manga", relationships:[],
      attributes:{title:{en:"Translated"},altTitles:[{ko:"원제"},{en:"Other title"}],description:{en:"Fixture"},status:"ongoing",year:2020,contentRating:"safe",tags:[],originalLanguage:"ko",publicationDemographic:null,lastChapter:null,lastVolume:null,links:{al:"100",mal:"200",mu:"abc123",raw:"https://example.com/raw"}},
    };
    fixture.attributes.tags = [{id:"format-tag",type:"tag",attributes:{group:"format",name:{en:"Long Strip"}}}];
    for (const result of [normalizeMangaItem(fixture),normalizeMangaDetail(fixture)]) {
      expect(result.originalTitle).toBe("원제");
      expect(result.alternativeTitles).toEqual(["원제","Other title"]);
      expect(result.externalWorkIds).toEqual({anilist:"100",my_anime_list:"200",manga_updates:"abc123"});
      expect(result.id).toBe("fixture");
      expect(result.format).toBe("Manhwa");
    }
  });
});
