import { probeAllSourcesHealth } from "@/server/lib/sources/health/probe";
import { sourceHealthStore } from "@/server/lib/sources/health/health-store";
import { getRuntimeSources } from "@/server/lib/sources/runtime-sources";
import type { SourceHealthSnapshot, SourceHealthTransition } from "@/server/lib/sources/health/types";
import {
  formatCriticalAlert,
  formatHealthDigest,
  formatRecoveryAlert,
  sendTelegramMessage,
} from "./telegram-notifier";
import { formatWibTime, type SourceMetadataMap } from "./message-format";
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
    return `📊 *Yomirra · Health*\n${formatWibTime(timestamp)}\n\nBelum ada source aktif yang terdaftar.`;
  }

  const completed: Record<string, SourceHealthSnapshot> = Object.create(null);
  for (const id of ids) {
    const snapshot = probedSnapshots[id];
    const checkedAt = Date.parse(snapshot?.lastCheckedAt ?? "");
    const now = timestamp.getTime();
    if (snapshot?.sourceId === id && Number.isFinite(checkedAt) && checkedAt <= now && now-checkedAt <= 5*60*1000) completed[id] = snapshot;
  }

  const measured = Object.keys(completed).length;
  const unmeasured = ids.length - measured;

  if (!measured) {
    return `📊 *Yomirra · Health*\n${formatWibTime(timestamp)}\n\n0 dari ${ids.length} source berhasil diperiksa\n${unmeasured} belum terukur (probe gagal atau timeout). Status belum dapat dipastikan.`;
  }

  const message = formatHealthDigest(completed, timestamp, ids.length, metadataById);
  return unmeasured
    ? `${message}\n\n${unmeasured} dari ${ids.length} source belum terukur (probe gagal atau timeout).`
    : message;
}

export async function notifySourceHealthTransition(
  transition: SourceHealthTransition
): Promise<boolean> {
  const fingerprint = `health:source:${transition.sourceId}`;
  if (transition.event === "SOURCE_BROKEN") {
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
export async function sendHealthDigest(): Promise<boolean> {
  const transitions: SourceHealthTransition[] = [];
  const unsubscribe = sourceHealthStore.onTransition((transition) => {
    transitions.push(transition);
  });
  try {
    const probedSnapshots = await probeAllSourcesHealth({ deep: false });
    unsubscribe();
    for (const transition of transitions) {
      await notifySourceHealthTransition(transition).catch(() => false);
    }
    const runtimeSources = await getRuntimeSources();
    const eligibleSources = runtimeSources.filter(isDiscoverySourceSystemEligible);
    const activeIds = eligibleSources.map((source) => source.id);
    const metadataById = new Map(
      eligibleSources.map((source) => [source.id.toLowerCase().trim(), { isNsfw: source.isNsfw }])
    );

    const now = new Date();
    const baseMessage = formatHealthDigestWithCoverage(activeIds, probedSnapshots, now, metadataById);
    const stack = await collectOpsStackState(now).catch(() => null);
    const message = stack ? `${baseMessage}\n\n${formatCompactStackLine(stack)}` : baseMessage;
    return await sendTelegramMessage(message, { severity: AlertSeverity.INFO });
  } catch (error: unknown) {
    logger.error("Failed to generate and send health digest", {
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  } finally {
    unsubscribe();
  }
}
