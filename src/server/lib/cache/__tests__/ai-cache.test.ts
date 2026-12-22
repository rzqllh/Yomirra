import { describe, expect, it } from "vitest";
import {
  CacheManager,
  MemoryAiCacheStore,
} from "../cache-manager";
import {
  buildCacheKey,
  buildHiatusCatchupKey,
  hashCacheKey,
  normalizeQuery,
  sanitizePrompt,
  stripPii,
} from "../normalizer";
import { AI_TASK_POLICIES, resolveTtlSeconds } from "../ttl-policy";
import { AI_CACHE_ENTRIES_SCHEMA_SQL, AI_CACHE_TABLE_NAME } from "../ai-cache-schema.mjs";

describe("normalizer", () => {
  it("normalizes query casing, unicode, punctuation, and whitespace deterministically", () => {
    expect(normalizeQuery("  Ｓｏｌｏ  Leveling!!!  ")).toBe("solo leveling");
    expect(normalizeQuery("Re:Zero — Starting Life")).toBe("re zero starting life");
    expect(normalizeQuery("ＡＢＣ")).toBe("abc");
  });

  it("truncates hashes to 32 lowercase hex chars", () => {
    const hash = hashCacheKey("solo leveling");
    expect(hash).toMatch(/^[0-9a-f]{32}$/);
    expect(hash).toBe(hashCacheKey("solo leveling"));
    expect(hash).not.toBe(hashCacheKey("solo leveling 2"));
  });

  it("builds versioned namespaced keys and sorts set-based inputs", () => {
    const a = buildCacheKey("dna_blender", { chips: ["Slow Burn", "Action", "slow burn"] });
    const b = buildCacheKey("dna_blender", { chips: ["action", "slow-burn", "slow burn"] });
    expect(a).toMatch(/^v1:dna:[0-9a-f]{32}$/);
    expect(a).toBe(b);

    const vibe = buildCacheKey("vibe_search", "Horor Psikologis!");
    expect(vibe).toMatch(/^v1:vibe:[0-9a-f]{32}$/);
    expect(vibe).toBe(buildCacheKey("vibe_search", "  horor   psikologis "));
  });

  it("builds hiatus catch-up keys by chapter bucket of 10", () => {
    expect(buildHiatusCatchupKey("series-abc", 37)).toBe("v2:catchup:series-abc:b30");
    expect(buildHiatusCatchupKey("series-abc", 31)).toBe("v2:catchup:series-abc:b30");
    expect(buildHiatusCatchupKey("series-abc", 40)).toBe("v2:catchup:series-abc:b40");
    expect(buildHiatusCatchupKey("series-abc", 0)).toBe("v2:catchup:series-abc:b0");
  });

  it("strips PII and bounds sanitized prompts", () => {
    expect(stripPii("contact user@example.com or +62 812-3456-7890")).not.toContain("user@example.com");
    expect(stripPii("contact user@example.com")).not.toContain("812");
    expect(stripPii("Bearer abcdefghijklmnop")).toBe("Bearer [redacted]");
    expect(sanitizePrompt("a".repeat(500), 300)).toHaveLength(300);
    expect(sanitizePrompt("   ", 300)).toBe("");
  });
});

describe("ttl-policy", () => {
  it("maps task types to architecture TTLs, timeouts, and key prefixes", () => {
    expect(resolveTtlSeconds("vibe_search")).toBe(7 * 24 * 60 * 60);
    expect(resolveTtlSeconds("alias_rescue")).toBe(90 * 24 * 60 * 60);
    expect(resolveTtlSeconds("plot_detective")).toBe(30 * 24 * 60 * 60);
    expect(resolveTtlSeconds("folder_autosuggest")).toBe(24 * 60 * 60);
    expect(resolveTtlSeconds("backlog_picker")).toBe(6 * 60 * 60);
    expect(resolveTtlSeconds("hiatus_catchup")).toBe(90 * 24 * 60 * 60);
    expect(AI_TASK_POLICIES.vibe_search.timeoutMs).toBe(15_000);
    expect(AI_TASK_POLICIES.alias_rescue.timeoutMs).toBe(15_000);
    expect(AI_TASK_POLICIES.plot_detective.timeoutMs).toBe(25_000);
    expect(AI_TASK_POLICIES.folder_autosuggest.timeoutMs).toBe(25_000);
    expect(AI_TASK_POLICIES.metadata_enrichment.timeoutMs).toBe(20_000);
    expect(AI_TASK_POLICIES.micro_shelves.timeoutMs).toBe(30_000);
    expect(AI_TASK_POLICIES.metadata_enrichment.mode).toBe("background");
    expect(AI_TASK_POLICIES.micro_shelves.mode).toBe("background");
    expect(AI_TASK_POLICIES.arc_dividers.mode).toBe("background");
    expect(AI_TASK_POLICIES.term_glossary.keyPrefix).toBe("v1:glossary");
  });
});

describe("CacheManager", () => {
  function clock(start = 1_800_000_000_000) {
    let value = start;
    return {
      now: () => value,
      advance: (ms: number) => {
        value += ms;
      },
    };
  }

  it("serves from L1 and falls back to L2 after L1 is cleared", async () => {
    const time = clock();
    const store = new MemoryAiCacheStore({ now: time.now });
    const cache = new CacheManager({ store, now: time.now });
    const parse = (value: unknown) =>
      value && typeof value === "object" ? (value as { n: number }) : null;

    await cache.set("v1:vibe:abc", "vibe_search", { n: 1 }, 60, "gemini-3.5-flash-lite");
    expect(await cache.get("v1:vibe:abc", parse)).toEqual({ n: 1 });

    cache.clearL1();
    expect(await cache.get("v1:vibe:abc", parse)).toEqual({ n: 1 });
  });

  it("expires L1 and L2 entries by TTL", async () => {
    const time = clock();
    const store = new MemoryAiCacheStore({ now: time.now });
    const cache = new CacheManager({ store, now: time.now, l1TtlMs: 1000 });

    await cache.set("v1:vibe:ttl", "vibe_search", { ok: 1 }, 10, "model");
    time.advance(1001);
    expect(await cache.get("v1:vibe:ttl")).toEqual({ ok: 1 });

    time.advance(10_000);
    expect(await cache.get("v1:vibe:ttl")).toBeNull();
    expect(store.size()).toBe(0);
  });

  it("evicts least-recently-used L1 entries above the cap", async () => {
    const time = clock();
    const store = new MemoryAiCacheStore({ now: time.now });
    const cache = new CacheManager({
      store,
      now: time.now,
      l1MaxEntries: 2,
    });

    await cache.set("k1", "vibe_search", { v: 1 }, 60);
    await cache.set("k2", "vibe_search", { v: 2 }, 60);
    expect(await cache.get("k1")).toEqual({ v: 1 });
    await cache.set("k3", "vibe_search", { v: 3 }, 60);

    // k2 was least recently used, so it is no longer in L1 but still readable from L2.
    expect(await cache.get("k2")).toEqual({ v: 2 });
    expect(store.size()).toBe(3);
  });

  it("treats malformed cached payloads as misses and deletes them", async () => {
    const time = clock();
    const store = new MemoryAiCacheStore({ now: time.now });
    const cache = new CacheManager({ store, now: time.now });

    await cache.set("bad", "alias_rescue", { bogus: true }, 60);
    cache.clearL1();
    const parsed = await cache.get("bad", () => null);
    expect(parsed).toBeNull();
    expect(store.size()).toBe(0);
  });
});

describe("ai_cache_entries schema", () => {
  it("defines the table and expiry index in the repo SQLite/Turso DDL dialect", () => {
    expect(AI_CACHE_TABLE_NAME).toBe("ai_cache_entries");
    expect(AI_CACHE_ENTRIES_SCHEMA_SQL).toContain("CREATE TABLE IF NOT EXISTS ai_cache_entries");
    expect(AI_CACHE_ENTRIES_SCHEMA_SQL).toContain("cache_key TEXT PRIMARY KEY");
    expect(AI_CACHE_ENTRIES_SCHEMA_SQL).toContain("task_type TEXT NOT NULL");
    expect(AI_CACHE_ENTRIES_SCHEMA_SQL).toContain("payload TEXT NOT NULL");
    expect(AI_CACHE_ENTRIES_SCHEMA_SQL).toContain("model_used TEXT NOT NULL");
    expect(AI_CACHE_ENTRIES_SCHEMA_SQL).toContain("hit_count INTEGER NOT NULL DEFAULT 1");
    expect(AI_CACHE_ENTRIES_SCHEMA_SQL).toContain("expires_at TEXT NOT NULL");
    expect(AI_CACHE_ENTRIES_SCHEMA_SQL).toContain("CREATE INDEX IF NOT EXISTS idx_ai_cache_expires");
  });
});
