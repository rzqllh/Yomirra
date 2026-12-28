import { sourceHealthStore } from "@/server/lib/sources/health/health-store";
import { getRuntimeSources } from "@/server/lib/sources/runtime-sources";
import type { SourceHealthSnapshot } from "@/server/lib/sources/health/types";
import { hasReaderPageEvidence } from "@/server/lib/sources/health/probe-coverage";
import { AlertSeverity } from "./severity";
import { sendTelegramMessage } from "./telegram-notifier";
import { logger } from "@/shared/logger";
import { collectOpsStackState, formatStackQuotaSection } from "./ops-stack-state";
import { isDiscoverySourceSystemEligible } from "@/shared/sources/discovery-source-policy";
import {
  failureGuidance,
  formatLatency,
  formatProbeCoverageSummary,
  formatWibDate,
  isNotConfiguredSnapshot,
  sortEntriesSfwFirst,
  sourceDisplayLabel,
  statusIcon,
  type SourceMetadataMap,
} from "./message-format";

// Health probes are scheduled every six hours. Older observations are unknown,
// not evidence of either source availability or an ongoing incident.
const MAX_SNAPSHOT_AGE_MS = 12 * 60 * 60 * 1000;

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

  const healthy = freshEntries.filter(([, snapshot]) => snapshot.status === "HEALTHY");
  const unhealthy = sortEntriesSfwFirst(
    freshEntries.filter(([, snapshot]) => snapshot.status !== "HEALTHY"),
    metadataById
  );
  const notConfiguredSorted = sortEntriesSfwFirst(notConfiguredEntries, metadataById);
  const configuredCount = Math.max(0, ids.length - notConfiguredSorted.length);
  const unmeasuredCount = unmeasuredIds.length + expiredIds.length;
  const labels = (sourceIds: string[]) => sourceIds.map(id => sourceDisplayLabel(id, metadataById)).join(", ");

  const latencies = freshEntries
    .map(([, snapshot]) => snapshot.latencyMs)
    .filter((latency) => Number.isFinite(latency) && latency > 0)
    .sort((a, b) => a - b);

  const medianLatency =
    latencies.length === 0
      ? 0
      : latencies.length % 2
        ? latencies[Math.floor(latencies.length / 2)]
        : Math.round(
            (latencies[latencies.length / 2 - 1] +
              latencies[latencies.length / 2]) /
              2
          );

  const slowest = freshEntries
    .filter(([, snapshot]) => Number.isFinite(snapshot.latencyMs) && snapshot.latencyMs > 0)
    .sort((a, b) => b[1].latencyMs - a[1].latencyMs)[0];

  let message = `📋 *Yomirra · Ringkasan Harian*\n${formatWibDate(timestamp)}\n\n`;
  message += "*Stabilitas*\n";
  message += notConfiguredSorted.length > 0 && configuredCount > 0
    ? `${healthy.length} dari ${configuredCount} source terkonfigurasi normal (${notConfiguredSorted.length} belum dikonfigurasi)\n`
    : `${healthy.length} dari ${ids.length} source normal\n`;

  if (unhealthy.length) {
    message += `${unhealthy.length} perlu perhatian\n`;
  } else if (unmeasuredCount) {
    message += "Status keseluruhan belum dapat dipastikan\n";
  } else if (ids.length === 0) {
    message += "Belum ada source aktif yang terdaftar\n";
  } else {
    message += "Tidak ada gangguan aktif pada pemeriksaan terbaru\n";
  }

  const readerEvidenceCount = healthy.filter(([, snapshot]) => hasReaderPageEvidence(snapshot)).length;
  message += `${formatProbeCoverageSummary(
    [...freshEntries, ...notConfiguredSorted],
    healthy,
    readerEvidenceCount,
    ids.length,
    metadataById
  )}\n`;
  if (notConfiguredSorted.length > 0) {
    message += `Belum dikonfigurasi (non-alert): ${notConfiguredSorted.map(([id]) => sourceDisplayLabel(id, metadataById)).join(", ")}\n`;
  }
  if (unmeasuredCount) message += `${unmeasuredCount} belum terukur atau belum diperbarui\n`;
  if (unmeasuredIds.length) message += `Belum terukur: ${labels(unmeasuredIds)}\n`;
  if (expiredIds.length) {
    message += `${expiredIds.length} snapshot kedaluwarsa (>12 jam)\n`;
    message += `Kedaluwarsa: ${labels(expiredIds)}\n`;
  }

  if (unhealthy.length) {
    message += "\n*Perlu perhatian*\n";
    for (const [sourceId, snapshot] of unhealthy) {
      const guidance = failureGuidance(snapshot.lastFailureCode, snapshot.stage);
      const http = snapshot.lastFailureHttpStatus;
      const httpLabel = typeof http === "number" && Number.isInteger(http) && http >= 400 && http <= 599 ? ` · HTTP ${http}` : "";
      message += `${statusIcon(snapshot.status)} ${sourceDisplayLabel(sourceId, metadataById)} · ${snapshot.stage || "source"} · \`${snapshot.lastFailureCode || snapshot.status}\`${httpLabel}\n`;
      if (snapshot.status === "DEGRADED" && snapshot.lastFailureCode) {
        message += `Probe gagal ${snapshot.consecutiveFailures}/3 kali; reader masih bisa dicoba.\n`;
      }
      message += `→ ${guidance.action}\n`;
    }
  }

  message += "\n*Performa*\n";
  message += medianLatency
    ? `Median ${formatLatency(medianLatency)}\n`
    : "Belum ada latency terbaru yang terukur\n";
  if (slowest) {
    message += `Paling lambat: ${sourceDisplayLabel(slowest[0], metadataById)} · ${formatLatency(slowest[1].latencyMs)}\n`;
  }

  message += "\n*Tindakan terbuka*\n";
  const actions: string[] = [];
  if (unhealthy.length) actions.push(`${unhealthy.length} source perlu dicek`);
  if (unmeasuredCount) actions.push(`${unmeasuredCount} source perlu probe terbaru.`);
  message += actions.length ? actions.join("\n") : ids.length ? "Tidak ada." : "Periksa konfigurasi source aktif.";

  return message;
}

export async function sendDailyDigest(): Promise<boolean> {
  try {
    // Use the same runtime source registry as the six-hour Health Digest.
    // It includes core overrides and installed custom sources.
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
    const message = `${formatDailyDigest(sourceIds, snapshots, now, metadataById)}\n\n${formatStackQuotaSection(stack)}`;

    return await sendTelegramMessage(message, {
      severity: AlertSeverity.INFO,
    });
  } catch (error: unknown) {
    logger.error("Failed to generate daily digest", {
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}
