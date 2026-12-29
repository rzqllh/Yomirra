import { describe, expect, it, vi } from "vitest";
import type { SourceHealthSnapshot } from "@/server/lib/sources/health/types";

const mockSnapshots = vi.hoisted(() => ({ current: {} as Record<string, SourceHealthSnapshot> }));

vi.mock("@/server/lib/sources/runtime-sources", () => ({
  getRuntimeSources: vi.fn(async () => [
    { id: "shinigami", name: "Shinigami", isEnabled: true, isInstalled: true, isNsfw: false },
    { id: "kiryuu", name: "Kiryuu", isEnabled: true, isInstalled: true, isNsfw: false },
    { id: "asurascans", name: "Asura Scans", isEnabled: true, isInstalled: true, isNsfw: false },
    { id: "westmanga", name: "WestManga", isEnabled: true, isInstalled: true, isNsfw: false },
    { id: "komiku", name: "Komiku", isEnabled: true, isInstalled: true, isNsfw: false },
    { id: "komikindo", name: "Komikindo", isEnabled: true, isInstalled: true, isNsfw: false },
    { id: "mangadex", name: "MangaDex", isEnabled: true, isInstalled: true, isNsfw: false },
    { id: "komiku-ii", name: "Komiku II", isEnabled: true, isInstalled: true, isNsfw: false },
    { id: "komiknesia", name: "KomikNesia", isEnabled: true, isInstalled: true, isNsfw: false },
    { id: "doujindesu", name: "Doujindesu", isEnabled: true, isInstalled: true, isNsfw: true },
  ]),
}));

vi.mock("@/server/lib/sources/health/health-store", () => ({
  sourceHealthStore: {
    getAllSnapshots: vi.fn(async () => mockSnapshots.current),
  },
}));

vi.mock("../ops-stack-state", () => ({
  collectOpsStackState: vi.fn(async () => ({
    redisAvailable: true,
    catalog: {
      mode: "active",
      configured: true,
      dualOrigin: true,
      pointerEnabled: true,
      primaryNamespace: "a",
      standbyNamespace: "b",
      primarySnapshotShort: "ba692034",
      standbySnapshotShort: "1e5e56e2",
      activePointerState: "slot-a",
      pinnedSnapshotShort: null,
      admissionUsed: 23,
      admissionCap: 1000,
    },
    ai: {
      enabled: false,
      provider: "local-e5",
      modelId: "Xenova/multilingual-e5-small",
      neuronsUsed: 0,
      dailyBudget: 8000,
      freeCap: 10000,
      circuitState: "normal",
      circuitReason: null,
      circuitRemainingSec: 0,
    },
    optionalLegacy: [],
  })),
}));

import { buildOperationsOverview } from "../operations-overview";

const NOW = new Date("2026-12-28T10:00:00.000Z"); // 17:00 WIB
const FRESH_2H = "2026-12-28T08:00:00.000Z";
const STALE_15H = "2026-12-27T18:55:00.000Z";

function snap(sourceId: string, overrides: Partial<SourceHealthSnapshot> = {}): SourceHealthSnapshot {
  return {
    sourceId,
    status: "HEALTHY",
    stage: "popular",
    latencyMs: 320,
    resolvedHost: `${sourceId}.example.test`,
    lastCheckedAt: FRESH_2H,
    lastSuccessAt: FRESH_2H,
    lastFailureAt: null,
    consecutiveFailures: 0,
    ...overrides,
  };
}

describe("buildOperationsOverview HTML & 3-dimension diagnostics", () => {
  it("uses ops 6h+buffer freshness window instead of 15m listing TTL and separates 3 dimensions", async () => {
    mockSnapshots.current = {
      shinigami: snap("shinigami", { lastReaderImageDecodedAt: FRESH_2H, stage: "pages", metadata: { probeType: "deep", sampleChapterId: "c1", sampleMangaId: "m1", imageDecoded: true } }),
      asurascans: snap("asurascans"), // catalog healthy only — NOT reader verified
      kiryuu: snap("kiryuu", { status: "BROKEN", stage: "popular", lastFailureCode: "UPSTREAM_BLOCKED", lastFailureHttpStatus: 403 }),
      westmanga: snap("westmanga", { status: "BROKEN", stage: "popular", lastFailureCode: "UPSTREAM_BLOCKED", lastFailureHttpStatus: 403 }),
      komiku: snap("komiku", { status: "BROKEN", stage: "popular", lastFailureCode: "UPSTREAM_BLOCKED", lastFailureHttpStatus: 403 }),
      komikindo: snap("komikindo", { status: "BROKEN", stage: "popular", lastFailureCode: "ROUTE_CHANGED", lastFailureHttpStatus: 404 }),
      komiknesia: snap("komiknesia", { status: "BROKEN", stage: "popular", lastFailureCode: "SOURCE_DOWN", lastFailureHttpStatus: 525 }),
      mangadex: snap("mangadex", { status: "UNKNOWN", lastCheckedAt: STALE_15H }),
      "komiku-ii": snap("komiku-ii", { lastCheckedAt: STALE_15H }),
      doujindesu: snap("doujindesu", { status: "UNKNOWN", lastFailureCode: "NOT_CONFIGURED" }),
    };

    const { text, hasStale } = await buildOperationsOverview(NOW);
    expect(hasStale).toBe(true);
    expect(text).toContain("<b>Yomirra · Status</b>");
    expect(text).toContain("WIB");
    expect(text).toContain("Freshness:");
    expect(text).toContain("Katalog:");
    expect(text).toContain("Reader:");
    expect(text).toContain("<b>Normal");
    expect(text).toContain("<b>Perlu Perhatian");
    expect(text).toContain("<b>Akses Terbatas");
    expect(text).toContain("<b>Belum Terverifikasi");
    expect(text).toContain("Route berubah");
    expect(text).not.toContain("Komikindo · popular · Belum terverifikasi");
    expect(text).toContain("HTTP 525");
    expect(text).toContain("<blockquote expandable>");
    // 2h-old healthy listing is fresh for ops 6h+2h window, NOT counted as reader decoded
    expect(text).toContain("Asura Scans · katalog saja");
    expect(text).toContain("Shinigami · gambar terdekode");
  });

  it("does not treat stale snapshots as active outages when cron was missed", async () => {
    mockSnapshots.current = {
      shinigami: snap("shinigami", { lastCheckedAt: STALE_15H }),
      komikindo: snap("komikindo", { status: "BROKEN", lastFailureCode: "ROUTE_CHANGED", lastFailureHttpStatus: 404, lastCheckedAt: STALE_15H }),
    };

    const { text, hasStale } = await buildOperationsOverview(NOW);
    expect(hasStale).toBe(true);
    expect(text).not.toContain("<b>Perlu Perhatian");
    expect(text).toContain("<b>Belum Terverifikasi");
    expect(text).toContain("kedaluwarsa");
  });

  it("labels all healthy catalog-only sources without claiming reader is verified", async () => {
    mockSnapshots.current = Object.fromEntries(
      ["shinigami", "kiryuu", "asurascans", "westmanga", "komiku", "komikindo", "mangadex", "komiku-ii", "komiknesia"].map((id) => [id, snap(id)]),
    );
    mockSnapshots.current.doujindesu = snap("doujindesu", { status: "UNKNOWN", lastFailureCode: "NOT_CONFIGURED" });

    const { text, hasStale } = await buildOperationsOverview(NOW);
    expect(hasStale).toBe(false);
    expect(text).toContain("Reader: <b>0/9</b> terverifikasi");
    expect(text).toContain("Katalog: <b>9/9</b> tersedia");
  });
});
