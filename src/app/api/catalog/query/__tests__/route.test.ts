// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADULT_SESSION_COOKIE } from "@/server/lib/auth/admin-auth";
import {
  CONTENT_PREFERENCE_COOKIE,
  DATA_SAVER_COOKIE,
  LANGUAGE_PREFERENCE_COOKIE,
} from "@/shared/sources/content-policy";

const { mockCheckRateLimitPolicy, mockVerifyVerifiedAdultSession } = vi.hoisted(() => ({
  mockCheckRateLimitPolicy: vi.fn(),
  mockVerifyVerifiedAdultSession: vi.fn(),
}));

vi.mock("@/server/lib/security/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/lib/security/rate-limit")>();
  return {
    ...actual,
    checkRateLimitPolicy: mockCheckRateLimitPolicy,
  };
});

vi.mock("@/server/lib/auth/admin-auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/lib/auth/admin-auth")>();
  return {
    ...actual,
    verifyVerifiedAdultSession: mockVerifyVerifiedAdultSession,
  };
});

import { GET } from "../route";
import { GET as getPublicSiteConfig } from "../../../site/config/route";
import { DEFAULT_SITE_CONFIG } from "@/shared/types/site-config";

vi.mock("@/server/lib/site/site-config-service", () => ({
  getSiteConfig: async () => DEFAULT_SITE_CONFIG,
}));

type BuiltinSqlite = {
  DatabaseSync: new (path: string) => {
    exec(sql: string): void;
    prepare(sql: string): { run(...params: unknown[]): void };
    close(): void;
  };
};

async function createSampleV3Db(dir: string): Promise<string> {
  const mod = (
    process as NodeJS.Process & { getBuiltinModule?: (id: string) => unknown }
  ).getBuiltinModule?.("node:sqlite") as BuiltinSqlite;
  const dbPath = join(dir, "catalog-v3.sqlite");
  const db = new mod.DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE manifest (
      schema_version INTEGER NOT NULL, snapshot_id TEXT NOT NULL, source_sha256 TEXT NOT NULL,
      created_at TEXT NOT NULL, provider TEXT NOT NULL, notes TEXT NOT NULL,
      works_count INTEGER NOT NULL, bindings_count INTEGER NOT NULL, chapters_count INTEGER NOT NULL
    );
    INSERT INTO manifest VALUES (
      3, '${"a".repeat(64)}', '${"b".repeat(64)}', '${new Date().toISOString()}',
      'yomirra', 'readable-only-v1', 3, 3, 3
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
      synopsis_verified TEXT,
      description TEXT,
      popular_score REAL
    );
    CREATE TABLE source_bindings (
      binding_id TEXT PRIMARY KEY,
      work_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_manga_id TEXT NOT NULL,
      confidence TEXT NOT NULL,
      language TEXT,
      is_available INTEGER NOT NULL DEFAULT 1
    );
  `);
  const insW = db.prepare("INSERT INTO works VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  insW.run(
    "w-safe",
    "Action Legend",
    JSON.stringify(["Legenda Aksi"]),
    JSON.stringify(["Artist One"]),
    "manhwa",
    "ongoing",
    "safe",
    0,
    JSON.stringify(["Action", "Fantasy"]),
    "Verified story",
    "Unverified blurb",
    900,
  );
  insW.run(
    "w-harem",
    "Harem Quest",
    JSON.stringify([]),
    JSON.stringify(["Artist Two"]),
    "manga",
    "completed",
    "safe",
    0,
    JSON.stringify(["Action", "Harem"]),
    null,
    null,
    800,
  );
  insW.run(
    "w-adult",
    "Adult Restricted",
    JSON.stringify([]),
    JSON.stringify(["Artist Three"]),
    "manga",
    "ongoing",
    "erotica",
    1,
    JSON.stringify(["Action"]),
    null,
    null,
    700,
  );
  const insB = db.prepare("INSERT INTO source_bindings VALUES (?, ?, ?, ?, ?, ?, ?)");
  insB.run("b1", "w-safe", "komiku-ii", "k1", "CONFIRMED", "id", 1);
  insB.run("b2", "w-harem", "komiku-ii", "k2", "CONFIRMED", "id", 1);
  insB.run("b3", "w-adult", "komiku-ii", "k3", "CONFIRMED", "id", 1);
  db.close();
  return dbPath;
}

describe("GET /api/catalog/query", () => {
  let tempDir: string | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    mockCheckRateLimitPolicy.mockResolvedValue({
      success: true,
      headers: { "X-RateLimit-Remaining": "119" },
    });
    mockVerifyVerifiedAdultSession.mockResolvedValue(false);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  it("returns 200 safe stub with private, no-store when YOMIRRA_UNIFIED_CATALOG_MODE is unset or off", async () => {
    delete process.env.YOMIRRA_UNIFIED_CATALOG_MODE;
    const res = await GET(new NextRequest("https://yomirra.local/api/catalog/query"));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("CDN-Cache-Control")).toBeNull();
    expect(await res.json()).toEqual({
      mode: "off",
      enabled: false,
      items: [],
      facets: { genres: [], formats: [], statuses: [] },
      totalMatched: 0,
      hasNextPage: false,
      emptyReason: null,
    });
  });

  it("returns 200 with public CDN cache headers (s-maxage=300, stale-while-revalidate=3600) in active mode for safe requests", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "yomirra-route-v3-"));
    const dbPath = await createSampleV3Db(tempDir);
    vi.stubEnv("YOMIRRA_UNIFIED_CATALOG_MODE", "active");
    vi.stubEnv("YOMIRRA_CATALOG_V3_PATH", dbPath);

    const res = await GET(
      new NextRequest("https://yomirra.local/api/catalog/query?genres=Action&excludeGenre=Harem"),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("s-maxage=300");
    expect(res.headers.get("Cache-Control")).toContain("stale-while-revalidate=3600");
    expect(res.headers.get("CDN-Cache-Control")).toBe("public, s-maxage=300, stale-while-revalidate=3600");

    const json = await res.json();
    expect(json.mode).toBe("active");
    expect(json.enabled).toBe(true);
    expect(json.items).toHaveLength(1);
    expect(json.items[0].workId).toBe("w-safe");
    expect(json.items[0].synopsisVerified).toBe("Verified story");
    expect("description" in json.items[0]).toBe(false);
    expect(json.facets.genres.map((g: { id: string }) => g.id)).toEqual(["action", "fantasy", "harem"]);
  });

  it("aligns public config and catalog query diagnostics with effective semantic activation", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "yomirra-route-semantic-state-"));
    vi.stubEnv("YOMIRRA_CATALOG_V3_PATH", await createSampleV3Db(tempDir));
    vi.stubEnv("YOMIRRA_SEMANTIC_MODEL_ENABLED", undefined);
    vi.stubEnv("YOMIRRA_SEMANTIC_MODEL_ID", "@cf/baai/bge-m3");
    vi.stubEnv("YOMIRRA_SEMANTIC_PROVIDER", "workers-ai");
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "test_account");
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "test-placeholder");
    // A short query exercises the gate without contacting a provider.
    const query = () => GET(new NextRequest("https://yomirra.local/api/catalog/query?q=a"));

    vi.stubEnv("YOMIRRA_UNIFIED_CATALOG_MODE", "active");
    expect((await (await getPublicSiteConfig()).json()).features.semanticSearchEnabled).toBe(false);
    expect((await (await query()).json()).semantic).toMatchObject({ enabled: false, reason: "disabled" });

    vi.stubEnv("YOMIRRA_SEMANTIC_MODEL_ENABLED", "yes");
    expect((await (await getPublicSiteConfig()).json()).features.semanticSearchEnabled).toBe(true);
    expect((await (await query()).json()).semantic).toMatchObject({ enabled: true, reason: "short-query" });

    vi.stubEnv("YOMIRRA_UNIFIED_CATALOG_MODE", "shadow");
    expect((await (await getPublicSiteConfig()).json()).features.semanticSearchEnabled).toBe(false);
    expect((await (await query()).json()).semantic).toBeUndefined();
  });

  it("enforces fail-closed NSFW and private no-store for adult requests and unkeyed cookies", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "yomirra-route-nsfw-"));
    const dbPath = await createSampleV3Db(tempDir);
    vi.stubEnv("YOMIRRA_UNIFIED_CATALOG_MODE", "active");
    vi.stubEnv("YOMIRRA_CATALOG_V3_PATH", dbPath);

    // Unverified ?hideNsfw=false must stay fail-closed (no adult items) AND private, no-store
    const unverifiedAdult = await GET(
      new NextRequest("https://yomirra.local/api/catalog/query?hideNsfw=false"),
    );
    expect(unverifiedAdult.status).toBe(200);
    expect(unverifiedAdult.headers.get("Cache-Control")).toBe("private, no-store");
    const unverifiedJson = await unverifiedAdult.json();
    expect(unverifiedJson.items.some((i: { workId: string }) => i.workId === "w-adult")).toBe(false);

    // Verified adult session unlocks adult items with private, no-store
    mockVerifyVerifiedAdultSession.mockResolvedValue(true);
    const verifiedReq = new NextRequest("https://yomirra.local/api/catalog/query?hideNsfw=false", {
      headers: {
        cookie: `${CONTENT_PREFERENCE_COOKIE}=false; ${ADULT_SESSION_COOKIE}=valid-token`,
      },
    });
    const verifiedAdult = await GET(verifiedReq);
    expect(verifiedAdult.status).toBe(200);
    expect(verifiedAdult.headers.get("Cache-Control")).toBe("private, no-store");
    expect(verifiedAdult.headers.get("CDN-Cache-Control")).toBeNull();
    const verifiedJson = await verifiedAdult.json();
    expect(verifiedJson.items.some((i: { workId: string }) => i.workId === "w-adult")).toBe(true);

    // Unkeyed preference cookies without matching query param => private, no-store
    const unkeyedCookieReq = new NextRequest("https://yomirra.local/api/catalog/query", {
      headers: {
        cookie: `${LANGUAGE_PREFERENCE_COOKIE}=id; ${DATA_SAVER_COOKIE}=true`,
      },
    });
    const unkeyedRes = await GET(unkeyedCookieReq);
    expect(unkeyedRes.status).toBe(200);
    expect(unkeyedRes.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("supports shadow preview mode, returns 503 with private no-store when DB unavailable, 400 on invalid query, and 429 on rate limit", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "yomirra-route-edge-"));
    const dbPath = await createSampleV3Db(tempDir);

    vi.stubEnv("YOMIRRA_UNIFIED_CATALOG_MODE", "shadow");
    vi.stubEnv("YOMIRRA_CATALOG_V3_PATH", dbPath);
    const shadowRes = await GET(new NextRequest("https://yomirra.local/api/catalog/query?q=Action"));
    expect(shadowRes.status).toBe(200);
    expect(await shadowRes.json()).toMatchObject({ mode: "shadow", items: [], totalMatched: 0 });

    // Missing v3 DB in shadow mode => non-blocking 200 private, no-store
    delete process.env.YOMIRRA_CATALOG_V3_PATH;
    const shadowUnavailRes = await GET(new NextRequest("https://yomirra.local/api/catalog/query"));
    expect(shadowUnavailRes.status).toBe(200);
    expect(shadowUnavailRes.headers.get("Cache-Control")).toBe("private, no-store");
    expect(shadowUnavailRes.headers.get("CDN-Cache-Control")).toBeNull();
    expect(await shadowUnavailRes.json()).toMatchObject({
      mode: "shadow",
      enabled: true,
      available: false,
      items: [],
      facets: { genres: [], formats: [], statuses: [] },
      totalMatched: 0,
      hasNextPage: false,
      emptyReason: null,
    });

    // Missing v3 DB in active mode => 503 private, no-store
    vi.stubEnv("YOMIRRA_UNIFIED_CATALOG_MODE", "active");
    delete process.env.YOMIRRA_CATALOG_V3_PATH;
    const unavailRes = await GET(new NextRequest("https://yomirra.local/api/catalog/query"));
    expect(unavailRes.status).toBe(503);
    expect(unavailRes.headers.get("Cache-Control")).toBe("private, no-store");

    // Invalid query => 400 private, no-store
    const badRes = await GET(new NextRequest("https://yomirra.local/api/catalog/query?page=0"));
    expect(badRes.status).toBe(400);
    expect(badRes.headers.get("Cache-Control")).toBe("private, no-store");

    // Rate limited => 429
    mockCheckRateLimitPolicy.mockResolvedValue({
      success: false,
      headers: { "X-RateLimit-Limit": "120", "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": "45" },
    });
    const limitedRes = await GET(new NextRequest("https://yomirra.local/api/catalog/query"));
    expect(limitedRes.status).toBe(429);
    expect(limitedRes.headers.get("Retry-After")).toBe("45");
    expect(limitedRes.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("applies deterministic bilingual discovery intent in active mode without overriding explicit parameters or ordinary titles", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "yomirra-route-intent-"));
    const dbPath = await createSampleV3Db(tempDir);
    vi.stubEnv("YOMIRRA_UNIFIED_CATALOG_MODE", "active");
    vi.stubEnv("YOMIRRA_CATALOG_V3_PATH", dbPath);

    // Structured bilingual query: "manhwa aksi tanpa harem" -> genres: Action, excludedGenres: Harem, formats: manhwa
    const intentRes = await GET(
      new NextRequest("https://yomirra.local/api/catalog/query?q=manhwa+aksi+tanpa+harem"),
    );
    expect(intentRes.status).toBe(200);
    const intentJson = await intentRes.json();
    expect(intentJson.intent).toMatchObject({
      applied: true,
      parser: "deterministic-bilingual",
      residualQuery: "",
      extractedGenres: ["Action"],
      excludedGenres: ["Harem"],
      extractedFormats: ["manhwa"],
    });
    expect(intentJson.items.map((item: { workId: string }) => item.workId)).toEqual(["w-safe"]);

    // Explicit query parameter overrides only that dimension while still applying un-supplied extracted dimensions
    const overrideRes = await GET(
      new NextRequest("https://yomirra.local/api/catalog/query?q=manhwa+aksi+tanpa+harem&formats=manga"),
    );
    expect(overrideRes.status).toBe(200);
    const overrideJson = await overrideRes.json();
    expect(overrideJson.appliedQuery.formats).toEqual(["manga"]);
    expect(overrideJson.appliedQuery.genres).toEqual(["action"]);
    expect(overrideJson.appliedQuery.excludedGenres).toEqual(["harem"]);

    // Ordinary literal title stays unaltered (applied: false)
    const literalRes = await GET(
      new NextRequest("https://yomirra.local/api/catalog/query?q=Action+Legend"),
    );
    expect(literalRes.status).toBe(200);
    const literalJson = await literalRes.json();
    expect(literalJson.intent.applied).toBe(false);
    expect(literalJson.intent.residualQuery).toBe("Action Legend");
    expect(literalJson.items.map((item: { workId: string }) => item.workId)).toEqual(["w-safe"]);
  });

  it("retrieves catalog matches from a learned recommendation and honors explicit filters", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "yomirra-route-model-"));
    vi.stubEnv("YOMIRRA_UNIFIED_CATALOG_MODE", "active");
    vi.stubEnv("YOMIRRA_CATALOG_V3_PATH", await createSampleV3Db(tempDir));
    const query = encodeURIComponent("rekomendasi: petualangan naga dan penyihir");
    const response = await GET(new NextRequest(`https://yomirra.local/api/catalog/query?q=${query}`));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.intent).toMatchObject({ parser: "learned-genre-recommendation", extractedGenres: ["Fantasy"] });
    expect(body.items.map((item: { workId: string }) => item.workId)).toEqual(["w-safe"]);

    const constrained = await GET(new NextRequest(`https://yomirra.local/api/catalog/query?q=${query}&excludedGenres=fantasy`));
    const constrainedBody = await constrained.json();
    expect(constrainedBody.intent.applied).toBe(false);
    expect(constrainedBody.appliedQuery.excludedGenres).toEqual(["fantasy"]);
  });
});
