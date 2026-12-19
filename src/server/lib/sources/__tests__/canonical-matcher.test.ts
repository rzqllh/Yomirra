import { afterEach, describe, expect, it } from "vitest";
import { MockGeminiGateway, type MockGeminiGatewayOptions } from "@/server/lib/ai/gemini-gateway";
import { CacheManager, MemoryAiCacheStore } from "@/server/lib/cache/cache-manager";
import {
  CANONICAL_MATCH_THRESHOLDS,
  assessCanonicalMatch,
  attachCanonicalMirrorsToDetail,
  resolveCanonicalCandidate,
  resolveCanonicalMirrors,
  verifyCanonicalCollision,
  type CanonicalMatchCandidate,
  type CanonicalMatchTarget,
} from "../canonical-matcher";
import { MemoryCanonicalStore, setCanonicalStoreForTesting } from "../canonical-store";

const NOW = 1_800_000_000_000;

function createVerificationGateway(options: MockGeminiGatewayOptions = {}) {
  const store = new MemoryAiCacheStore({ now: () => NOW });
  const cacheManager = new CacheManager({ store, now: () => NOW });
  const gateway = new MockGeminiGateway({
    ...options,
    now: () => NOW,
    cacheManager,
  });
  return { gateway, aiStore: store, cacheManager };
}

const target: CanonicalMatchTarget = {
  canonicalId: "canon:solo-leveling:abc123",
  primaryTitle: "Solo Leveling",
  altTitles: ["Na Honjaman Level Up"],
  author: "Chugong",
  coverUrl: "https://cdn.example.com/covers/solo-leveling.jpg",
  latestChapterNum: 200,
  format: "manhwa",
  status: "completed",
};

const candidate: CanonicalMatchCandidate = {
  sourceId: "shinigami",
  sourceSlug: "solo-leveling",
  title: "Solo Leveling",
  author: "Chugong",
  coverUrl: "https://cdn.example.com/covers/solo-leveling.jpg",
  latestChapterNum: 200,
  format: "manhwa",
};

afterEach(() => {
  setCanonicalStoreForTesting(null);
});

describe("canonical match assessment", () => {
  it("uses 0.9/0.75 confidence thresholds and auto-links strong duplicates as HIGH", () => {
    expect(CANONICAL_MATCH_THRESHOLDS.high).toBe(0.9);
    expect(CANONICAL_MATCH_THRESHOLDS.medium).toBe(0.75);
    const result = assessCanonicalMatch(candidate, target);
    expect(result.features).toEqual({
      titleScore: 1,
      author: "match",
      cover: "match",
      chapterCount: "match",
    });
    expect(result.confidence).toBe("HIGH");
    expect(result.score).toBeGreaterThanOrEqual(CANONICAL_MATCH_THRESHOLDS.high);
  });

  it("treats containment/subtitle titles as MEDIUM confidence", () => {
    const result = assessCanonicalMatch(
      { sourceId: "westmanga", sourceSlug: "solo-leveling-ragnarok", title: "Solo Leveling: Ragnarok" },
      target,
    );
    expect(result.features.titleScore).toBeGreaterThanOrEqual(CANONICAL_MATCH_THRESHOLDS.medium);
    expect(result.features.titleScore).toBeLessThan(CANONICAL_MATCH_THRESHOLDS.high);
    expect(result.confidence).toBe("MEDIUM");
  });

  it("demotes exact title collisions when authors conflict", () => {
    const result = assessCanonicalMatch({ ...candidate, author: "Different Author" }, target);
    expect(result.features.author).toBe("mismatch");
    expect(result.confidence).toBe("MEDIUM");
  });

  it("combines author, cover and chapter-count heuristics for near-title matches", () => {
    const result = assessCanonicalMatch(
      {
        sourceId: "komikindo",
        sourceSlug: "one-piece-alt",
        title: "One Piece",
        author: "Eiichiro Oda",
        coverUrl: "https://other.example.com/covers/one-piece.jpg",
        latestChapterNum: 1100,
      },
      {
        canonicalId: "canon:one-piece:xyz",
        primaryTitle: "One Piece Party Special Edition",
        author: "Eiichiro Oda",
        coverUrl: "https://cdn.example.com/covers/one-piece.jpg",
        latestChapterNum: 1101,
      },
    );
    expect(result.features.titleScore).toBeLessThan(CANONICAL_MATCH_THRESHOLDS.medium);
    expect(result.features.author).toBe("match");
    expect(result.features.cover).toBe("match");
    expect(result.features.chapterCount).toBe("match");
    expect(result.confidence).toBe("MEDIUM");
  });

  it("returns LOW for unrelated titles", () => {
    const result = assessCanonicalMatch(
      { sourceId: "test", sourceSlug: "berserk", title: "Berserk", author: "Kentaro Miura" },
      target,
    );
    expect(result.confidence).toBe("LOW");
    expect(result.score).toBeLessThan(CANONICAL_MATCH_THRESHOLDS.medium);
  });
});

describe("cross-source canonical resolution", () => {
  it("maps duplicate entries from two sources to the same canonicalId without AI", async () => {
    const store = new MemoryCanonicalStore();
    const { gateway } = createVerificationGateway();

    const first = await resolveCanonicalCandidate(
      {
        sourceId: "Shinigami",
        sourceSlug: "solo-leveling",
        title: "Solo Leveling",
        author: "Chugong",
        latestChapterNum: 200,
        format: "manhwa",
        status: "completed",
      },
      { store, gateway, now: () => NOW },
    );
    expect(first.decision).toBe("created");
    expect(first.canonicalId).toBeTruthy();

    const second = await resolveCanonicalCandidate(
      {
        sourceId: "komikindo",
        sourceSlug: "solo-leveling-id",
        title: "Solo Leveling",
        alternativeTitles: ["Na Honjaman Level Up"],
        author: "Chugong",
        latestChapterNum: 200,
        format: "manhwa",
        status: "completed",
      },
      { store, gateway, now: () => NOW },
    );
    expect(second.decision).toBe("matched_high_confidence");
    expect(second.canonicalId).toBe(first.canonicalId);

    const mappings = await store.listMappings(first.canonicalId ?? "");
    expect(mappings.map((mapping) => mapping.sourceId)).toEqual(["komikindo", "shinigami"]);
    expect(mappings.every((mapping) => mapping.canonicalId === first.canonicalId)).toBe(true);

    const repeated = await resolveCanonicalCandidate(
      { sourceId: "shinigami", sourceSlug: "solo-leveling", title: "Different Title" },
      { store, gateway, now: () => NOW },
    );
    expect(repeated.decision).toBe("existing_mapping");
    expect(repeated.canonicalId).toBe(first.canonicalId);
    expect(gateway.upstreamCalls).toBe(0);
  });

  it("creates a separate canonical series for LOW-confidence titles without AI", async () => {
    const store = new MemoryCanonicalStore();
    const { gateway } = createVerificationGateway();
    const first = await resolveCanonicalCandidate(
      { sourceId: "shinigami", sourceSlug: "solo-leveling", title: "Solo Leveling", author: "Chugong" },
      { store, gateway, now: () => NOW },
    );
    const low = await resolveCanonicalCandidate(
      { sourceId: "komikindo", sourceSlug: "berserk", title: "Berserk", author: "Kentaro Miura" },
      { store, gateway, now: () => NOW },
    );
    expect(low.decision).toBe("created");
    expect(low.canonicalId).not.toBe(first.canonicalId);
    expect(gateway.upstreamCalls).toBe(0);
  });

  it("escalates MEDIUM-confidence collisions to background Gemini verification", async () => {
    const store = new MemoryCanonicalStore();
    const { gateway } = createVerificationGateway();
    const original = await resolveCanonicalCandidate(
      { sourceId: "shinigami", sourceSlug: "solo-leveling", title: "Solo Leveling", author: "Chugong" },
      { store, gateway, now: () => NOW },
    );

    const pending = await resolveCanonicalCandidate(
      {
        sourceId: "westmanga",
        sourceSlug: "solo-leveling-ragnarok",
        title: "Solo Leveling: Ragnarok",
        author: "Chugong",
      },
      { store, gateway, now: () => NOW },
    );
    expect(pending.decision).toBe("verification_pending");
    expect(pending.canonicalId).toBeNull();
    expect(pending.verificationPromise).toBeDefined();
    expect(gateway.upstreamCalls).toBe(0);

    const verified = await pending.verificationPromise;
    expect(verified?.decision).toBe("matched_verified");
    expect(verified?.canonicalId).toBe(original.canonicalId);
    expect(gateway.upstreamCalls).toBe(1);
    const mirrors = await store.listMappings(original.canonicalId ?? "");
    expect(mirrors).toHaveLength(2);
  });

  it("keeps a verified-different medium collision in its own canonical series", async () => {
    const store = new MemoryCanonicalStore();
    const { gateway } = createVerificationGateway({
      response: { isSameSeries: false, confidence: 0.9, reason: "Sequel, not the same work." },
    });
    const original = await resolveCanonicalCandidate(
      { sourceId: "shinigami", sourceSlug: "solo-leveling", title: "Solo Leveling", author: "Chugong" },
      { store, gateway, now: () => NOW },
    );

    const result = await resolveCanonicalCandidate(
      {
        sourceId: "westmanga",
        sourceSlug: "solo-leveling-ragnarok",
        title: "Solo Leveling: Ragnarok",
        author: "Chugong",
      },
      { store, gateway, awaitBackgroundVerification: true, now: () => NOW },
    );
    expect(result.decision).toBe("rejected_verification");
    expect(result.canonicalId).not.toBe(original.canonicalId);
    expect(result.verification).toMatchObject({ ok: true, verified: false });
    expect(await store.listMappings(original.canonicalId ?? "")).toHaveLength(1);
    expect(await store.listMappings(result.canonicalId ?? "")).toHaveLength(1);
  });
});

describe("canonical verification AI paths", () => {
  it("returns and writes a cache miss, then hits cache with 0 upstream calls", async () => {
    const { gateway, aiStore } = createVerificationGateway();
    const input = {
      candidate,
      target,
      score: 0.8,
      gateway,
      clientId: "worker",
    };
    const first = await verifyCanonicalCollision(input);
    expect(first).toMatchObject({ ok: true, verified: true, source: "live" });
    expect(gateway.upstreamCalls).toBe(1);
    expect(aiStore.size()).toBe(1);

    const second = await verifyCanonicalCollision(input);
    expect(second).toMatchObject({ ok: true, verified: true, source: "cache" });
    expect(gateway.upstreamCalls).toBe(1);
  });

  it("silently falls back on upstream 429 and never caches the failure", async () => {
    const { gateway, aiStore } = createVerificationGateway({ failure: "429" });
    const outcome = await verifyCanonicalCollision({
      candidate,
      target,
      score: 0.8,
      gateway,
      clientId: "worker",
    });
    expect(outcome).toEqual({
      ok: false,
      verified: false,
      fallback: true,
      reason: "rate_limited",
    });
    expect(aiStore.size()).toBe(0);

    const store = new MemoryCanonicalStore();
    await resolveCanonicalCandidate(
      { sourceId: "shinigami", sourceSlug: "solo-leveling", title: "Solo Leveling", author: "Chugong" },
      { store, now: () => NOW },
    );
    const result = await resolveCanonicalCandidate(
      {
        sourceId: "westmanga",
        sourceSlug: "solo-leveling-ragnarok",
        title: "Solo Leveling: Ragnarok",
        author: "Chugong",
      },
      { store, gateway, awaitBackgroundVerification: true, now: () => NOW },
    );
    expect(result.decision).toBe("verification_unavailable");
    expect(result.canonicalId).toBeTruthy();
    expect(await store.listMappings(result.canonicalId ?? "")).toHaveLength(1);
  });

  it("rejects invalid JSON with silent fallback and no cache write", async () => {
    const { gateway, aiStore } = createVerificationGateway({ failure: "invalid_json" });
    const outcome = await verifyCanonicalCollision({
      candidate,
      target,
      score: 0.8,
      gateway,
      clientId: "worker",
    });
    expect(outcome).toEqual({
      ok: false,
      verified: false,
      fallback: true,
      reason: "invalid_output",
    });
    expect(aiStore.size()).toBe(0);
  });

  it("rejects schema-invalid responses with silent fallback and no cache write", async () => {
    const { gateway, aiStore } = createVerificationGateway({ failure: "invalid_schema" });
    const outcome = await verifyCanonicalCollision({
      candidate,
      target,
      score: 0.8,
      gateway,
      clientId: "worker",
    });
    expect(outcome).toEqual({
      ok: false,
      verified: false,
      fallback: true,
      reason: "invalid_output",
    });
    expect(aiStore.size()).toBe(0);
  });
});

describe("detail mirror exposure", () => {
  it("resolves all mapped mirrors for a canonical series and decorates detail", async () => {
    const store = new MemoryCanonicalStore();
    const { gateway } = createVerificationGateway();
    const first = await resolveCanonicalCandidate(
      { sourceId: "shinigami", sourceSlug: "solo-leveling", title: "Solo Leveling", author: "Chugong", language: "id" },
      { store, gateway, now: () => NOW },
    );
    await resolveCanonicalCandidate(
      {
        sourceId: "komikindo",
        sourceSlug: "solo-leveling-id",
        title: "Solo Leveling",
        author: "Chugong",
        language: "id",
      },
      { store, gateway, now: () => NOW },
    );

    const resolved = await resolveCanonicalMirrors("shinigami", "solo-leveling", { store });
    expect(resolved?.canonicalId).toBe(first.canonicalId);
    expect(resolved?.mirrors.map((mirror) => mirror.sourceId)).toEqual(["komikindo", "shinigami"]);

    const detail = {
      id: "solo-leveling",
      title: "Solo Leveling",
      coverUrl: "",
      description: "Synopsis",
      genres: ["Action"],
      status: "ONGOING" as const,
      contentRating: "safe" as const,
    };
    const decorated = await attachCanonicalMirrorsToDetail("shinigami", detail, { store });
    expect(decorated.canonicalId).toBe(first.canonicalId);
    expect(decorated.mirrors).toHaveLength(2);
    expect(decorated.mirrors?.[1]?.sourceSlug).toBe("solo-leveling");

    const unknown = await attachCanonicalMirrorsToDetail("unknown", detail, { store });
    expect(unknown.canonicalId).toBeUndefined();
    expect(unknown.mirrors).toBeUndefined();
  });
});
