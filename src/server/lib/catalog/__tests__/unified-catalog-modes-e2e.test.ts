// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CONTENT_PREFERENCE_COOKIE,
  LANGUAGE_PREFERENCE_COOKIE,
} from "@/shared/sources/content-policy";
import type { HomeFeedManga } from "@/components/home/home-feed-selection";
import type { PopularSourceFeed } from "@/shared/lib/popular-ranking";
import {
  adaptMangaItemsToCatalogSnapshot,
  adaptSearchFiltersToCatalogQuery,
  resolveDiscoveryWithCatalogFlag,
} from "@/shared/catalog/discovery-adapter";
import { extractDiscoverySearchIntent } from "@/shared/lib/search/discovery-intent";
import {
  resolveHomeUnifiedFeed,
  resolvePopularUnifiedFeeds,
} from "../unified-discovery";

const { mockCheckRateLimitPolicy } = vi.hoisted(() => ({
  mockCheckRateLimitPolicy: vi.fn(),
}));

vi.mock("@/server/lib/security/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/lib/security/rate-limit")>();
  return {
    ...actual,
    checkRateLimitPolicy: mockCheckRateLimitPolicy,
  };
});


import { GET as queryCatalogGET } from "@/app/api/catalog/query/route";
import { GET as siteConfigGET } from "@/app/api/site/config/route";

type BuiltinSqlite = {
  DatabaseSync: new (path: string) => {
    exec(sql: string): void;
    prepare(sql: string): { run(...params: unknown[]): void };
    close(): void;
  };
};

async function createE2EV3Database(dir: string, schemaVersion = 3): Promise<string> {
  const mod = (
    process as NodeJS.Process & { getBuiltinModule?: (id: string) => unknown }
  ).getBuiltinModule?.("node:sqlite") as BuiltinSqlite;
  const dbPath = join(dir, `catalog-v${schemaVersion}.sqlite`);
  const db = new mod.DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE manifest (
      schema_version INTEGER NOT NULL, snapshot_id TEXT NOT NULL, source_sha256 TEXT NOT NULL,
      created_at TEXT NOT NULL, provider TEXT NOT NULL, notes TEXT NOT NULL,
      works_count INTEGER NOT NULL, bindings_count INTEGER NOT NULL, chapters_count INTEGER NOT NULL
    );
    INSERT INTO manifest VALUES (
      ${schemaVersion}, '${"a".repeat(64)}', '${"b".repeat(64)}', '${new Date().toISOString()}',
      'yomirra', 'readable-only-v1', 5, 5, 5
    );
    CREATE TABLE works (
      work_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      aliases_json TEXT NOT NULL,
      authors_json TEXT NOT NULL,
      format TEXT,
      status TEXT,
      content_rating TEXT NOT NULL,
      is_nsfw INTEGER NOT NULL DEFAULT 0,
      genres_json TEXT,
      taxonomy_known INTEGER NOT NULL DEFAULT 1,
      synopsis_verified TEXT,
      description TEXT,
      popular_score REAL,
      latest_chapter_at TEXT
    );
    CREATE TABLE source_bindings (
      binding_id TEXT PRIMARY KEY,
      work_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_manga_id TEXT NOT NULL,
      confidence TEXT NOT NULL,
      language TEXT,
      is_available INTEGER NOT NULL DEFAULT 1,
      cover_url TEXT,
      latest_chapter_label TEXT,
      updated_at TEXT
    );
    CREATE TABLE source_status (
      source_id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      degraded INTEGER NOT NULL DEFAULT 0
    );
  `);

  const insW = db.prepare(
    "INSERT INTO works VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  insW.run(
    "w-confirmed-manhwa",
    "Shadow Blade Chronicles",
    JSON.stringify(["Kronik Pedang Bayangan", "Solo Leveling"]),
    JSON.stringify(["Hana Kim"]),
    "Manhwa",
    "Ongoing",
    "safe",
    0,
    JSON.stringify(["Aksi", "Fantasi"]),
    1,
    "Authoritative shadow chronicle.",
    "UNVERIFIED SCRAPED DESCRIPTION MUST NEVER LEAK",
    950,
    "2026-12-03T10:00:00Z",
  );
  insW.run(
    "w-highconf-manga",
    "Crimson Dragon",
    JSON.stringify(["Naga Merah"]),
    JSON.stringify(["Kenji Oda"]),
    "Manga",
    "Completed",
    "safe",
    0,
    JSON.stringify(["Action", "Adventure"]),
    1,
    "Verified dragon saga.",
    "UNVERIFIED MANGA BLURB",
    900,
    "2026-12-02T10:00:00Z",
  );
  insW.run(
    "w-harem-manhwa",
    "Harem Lord Academy",
    JSON.stringify([]),
    JSON.stringify(["Sora Lee"]),
    "Manhwa",
    "Ongoing",
    "safe",
    0,
    JSON.stringify(["Action", "Harem", "Romance"]),
    1,
    null,
    "UNVERIFIED HAREM BLURB",
    980,
    "2026-12-01T10:00:00Z",
  );
  insW.run(
    "w-unknown-tax",
    "Mystery Without Genres",
    JSON.stringify([]),
    JSON.stringify(["Anon"]),
    "Manhwa",
    "Ongoing",
    "safe",
    0,
    null,
    0,
    null,
    "UNVERIFIED UNKNOWN TAX BLURB",
    999,
    "2026-12-03T12:00:00Z",
  );
  insW.run(
    "w-unavailable",
    "Offline Legend",
    JSON.stringify([]),
    JSON.stringify(["Taro"]),
    "Manhwa",
    "Ongoing",
    "safe",
    0,
    JSON.stringify(["Action"]),
    1,
    null,
    null,
    850,
    "2026-11-28T10:00:00Z",
  );
  insW.run(
    "w-degraded",
    "Degraded Source Chronicle",
    JSON.stringify([]),
    JSON.stringify(["Mei Lin"]),
    "Manga",
    "Ongoing",
    "safe",
    0,
    JSON.stringify(["Action", "Comedy"]),
    1,
    null,
    null,
    820,
    "2026-11-29T10:00:00Z",
  );
  insW.run(
    "w-erotica",
    "Restricted Desire",
    JSON.stringify([]),
    JSON.stringify(["Adult Author"]),
    "Manga",
    "Ongoing",
    "erotica",
    1,
    JSON.stringify(["Romance", "Action"]),
    1,
    null,
    null,
    940,
    "2026-12-01T00:00:00Z",
  );
  insW.run(
    "w-porn",
    "Explicit Forbidden",
    JSON.stringify([]),
    JSON.stringify(["Adult Two"]),
    "Manga",
    "Completed",
    "pornographic",
    1,
    JSON.stringify(["Action"]),
    1,
    null,
    null,
    930,
    "2026-11-30T00:00:00Z",
  );

  const insB = db.prepare(
    "INSERT INTO source_bindings VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  insB.run(
    "b-conf-id",
    "w-confirmed-manhwa",
    "komiku-ii",
    "k-shadow",
    "CONFIRMED",
    "id",
    1,
    "https://cdn.example/shadow-k.jpg",
    "Ch. 88",
    "2026-12-03T10:00:00Z",
  );
  insB.run(
    "b-conf-en",
    "w-confirmed-manhwa",
    "mangadex",
    "md-shadow",
    "CONFIRMED",
    "en",
    1,
    "https://cdn.example/shadow-md.jpg",
    "Ch. 88",
    "2026-12-03T09:00:00Z",
  );
  insB.run(
    "b-high-md",
    "w-highconf-manga",
    "mangadex",
    "md-crimson",
    "HIGH_CONFIDENCE",
    "id",
    1,
    "https://cdn.example/crimson-md.jpg",
    "Ch. 45",
    "2026-12-02T10:00:00Z",
  );
  insB.run(
    "b-unver-as",
    "w-highconf-manga",
    "asurascans",
    "as-crimson",
    "UNVERIFIED",
    "en",
    1,
    "https://cdn.example/crimson-as.jpg",
    "Ch. 44",
    "2026-12-02T08:00:00Z",
  );
  insB.run(
    "b-harem-k",
    "w-harem-manhwa",
    "komiku-ii",
    "k-harem",
    "CONFIRMED",
    "id",
    1,
    "https://cdn.example/harem.jpg",
    "Ch. 12",
    "2026-12-01T10:00:00Z",
  );
  insB.run(
    "b-unk-k",
    "w-unknown-tax",
    "komiku-ii",
    "k-unk",
    "UNVERIFIED",
    "id",
    1,
    "https://cdn.example/unk.jpg",
    "Ch. 5",
    "2026-12-03T12:00:00Z",
  );
  insB.run(
    "b-unavail-sh",
    "w-unavailable",
    "shinigami",
    "sh-off",
    "CONFIRMED",
    "id",
    0,
    "https://cdn.example/off.jpg",
    "Ch. 3",
    "2026-11-28T10:00:00Z",
  );
  insB.run(
    "b-deg-wm",
    "w-degraded",
    "westmanga",
    "wm-deg",
    "CONFIRMED",
    "id",
    1,
    "https://cdn.example/deg.jpg",
    "Ch. 7",
    "2026-11-29T10:00:00Z",
  );
  insB.run(
    "b-ero-md",
    "w-erotica",
    "mangadex",
    "md-ero",
    "CONFIRMED",
    "id",
    1,
    "https://cdn.example/ero.jpg",
    "Ch. 10",
    "2026-12-01T00:00:00Z",
  );
  insB.run(
    "b-porn-md",
    "w-porn",
    "mangadex",
    "md-porn",
    "CONFIRMED",
    "id",
    1,
    "https://cdn.example/porn.jpg",
    "Ch. 9",
    "2026-11-30T00:00:00Z",
  );

  const insS = db.prepare("INSERT INTO source_status VALUES (?, ?, ?)");
  insS.run("komiku-ii", "online", 0);
  insS.run("mangadex", "online", 0);
  insS.run("westmanga", "degraded", 1);
  insS.run("shinigami", "unavailable", 1);

  db.close();
  return dbPath;
}

const TEST_SOURCES = [
  { id: "komiku-ii", name: "Komiku" },
  { id: "mangadex", name: "MangaDex" },
  { id: "asurascans", name: "Asura" },
  { id: "westmanga", name: "WestManga" },
  { id: "shinigami", name: "Shinigami" },
];

describe("Unified Catalog off / shadow / active E2E & Q1-Q15 contracts", () => {
  let tempDir: string | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    mockCheckRateLimitPolicy.mockResolvedValue({
      success: true,
      headers: { "X-RateLimit-Remaining": "119" },
    });
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  it("keeps YOMIRRA_UNIFIED_CATALOG_MODE default 'off' across site/config, /api/catalog/query, Beranda, Populer, and Jelajah/Cari", async () => {
    delete process.env.YOMIRRA_UNIFIED_CATALOG_MODE;

    const configRes = await siteConfigGET();
    expect(configRes.status).toBe(200);
    expect(configRes.headers.get("Cache-Control")).toContain("s-maxage=60");
    expect((await configRes.json()).unifiedCatalogMode).toBe("off");

    const apiRes = await queryCatalogGET(new NextRequest("https://yomirra.local/api/catalog/query"));
    expect(apiRes.status).toBe(200);
    expect(apiRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect((await apiRes.json()).mode).toBe("off");

    const legacyPopular: HomeFeedManga[] = [
      { id: "leg-1", sourceId: "komiku-ii", sourceName: "Komiku", title: "Legacy One", coverUrl: "/1.jpg" },
    ];
    const homeOff = await resolveHomeUnifiedFeed({
      activeSources: TEST_SOURCES,
      options: { hideNsfw: true },
      legacyLoader: async () => ({ unifiedPopular: legacyPopular, unifiedLatest: legacyPopular }),
    });
    expect(homeOff.mode).toBe("off");
    expect(homeOff.unifiedPopular).toBe(legacyPopular);

    const legacyFeeds: PopularSourceFeed[] = [
      { sourceId: "komiku-ii", sourceName: "Komiku", mangas: legacyPopular },
    ];
    const popOff = await resolvePopularUnifiedFeeds({
      activeSources: TEST_SOURCES,
      options: { hideNsfw: true },
      legacyLoader: async () => legacyFeeds,
    });
    expect(popOff.mode).toBe("off");
    expect(popOff.feeds).toBe(legacyFeeds);

    const snapshot = adaptMangaItemsToCatalogSnapshot({ mangas: legacyPopular });
    const flagOff = resolveDiscoveryWithCatalogFlag({
      mode: undefined,
      surface: "cari",
      snapshot,
      query: adaptSearchFiltersToCatalogQuery({ surface: "cari" }),
      legacyItems: legacyPopular,
      legacyHasNextPage: true,
    });
    expect(flagOff.mode).toBe("off");
    expect(flagOff.items).toBe(legacyPopular);
    expect(flagOff.shadowReport).toBeNull();
  });

  it("runs non-blocking shadow mode returning legacy results verbatim alongside parity diagnostics", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "yomirra-e2e-shadow-"));
    const dbPath = await createE2EV3Database(tempDir, 3);
    vi.stubEnv("YOMIRRA_UNIFIED_CATALOG_MODE", "shadow");
    vi.stubEnv("YOMIRRA_CATALOG_V3_PATH", dbPath);

    const configJson = await (await siteConfigGET()).json();
    expect(configJson.unifiedCatalogMode).toBe("shadow");

    const legacyPopular: HomeFeedManga[] = [
      {
        id: "k-shadow",
        sourceId: "komiku-ii",
        sourceName: "Komiku",
        title: "Shadow Blade Chronicles",
        coverUrl: "https://cdn.example/shadow-k.jpg",
        genres: ["Action", "Fantasy"],
        contentRating: "safe",
      },
      {
        id: "k-harem",
        sourceId: "komiku-ii",
        sourceName: "Komiku",
        title: "Harem Lord Academy",
        coverUrl: "https://cdn.example/harem.jpg",
        genres: ["Action", "Harem"],
        contentRating: "safe",
      },
    ];

    const homeShadow = await resolveHomeUnifiedFeed({
      activeSources: TEST_SOURCES,
      options: { hideNsfw: true, preferredLanguages: ["id"] },
      legacyLoader: async () => ({ unifiedPopular: legacyPopular, unifiedLatest: legacyPopular }),
    });
    expect(homeShadow.mode).toBe("shadow");
    expect(homeShadow.unifiedPopular).toBe(legacyPopular);
    expect(homeShadow.shadowReport).not.toBeNull();
    expect(homeShadow.shadowReport!.legacyCount).toBe(2);
    expect(homeShadow.shadowReport!.catalogCount).toBeGreaterThanOrEqual(2);

    const legacyPopFeeds: PopularSourceFeed[] = [
      { sourceId: "komiku-ii", sourceName: "Komiku", mangas: legacyPopular },
    ];
    const popShadow = await resolvePopularUnifiedFeeds({
      activeSources: TEST_SOURCES,
      options: { hideNsfw: true },
      legacyLoader: async () => legacyPopFeeds,
    });
    expect(popShadow.mode).toBe("shadow");
    expect(popShadow.feeds).toBe(legacyPopFeeds);
    expect(popShadow.shadowReport).not.toBeNull();

    const discoverySnap = adaptMangaItemsToCatalogSnapshot({ mangas: legacyPopular });
    const jelajahShadow = resolveDiscoveryWithCatalogFlag({
      mode: "shadow",
      surface: "jelajah",
      snapshot: discoverySnap,
      query: adaptSearchFiltersToCatalogQuery({ surface: "jelajah", excludedGenres: ["Harem"] }),
      legacyItems: legacyPopular,
    });
    expect(jelajahShadow.mode).toBe("shadow");
    expect(jelajahShadow.items).toBe(legacyPopular);
    expect(jelajahShadow.shadowReport?.legacyExcludedLeaks).toBe(1);
    expect(jelajahShadow.shadowReport?.catalogExcludedLeaks).toBe(0);

    const apiShadow = await queryCatalogGET(
      new NextRequest("https://yomirra.local/api/catalog/query?q=Shadow"),
    );
    expect(apiShadow.status).toBe(200);
    expect((await apiShadow.json()).mode).toBe("shadow");
  });

  it("enforces all Q1-Q15, strict Q13 unknown exclusion, security boundaries, cache headers, and discovery-intent in active mode with real SQLite v3", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "yomirra-e2e-active-"));
    const dbPath = await createE2EV3Database(tempDir, 3);
    vi.stubEnv("YOMIRRA_UNIFIED_CATALOG_MODE", "active");
    vi.stubEnv("YOMIRRA_CATALOG_V3_PATH", dbPath);

    // 1. /api/site/config advertises active mode publicly
    const cfgRes = await siteConfigGET();
    expect(cfgRes.status).toBe(200);
    expect((await cfgRes.json()).unifiedCatalogMode).toBe("active");

    // 2. Q7-Q9 + Q13: #action -#harem + AND across categories + OR within formats/statuses + strict Q13 unknown exclusion
    const adaptedQuery = adaptSearchFiltersToCatalogQuery({
      surface: "cari",
      q: "#action -#harem",
      formats: ["manhwa", "manga"],
      statuses: ["ongoing", "completed"],
      onlyAvailable: true,
    });
    expect(adaptedQuery.genres).toEqual(["action"]);
    expect(adaptedQuery.excludedGenres).toEqual(["harem"]);

    const qRes = await queryCatalogGET(
      new NextRequest(
        "https://yomirra.local/api/catalog/query?genres=Action&excludeGenre=Harem&formats=manhwa,manga&statuses=ongoing,completed&onlyAvailable=true",
      ),
    );
    expect(qRes.status).toBe(200);
    expect(qRes.headers.get("Cache-Control")).toContain("s-maxage=300");
    expect(qRes.headers.get("CDN-Cache-Control")).toBe(
      "public, s-maxage=300, stale-while-revalidate=3600",
    );
    const qJson = await qRes.json();
    const matchedIds = qJson.items.map((i: { workId: string }) => i.workId);
    expect(matchedIds).toEqual(["w-confirmed-manhwa", "w-highconf-manga", "w-degraded"]);
    // Q13: w-unknown-tax (taxonomy_known=0) NEVER leaks through include OR exclude!
    expect(matchedIds).not.toContain("w-unknown-tax");
    expect(matchedIds).not.toContain("w-harem-manhwa");
    // Q5: Partial source outage tracked while healthy sources still serve
    expect(qJson.degradedSources).toEqual(["shinigami", "westmanga"]);
    // Q15: Unverified `description` column is NEVER read or exposed; verified synopsis preserved
    expect("description" in qJson.items[0]).toBe(false);
    expect(qJson.items[0].synopsisVerified).toBe("Authoritative shadow chronicle.");
    // Q1-Q3: CONFIRMED vs HIGH_CONFIDENCE binding provenance & language preference
    expect(qJson.items[0].bindingConfidence).toBe("CONFIRMED");
    expect(qJson.items[0].primaryBinding.sourceId).toBe("komiku-ii");
    expect(qJson.items[1].bindingConfidence).toBe("HIGH_CONFIDENCE");
    // Q14: Popular score provenance preserved, no relevanceScore when q absent
    expect(qJson.items[0].popularScore).toBe(950);
    expect("relevanceScore" in qJson.items[0]).toBe(false);

    // genreMode=and vs genreMode=or
    const andGenreJson = await (
      await queryCatalogGET(
        new NextRequest("https://yomirra.local/api/catalog/query?genres=Fantasy,Comedy&genreMode=and"),
      )
    ).json();
    expect(andGenreJson.totalMatched).toBe(0);

    const orGenreJson = await (
      await queryCatalogGET(
        new NextRequest("https://yomirra.local/api/catalog/query?genres=Fantasy,Comedy&genreMode=or"),
      )
    ).json();
    expect(orGenreJson.items.map((i: { workId: string }) => i.workId)).toEqual([
      "w-confirmed-manhwa",
      "w-degraded",
    ]);

    // Q6: Cari (onlyAvailable=false) preserves unavailable bindings (`isAvailable: false`)
    const cariJson = await (
      await queryCatalogGET(
        new NextRequest("https://yomirra.local/api/catalog/query?surface=cari&q=Offline+Legend&onlyAvailable=false"),
      )
    ).json();
    expect(cariJson.items).toHaveLength(1);
    expect(cariJson.items[0].workId).toBe("w-unavailable");
    expect(cariJson.items[0].isAvailable).toBe(false);
    expect(cariJson.items[0].availability).toBe("unavailable");
    expect(cariJson.items[0].relevanceScore).toBeGreaterThan(0.9);

    // Q10-Q12: Sorting (popular / latest / title) and page 1 / page 2 pagination without duplicates
    const page1 = await (
      await queryCatalogGET(
        new NextRequest("https://yomirra.local/api/catalog/query?sort=title&page=1&pageSize=2"),
      )
    ).json();
    const page2 = await (
      await queryCatalogGET(
        new NextRequest("https://yomirra.local/api/catalog/query?sort=title&page=2&pageSize=2"),
      )
    ).json();
    expect(page1.items).toHaveLength(2);
    expect(page1.hasNextPage).toBe(true);
    expect(page2.items).toHaveLength(2);
    const p1Ids = page1.items.map((i: { workId: string }) => i.workId);
    const p2Ids = page2.items.map((i: { workId: string }) => i.workId);
    expect(new Set([...p1Ids, ...p2Ids]).size).toBe(4);
    expect(page1.items[0].title.localeCompare(page1.items[1].title)).toBeLessThanOrEqual(0);

    const latestJson = await (
      await queryCatalogGET(
        new NextRequest("https://yomirra.local/api/catalog/query?sort=latest&onlyAvailable=true"),
      )
    ).json();
    expect(latestJson.items[0].workId).toBe("w-unknown-tax");

    // Q15 + Security + Cache Headers:
    // Unverified ?hideNsfw=false stays fail-closed and private, no-store
    const unverifiedAdultRes = await queryCatalogGET(
      new NextRequest("https://yomirra.local/api/catalog/query?hideNsfw=false"),
    );
    expect(unverifiedAdultRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect(unverifiedAdultRes.headers.get("CDN-Cache-Control")).toBeNull();
    const unverifiedAdultJson = await unverifiedAdultRes.json();
    expect(
      unverifiedAdultJson.items.some(
        (i: { workId: string }) => i.workId === "w-erotica" || i.workId === "w-porn",
      ),
    ).toBe(false);
    // The standard 18+ preference cookie opts into erotica/pornographic.
    const optedInAdultRes = await queryCatalogGET(
      new NextRequest("https://yomirra.local/api/catalog/query?hideNsfw=false", {
        headers: { cookie: `${CONTENT_PREFERENCE_COOKIE}=false` },
      }),
    );
    expect(optedInAdultRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect(optedInAdultRes.headers.get("CDN-Cache-Control")).toBeNull();
    const optedInAdultJson = await optedInAdultRes.json();
    const adultIds = optedInAdultJson.items.map((i: { workId: string }) => i.workId);
    expect(adultIds).toContain("w-erotica");
    expect(adultIds).toContain("w-porn");

    // Unkeyed preference cookie forces private, no-store
    const unkeyedRes = await queryCatalogGET(
      new NextRequest("https://yomirra.local/api/catalog/query", {
        headers: { cookie: `${LANGUAGE_PREFERENCE_COOKIE}=id` },
      }),
    );
    expect(unkeyedRes.headers.get("Cache-Control")).toBe("private, no-store");

    // Discovery intent parsing (deterministic rule-based, not model-based AI)
    const extracted = extractDiscoverySearchIntent("manhwa aksi tanpa harem");
    expect(extracted.applied).toBe(true);
    expect(extracted.extractedGenres).toEqual(["Action"]);
    expect(extracted.excludedGenres).toEqual(["Harem"]);
    expect(extracted.extractedFormats).toEqual(["manhwa"]);
    expect(extracted.textQuery).toBe("");

    const untouchedLiteral = extractDiscoverySearchIntent("Solo Leveling");
    expect(untouchedLiteral.applied).toBe(false);
    expect(untouchedLiteral.textQuery).toBe("Solo Leveling");

    const intentApiRes = await queryCatalogGET(
      new NextRequest("https://yomirra.local/api/catalog/query?q=manhwa+aksi+tanpa+harem&onlyAvailable=true"),
    );
    const intentApiJson = await intentApiRes.json();
    expect(intentApiJson.intent.applied).toBe(true);
    expect(intentApiJson.items.map((i: { workId: string }) => i.workId)).toEqual([
      "w-confirmed-manhwa",
    ]);

    // Without onlyAvailable=true (Cari Q6), unavailable manhwa action work is preserved
    const intentCariRes = await queryCatalogGET(
      new NextRequest("https://yomirra.local/api/catalog/query?q=manhwa+aksi+tanpa+harem"),
    );
    const intentCariJson = await intentCariRes.json();
    expect(intentCariJson.items.map((i: { workId: string }) => i.workId)).toEqual([
      "w-confirmed-manhwa",
      "w-unavailable",
    ]);

    // Q13 unknown-taxonomy-excluded emptyReason when only unknown-taxonomy work remains in source scope
    const q13EmptyJson = await (
      await queryCatalogGET(
        new NextRequest("https://yomirra.local/api/catalog/query?sources=komiku-ii&genres=Mystery"),
      )
    ).json();
    expect(q13EmptyJson.totalMatched).toBe(0);
    expect(q13EmptyJson.emptyReason).toBe("unknown-taxonomy-excluded");

    const literalApiRes = await queryCatalogGET(
      new NextRequest("https://yomirra.local/api/catalog/query?q=Solo+Leveling"),
    );
    const literalApiJson = await literalApiRes.json();
    expect(literalApiJson.intent.applied).toBe(false);
    expect(literalApiJson.intent.residualQuery).toBe("Solo Leveling");
    expect(literalApiJson.items.map((i: { workId: string }) => i.workId)).toEqual([
      "w-confirmed-manhwa",
    ]);

    // Beranda & Populer active mode projections
    const homeActive = await resolveHomeUnifiedFeed({
      activeSources: TEST_SOURCES,
      options: { hideNsfw: true, preferredLanguages: ["id"] },
      legacyLoader: async () => {
        throw new Error("Should not call legacyLoader when v3 active index is available");
      },
    });
    expect(homeActive.mode).toBe("active");
    expect(homeActive.fallbackUsed).toBe(false);
    expect(homeActive.catalogState).toBe("partial"); // westmanga/shinigami degraded
    expect(
      homeActive.unifiedPopular.every(
        (m) => m.verifiedCatalogIdentity?.workId !== "w-erotica",
      ),
    ).toBe(true);
    expect(homeActive.unifiedLatest[0].verifiedCatalogIdentity?.workId).toBe("w-unknown-tax");

    const popActive = await resolvePopularUnifiedFeeds({
      activeSources: TEST_SOURCES,
      options: { hideNsfw: true, preferredLanguages: ["id"] },
      legacyLoader: async () => {
        throw new Error("Should not call legacyLoader when v3 active index is available");
      },
    });
    expect(popActive.mode).toBe("active");
    expect(popActive.fallbackUsed).toBe(false);
    const komikuFeed = popActive.feeds.find((f) => f.sourceId === "komiku-ii")!;
    expect(komikuFeed.mangas.map((m) => m.id)).toContain("k-shadow");
    const westFeed = popActive.feeds.find((f) => f.sourceId === "westmanga")!;
    expect(westFeed.loadFailed).toBe(true);
    const shiniFeed = popActive.feeds.find((f) => f.sourceId === "shinigami")!;
    expect(shiniFeed.loadFailed).toBe(true);
    expect(shiniFeed.mangas).toEqual([]);
  });

  it("rejects an unsupported snapshot without exposing live legacy listings in active mode", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "yomirra-e2e-fallback-"));
    const v2Path = await createE2EV3Database(tempDir, 2);
    vi.stubEnv("YOMIRRA_UNIFIED_CATALOG_MODE", "active");
    vi.stubEnv("YOMIRRA_CATALOG_V3_PATH", v2Path);

    // schema_version = 2 is rejected => 503 with private, no-store
    const res = await queryCatalogGET(new NextRequest("https://yomirra.local/api/catalog/query"));
    expect(res.status).toBe(503);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    const json = await res.json();
    expect(json.available).toBe(false);
    expect(json.reason).toBe("unsupported-schema-version");

    const legacyLoader = vi.fn();
    const home = await resolveHomeUnifiedFeed({
      activeSources: TEST_SOURCES,
      options: { hideNsfw: true },
      legacyLoader,
    });
    expect(home).toMatchObject({ mode: "active", catalogState: "unavailable", unifiedPopular: [], unifiedLatest: [] });

    const popular = await resolvePopularUnifiedFeeds({
      activeSources: TEST_SOURCES,
      options: { hideNsfw: true },
      legacyLoader,
    });
    expect(popular.mode).toBe("active");
    expect(popular.feeds).toHaveLength(TEST_SOURCES.length);
    expect(popular.feeds.every(feed => feed.loadFailed && feed.mangas.length === 0)).toBe(true);
    expect(legacyLoader).not.toHaveBeenCalled();
  });

  it("supports active mode A -> B -> A snapshot rollout and rollback without stale bleed", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "yomirra-e2e-aba-"));
    const dirA = await mkdtemp(join(tempDir, "slot-a-"));
    const dirB = await mkdtemp(join(tempDir, "slot-b-"));
    const dbA = await createE2EV3Database(dirA, 3);
    const dbB = await createE2EV3Database(dirB, 3);

    // Customize slot B manifest & title so A and B are distinguishable
    const mod = (
      process as NodeJS.Process & { getBuiltinModule?: (id: string) => unknown }
    ).getBuiltinModule?.("node:sqlite") as BuiltinSqlite;
    const connB = new mod.DatabaseSync(dbB);
    connB.exec(`UPDATE manifest SET snapshot_id = '${"c".repeat(64)}', source_sha256 = '${"d".repeat(64)}'`);
    connB.exec("UPDATE works SET title = 'Shadow Blade Slot B' WHERE work_id = 'w-confirmed-manhwa'");
    connB.close();

    vi.stubEnv("YOMIRRA_UNIFIED_CATALOG_MODE", "active");

    // Step 1: Slot A active
    vi.stubEnv("YOMIRRA_CATALOG_V3_PATH", dbA);
    const resA1 = await queryCatalogGET(new NextRequest("https://yomirra.local/api/catalog/query?q=Shadow+Blade"));
    expect(resA1.status).toBe(200);
    const jsonA1 = await resA1.json();
    expect(jsonA1.items[0]?.title).toBe("Shadow Blade Chronicles");

    // Step 2: Rollout to Slot B
    vi.stubEnv("YOMIRRA_CATALOG_V3_PATH", dbB);
    const resB = await queryCatalogGET(new NextRequest("https://yomirra.local/api/catalog/query?q=Shadow+Blade"));
    expect(resB.status).toBe(200);
    const jsonB = await resB.json();
    expect(jsonB.items[0]?.title).toBe("Shadow Blade Slot B");

    // Step 3: Rollback to Slot A
    vi.stubEnv("YOMIRRA_CATALOG_V3_PATH", dbA);
    const resA2 = await queryCatalogGET(new NextRequest("https://yomirra.local/api/catalog/query?q=Shadow+Blade"));
    expect(resA2.status).toBe(200);
    const jsonA2 = await resA2.json();
    expect(jsonA2.items[0]?.title).toBe("Shadow Blade Chronicles");
  });
});
