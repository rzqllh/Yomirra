import { afterEach, describe, expect, it, vi } from "vitest";
import { getPublicMetadataWork, matchMangaBakaWorks } from "../mangabaka";
import { parseCatalogRecord } from "../mangabaka-record.mjs";

import { findLocalMetadataWorks, getLocalMetadataWork } from "../local-catalog-index";
import { isTursoCatalogEnabled, lookupTursoCatalog, getTursoMetadataWork } from "../turso-catalog";
import { withCache } from "@/server/lib/cache/redis-cache";

vi.mock("../local-catalog-index", async importOriginal => {
  const local = await importOriginal<typeof import("../local-catalog-index")>();
  return {
    ...local,
    findLocalMetadataWorks: vi.fn(local.findLocalMetadataWorks),
    getLocalMetadataWork: vi.fn(local.getLocalMetadataWork),
  };
});
vi.mock("../turso-catalog", () => ({
  isTursoCatalogEnabled: vi.fn(),
  lookupTursoCatalog: vi.fn(),
  getTursoMetadataWork: vi.fn(),
}));
vi.mock("@/server/lib/cache/redis-cache", () => ({ withCache: vi.fn() }));
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

const fixture = {
  id: 1995, state: "active", type: "manga", content_rating: "safe",
  titles: [
    { language: "ja-Latn", title: "Sousou no Frieren", is_primary: true },
    { language: "en", title: "Frieren: Beyond Journey's End", is_primary: true },
  ],
  source: { my_anime_list: { description: "Not imported" } },
};
describe("MangaBaka offline metadata boundary", () => {
  it("replays local identities without live, Turso, or cache fallback", async () => {
    vi.stubEnv("YOMIRRA_MANGABAKA_METADATA", "permitted");
    vi.stubEnv("YOMIRRA_MANGABAKA_INDEX_PATH", "");
    const fetcher = vi.fn(() => { throw new Error("Unexpected egress"); });
    vi.stubGlobal("fetch", fetcher);
    const title = "Sousou no Frieren";
    const work = parseCatalogRecord(fixture)!;
    const local = { ...work, description: "Unverified synopsis" };
    const ids = { anilist: "118586" };
    const match = vi.mocked(findLocalMetadataWorks);
    vi.mocked(isTursoCatalogEnabled).mockReturnValue(true);
    match.mockReturnValueOnce([local]);
    vi.mocked(getLocalMetadataWork).mockReturnValueOnce(local);
    expect(await matchMangaBakaWorks(` ${title} `, false, ids)).toEqual([work]);
    expect(match).toHaveBeenCalledWith({ titles: [title], externalWorkIds: ids });
    expect(await getPublicMetadataWork(work.externalId)).toEqual(work);

    match.mockReturnValueOnce([]);
    expect(await matchMangaBakaWorks(title)).toEqual([]);
    expect(await matchMangaBakaWorks(title, true, ids)).toEqual([]);
    expect(await getPublicMetadataWork(work.externalId)).toBeNull();
    vi.mocked(isTursoCatalogEnabled).mockReturnValue(false);
    expect(await matchMangaBakaWorks(title)).toEqual([]);
    expect(await getPublicMetadataWork(work.externalId)).toBeNull();
    for (const egress of [fetcher, lookupTursoCatalog, getTursoMetadataWork, withCache]) {
      expect(egress).not.toHaveBeenCalled();
    }
  });
});

describe("MangaBaka offline record parser", () => {
  it("selects the primary English title and retains romanized aliases without third-party payloads", () => {
    expect(parseCatalogRecord(fixture)).toEqual({
      provider: "mangabaka", externalId: 1995, title: "Frieren: Beyond Journey's End",
      aliases: ["Sousou no Frieren", "Frieren: Beyond Journey's End"], format: "manga", contentRating: "safe",
    });
  });
  it("retains documented top-level author identities and rejects nested raw source payloads",()=>{
    const work=parseCatalogRecord({...fixture,authors:[" Author A ","Author A",null],source:{author:"Do not import"}});
    expect(work?.authors).toEqual(["Author A"]);
    expect(work).not.toHaveProperty("source");
  });
  it("retains only normalized documented external identifiers", () => {
    const work = parseCatalogRecord({...fixture,source_ids:{my_anime_list:126287,anilist:"118586",manga_updates:"https://example.com/untrusted"}});
    expect(work?.externalWorkIds).toEqual({my_anime_list:"126287",anilist:"118586"});
  });

  it("accepts only known top-level tracker links and vetoes conflicting IDs",()=>{
    const work=parseCatalogRecord({...fixture,source_ids:{anilist:"118586"},links:["https://anilist.co/manga/118586/Sousou-no-Frieren/","https://myanimelist.net/manga/126287/Frieren","https://fake.example/manga/100"],links_v2:[{url:"https://www.mangaupdates.com/series/ab12c/fixture"}]});
    expect(work?.externalWorkIds).toEqual({anilist:"118586",my_anime_list:"126287",manga_updates:"ab12c"});
    expect(parseCatalogRecord({...fixture,source_ids:{anilist:"100"},links:[{url:"https://anilist.co/manga/200/"}]})?.externalWorkIds).toBeUndefined();
  });
  it("preserves explicit canonical classification in internal rating mode only", () => {
    for (const rating of ["safe","suggestive","erotica","pornographic"] as const) {
      expect(parseCatalogRecord({...fixture,content_rating:rating},true)?.contentRating).toBe(rating);
    }
    expect(parseCatalogRecord({...fixture,content_rating:"unrecognized"},true)).toBeNull();
  });
  it("rejects incomplete, merged, non-comic, and restricted records", () => {
    for (const invalid of [{...fixture, titles: []}, {...fixture, state: "merged"}, {...fixture, merged_with: 42}, {...fixture, type: "novel"}, {...fixture, content_rating: "erotica"}]) {
      expect(parseCatalogRecord(invalid)).toBeNull();
    }
  });
  it("extracts v1 top-level secondary_titles and artists while excluding nested source.*.id by default (ENG-05)", () => {
    const v1DumpRow = {
      id: 1995,
      state: "active",
      merged_with: null,
      type: "manga",
      content_rating: "safe",
      title: "Frieren: Beyond Journey's End",
      native_title: "葬送のフリーレン",
      secondary_titles: {
        unknown: [
          { type: "unknown", title: "Frieren at the Funeral", note: null },
          { type: "unknown", title: "Sousou no Frieren", note: null },
        ],
      },
      authors: ["Kanehito Yamada"],
      artists: ["Tsukasa Abe", "Kanehito Yamada"],
      source: {
        anilist: { id: 118586, rating: 91 },
        my_anime_list: { id: 126287, description: "Third-party restricted" },
      },
    };
    const defaultParsed = parseCatalogRecord(v1DumpRow);
    expect(defaultParsed).toEqual({
      provider: "mangabaka",
      externalId: 1995,
      title: "Frieren: Beyond Journey's End",
      aliases: [
        "Frieren: Beyond Journey's End",
        "葬送のフリーレン",
        "Frieren at the Funeral",
        "Sousou no Frieren",
      ],
      format: "manga",
      contentRating: "safe",
      authors: ["Kanehito Yamada", "Tsukasa Abe"],
    });
    expect(defaultParsed?.externalWorkIds).toBeUndefined();
    expect(defaultParsed).not.toHaveProperty("source");

    // Only explicitly verified provider keys may contribute IDs, and conflicts still veto.
    const verifiedAnilist = parseCatalogRecord(v1DumpRow, false, {
      verifiedThirdPartyIdProviders: ["anilist"],
    });
    expect(verifiedAnilist?.externalWorkIds).toEqual({ anilist: "118586" });

    const conflicting = parseCatalogRecord(
      { ...v1DumpRow, source_ids: { anilist: "999999" } },
      false,
      { verifiedThirdPartyIdProviders: ["anilist"] }
    );
    expect(conflicting?.externalWorkIds).toBeUndefined();
  });

  it("excludes top-level description unless verifiedFirstPartyDescription is explicitly true (G-SEC-05)", () => {
    const rowWithDescription = {
      ...fixture,
      description: "Potentially third-party description from upstream dump",
    };

    const defaultParsed = parseCatalogRecord(rowWithDescription);
    expect(defaultParsed).not.toHaveProperty("description");
    expect(defaultParsed).not.toHaveProperty("verifiedFirstPartyDescription");

    const verifiedParsed = parseCatalogRecord(rowWithDescription, false, {
      verifiedFirstPartyDescription: true,
    });
    expect(verifiedParsed?.description).toBe("Potentially third-party description from upstream dump");
    expect(verifiedParsed?.verifiedFirstPartyDescription).toBe(true);
  });
});
