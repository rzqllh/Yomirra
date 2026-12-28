import { describe, expect, it } from "vitest";
import { formatDailyDigest } from "../daily-digest";
import type {
  SourceHealthSnapshot,
  SourceHealthStatus,
} from "@/server/lib/sources/health/types";

const NOW = new Date("2026-11-22T03:00:00.000Z");
const FRESH = "2026-11-22T02:00:00.000Z";

function snapshot(
  sourceId: string,
  status: SourceHealthStatus = "HEALTHY",
  lastCheckedAt = FRESH,
  latencyMs = 200
): SourceHealthSnapshot {
  return {
    sourceId,
    status,
    stage: "popular",
    lastCheckedAt,
    latencyMs,
    resolvedHost: "example.test",
    lastSuccessAt: status === "HEALTHY" ? lastCheckedAt : null,
    lastFailureAt: status === "HEALTHY" ? null : lastCheckedAt,
    consecutiveFailures: status === "HEALTHY" ? 0 : 1,
  };
}

describe("formatDailyDigest source accuracy (HTML & 3 dimensions)", () => {
  it("does not claim no active incidents when all observations are missing", () => {
    const message = formatDailyDigest(["shinigami", "komikindo"], {}, NOW);
    expect(message).toContain("<b>Yomirra · Ringkasan Harian</b>");
    expect(message).toContain("Freshness: <b>0/2</b> segar · 2 unknown");
    expect(message).toContain("Katalog: <b>0/2</b> tersedia");
    expect(message).toContain("Reader: <b>0/2</b> terdekode");
    expect(message).toContain("Status keseluruhan belum dapat dipastikan");
    expect(message).toContain("Belum ada latency terbaru yang terukur");
    expect(message).not.toContain("Tidak ada gangguan aktif");
  });

  it("counts only active source IDs, regardless of stale or unrelated snapshots", () => {
    const message = formatDailyDigest(
      ["shinigami", "komikindo", "westmanga", "SHINIGAMI"],
      {
        shinigami: snapshot("shinigami"),
        komikindo: snapshot("komikindo", "BROKEN", FRESH, 850),
        westmanga: snapshot("westmanga", "HEALTHY", "2026-11-20T02:00:00.000Z"),
        disabled: snapshot("disabled"),
      },
      NOW
    );
    expect(message).toContain("Katalog: <b>1/3</b> tersedia");
    expect(message).toContain("<b>Perlu Perhatian (1)</b>");
    expect(message).toContain("<b>Belum Terverifikasi (1)</b>");
    expect(message).toContain("1 kedaluwarsa (&gt;12j)");
    expect(message).not.toContain("4/4");
  });

  it("lists all outstanding sources and keeps expired evidence distinct from missing evidence", () => {
    const message = formatDailyDigest(["komikindo", "westmanga", "komiku", "shinigami"], {
      komikindo: { ...snapshot("komikindo", "BROKEN"), lastFailureCode: "ROUTE_CHANGED", lastFailureHttpStatus: 404 },
      westmanga: snapshot("westmanga", "HEALTHY", "2026-11-20T02:00:00.000Z"),
      shinigami: snapshot("shinigami"),
    }, NOW);
    expect(message).toContain("Kedaluwarsa (&gt;12 jam): WestManga");
    expect(message).toContain("HTTP 404");
    expect(message).toContain("Belum terukur: Komiku");
    expect(message).toContain("1 source perlu dicek");
    expect(message).toContain("2 source menunggu jadwal probe terbaru");
  });

  it("separates restricted (blocked) sources from attention outages without retry spam guidance", () => {
    const message = formatDailyDigest(["komiknesia", "westmanga", "komiku"], {
      komiknesia: { ...snapshot("komiknesia", "BROKEN"), lastFailureCode: "SOURCE_DOWN", lastFailureHttpStatus: 525 },
      westmanga: { ...snapshot("westmanga", "BROKEN"), lastFailureCode: "UPSTREAM_BLOCKED", lastFailureHttpStatus: 403 },
      komiku: { ...snapshot("komiku", "BROKEN"), lastFailureCode: "UPSTREAM_BLOCKED", lastFailureHttpStatus: 403 },
    }, NOW);
    expect(message).toContain("<b>Perlu Perhatian (1)</b>");
    expect(message).toContain("<b>Akses Terbatas (2)</b>");
    expect(message).toContain("jangan bypass atau retry spam");
    expect(message).toContain("HTTP 525");
  });

  it("treats UNKNOWN and future-dated samples as unmeasured", () => {
    const message = formatDailyDigest(
      ["shinigami", "komikindo"],
      {
        shinigami: snapshot("shinigami", "UNKNOWN"),
        komikindo: snapshot("komikindo", "HEALTHY", "2026-11-23T00:00:00.000Z"),
      },
      NOW
    );
    expect(message).toContain("Freshness: <b>0/2</b> segar · 2 unknown");
    expect(message).toContain("Katalog: <b>0/2</b> tersedia");
    expect(message).not.toContain("kedaluwarsa (&gt;12j)");
    expect(message).not.toContain("Tidak ada gangguan aktif");
  });

  it("reports no active incidents only when every source has fresh healthy data", () => {
    const message = formatDailyDigest(
      ["shinigami", "komikindo"],
      {
        shinigami: snapshot("shinigami"),
        komikindo: snapshot("komikindo", "HEALTHY", FRESH, 400),
      },
      NOW
    );
    expect(message).toContain("Katalog: <b>2/2</b> tersedia");
    expect(message).toContain("Reader: <b>0/2</b> terdekode");
    expect(message).toContain("Tidak ada gangguan aktif pada pemeriksaan terbaru");
    expect(message).not.toContain("Belum Terverifikasi");
  });

  it("reports reader evidence separately from successful catalogue probes", () => {
    const message = formatDailyDigest(["shinigami", "mangadex"], {
      shinigami: { ...snapshot("shinigami"), metadata: { probeType: "lightweight" } },
      mangadex: { ...snapshot("mangadex"), stage: "pages", metadata: { probeType: "deep", sampleChapterId: "fixture" } },
    }, NOW);
    expect(message).toContain("Katalog: <b>2/2</b> tersedia");
    expect(message).toContain("Reader: <b>0/2</b> terdekode · 1 ref halaman");
  });

  it("handles an empty active source registry without claiming full health", () => {
    const message = formatDailyDigest([], { shinigami: snapshot("shinigami") }, NOW);
    expect(message).toContain("Katalog: <b>0/0</b> tersedia");
    expect(message).toContain("Belum ada source aktif yang terdaftar");
    expect(message).not.toContain("Tidak ada gangguan aktif");
  });
});
