import { probeAllSourcesHealth } from "@/server/lib/sources/health/probe";
import { getRuntimeSources } from "@/server/lib/sources/runtime-sources";
import type { SourceHealthSnapshot, SourceHealthTransition } from "@/server/lib/sources/health/types";
import {
  formatCriticalAlert,
  formatHealthDigest,
  formatRecoveryAlert,
  sendTelegramMessage,
} from "./telegram-notifier";
import { formatWibTime, sourceDisplayLabel, type SourceMetadataMap } from "./message-format";
import { escapeTelegramHtml } from "./telegram-format";
import { collectOpsStackState, formatCompactStackLine } from "./ops-stack-state";
import { AlertSeverity } from "./severity";
import { logger } from "@/shared/logger";
import { isDiscoverySourceSystemEligible } from "@/shared/sources/discovery-source-policy";

// Only fresh results from this run count as completed probes. A missing result
// must never be replaced by a potentially stale stored snapshot.
export function formatHealthDigestWithCoverage(
  activeSourceIds: string[],
  probedSnapshots: Record<string, SourceHealthSnapshot>,
  timestamp: Date = new Date(),
  metadataById?: SourceMetadataMap
): string {
  const ids = [...new Set(activeSourceIds.map((id) => id.toLowerCase().trim()).filter(Boolean))];
  if (!ids.length) {
    return `<b>Yomirra · Health</b>\n${escapeTelegramHtml(formatWibTime(timestamp))}\n\nBelum ada source aktif yang terdaftar.`;
  }

  const completed: Record<string, SourceHealthSnapshot> = Object.create(null);
  for (const id of ids) {
    const snapshot = probedSnapshots[id];
    const checkedAt = Date.parse(snapshot?.lastCheckedAt ?? "");
    const now = timestamp.getTime();
    if (snapshot?.sourceId === id && Number.isFinite(checkedAt) && checkedAt <= now && now-checkedAt <= 5*60*1000) completed[id] = snapshot;
  }

  const measured = Object.keys(completed).length;
  const unmeasuredIds = ids.filter(id => !completed[id]);
  const unmeasured = unmeasuredIds.length;
  const missingLabels = escapeTelegramHtml(unmeasuredIds.map(id => sourceDisplayLabel(id, metadataById)).join(", "));

  if (!measured) {
    return `<b>Yomirra · Health</b>\n${escapeTelegramHtml(formatWibTime(timestamp))}\n\n0 dari ${ids.length} source berhasil diperiksa\n${unmeasured} belum terukur (probe gagal atau timeout). Status belum dapat dipastikan.\nBelum terukur: ${missingLabels}`;
  }

  const message = formatHealthDigest(completed, timestamp, ids.length, metadataById);
  return unmeasured
    ? `${message}\n\n${unmeasured} dari ${ids.length} source belum terukur (probe gagal atau timeout).\nBelum terukur: ${missingLabels}`
    : message;
}

export async function notifySourceHealthTransition(
  transition: SourceHealthTransition
): Promise<boolean> {
  const fingerprint = `health:source:${transition.sourceId}`;
  if (transition.event === "SOURCE_BROKEN" || transition.currentStatus === "DOMAIN_CHANGED") {
    return await sendTelegramMessage(formatCriticalAlert(transition.snapshot), {
      severity: AlertSeverity.CRITICAL,
      sourceId: transition.sourceId,
      event: transition.snapshot.lastFailureCode || transition.event,
      stage: transition.snapshot.stage,
      fingerprint,
    });
  }
  if (transition.event === "SOURCE_RECOVERED") {
    return await sendTelegramMessage(formatRecoveryAlert(transition.snapshot), {
      severity: AlertSeverity.RECOVERY,
      sourceId: transition.sourceId,
      stage: transition.snapshot.stage,
      fingerprint,
    });
  }
  return false;
}

/**
 * Runs bounded lightweight functional probes across installed sources,
 * dispatches transition alerts for confirmed outages/recoveries, then sends
 * a digest that includes incomplete-probe coverage.
 */
export async function sendHealthDigest(decodeImage = true, manual = false): Promise<boolean> {
  try {
    const probedSnapshots = await probeAllSourcesHealth({
      deep: decodeImage,
      decodeImage,
      onTransition: async transition => { await notifySourceHealthTransition(transition).catch(() => false); },
    });
    const runtimeSources = await getRuntimeSources();
    const eligibleSources = runtimeSources.filter(isDiscoverySourceSystemEligible);
    const activeIds = eligibleSources.map((source) => source.id);
    const metadataById = new Map(
      eligibleSources.map((source) => [source.id.toLowerCase().trim(), { isNsfw: source.isNsfw }])
    );

    const now = new Date();
    const baseMessage = formatHealthDigestWithCoverage(activeIds, probedSnapshots, now, metadataById);
    const stack = await collectOpsStackState(now).catch(() => null);
    const message = stack
      ? `${baseMessage}\n\n<blockquote expandable>${escapeTelegramHtml(formatCompactStackLine(stack))}</blockquote>`
      : baseMessage;
    return await sendTelegramMessage(message, {
      severity: AlertSeverity.INFO,
      parseMode: "HTML",
      ...(manual ? { isManualTest: true } : {}),
    });
  } catch (error: unknown) {
    logger.error("Failed to generate and send health digest", {
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}
