import { getSourceMetadata } from "@/shared/sources/source-registry";
import type { SourceErrorCode, SourceHealthStage } from "@/shared/sources/source-types";
import type { SourceHealthSnapshot } from "@/server/lib/sources/health/types";
import type { ReportType, UserReportPayload } from "@/shared/types/report";

export type SourceMetadataMap = ReadonlyMap<string, { isNsfw?: boolean }>;

export function sourceDisplayName(sourceId: string): string {
  return getSourceMetadata(sourceId)?.name || sourceId;
}

export function isSourceNsfw(
  sourceId: string,
  metadataById?: SourceMetadataMap,
): boolean {
  const fromMap = metadataById?.get(sourceId.toLowerCase().trim());
  if (fromMap && typeof fromMap.isNsfw === "boolean") {
    return fromMap.isNsfw;
  }
  return Boolean(getSourceMetadata(sourceId)?.isNsfw);
}

export function sourceDisplayLabel(
  sourceId: string,
  metadataById?: SourceMetadataMap,
): string {
  const name = sourceDisplayName(sourceId);
  return isSourceNsfw(sourceId, metadataById) ? `${name} [NSFW]` : name;
}

export function isNotConfiguredSnapshot(
  snapshot: Pick<SourceHealthSnapshot, "status" | "lastFailureCode"> | null | undefined,
): boolean {
  return snapshot?.status === "UNKNOWN" && snapshot.lastFailureCode === "NOT_CONFIGURED";
}

export function sortEntriesSfwFirst<T>(
  entries: readonly [string, T][],
  metadataById?: SourceMetadataMap,
): [string, T][] {
  return [...entries].sort(
    ([a], [b]) => Number(isSourceNsfw(a, metadataById)) - Number(isSourceNsfw(b, metadataById)),
  );
}

export function formatProbeCoverageSummary(
  entries: readonly [string, SourceHealthSnapshot][],
  healthy: readonly [string, SourceHealthSnapshot][],
  readerEvidenceCount: number,
  expectedTotalCount: number,
  metadataById?: SourceMetadataMap,
): string {
  if (readerEvidenceCount > 0) {
    return `Referensi halaman terverifikasi: ${readerEvidenceCount}/${expectedTotalCount} source. Probe katalog bukan uji baca lengkap.`;
  }
  const configured = entries.filter(([, snapshot]) => !isNotConfiguredSnapshot(snapshot));
  if (!configured.length) {
    return "Probe katalog (ringan): belum ada source terkonfigurasi · uji baca via /recheck <id>";
  }
  const sfwTotal = configured.filter(([id]) => !isSourceNsfw(id, metadataById)).length;
  const nsfwTotal = configured.filter(([id]) => isSourceNsfw(id, metadataById)).length;
  const sfwHealthy = healthy.filter(([id]) => !isSourceNsfw(id, metadataById)).length;
  const nsfwHealthy = healthy.filter(([id]) => isSourceNsfw(id, metadataById)).length;

  const segments: string[] = [];
  if (sfwTotal > 0) segments.push(`${sfwHealthy}/${sfwTotal} SFW`);
  if (nsfwTotal > 0) segments.push(`${nsfwHealthy}/${nsfwTotal} NSFW`);
  return `Probe katalog (ringan): ${segments.join(" · ")} normal · uji baca via /recheck <id>`;
}

export function formatLatency(latencyMs: number): string {
  if (!Number.isFinite(latencyMs) || latencyMs <= 0) return "belum terukur";
  return latencyMs >= 1000
    ? `${(latencyMs / 1000).toFixed(1)}s`
    : `${Math.round(latencyMs)}ms`;
}

export function formatWibTime(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "-";

  return new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date) + " WIB";
}

export function formatWibDate(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "-";

  return new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(date);
}

export function formatWibDateTime(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return `${formatWibDate(date)} · ${formatWibTime(date)}`;
}

export function formatProbeAge(timestamp: string, now: Date): string {
  const parsed = Date.parse(timestamp);
  if (!Number.isFinite(parsed)) return "belum diketahui";
  const ms = Math.max(0, now.getTime() - parsed);
  const totalMinutes = Math.floor(ms / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours > 0 ? `${hours}j ${minutes}m lalu` : `${minutes}m lalu`;
}

export function getOpsCommitShort(): string {
  const sha =
    process.env.VERCEL_GIT_COMMIT_SHA ||
    process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA ||
    process.env.GITHUB_SHA ||
    "";
  return /^[a-f0-9]{7,40}$/i.test(sha.trim()) ? sha.trim().slice(0, 7) : "local";
}

export type UpstreamPolicyCategory =
  | "outage"
  | "blocked"
  | "route_changed"
  | "not_configured"
  | "other";

/** Classifies upstream failure policy without suggesting challenge bypass or retry spam. */
export function classifyUpstreamPolicy(
  code?: SourceErrorCode,
  httpStatus?: number,
): UpstreamPolicyCategory {
  if (code === "NOT_CONFIGURED" || code === "SOURCE_DISABLED") return "not_configured";
  if (code === "UPSTREAM_BLOCKED" || code === "RATE_LIMITED" || httpStatus === 401 || httpStatus === 403 || httpStatus === 429) {
    return "blocked";
  }
  if (code === "SOURCE_DOWN" || (typeof httpStatus === "number" && httpStatus >= 500 && httpStatus <= 599)) {
    return "outage";
  }
  if (code === "ROUTE_CHANGED" || code === "DOMAIN_CHANGED") return "route_changed";
  return "other";
}

export function stageDisplayLabel(stage?: SourceHealthStage): string {
  switch (stage) {
    case "transport":
      return "transport";
    case "health_sample":
      return "health_sample";
    case "popular":
      return "popular";
    case "search":
      return "search";
    case "detail":
      return "detail";
    case "chapters":
      return "chapters";
    case "pages":
      return "pages";
    case "cdn":
      return "cdn";
    default:
      return "source";
  }
}

export function impactForStage(stage?: SourceHealthStage): string {
  switch (stage) {
    case "transport":
      return "Sumber tidak bisa dihubungi.";
    case "health_sample":
    case "popular":
      return "Daftar katalog populer gagal dimuat.";
    case "search":
      return "Pencarian dari sumber ini bisa gagal.";
    case "detail":
      return "Detail komik bisa gagal dimuat.";
    case "chapters":
      return "Daftar chapter tidak bisa dimuat.";
    case "pages":
      return "Halaman chapter tidak bisa dimuat.";
    case "cdn":
      return "Gambar komik bisa gagal dimuat.";
    default:
      return "Sebagian fungsi sumber bisa terganggu.";
  }
}

export function failureGuidance(
  code: SourceErrorCode | undefined,
  stage?: SourceHealthStage
): { cause: string; action: string } {
  switch (code) {
    case "DOMAIN_CHANGED":
      return {
        cause: "Domain sumber kemungkinan berpindah.",
        action: "Cek domain aktif lalu perbarui konfigurasi source.",
      };
    case "ROUTE_CHANGED":
      return {
        cause: "Endpoint atau path source kemungkinan berubah.",
        action: `Cek route adapter${stage ? ` pada stage ${stage}` : ""}.`,
      };
    case "PARSER_BROKEN":
      return {
        cause: "Struktur halaman kemungkinan berubah dan parser tidak lagi cocok.",
        action: `Cek parser${stage ? ` ${stage}` : ""} pada adapter source.`,
      };
    case "SCHEMA_CHANGED":
      return {
        cause: "Bentuk respons API kemungkinan berubah.",
        action: `Cek schema dan normalizer${stage ? ` untuk stage ${stage}` : ""}.`,
      };
    case "DECRYPT_FAILURE":
      return {
        cause: "Proses decrypt atau ekstraksi key gagal.",
        action: "Cek decryptor dan alur ekstraksi key.",
      };
    case "RATE_LIMITED":
      return {
        cause: "Source sedang membatasi jumlah request.",
        action: "Tunda permintaan otomatis; jangan retry berulang.",
      };
    case "UPSTREAM_TIMEOUT":
      return {
        cause: "Server source merespons terlalu lambat atau sedang tidak stabil.",
        action: "Pantau pada jadwal cron berikutnya.",
      };
    case "UPSTREAM_BLOCKED":
      return {
        cause: "Request ditolak proteksi upstream (403/challenge).",
        action: "Parkir sebagai akses terbatas; jangan bypass atau retry spam.",
      };
    case "IMAGE_CDN_FAILURE":
      return {
        cause: "CDN atau host gambar tidak merespons dengan benar.",
        action: "Cek host gambar, referer, dan jalur proxy image.",
      };
    case "SOURCE_DOWN":
      return {
        cause: "Server atau SSL origin source sedang bermasalah.",
        action: "Tandai outage upstream; pantau sampai server pulih.",
      };
    case "NOT_CONFIGURED":
      return {
        cause: "Kredensial opsional untuk sumber terbatas belum disetel di runtime.",
        action: "Setel kredensial sumber bila diperlukan; abaikan jika sengaja nonaktif.",
      };
    default:
      return {
        cause: "Penyebab belum bisa dipastikan dari health probe.",
        action: "Tunggu jadwal probe berikutnya atau cek log stage terkait.",
      };
  }
}

export function statusIcon(status: string): string {
  if (status === "HEALTHY") return "🟢";
  if (status === "DEGRADED" || status === "RATE_LIMITED") return "🟠";
  if (status === "UNKNOWN") return "⚪";
  return "🔴";
}
export function formatUserReport(payload: UserReportPayload): string {
  const issueLabel: Record<ReportType, string> = {
    chapter_error: "Chapter bermasalah",
    source_broken: "Source tidak bisa dipakai",
    image_broken: "Gambar tidak tampil",
    other: payload.category || "Lainnya",
  };

  const baseLabel = issueLabel[payload.type] || payload.category || "Laporan umum";
  const problemDescription =
    payload.category && payload.category !== baseLabel
      ? `${baseLabel} (${payload.category})`
      : baseLabel;

  let text = "🟡 *Laporan pengguna*\n\n";
  text += `*Masalah*\n${problemDescription}\n`;

  if (
    payload.sourceId ||
    payload.mangaTitle ||
    payload.chapterTitle ||
    typeof payload.pageIndex === "number"
  ) {
    text += "\n*Lokasi*\n";
    if (payload.mangaTitle) text += `Komik: ${payload.mangaTitle}\n`;
    if (payload.chapterTitle) text += `${payload.chapterTitle}\n`;
    if (typeof payload.pageIndex === "number") text += `Halaman ${payload.pageIndex + 1}\n`;
    if (payload.sourceId) text += `Source: ${sourceDisplayName(payload.sourceId)} (\`${payload.sourceId}\`)\n`;
  }

  if (payload.detail?.trim()) {
    text += `\n*Catatan*\n"${payload.detail.trim()}"\n`;
  }

  text += "\n*Langkah*\n";
  if (payload.sourceId) {
    text += `/recheck ${payload.sourceId}\n`;
  } else {
    text += "Cek laporan di aplikasi.\n";
  }

  if (payload.sourceId && payload.mangaId && payload.chapterId) {
    const appUrl = (process.env.NEXT_PUBLIC_APP_URL || "https://www.yomirra.web.id").replace(/\/+$/, "");
    const readerUrl = `${appUrl}/manga/${encodeURIComponent(payload.sourceId)}/${encodeURIComponent(payload.mangaId)}/read/${encodeURIComponent(payload.chapterId)}`;
    text += `Tinjau di Reader: ${readerUrl}\n`;
  }

  if (payload.mangaId || payload.chapterId) {
    text += "\n*Teknis*\n";
    if (payload.mangaId) text += `Manga ID: \`${payload.mangaId}\`\n`;
    if (payload.chapterId) text += `Chapter ID: \`${payload.chapterId}\`\n`;
  }

  return text.trim();
}
