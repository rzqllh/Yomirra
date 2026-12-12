import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fixtureTursoJwt } from "../../../../../scripts/__tests__/turso-jwt-fixture.mjs";

const SNAPSHOT_A = "a".repeat(64);
const SNAPSHOT_B = "b".repeat(64);
const PINNED_HASH = "c".repeat(64);

const mockRedisState = vi.hoisted(() => ({
  configured: true,
  commandAllowed: true,
  hasMget: true,
  store: new Map<string, string>(),
  writes: [] as string[],
  throwOnRead: false,
}));

vi.mock("@/server/lib/cache/redis", () => {
  const client = {
    get: vi.fn(async (key: string) => {
      if (mockRedisState.throwOnRead) throw new Error("redis read error");
      return mockRedisState.store.get(key) ?? null;
    }),
    mget: vi.fn(async (...keys: string[]) => {
      if (mockRedisState.throwOnRead) throw new Error("redis mget error");
      if (!mockRedisState.hasMget) {
        throw new Error("mget disabled in test");
      }
      return keys.map((key) => mockRedisState.store.get(key) ?? null);
    }),
    set: vi.fn(async (key: string) => {
      mockRedisState.writes.push(`set:${key}`);
      return "OK";
    }),
    incr: vi.fn(async (key: string) => {
      mockRedisState.writes.push(`incr:${key}`);
      return 1;
    }),
    del: vi.fn(async (key: string) => {
      mockRedisState.writes.push(`del:${key}`);
      return 1;
    }),
    expire: vi.fn(async (key: string) => {
      mockRedisState.writes.push(`expire:${key}`);
      return 1;
    }),
  };

  return {
    get isRedisConfigured() {
      return mockRedisState.configured;
    },
    isRedisCommandAllowed: () => mockRedisState.commandAllowed,
    ensureRedisReady: vi.fn(async () => true),
    get redis() {
      return mockRedisState.hasMget
        ? client
        : {
            get: client.get,
            set: client.set,
            incr: client.incr,
            del: client.del,
            expire: client.expire,
          };
    },
  };
});

import {
  collectOpsStackState,
  formatCompactStackLine,
  formatOpsStackReport,
  formatStackQuotaSection,
} from "../ops-stack-state";

describe("ops-stack-state", () => {
  const savedEnv = { ...process.env };
  const fixedNow = new Date("2026-12-07T06:00:00.000Z");

  beforeEach(() => {
    mockRedisState.configured = true;
    mockRedisState.commandAllowed = true;
    mockRedisState.hasMget = true;
    mockRedisState.throwOnRead = false;
    mockRedisState.store.clear();
    mockRedisState.writes = [];

    process.env.YOMIRRA_UNIFIED_CATALOG_MODE = "shadow";
    process.env.YOMIRRA_MANGABAKA_METADATA = "permitted";
    process.env.YOMIRRA_TURSO_FREE_CONFIRMED = "yes";
    process.env.YOMIRRA_TURSO_POINTER_ENABLED = "yes";
    process.env.YOMIRRA_TURSO_URL = "libsql://secret-primary.turso.io";
    process.env.YOMIRRA_TURSO_READ_TOKEN = fixtureTursoJwt({ a: "ro", id: "primary" });
    process.env.YOMIRRA_TURSO_WRITE_TOKEN = "SECRET_TURSO_RW_TOKEN_XYZ";
    process.env.YOMIRRA_TURSO_SNAPSHOT = SNAPSHOT_A;
    process.env.YOMIRRA_TURSO_STANDBY_URL = "libsql://secret-standby.turso.io";
    process.env.YOMIRRA_TURSO_STANDBY_READ_TOKEN = fixtureTursoJwt({ a: "ro", id: "standby" });
    process.env.YOMIRRA_TURSO_STANDBY_SNAPSHOT = SNAPSHOT_B;
    process.env.YOMIRRA_SEMANTIC_MODEL_ENABLED = "yes";
    process.env.YOMIRRA_SEMANTIC_PROVIDER = "workers-ai";
    process.env.CLOUDFLARE_ACCOUNT_ID = "SECRET_CF_ACCOUNT_ID";
    process.env.CLOUDFLARE_API_TOKEN = "SECRET_CF_API_TOKEN";
    delete process.env.YOMIRRA_GEMINI_FREE_CONFIRMED;
    delete process.env.YOMIRRA_MANGAUPDATES_METADATA;
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    vi.restoreAllMocks();
  });

  it("reports AI Discovery as inactive in shadow and without a model opt-in", async () => {
    for (const mode of ["shadow", "active"]) {
      process.env.YOMIRRA_UNIFIED_CATALOG_MODE = mode;
      if (mode === "active") delete process.env.YOMIRRA_SEMANTIC_MODEL_ENABLED;
      const state = await collectOpsStackState(fixedNow);
      expect(state.ai.enabled).toBe(false);
      expect(formatOpsStackReport(state, fixedNow)).toContain("AI Discovery: nonaktif · Profil: `@cf/baai/bge-m3` (workers-ai)");
      expect(formatCompactStackLine(state)).toContain("*AI:* nonaktif · Profil: `@cf/baai/bge-m3` (workers-ai)");
    }
  });

  it("reports AI Discovery as active in active mode with an opted-in valid provider", async () => {
    process.env.YOMIRRA_UNIFIED_CATALOG_MODE = "active";
    const state = await collectOpsStackState(fixedNow);
    expect(state.ai.enabled).toBe(true);
    expect(formatOpsStackReport(state, fixedNow)).toContain("AI Discovery: aktif · Profil: `@cf/baai/bge-m3` (workers-ai)");
    expect(formatCompactStackLine(state)).toContain("*AI:* aktif · Profil: `@cf/baai/bge-m3` (workers-ai)");
  });

  it("collects read-only stack state without leaking secrets, performing writes, or calling fetch", async () => {
    const fetchSpy = vi.spyOn(global, "fetch");

    mockRedisState.store.set("yomirra:catalog:admission:2026-12-07", "42");
    mockRedisState.store.set("yomirra:semantic:ai:neurons:2026-12-07", "2450000");
    mockRedisState.store.set(
      "yomirra:semantic:ai:circuit",
      `${fixedNow.getTime() + 90_000}|rate-limit`,
    );

    const state = await collectOpsStackState(fixedNow);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(mockRedisState.writes).toEqual([]);

    expect(state.redisAvailable).toBe(true);
    expect(state.catalog).toMatchObject({
      mode: "shadow",
      configured: true,
      dualOrigin: true,
      primarySnapshotShort: "aaaaaaaa",
      standbySnapshotShort: "bbbbbbbb",
      activePointerState: "null-default-a",
      admissionUsed: 42,
    });
    expect(state.ai).toMatchObject({
      enabled: false,
      provider: "workers-ai",
      modelId: "@cf/baai/bge-m3",
      neuronsUsed: 2.45,
      circuitState: "open",
      circuitReason: "rate-limit",
      circuitRemainingSec: 90,
    });
    expect(state.optionalLegacy).toEqual([]);

    const compact = formatCompactStackLine(state);
    const section = formatStackQuotaSection(state);
    const full = formatOpsStackReport(state, fixedNow);

    for (const rendered of [compact, section, full, JSON.stringify(state)]) {
      expect(rendered).not.toContain("SECRET_");
      expect(rendered).not.toContain(process.env.YOMIRRA_TURSO_READ_TOKEN);
      expect(rendered).not.toContain(process.env.YOMIRRA_TURSO_STANDBY_READ_TOKEN);
      expect(rendered).not.toContain("turso.io");
      expect(rendered).not.toContain(SNAPSHOT_A);
      expect(rendered).not.toContain(SNAPSHOT_B);
      expect(rendered).not.toContain("query");
      expect(rendered).not.toContain("user");
      expect(rendered).not.toContain("email");
    }

    expect(compact).toContain("Catalog `shadow` (dual-origin aaaaaaaa/bbbbbbbb · ptr `null` · adm 42/");
    expect(compact).toContain("(2.45/");
    expect(section).toContain("null (default Slot A)");
    expect(section).toContain("2.45 /");
    expect(section).toContain("Cloudflare AI");
    expect(section).not.toContain("MangaBaka API");
    expect(section).not.toContain("Gemini");
    expect(section).not.toContain("MangaUpdates API");
    expect(section).not.toContain("SQS cache bersama");
  });

  it("distinguishes slot-a, slot-b, and unknown-pinned pointers and expired circuits", async () => {
    mockRedisState.store.set("yomirra:catalog:active-snapshot:v1", SNAPSHOT_B);
    mockRedisState.store.set(
      "yomirra:semantic:ai:circuit",
      `${fixedNow.getTime() - 1000}|transient`,
    );

    const slotBState = await collectOpsStackState(fixedNow);
    expect(slotBState.catalog.activePointerState).toBe("slot-b");
    expect(slotBState.ai.circuitState).toBe("normal");
    expect(formatStackQuotaSection(slotBState)).toContain("Slot B (`bbbbbbbb`)");

    mockRedisState.store.set("yomirra:catalog:active-snapshot:v1", SNAPSHOT_A);
    const slotAState = await collectOpsStackState(fixedNow);
    expect(slotAState.catalog.activePointerState).toBe("slot-a");

    mockRedisState.store.set("yomirra:catalog:active-snapshot:v1", PINNED_HASH);
    const pinnedState = await collectOpsStackState(fixedNow);
    expect(pinnedState.catalog.activePointerState).toBe("unknown-pinned");
    expect(pinnedState.catalog.pinnedSnapshotShort).toBe("cccccccc");
  });

  it("shows legacy optional services only when enabled or nonzero usage and falls back on get-only or offline Redis", async () => {
    mockRedisState.hasMget = false;
    process.env.YOMIRRA_GEMINI_FREE_CONFIRMED = "yes";
    mockRedisState.store.set("yomirra:optional:admission:sqs:2026-12-07", "3");

    const getOnlyState = await collectOpsStackState(fixedNow);
    expect(getOnlyState.redisAvailable).toBe(true);
    expect(getOnlyState.optionalLegacy.map((item) => item.service)).toEqual(["gemini", "sqs"]);
    expect(formatStackQuotaSection(getOnlyState)).toContain("SQS cache bersama: 3/");

    mockRedisState.throwOnRead = true;
    const offlineState = await collectOpsStackState(fixedNow);
    expect(offlineState.redisAvailable).toBe(false);
    expect(offlineState.catalog.activePointerState).toBe("unverified");
    expect(offlineState.catalog.admissionUsed).toBeNull();
    expect(offlineState.ai.neuronsUsed).toBeNull();
    expect(offlineState.ai.circuitState).toBe("unverified");
  });
});
