// @vitest-environment node
import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import { collectReadableWorks, renewReadableCatalog, writeReadableSnapshot } from "../../../../../scripts/readable-catalog-v3.mjs";
import { fixtureTursoJwt } from "../../../../../scripts/__tests__/turso-jwt-fixture.mjs";
import { applyIncrementalSyncBatch, openCatalogV3Database, planIncrementalSync, type SqliteDatabaseLike } from "../../catalog/incremental-sync";
import { executeIndexedCatalogQuery, type SqlQuerySpec } from "../../catalog/indexed-query";
import { SourceError } from "../../sources/error";

const redisState=vi.hoisted(()=>({
  configured:true,
  allowed:true,
  get:vi.fn(),
}));

vi.mock("@/server/lib/cache/redis",()=>({
  get isRedisConfigured(){return redisState.configured;},
  isRedisCommandAllowed:()=>redisState.allowed,
  redis:{get:redisState.get},
}));

import {resolveCatalogVerifiedAt,resolveReadableCatalogVerifiedAt,resetCatalogFreshnessForTests} from "../catalog-freshness";
import {
  catalogFreshnessKey,
  CATALOG_POINTER_KEY,
  encodeCatalogFreshnessAttestation,
  encodeReadableCatalogFreshness,
  MAX_CATALOG_FRESHNESS_MS,
  parseReadableCatalogEvidence,
  parseReadableCatalogFreshness,
  RENEW_INACTIVE_READABLE_CATALOG_LUA,
  RENEW_READABLE_CATALOG_LUA,
} from "../catalog-slots.mjs";

const snapshot="c".repeat(64);
const sha1="d".repeat(40);

type Target = { sourceId: string; mangaId: string; chapterId: string };
const attest = async (target: Target) => ({
  ...target, title: target.mangaId, chapterNumber: 1, chapterLabel: "First",
  language: "id", checkedAt: new Date(Date.now() - 1000).toISOString(),
});

async function renewalFixture(db: SqliteDatabaseLike, slot: "A" | "B" = "A") {
  const sync = { apply: applyIncrementalSyncBatch, plan: planIncrementalSync };
  const candidates = [["shinigami"], ["komiku"], ["komiku", "mangadex"], ["komiku-ii"], ["asurascans"]]
    .map((sources, i) => ({
      work: { workId: "work-" + i, provider: "mangabaka" },
      bindings: sources.map(sourceId => ({ sourceId, sourceMangaId: "title-" + i, confidence: "CONFIRMED", isAvailable: true })),
      chapters: sources.map(sourceId => ({ sourceId, sourceChapterId: "chapter-" + i })),
    }));
  const { readable } = await collectReadableWorks(candidates, { attest, maxChecks: 6 });
  const createdAt = new Date(Date.now() - (slot === "A" ? 10 : 6) * 86400000).toISOString();
  const { snapshot } = await writeReadableSnapshot(db, readable, { ...sync, createdAt });
  const namespace = "yv3read_123456789abc_" + slot.toLowerCase() + "_";
  const env = {
    YOMIRRA_TURSO_FREE_CONFIRMED: "yes", YOMIRRA_TURSO_POINTER_ENABLED: "yes",
    YOMIRRA_CATALOG_FRESHNESS_RENEWAL_CONFIRMED: "yes", YOMIRRA_TURSO_CANDIDATE_READ_ONLY_CONFIRMED: "yes",
    YOMIRRA_TURSO_URL: "https://a.turso.io", YOMIRRA_TURSO_READ_TOKEN: fixtureTursoJwt(),
    YOMIRRA_TURSO_SNAPSHOT: slot === "A" ? snapshot : "a".repeat(64), YOMIRRA_TURSO_NAMESPACE: "yv3read_123456789abc_a_",
    YOMIRRA_TURSO_STANDBY_URL: "https://b.turso.io", YOMIRRA_TURSO_STANDBY_READ_TOKEN: fixtureTursoJwt(),
    YOMIRRA_TURSO_STANDBY_SNAPSHOT: slot === "B" ? snapshot : "b".repeat(64), YOMIRRA_TURSO_STANDBY_NAMESPACE: "yv3read_123456789abc_b_",
  };
  const read = ({ sql, args = [] }: SqlQuerySpec) => db.prepare(sql.replaceAll(namespace, "")).all(...args);
  const transport = {
    async execute(specs: SqlQuerySpec[], options: { write: boolean }) {
      expect(options.write).toBe(false);
      return specs.map(spec => ({ rows: read(spec) }));
    },
  };
  let receipt: string | null = null;
  const redis = { get: async (key: string) => key === CATALOG_POINTER_KEY ? null : receipt, eval: vi.fn(async (...args: string[]) => {
    expect(args[0]).toBe(slot === "A" ? RENEW_READABLE_CATALOG_LUA : RENEW_INACTIVE_READABLE_CATALOG_LUA);
    expect(args[3]).toBe(catalogFreshnessKey(snapshot));
    receipt = args.at(-2)!;
    redisState.get.mockResolvedValue(receipt);
    resetCatalogFreshnessForTests();
    return 1;
  }) };
  const renew = (observe: (target: Target) => Promise<unknown>) =>
    renewReadableCatalog(env, { slot, readHeadroom: 30, maxChecks: 6, minRemainingMs: 48 * 3600000 },
      { ...sync, transport, redis, attest: observe });
  const query = (sources?: string[]) => executeIndexedCatalogQuery({
    source: "sqlite-v3", requireReadableManifest: true, expectedSnapshotId: snapshot,
    fallbackSnapshotId: snapshot, executor: { executeBatch: async specs => specs.map(read) },
  }, { sources, sort: "popular" });
  const digest = db.prepare("SELECT source_sha256 FROM coverage_manifest").get()!.source_sha256 as string;
  return { renew, query, redis, identity: { snapshot, digest, createdAt } };
}

describe("INF-08 snapshot freshness attestation",()=>{
  beforeEach(()=>{
    vi.resetAllMocks();
    resetCatalogFreshnessForTests();
    redisState.configured=true;
    redisState.allowed=true;
  });

  afterEach(()=>{
    vi.useRealTimers();
    resetCatalogFreshnessForTests();
  });

  it.each([["UPSTREAM_BLOCKED", "A"], ["SOURCE_DOWN", "B"]] as const)("excludes a whole source on %s in slot %s and restores it only after full attestation", async (code, slot) => {
    const db = openCatalogV3Database(":memory:");
    try {
      const { renew, query, redis, identity } = await renewalFixture(db, slot);
      if (slot === "A") expect(await query()).toMatchObject({ available: false, reason: "unverified-snapshot" });
      else expect(await query()).toMatchObject({ result: { totalMatched: 5 } });
      const result = await renew(async target => {
        if (target.sourceId === "komiku" && target.chapterId === "chapter-2")
          throw new SourceError("unavailable", { sourceId: target.sourceId, code });
        return attest(target);
      });
      const healthy = ["asurascans", "komiku-ii", "mangadex", "shinigami"];
      expect(result).toMatchObject({ checked: 6, verifiedSources: healthy, degradedSources: { komiku: code } });
      const receipt = redis.eval.mock.calls[0].at(-2)!;
      expect(parseReadableCatalogEvidence(receipt, identity).scope).toEqual({
        verifiedSources: healthy, excludedSources: ["komiku"], worksCount: 4,
      });
      expect(() => parseReadableCatalogFreshness(receipt, identity)).toThrow(/source-restricted/);
      expect(() => parseReadableCatalogEvidence(receipt, { ...identity, digest: "f".repeat(64) })).toThrow(/Mismatched/);
      const malformed = JSON.parse(receipt);
      malformed.scope.verifiedSources.push("komiku");
      expect(() => parseReadableCatalogEvidence(JSON.stringify(malformed), identity)).toThrow(/Invalid readable source scope/);
      const all = await query();
      expect(all).toMatchObject({ available: true, coverage: { coveredSources: healthy, worksCount: 4 },
        result: { totalMatched: 4, degradedSources: ["komiku"] } });
      if (!all.available) throw new Error(all.reason);
      expect(all.result.items.flatMap(item => item.bindings.map(binding => binding.sourceId)).sort()).toEqual(healthy);
      expect(await query(["komiku"])).toMatchObject({ result: { totalMatched: 0, items: [] } });
      expect(await query(["komiku", "mangadex"])).toMatchObject({ result: { totalMatched: 1, items: [
        { bindings: [{ sourceId: "mangadex" }] },
      ] } });
      await renew(attest);
      expect(parseReadableCatalogFreshness(redis.eval.mock.calls[1].at(-2)!, identity)).toBeGreaterThan(0);
      expect(await query()).toMatchObject({ result: { totalMatched: 5, degradedSources: [] } });
      expect(await renew(attest)).toMatchObject({ status: "READABLE_FRESHNESS_STILL_FRESH" });
      expect(redis.eval).toHaveBeenCalledTimes(2);
    } finally {
      db.close();
    }
  });

  it("never renews an empty cohort, incomplete evidence or changed retained material", async () => {
    const db = openCatalogV3Database(":memory:");
    try {
      const { renew, redis } = await renewalFixture(db);
      const blocked = async (target: Target) => { throw new SourceError("down", { sourceId: target.sourceId, code: "SOURCE_DOWN" }); };
      await expect(renew(blocked)).rejects.toThrow(/incomplete/);
      await expect(renew(async target => target.sourceId === "komiku" ? blocked(target) : null)).rejects.toThrow(/incomplete/);
      await expect(renew(async target => target.sourceId === "komiku" ? blocked(target) :
        { ...await attest(target), chapterId: "wrong" })).rejects.toThrow(/incomplete/);
      await expect(renew(async target => target.sourceId === "komiku" ? blocked(target) :
        { ...await attest(target), chapterLabel: "Changed" })).rejects.toThrow(/material changed/);
      expect(redis.eval).not.toHaveBeenCalled();
    } finally {
      db.close();
    }
  });

  it("renews an unchanged >7-day snapshot using valid snapshot-bound Redis attestation while preserving created_at",async()=>{
    vi.useFakeTimers();
    const created="2026-11-10T00:00:00.000Z";
    const verified="2026-11-24T12:00:00.000Z";
    const now=Date.parse("2026-11-26T00:00:00.000Z"); // 16 days after created_at, 1.5 days after verified
    vi.setSystemTime(now);
    const {json,ttlMs}=encodeCatalogFreshnessAttestation({
      sourceSha256:snapshot,
      createdAt:created,
      lastVerifiedAt:verified,
      officialSha1:sha1,
      now,
    });
    expect(ttlMs).toBeGreaterThan(0);
    expect(ttlMs).toBeLessThanOrEqual(MAX_CATALOG_FRESHNESS_MS);
    redisState.get.mockResolvedValueOnce(json);

    const resolved=await resolveCatalogVerifiedAt({snapshot,createdAt:created,now});
    expect(resolved).toBe(Date.parse(verified));
    expect(redisState.get).toHaveBeenCalledTimes(1);
    expect(redisState.get).toHaveBeenCalledWith(catalogFreshnessKey(snapshot));

    // Within 30s observation window: reuses bounded observation without extra Redis GET.
    const second=await resolveCatalogVerifiedAt({snapshot,createdAt:created,now:now+10_000});
    expect(second).toBe(Date.parse(verified));
    expect(redisState.get).toHaveBeenCalledTimes(1);
  });

  it("rejects mismatched, malformed, expired, future-dated, out-of-order, and unavailable evidence",async()=>{
    const created="2026-11-22T00:00:00.000Z";
    const verified="2026-11-25T00:00:00.000Z";
    const now=Date.parse("2026-11-26T00:00:00.000Z"); // Within 7 days of created_at!
    const valid=encodeCatalogFreshnessAttestation({
      sourceSha256:snapshot,
      createdAt:created,
      lastVerifiedAt:verified,
      officialSha1:sha1,
      now,
    });

    // 1. Malformed JSON fails closed even when created_at < 7d
    redisState.get.mockResolvedValueOnce("{bad-json");
    await expect(resolveCatalogVerifiedAt({snapshot,createdAt:created,now})).rejects.toThrow(/Malformed/);
    resetCatalogFreshnessForTests();

    // 2. Mismatched snapshot SHA256
    const wrongSnapshot=JSON.stringify({...JSON.parse(valid.json),source_sha256:"e".repeat(64)});
    redisState.get.mockResolvedValueOnce(wrongSnapshot);
    await expect(resolveCatalogVerifiedAt({snapshot,createdAt:created,now})).rejects.toThrow(/Mismatched/);
    resetCatalogFreshnessForTests();

    // 3. Mismatched created_at
    redisState.get.mockResolvedValueOnce(valid.json);
    await expect(resolveCatalogVerifiedAt({snapshot,createdAt:"2026-11-21T00:00:00.000Z",now})).rejects.toThrow(/created_at/);
    resetCatalogFreshnessForTests();

    // 4. Invalid official_sha1
    const badSha1=JSON.stringify({...JSON.parse(valid.json),official_sha1:"not-a-sha1"});
    redisState.get.mockResolvedValueOnce(badSha1);
    await expect(resolveCatalogVerifiedAt({snapshot,createdAt:created,now})).rejects.toThrow(/Mismatched/);
    resetCatalogFreshnessForTests();

    // 5. Future-dated last_verified_at
    const futureMs=now+60_000;
    const futurePayload=JSON.stringify({
      ...JSON.parse(valid.json),
      last_verified_at:new Date(futureMs).toISOString(),
      verified_epoch_ms:futureMs,
    });
    redisState.get.mockResolvedValueOnce(futurePayload);
    await expect(resolveCatalogVerifiedAt({snapshot,createdAt:created,now})).rejects.toThrow(/Future-dated/);
    resetCatalogFreshnessForTests();

    // 6. Expired attestation (>7 days after last_verified_at)
    const afterExpiry=Date.parse(verified)+MAX_CATALOG_FRESHNESS_MS+1;
    redisState.get.mockResolvedValueOnce(valid.json);
    await expect(resolveCatalogVerifiedAt({snapshot,createdAt:created,now:afterExpiry})).rejects.toThrow(/Expired/);
    resetCatalogFreshnessForTests();

    // 7. Missing or unavailable Redis past 7-day created_at fails closed
    const oldCreated="2026-11-10T00:00:00.000Z";
    redisState.get.mockResolvedValueOnce(null);
    await expect(resolveCatalogVerifiedAt({snapshot,createdAt:oldCreated,now})).rejects.toThrow(/expired/);
    resetCatalogFreshnessForTests();

    redisState.get.mockRejectedValueOnce(new Error("redis timeout"));
    await expect(resolveCatalogVerifiedAt({snapshot,createdAt:oldCreated,now})).rejects.toThrow(/unavailable/);
  });

  it("verifies schema v2 readable freshness receipts and Lua guard exports for active and inactive slots",async()=>{
    const created="2026-12-01T00:00:00.000Z";
    const verifiedMs=Date.parse("2026-12-10T00:00:00.000Z");
    const now=Date.parse("2026-12-12T00:00:00.000Z");
    const digest="e".repeat(64);
    const {json,ttlMs}=encodeReadableCatalogFreshness({snapshot,digest,createdAt:created,verifiedAt:verifiedMs,now});
    expect(ttlMs).toBe(MAX_CATALOG_FRESHNESS_MS-(now-verifiedMs));
    expect(parseReadableCatalogFreshness(json,{snapshot,digest,createdAt:created,now})).toBe(verifiedMs);

    redisState.get.mockResolvedValueOnce(json);
    expect(await resolveReadableCatalogVerifiedAt({snapshot,digest,createdAt:created,now})).toBe(verifiedMs);

    expect(RENEW_READABLE_CATALOG_LUA).toContain("if current~=ARGV[1] then return 0 end");
    expect(RENEW_INACTIVE_READABLE_CATALOG_LUA).toContain("if current==ARGV[1] or current~=ARGV[3] then return 0 end");
    expect(RENEW_INACTIVE_READABLE_CATALOG_LUA).not.toContain("redis.call('SET',KEYS[1]");
  });
});
