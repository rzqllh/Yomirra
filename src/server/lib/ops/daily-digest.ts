import { sourceHealthStore } from "@/server/lib/sources/health/health-store";
import { getRuntimeSources } from "@/server/lib/sources/runtime-sources";
import type { SourceHealthSnapshot } from "@/server/lib/sources/health/types";
import { hasReaderImageEvidence, hasReaderPageEvidence } from "@/server/lib/sources/health/probe-coverage";
import { OPS_DAILY_FRESHNESS_MS } from "@/server/lib/sources/health/health-evidence";
import { AlertSeverity } from "./severity";
import { sendTelegramMessage } from "./telegram-notifier";
import { logger } from "@/shared/logger";
import { collectOpsStackState, type OpsStackSnapshot } from "./ops-stack-state";
import { isDiscoverySourceSystemEligible } from "@/shared/sources/discovery-source-policy";
import {
  classifyUpstreamPolicy,
  failureGuidance,
  formatLatency,
  formatProbeAge,
  formatWibDateTime,
  getOpsCommitShort,
  isNotConfiguredSnapshot,
  sortEntriesSfwFirst,
  sourceDisplayLabel,
  stageDisplayLabel,
  statusIcon,
  type SourceMetadataMap,
} from "./message-format";
import { escapeTelegramHtml } from "./telegram-format";

// Daily digest uses 2x the 6-hour cron cadence (12h) to distinguish stale from live evidence.
const MAX_SNAPSHOT_AGE_MS = OPS_DAILY_FRESHNESS_MS;

function formatStackQuotaExpandableHtml(stack: OpsStackSnapshot): string {
  const admText =
    stack.catalog.admissionUsed === null
      ? "belum terverifikasi"
      : `${stack.catalog.admissionUsed}/${stack.catalog.admissionCap} cache miss (UTC)`;
  const aTag = stack.catalog.primarySnapshotShort ? `<code>${escapeTelegramHtml(stack.catalog.primarySnapshotShort)}</code>` : "-";
  const bTag = stack.catalog.standbySnapshotShort ? `<code>${escapeTelegramHtml(stack.catalog.standbySnapshotShort)}</code>` : "-";
  const topology = !stack.catalog.configured
    ? "belum dikonfigurasi"
    : stack.catalog.dualOrigin
      ? `dual-origin (A ${aTag} · B ${bTag})`
      : `single-slot (A ${aTag})`;
  const neurons = stack.ai.neuronsUsed === null ? "belum terverifikasi" : stack.ai.neuronsUsed.toFixed(2);
  const circuit =
    stack.ai.circuitState === "open"
      ? `cooldown ${stack.ai.circuitRemainingSec}s`
      : stack.ai.circuitState === "normal"
        ? "normal"
        : "belum terverifikasi";
  const lines = [
    `Unified Catalog: <code>${escapeTelegramHtml(stack.catalog.mode)}</code> · ${topology}`,
    `Pointer Aktif: <code>${escapeTelegramHtml(stack.catalog.activePointerState)}</code>`,
    `Admission Katalog: ${escapeTelegramHtml(admText)}`,
    `AI Discovery: ${stack.ai.enabled ? "aktif" : "nonaktif"} · <code>${escapeTelegramHtml(stack.ai.modelId)}</code> (${escapeTelegramHtml(stack.ai.provider)})`,
    `Kuota Workers AI: ${escapeTelegramHtml(neurons)} / ${stack.ai.dailyBudget} Neurons (batas free ${stack.ai.freeCap}/hari) · Circuit ${escapeTelegramHtml(circuit)}`,
    "Meter billing Vercel/Redis/Firebase/Turso/Cloudflare AI: cek dashboard resmi.",
  ];
  return `<b>Stack &amp; Kuota Lokal</b>\n<blockquote expandable>${lines.join("\n")}</blockquote>`;
}

export function formatDailyDigest(
  sourceIds: string[],
  snapshots: Record<string, SourceHealthSnapshot>,
  timestamp: Date = new Date(),
  metadataById?: SourceMetadataMap
): string {
  const ids = [...new Set(sourceIds.map((id) => id.toLowerCase().trim()).filter(Boolean))];
  const now = timestamp.getTime();
  const freshEntries: Array<[string, SourceHealthSnapshot]> = [];
  const notConfiguredEntries: Array<[string, SourceHealthSnapshot]> = [];
  const expiredIds: string[] = [];
  const unmeasuredIds: string[] = [];
  let latest = "";

  for (const id of ids) {
    const snapshot = snapshots[id];
    if (!snapshot || snapshot.sourceId !== id) {
      unmeasuredIds.push(id);
      continue;
    }

    const checkedAt = Date.parse(snapshot.lastCheckedAt);
    if (!Number.isFinite(checkedAt) || checkedAt > now) {
      unmeasuredIds.push(id);
      continue;
    }
    if (!latest || snapshot.lastCheckedAt > latest) latest = snapshot.lastCheckedAt;
    if (now - checkedAt > MAX_SNAPSHOT_AGE_MS) {
      expiredIds.push(id);
      continue;
    }
    if (isNotConfiguredSnapshot(snapshot)) {
      notConfiguredEntries.push([id, snapshot]);
      continue;
    }
    if (!snapshot.status || snapshot.status === "UNKNOWN") {
      unmeasuredIds.push(id);
      continue;
    }
    freshEntries.push([id, snapshot]);
  }

  const healthy = sortEntriesSfwFirst(
    freshEntries.filter(([, snapshot]) => snapshot.status === "HEALTHY"),
    metadataById,
  );
  const unhealthyAll = sortEntriesSfwFirst(
    freshEntries.filter(([, snapshot]) => snapshot.status !== "HEALTHY"),
    metadataById,
  );
  const restricted = unhealthyAll.filter(
    ([, snapshot]) => classifyUpstreamPolicy(snapshot.lastFailureCode, snapshot.lastFailureHttpStatus) === "blocked",
  );
  const attention = unhealthyAll.filter(
    ([, snapshot]) => classifyUpstreamPolicy(snapshot.lastFailureCode, snapshot.lastFailureHttpStatus) !== "blocked",
  );
  const notConfiguredSorted = sortEntriesSfwFirst(notConfiguredEntries, metadataById);
  const configuredCount = Math.max(0, ids.length - notConfiguredSorted.length);
  const unmeasuredCount = unmeasuredIds.length + expiredIds.length;
  const freshMeasuredCount = freshEntries.length;
  const readerPageRefCount = healthy.filter(([, snapshot]) => hasReaderPageEvidence(snapshot)).length;
  const readerDecodedCount = healthy.filter(([, snapshot]) => hasReaderImageEvidence(snapshot)).length;

  const labels = (list: string[]) =>
    list.map((id) => escapeTelegramHtml(sourceDisplayLabel(id, metadataById))).join(", ");

  const latencies = freshEntries
    .map(([, snapshot]) => snapshot.latencyMs)
    .filter((latency) => Number.isFinite(latency) && latency > 0)
    .sort((a, b) => a - b);

  const medianLatency =
    latencies.length === 0
      ? 0
      : latencies.length % 2
        ? latencies[Math.floor(latencies.length / 2)]
        : Math.round((latencies[latencies.length / 2 - 1] + latencies[latencies.length / 2]) / 2);

  const slowest = freshEntries
    .filter(([, snapshot]) => Number.isFinite(snapshot.latencyMs) && snapshot.latencyMs > 0)
    .sort((a, b) => b[1].latencyMs - a[1].latencyMs)[0];

  const commit = escapeTelegramHtml(getOpsCommitShort());
  const ageHeader = latest ? escapeTelegramHtml(formatProbeAge(latest, timestamp)) : "belum ada probe";

  const sections: string[] = [];
  sections.push(
    `<b>Yomirra · Ringkasan Harian</b>\n${escapeTelegramHtml(formatWibDateTime(timestamp))} · <code>${commit}</code>\nBukti terakhir: ${ageHeader}`,
  );

  const summaryLines = [
    `Freshness: <b>${freshMeasuredCount}/${configuredCount}</b> segar${expiredIds.length ? ` · ${expiredIds.length} kedaluwarsa (&gt;12j)` : ""}${unmeasuredIds.length ? ` · ${unmeasuredIds.length} unknown` : ""}`,
    `Katalog: <b>${healthy.length}/${configuredCount}</b> tersedia${notConfiguredSorted.length ? ` (${notConfiguredSorted.length} belum dikonfigurasi)` : ""}`,
    `Reader: <b>${readerDecodedCount}/${configuredCount}</b> terdekode${readerPageRefCount ? ` · ${readerPageRefCount} ref halaman` : ""}`,
  ];
  if (ids.length === 0) {
    summaryLines.push("Belum ada source aktif yang terdaftar.");
  } else if (unhealthyAll.length === 0 && unmeasuredCount === 0) {
    summaryLines.push("Tidak ada gangguan aktif pada pemeriksaan terbaru.");
  } else if (unhealthyAll.length === 0) {
    summaryLines.push("Status keseluruhan belum dapat dipastikan (ada bukti stale/unknown).");
  }
  sections.push(summaryLines.join("\n"));

  const renderIssueEntry = ([sourceId, snapshot]: [string, SourceHealthSnapshot]) => {
    const guidance = failureGuidance(snapshot.lastFailureCode, snapshot.stage);
    const http = snapshot.lastFailureHttpStatus;
    const httpLabel = typeof http === "number" && Number.isInteger(http) && http >= 400 && http <= 599 ? ` · HTTP ${http}` : "";
    const stage = escapeTelegramHtml(stageDisplayLabel(snapshot.stage));
    const code = escapeTelegramHtml(snapshot.lastFailureCode || snapshot.status);
    const name = escapeTelegramHtml(sourceDisplayLabel(sourceId, metadataById));
    const age = escapeTelegramHtml(formatProbeAge(snapshot.lastCheckedAt, timestamp));
    const warn = snapshot.status === "DEGRADED" && snapshot.lastFailureCode
      ? `\n  Probe gagal ${snapshot.consecutiveFailures}/3; reader masih bisa dicoba.`
      : "";
    return `${statusIcon(snapshot.status)} ${name} · <code>${stage}</code> · <code>${code}</code>${httpLabel} · ${age}${warn}\n  <i>${escapeTelegramHtml(guidance.action)}</i>`;
  };

  if (healthy.length > 0) {
    const healthyLines = healthy.map(([id, snapshot]) => {
      const tag = hasReaderImageEvidence(snapshot)
        ? "gambar terdekode"
        : hasReaderPageEvidence(snapshot)
          ? "ref halaman"
          : "katalog saja";
      return `🟢 ${escapeTelegramHtml(sourceDisplayLabel(id, metadataById))} · ${tag}`;
    });
    sections.push(`<b>Normal (${healthy.length})</b>\n${healthyLines.join("\n")}`);
  }

  if (attention.length > 0) {
    sections.push(`<b>Perlu Perhatian (${attention.length})</b>\n${attention.map(renderIssueEntry).join("\n")}`);
  }

  if (restricted.length > 0) {
    sections.push(`<b>Akses Terbatas (${restricted.length})</b>\n${restricted.map(renderIssueEntry).join("\n")}`);
  }

  const unverifiedLines: string[] = [];
  if (unmeasuredIds.length) unverifiedLines.push(`⚪ Belum terukur: ${labels(unmeasuredIds)}`);
  if (expiredIds.length) unverifiedLines.push(`🟡 Kedaluwarsa (&gt;12 jam): ${labels(expiredIds)}`);
  if (unverifiedLines.length) {
    sections.push(`<b>Belum Terverifikasi (${unmeasuredCount})</b>\n${unverifiedLines.join("\n")}`);
  }

  if (notConfiguredSorted.length > 0) {
    sections.push(
      `<b>Belum Dikonfigurasi (${notConfiguredSorted.length})</b>\n⚪ Non-alert: ${notConfiguredSorted.map(([id]) => escapeTelegramHtml(sourceDisplayLabel(id, metadataById))).join(", ")}`,
    );
  }

  const perfLines = [
    medianLatency
      ? `Median: <b>${escapeTelegramHtml(formatLatency(medianLatency))}</b>`
      : "Belum ada latency terbaru yang terukur",
    ...(slowest
      ? [`Paling lambat: ${escapeTelegramHtml(sourceDisplayLabel(slowest[0], metadataById))} · ${escapeTelegramHtml(formatLatency(slowest[1].latencyMs))}`]
      : []),
  ];
  sections.push(`<b>Performa</b>\n${perfLines.join("\n")}`);

  const actions: string[] = [];
  if (attention.length) actions.push(`${attention.length} source perlu dicek`);
  if (restricted.length) actions.push(`${restricted.length} source diparkir (akses terbatas)`);
  if (unmeasuredCount) actions.push(`${unmeasuredCount} source menunggu jadwal probe terbaru`);
  sections.push(`<b>Tindakan Terbuka</b>\n${actions.length ? actions.join("\n") : ids.length ? "Tidak ada." : "Periksa konfigurasi source aktif."}`);

  return sections.join("\n\n");
}

export async function sendDailyDigest(): Promise<boolean> {
  try {
    const activeSources = (await getRuntimeSources()).filter(
      isDiscoverySourceSystemEligible
    );
    const sourceIds = activeSources.map((source) => source.id);
    const metadataById = new Map(
      activeSources.map((source) => [source.id.toLowerCase().trim(), { isNsfw: source.isNsfw }])
    );
    const snapshots = await sourceHealthStore.getAllSnapshots(sourceIds);
    const now = new Date();
    const stack = await collectOpsStackState(now);
    const message = `${formatDailyDigest(sourceIds, snapshots, now, metadataById)}\n\n${formatStackQuotaExpandableHtml(stack)}`;

    return await sendTelegramMessage(message, {
      severity: AlertSeverity.INFO,
      parseMode: "HTML",
    });
  } catch (error: unknown) {
    logger.error("Failed to generate daily digest", {
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}
