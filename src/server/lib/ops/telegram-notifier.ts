import { env } from "@/server/config/env";
import { logger } from "@/server/config/logger";
import { AlertSeverity } from "./severity";
import { getAlertState, saveAlertState, type AlertState } from "./alert-state";
import type { SourceHealthSnapshot } from "@/server/lib/sources/health/types";
import {
  failureGuidance,
  formatLatency,
  formatProbeCoverageSummary,
  formatWibTime,
  impactForStage,
  isNotConfiguredSnapshot,
  isSourceNsfw,
  sortEntriesSfwFirst,
  sourceDisplayLabel,
  sourceDisplayName,
  statusIcon,
  type SourceMetadataMap,
} from "./message-format";

export interface TelegramMessageOptions {
  severity: AlertSeverity;
  sourceId?: string;
  event?: string;
  stage?: string;
  fingerprint?: string;
  isManualTest?: boolean;
}

const FAST_ESCALATION_EVENTS = new Set([
  "ROUTE_CHANGED",
  "PARSER_BROKEN",
  "DECRYPT_FAILURE",
  "DOMAIN_CHANGED",
]);

import { hasReaderImageEvidence, hasReaderPageEvidence } from "@/server/lib/sources/health/probe-coverage";

export function formatHealthDigest(
  snapshots: Record<string, SourceHealthSnapshot>,
  timestamp = new Date(),
  expectedSourceCount?: number,
  metadataById?: SourceMetadataMap
): string {
  const entries = Object.entries(snapshots);
  const missingCount = expectedSourceCount === undefined
    ? 0
    : Math.max(0, expectedSourceCount - entries.length);
  const healthy = entries.filter(([, snapshot]) => snapshot.status === "HEALTHY");
  const notConfigured = sortEntriesSfwFirst(
    entries.filter(([, snapshot]) => isNotConfiguredSnapshot(snapshot)),
    metadataById
  );
  const unmeasured = entries.filter(
    ([, snapshot]) =>
      (snapshot.status === "UNKNOWN" || !snapshot.status) &&
      !isNotConfiguredSnapshot(snapshot)
  );
  const unhealthy = sortEntriesSfwFirst(
    entries.filter(
      ([, snapshot]) =>
        snapshot.status !== "HEALTHY" &&
        snapshot.status !== "UNKNOWN" &&
        Boolean(snapshot.status)
    ),
    metadataById
  );

  const measuredLatencies = entries
    .filter(([, snapshot]) => !isNotConfiguredSnapshot(snapshot))
    .map(([, snapshot]) => snapshot.latencyMs)
    .filter((latency) => Number.isFinite(latency) && latency > 0);
  const averageLatency = measuredLatencies.length
    ? Math.round(
        measuredLatencies.reduce((sum, latency) => sum + latency, 0) /
          measuredLatencies.length
      )
    : 0;
  const slow = sortEntriesSfwFirst(
    entries
      .filter(([, snapshot]) => snapshot.status === "HEALTHY" && snapshot.latencyMs >= 1500)
      .sort((a, b) => b[1].latencyMs - a[1].latencyMs)
      .slice(0, 2),
    metadataById
  );

  const healthyCount = healthy.length;
  const unmeasuredCount = unmeasured.length + missingCount;
  const configuredCount = Math.max(0, entries.length - notConfigured.length);

  let text = `📊 *Yomirra · Health*\n${formatWibTime(timestamp)}\n\n`;
  text += missingCount
    ? `${entries.length} dari ${entries.length + missingCount} source diperiksa\n`
    : `${entries.length} source diperiksa\n`;

  if (unhealthy.length > 0) {
    text += `${healthyCount} normal · ${unhealthy.length} perlu perhatian`;
    if (notConfigured.length > 0) text += ` · ${notConfigured.length} belum dikonfigurasi`;
    if (unmeasuredCount > 0) text += ` · ${unmeasuredCount} belum diperiksa`;
    text += "\n";
  } else if (unmeasuredCount > 0 && healthyCount > 0) {
    text += `${healthyCount} normal`;
    if (notConfigured.length > 0) text += ` · ${notConfigured.length} belum dikonfigurasi`;
    text += ` · ${unmeasuredCount} belum diperiksa\n`;
  } else if (unmeasuredCount > 0 && healthyCount === 0) {
    text += `${unmeasuredCount} source belum diperiksa (menunggu probe)\n`;
  } else if (notConfigured.length > 0) {
    text += `${healthyCount}/${configuredCount} source terkonfigurasi normal · ${notConfigured.length} belum dikonfigurasi\n`;
  } else {
    text += `${healthyCount}/${entries.length} source normal\n`;
  }

  const readerEvidenceCount = healthy.filter(([, snapshot]) => hasReaderPageEvidence(snapshot)).length;
  text += `${formatProbeCoverageSummary(entries, healthy, readerEvidenceCount, entries.length + missingCount, metadataById)}\n`;
  const decoded = healthy.filter(([, snapshot]) => hasReaderImageEvidence(snapshot)).length;
  if (decoded) text += `Gambar reader terdekode di server: ${decoded} sumber (satu sampel per sumber).\n`;

  if (unhealthy.length) {
    text += "\n*Perlu perhatian*\n";
    for (const [sourceId, snapshot] of unhealthy) {
      const guidance = failureGuidance(snapshot.lastFailureCode, snapshot.stage);
      const nsfwBadge = isSourceNsfw(sourceId, metadataById) ? " [NSFW]" : "";
      text += `${statusIcon(snapshot.status)} *${sourceDisplayName(sourceId)}*${nsfwBadge}\n`;
      text += `${snapshot.stage || "source"} · \`${snapshot.lastFailureCode || snapshot.status}\` · ${formatLatency(snapshot.latencyMs)}\n`;
      if (snapshot.status === "DEGRADED" && snapshot.lastFailureCode) {
        text += `Peringatan probe (${snapshot.consecutiveFailures}/3), reader belum tentu terganggu.\n`;
      }
      text += `→ ${guidance.action}\n\n`;
    }
  }

  if (slow.length) {
    text += "*Lambat*\n";
    for (const [sourceId, snapshot] of slow) {
      text += `🟠 ${sourceDisplayLabel(sourceId, metadataById)} · ${formatLatency(snapshot.latencyMs)}\n`;
    }
    text += "\n";
  }

  if (notConfigured.length > 0) {
    text += `⚪ Belum dikonfigurasi (non-alert): ${notConfigured.map(([id]) => sourceDisplayLabel(id, metadataById)).join(", ")}\n`;
  }

  if (!unhealthy.length && !slow.length) {
    if (averageLatency) text += `Rata-rata ${formatLatency(averageLatency)}\n`;
    text += unmeasuredCount > 0
      ? "Source yang terukur berjalan normal, tetapi status keseluruhan belum dapat dipastikan."
      : "Tidak ada tindakan.";
  }

  return text.trim();
}

export function formatCriticalAlert(snapshot: SourceHealthSnapshot): string {
  const guidance = failureGuidance(snapshot.lastFailureCode, snapshot.stage);
  let text = `${statusIcon(snapshot.status)} *${sourceDisplayName(snapshot.sourceId)} bermasalah*\n\n`;

  text += `*Dampak*\n${impactForStage(snapshot.stage)}\n\n`;
  text += `*Kemungkinan penyebab*\n${guidance.cause}\n\n`;
  text += `*Tindakan*\n${guidance.action}\n\n`;
  text += "*Status*\n";
  text += `${snapshot.consecutiveFailures} kegagalan berturut-turut\n`;
  if (snapshot.lastSuccessAt) {
    text += `Terakhir normal: ${formatWibTime(snapshot.lastSuccessAt)}\n`;
  }
  text += `Code: \`${snapshot.lastFailureCode || snapshot.status}\``;
  if (snapshot.stage) text += ` · Stage: \`${snapshot.stage}\``;
  if (snapshot.resolvedHost) text += `\nHost: \`${snapshot.resolvedHost}\``;
  text += `\n\n/recheck ${snapshot.sourceId}`;

  return text;
}

export function formatRecoveryAlert(
  snapshot: SourceHealthSnapshot,
  downtime?: string
): string {
  let text = `🟢 *${sourceDisplayName(snapshot.sourceId)} pulih*\n\n`;
  text += hasReaderImageEvidence(snapshot)
    ? "Satu gambar reader berhasil didekode di server.\n"
    : "Probe katalog kembali berhasil.\n";
  if (downtime) text += `Gangguan berlangsung ${downtime}.\n`;
  text += `Latency sekarang ${formatLatency(snapshot.latencyMs)}.\n\n`;
  text += "Tidak ada tindakan lanjutan.";
  return text;
}

export async function sendTelegramMessage(
  text: string,
  options: TelegramMessageOptions
): Promise<boolean> {
  const botToken = env.TELEGRAM_BOT_TOKEN;
  const chatId = env.TELEGRAM_CHAT_ID;

  if (!botToken || !chatId) {
    logger.warn("Telegram bot token or chat ID not configured. Skipping alert.", {
      severity: options.severity,
      fingerprint: options.fingerprint,
    });
    return false;
  }

  // Feature Flag: If automatic alerts are disabled, suppress non-manual alerts
  if (!options.isManualTest) {
    try {
      const { getDurableSiteConfig } = await import("@/server/lib/site/site-config-service");
      const siteConfig = await getDurableSiteConfig();
      if (siteConfig?.features?.telegramAlertsEnabled === false) {
        logger.info("Automatic Telegram alerts disabled by site config feature flag. Skipping alert.", {
          fingerprint: options.fingerprint,
        });
        return false;
      }
    } catch {
      logger.warn("Automatic Telegram alert skipped: site configuration could not be verified", {
        fingerprint: options.fingerprint,
      });
      return false;
    }
  }

  const now = new Date();
  let pendingAlert: AlertState | undefined;

  if (options.fingerprint) {
    if (
      options.severity === AlertSeverity.CRITICAL ||
      options.severity === AlertSeverity.WARNING
    ) {
      let state = await getAlertState(options.fingerprint);

      if (!state) {
        state = {
          fingerprint: options.fingerprint,
          firstSeen: now.toISOString(),
          lastSeen: now.toISOString(),
          consecutiveFailures: 1,
          alertedAt: null,
          recoveredAt: null,
          cooldownUntil: null,
        };
      } else {
        state.lastSeen = now.toISOString();
        state.consecutiveFailures += 1;
      }

      const threshold =
        options.event && FAST_ESCALATION_EVENTS.has(options.event) ? 1 : 3;

      if (state.consecutiveFailures < threshold) {
        await saveAlertState(state);
        logger.info(
          `Suppressing alert for ${options.fingerprint} (failure ${state.consecutiveFailures}/${threshold})`
        );
        return false;
      }

      if (state.cooldownUntil && new Date(state.cooldownUntil) > now) {
        await saveAlertState(state);
        logger.info(
          `Suppressing alert for ${options.fingerprint} (in cooldown until ${state.cooldownUntil})`
        );
        return false;
      }

      // Reserve a short retry interval without claiming delivery. The
      // previous confirmed alertedAt, if any, remains intact on failure.
      state.cooldownUntil = new Date(now.getTime() + 60_000).toISOString();
      pendingAlert = { ...state };
      await saveAlertState(state);
    } else if (options.severity === AlertSeverity.RECOVERY) {
      const state = await getAlertState(options.fingerprint);
      if (!state || !state.alertedAt) {
        if (state) {
          state.recoveredAt = now.toISOString();
          state.consecutiveFailures = 0;
          state.cooldownUntil = null;
          await saveAlertState(state);
        }
        return false;
      }
    }
  }

  async function finishDelivery() {
    if (!options.fingerprint) return true;
    const state = await getAlertState(options.fingerprint);
    if (!state) return true;
    if (pendingAlert && state.cooldownUntil === pendingAlert.cooldownUntil) {
      state.alertedAt = new Date().toISOString();
      state.cooldownUntil = new Date(Date.now() + 30 * 60 * 1000).toISOString();
      await saveAlertState(state);
    } else if (options.severity === AlertSeverity.RECOVERY && state.alertedAt) {
      state.alertedAt = null;
      state.recoveredAt = new Date().toISOString();
      state.consecutiveFailures = 0;
      state.cooldownUntil = null;
      await saveAlertState(state);
    }
    return true;
  }

  try {
    const response = await fetch(
      `https://api.telegram.org/bot${botToken}/sendMessage`,
      {
        method: "POST",
        signal: AbortSignal.timeout(5000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          parse_mode: "Markdown",
        }),
      }
    );

    if (!response.ok) {
      const errorText = await response.text();
      logger.error("Failed to send Telegram alert", { status: response.status });

      if (errorText.includes("can't parse entities")) {
        const fallbackResponse = await fetch(
          `https://api.telegram.org/bot${botToken}/sendMessage`,
          {
            method: "POST",
            signal: AbortSignal.timeout(5000),
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              chat_id: chatId,
              text,
            }),
          }
        );

        if (fallbackResponse.ok) {
          logger.info("Successfully delivered Telegram alert via plain-text fallback");
          return await finishDelivery();
        }
        void fallbackResponse.body?.cancel().catch(() => undefined);
        logger.error("Failed to send Telegram alert plain-text fallback", {
          status: fallbackResponse.status,
        });
      }

      return false;
    }

    return await finishDelivery();
  } catch {
    // Do not log fetch exception messages which may include the bot URL.
    logger.error("Telegram notifier error");
    return false;
  }
}
