import { hasReaderPageEvidence } from "@/server/lib/sources/health/probe-coverage";
import { describeHealthEvidence } from "@/server/lib/sources/health/health-evidence";
import { sourceHealthStore } from "@/server/lib/sources/health/health-store";
import { getRuntimeSources } from "@/server/lib/sources/runtime-sources";
import { isDiscoverySourceSystemEligible } from "@/shared/sources/discovery-source-policy";
import { collectOpsStackState, type OpsStackSnapshot } from "./ops-stack-state";
import { formatWibTime, isNotConfiguredSnapshot, sourceDisplayName } from "./message-format";

const MANDATORY_IDS = ["shinigami", "kiryuu", "asurascans", "westmanga", "komiku", "komikindo"];
const ADDITIONAL_IDS = ["mangadex", "komiku-ii", "komiknesia", "doujindesu"];

function escapeTelegramMarkdown(value: string): string {
  return value.replace(/([_*`[])/g, "\\$1");
}

function humanizeDiagnostic(code?: string, httpStatus?: number): string {
  let label: string;
  switch (code) {
    case "UPSTREAM_BLOCKED":
      label = "Diblokir upstream";
      break;
    case "SOURCE_DOWN":
      label = "Server sumber down";
      break;
    case "RATE_LIMITED":
      label = "Batas permintaan";
      break;
    case "UPSTREAM_TIMEOUT":
      label = "Waktu habis";
      break;
    case "PARSER_BROKEN":
      label = "Struktur berubah";
      break;
    case "SCHEMA_CHANGED":
      label = "Format data berubah";
      break;
    case "DOMAIN_CHANGED":
      label = "Domain berubah";
      break;
    case "DECRYPT_FAILURE":
      label = "Dekripsi gagal";
      break;
    case "CONTENT_NOT_FOUND":
      label = "Konten tidak ditemukan";
      break;
    case "NOT_CONFIGURED":
      label = "Belum dikonfigurasi";
      break;
    case "SOURCE_DISABLED":
      label = "Dinonaktifkan";
      break;
    default:
      label = "Belum terverifikasi";
      break;
  }
  return httpStatus ? `${label} (HTTP ${httpStatus})` : label;
}

function formatProbeAge(timestamp: string, now: Date): string {
  const ms = Math.max(0, now.getTime() - Date.parse(timestamp));
  const totalMinutes = Math.floor(ms / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours > 0 ? `${hours}j ${minutes}m lalu` : `${minutes}m lalu`;
}

function formatInfraLine(stack: OpsStackSnapshot | null): string {
  if (!stack) return "Belum terverifikasi.";
  const adm =
    stack.catalog.admissionUsed === null
      ? `?/${stack.catalog.admissionCap}`
      : `${stack.catalog.admissionUsed}/${stack.catalog.admissionCap}`;
  const slot =
    stack.catalog.activePointerState === "slot-a"
      ? "a"
      : stack.catalog.activePointerState === "slot-b"
        ? "b"
        : stack.catalog.activePointerState === "null-default-a"
          ? "default-a"
          : stack.catalog.activePointerState;
  const redisText = stack.redisAvailable ? "siap" : "belum terverifikasi";
  let line = `Redis: ${redisText} · Katalog: \`${stack.catalog.mode}\` (slot \`${slot}\`, adm ${adm})`;
  if (stack.ai.enabled || stack.ai.circuitState === "open" || (stack.ai.neuronsUsed ?? 0) > 0) {
    const neurons = stack.ai.neuronsUsed === null ? "?" : stack.ai.neuronsUsed.toFixed(2);
    const circuit =
      stack.ai.circuitState === "open"
        ? `cooldown ${stack.ai.circuitRemainingSec}s`
        : stack.ai.circuitState;
    line += `\nAI: ${stack.ai.enabled ? "aktif" : "nonaktif"} · ${neurons}/${stack.ai.dailyBudget} Neurons (${circuit})`;
  }
  return line;
}

export interface OperationsOverviewResult {
  text: string;
  hasStale: boolean;
}

export async function buildOperationsOverview(now = new Date()): Promise<OperationsOverviewResult> {
  const ids = [...MANDATORY_IDS, ...ADDITIONAL_IDS];
  const [runtime, snapshots, stack] = await Promise.all([
    getRuntimeSources(),
    sourceHealthStore.getAllSnapshots(ids),
    collectOpsStackState(now).catch(() => null),
  ]);
  const runtimeById = new Map(runtime.map(source => [source.id, source]));

  const sehat: string[] = [];
  const bermasalah: string[] = [];
  const kedaluwarsa: string[] = [];
  const belumDikonfigurasi: string[] = [];

  let measured = 0;
  let decoded = 0;
  let latest = "";

  for (const id of ids) {
    const source = runtimeById.get(id);
    const snapshot = snapshots[id];
    const evidence = describeHealthEvidence(snapshot, now.getTime());
    const name = escapeTelegramMarkdown(sourceDisplayName(id));

    if (evidence.checkedAt && (!latest || evidence.checkedAt > latest)) {
      latest = evidence.checkedAt;
    }

    if (!source || isNotConfiguredSnapshot(snapshot)) {
      belumDikonfigurasi.push(`⚪ ${name} · Belum dikonfigurasi`);
      continue;
    }
    if (!isDiscoverySourceSystemEligible(source)) {
      belumDikonfigurasi.push(`⚪ ${name} · Dinonaktifkan`);
      continue;
    }

    if (evidence.listingFresh) measured += 1;
    if (evidence.readerFresh) decoded += 1;

    if (snapshot?.status === "HEALTHY" && evidence.listingFresh) {
      const readerNote = evidence.readerFresh
        ? " · gambar terdekode"
        : hasReaderPageEvidence(snapshot)
          ? " · referensi halaman"
          : "";
      sehat.push(`🟢 ${name}${readerNote}`);
    } else if (
      snapshot?.status === "BROKEN" ||
      snapshot?.status === "DOMAIN_CHANGED" ||
      snapshot?.status === "DEGRADED" ||
      snapshot?.status === "RATE_LIMITED"
    ) {
      const icon = snapshot.status === "BROKEN" || snapshot.status === "DOMAIN_CHANGED" ? "🔴" : "🟡";
      const diag = humanizeDiagnostic(evidence.diagnostic?.code ?? snapshot.lastFailureCode, evidence.diagnostic?.httpStatus ?? snapshot.lastFailureHttpStatus);
      const ageNote = !evidence.listingFresh && snapshot.lastCheckedAt ? ` · ${formatProbeAge(snapshot.lastCheckedAt, now)}` : "";
      bermasalah.push(`${icon} ${name} · ${diag}${ageNote}`);
    } else {
      const isLastHealthy = snapshot?.status === "HEALTHY";
      const icon = isLastHealthy ? "🟡" : "⚪";
      const stateLabel = isLastHealthy ? "Sehat terakhir" : "Belum diperiksa";
      const ageNote = snapshot?.lastCheckedAt ? ` · ${formatProbeAge(snapshot.lastCheckedAt, now)}` : "";
      kedaluwarsa.push(`${icon} ${name} · ${stateLabel}${ageNote}`);
    }
  }

  const configuredCount = sehat.length + bermasalah.length + kedaluwarsa.length;
  const hasStale = measured < configuredCount;

  const summaryParts = [
    `${sehat.length}/${configuredCount} sehat`,
    `${bermasalah.length} bermasalah`,
  ];
  if (kedaluwarsa.length > 0) summaryParts.push(`${kedaluwarsa.length} kedaluwarsa`);
  if (belumDikonfigurasi.length > 0) summaryParts.push(`${belumDikonfigurasi.length} belum dikonfigurasi`);

  const sections = [
    `*YOMIRRA — STATUS*\n${summaryParts.join(" · ")}`,
    ...(sehat.length ? [`*SEHAT (${sehat.length})*\n${sehat.join("\n")}`] : []),
    ...(bermasalah.length ? [`*BERMASALAH (${bermasalah.length})*\n${bermasalah.join("\n")}`] : []),
    ...(kedaluwarsa.length ? [`*KEDALUWARSA (${kedaluwarsa.length})*\n${kedaluwarsa.join("\n")}`] : []),
    ...(belumDikonfigurasi.length ? [`*BELUM DIKONFIGURASI (${belumDikonfigurasi.length})*\n${belumDikonfigurasi.join("\n")}`] : []),
    `*INFRA & KATALOG*\n${formatInfraLine(stack)}`,
    `*BUKTI PROBE*\n${latest ? `${formatWibTime(latest)}${hasStale ? ` · kedaluwarsa ${formatProbeAge(latest, now)} (refresh latar dipicu)` : ""}` : "Belum ada probe (refresh latar dipicu)"} · ${measured}/${configuredCount} segar · ${decoded} decode reader`,
  ];

  return { text: sections.join("\n\n"), hasStale };
}

export async function formatOperationsOverview(now = new Date()): Promise<string> {
  return (await buildOperationsOverview(now)).text;
}
