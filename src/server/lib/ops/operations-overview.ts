import { hasReaderPageEvidence } from "@/server/lib/sources/health/probe-coverage";
import { describeHealthEvidence, OPS_FRESHNESS_WINDOW_MS } from "@/server/lib/sources/health/health-evidence";
import { sourceHealthStore } from "@/server/lib/sources/health/health-store";
import { getRuntimeSources } from "@/server/lib/sources/runtime-sources";
import { isDiscoverySourceSystemEligible } from "@/shared/sources/discovery-source-policy";
import { collectOpsStackState, type OpsStackSnapshot } from "./ops-stack-state";
import {
  classifyUpstreamPolicy,
  failureGuidance,
  formatProbeAge,
  formatWibDateTime,
  getOpsCommitShort,
  isNotConfiguredSnapshot,
  sourceDisplayName,
  stageDisplayLabel,
} from "./message-format";
import { escapeTelegramHtml } from "./telegram-format";

const MANDATORY_IDS = ["shinigami", "kiryuu", "asurascans", "westmanga", "komiku", "komikindo"];
const ADDITIONAL_IDS = ["mangadex", "komiku-ii", "komiknesia", "doujindesu"];

function humanizeDiagnostic(code?: string, httpStatus?: number): string {
  let label: string;
  switch (code) {
    case "UPSTREAM_BLOCKED":
      label = "Diblokir upstream";
      break;
    case "SOURCE_DOWN":
      label = "Outage upstream";
      break;
    case "ROUTE_CHANGED":
      label = "Route berubah";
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

function formatInfraDetailsHtml(stack: OpsStackSnapshot | null, latest: string, now: Date): string {
  const lines: string[] = [];
  if (!stack) {
    lines.push("Redis/Katalog: belum terverifikasi");
  } else {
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
    lines.push(`Redis: ${escapeTelegramHtml(redisText)}`);
    lines.push(
      `Katalog: <code>${escapeTelegramHtml(stack.catalog.mode)}</code> (slot <code>${escapeTelegramHtml(slot)}</code>, adm ${escapeTelegramHtml(adm)})`,
    );
    const neurons = stack.ai.neuronsUsed === null ? "?" : stack.ai.neuronsUsed.toFixed(2);
    const circuit =
      stack.ai.circuitState === "open"
        ? `cooldown ${stack.ai.circuitRemainingSec}s`
        : stack.ai.circuitState;
    lines.push(
      `AI: ${stack.ai.enabled ? "aktif" : "nonaktif"} · ${escapeTelegramHtml(neurons)}/${stack.ai.dailyBudget} Neurons (${escapeTelegramHtml(circuit)})`,
    );
  }
  lines.push(`Jendela freshness ops: 8 jam (cron 6j + buffer 2j)`);
  if (latest) {
    lines.push(`Bukti terakhir: ${escapeTelegramHtml(formatWibDateTime(latest))} (${escapeTelegramHtml(formatProbeAge(latest, now))})`);
  }
  return `<blockquote expandable>${lines.join("\n")}</blockquote>`;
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

  const normal: string[] = [];
  const attention: string[] = [];
  const restricted: string[] = [];
  const unverified: string[] = [];
  const notConfigured: string[] = [];

  let freshCount = 0;
  let staleCount = 0;
  let missingCount = 0;
  let catalogAvailableCount = 0;
  let readerVerifiedCount = 0;
  let readerPageRefCount = 0;
  let latest = "";

  for (const id of ids) {
    const source = runtimeById.get(id);
    const snapshot = snapshots[id];
    // Use ops 6h+2h window (NOT 15m live listing cache TTL) for operational reporting.
    const evidence = describeHealthEvidence(snapshot, now.getTime(), OPS_FRESHNESS_WINDOW_MS);
    const name = escapeTelegramHtml(sourceDisplayName(id));

    if (evidence.checkedAt && (!latest || evidence.checkedAt > latest)) {
      latest = evidence.checkedAt;
    }

    if (!source || isNotConfiguredSnapshot(snapshot)) {
      notConfigured.push(`⚪ ${name} · Belum dikonfigurasi`);
      continue;
    }
    if (!isDiscoverySourceSystemEligible(source)) {
      notConfigured.push(`⚪ ${name} · Dinonaktifkan`);
      continue;
    }

    if (!snapshot?.lastCheckedAt) {
      missingCount += 1;
      unverified.push(`⚪ ${name} · Belum diperiksa`);
      continue;
    }

    const age = escapeTelegramHtml(formatProbeAge(snapshot.lastCheckedAt, now));
    if (!evidence.listingFresh) {
      staleCount += 1;
      const lastState =
        snapshot.status === "HEALTHY"
          ? "Sehat terakhir"
          : humanizeDiagnostic(evidence.diagnostic?.code ?? snapshot.lastFailureCode, evidence.diagnostic?.httpStatus ?? snapshot.lastFailureHttpStatus);
      unverified.push(`🟡 ${name} · kedaluwarsa (${lastState}) · ${age}`);
      continue;
    }

    freshCount += 1;
    if (evidence.readerFresh) readerVerifiedCount += 1;
    else if (hasReaderPageEvidence(snapshot)) readerPageRefCount += 1;

    if (snapshot.status === "HEALTHY") {
      catalogAvailableCount += 1;
      const readerTag = evidence.readerFresh
        ? "gambar terdekode"
        : hasReaderPageEvidence(snapshot)
          ? "referensi halaman"
          : "katalog saja";
      normal.push(`🟢 ${name} · ${readerTag}`);
      continue;
    }

    if (
      snapshot.status === "BROKEN" ||
      snapshot.status === "DOMAIN_CHANGED" ||
      snapshot.status === "DEGRADED" ||
      snapshot.status === "RATE_LIMITED"
    ) {
      const code = evidence.diagnostic?.code ?? snapshot.lastFailureCode;
      const httpStatus = evidence.diagnostic?.httpStatus ?? snapshot.lastFailureHttpStatus;
      const stage = escapeTelegramHtml(stageDisplayLabel(evidence.diagnostic?.stage ?? snapshot.stage));
      const diag = escapeTelegramHtml(humanizeDiagnostic(code, httpStatus));
      const guidance = escapeTelegramHtml(failureGuidance(code, snapshot.stage).action);
      const policy = classifyUpstreamPolicy(code, httpStatus);
      if (policy === "blocked") {
        restricted.push(`🟠 ${name} · <code>${stage}</code> · ${diag} · ${age}\n  <i>${guidance}</i>`);
      } else {
        const icon = snapshot.status === "BROKEN" || snapshot.status === "DOMAIN_CHANGED" ? "🔴" : "🟡";
        attention.push(`${icon} ${name} · <code>${stage}</code> · ${diag} · ${age}\n  <i>${guidance}</i>`);
      }
    } else {
      unverified.push(`⚪ ${name} · Belum diperiksa · ${age}`);
    }
  }

  const configuredCount = normal.length + attention.length + restricted.length + unverified.length;
  const hasStale = freshCount < configuredCount;
  const commit = escapeTelegramHtml(getOpsCommitShort());
  const ageHeader = latest
    ? `${escapeTelegramHtml(formatProbeAge(latest, now))}${hasStale ? " (kedaluwarsa)" : ""}`
    : "belum ada probe";

  const dimensions = [
    `Freshness: <b>${freshCount}/${configuredCount}</b> segar${staleCount ? ` · ${staleCount} kedaluwarsa` : ""}${missingCount ? ` · ${missingCount} unknown` : ""}`,
    `Katalog: <b>${catalogAvailableCount}/${configuredCount}</b> tersedia`,
    `Reader: <b>${readerVerifiedCount}/${configuredCount}</b> terverifikasi${readerPageRefCount ? ` · ${readerPageRefCount} ref halaman` : ""}`,
  ].join("\n");

  const sections = [
    `<b>Yomirra · Status</b>\n${escapeTelegramHtml(formatWibDateTime(now))} · <code>${commit}</code>\nBukti terakhir: ${ageHeader}`,
    dimensions,
    ...(normal.length ? [`<b>Normal (${normal.length})</b>\n${normal.join("\n")}`] : []),
    ...(attention.length ? [`<b>Perlu Perhatian (${attention.length})</b>\n${attention.join("\n")}`] : []),
    ...(restricted.length ? [`<b>Akses Terbatas (${restricted.length})</b>\n${restricted.join("\n")}`] : []),
    ...(unverified.length ? [`<b>Belum Terverifikasi (${unverified.length})</b>\n${unverified.join("\n")}`] : []),
    ...(notConfigured.length ? [`<b>Belum Dikonfigurasi (${notConfigured.length})</b>\n${notConfigured.join("\n")}`] : []),
    `<b>Detail Ops</b>\n${formatInfraDetailsHtml(stack, latest, now)}`,
  ];

  return { text: sections.join("\n\n"), hasStale };
}

export async function formatOperationsOverview(now = new Date()): Promise<string> {
  return (await buildOperationsOverview(now)).text;
}
