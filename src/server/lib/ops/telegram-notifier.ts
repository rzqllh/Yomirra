import { env } from "@/env";
import { logger } from "@/shared/logger";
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

import { splitTelegramHtmlMessage, stripTelegramHtml, TELEGRAM_MAX_MESSAGE_LENGTH } from "./telegram-format";

export interface TelegramMessageOptions {
  severity: AlertSeverity;
  sourceId?: string;
  event?: string;
  stage?: string;
  fingerprint?: string;
  isManualTest?: boolean;
  parseMode?: "Markdown" | "HTML";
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
  const readerEvidenceCount = healthy.filter(([, snapshot]) => hasReaderPageEvidence(snapshot)).length;
  const decoded = healthy.filter(([, snapshot]) => hasReaderImageEvidence(snapshot)).length;

  const esc = (v: string) =>
    v.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

  const sections: string[] = [];
  sections.push(`<b>Yomirra · Health</b>\n${esc(formatWibTime(timestamp))}`);

  const summaryLines = [
    missingCount
      ? `${entries.length} dari ${entries.length + missingCount} source diperiksa`
      : `${entries.length} source diperiksa`,
  ];
  if (unhealthy.length > 0) {
    let line = `${healthyCount} normal · ${unhealthy.length} perlu perhatian`;
    if (notConfigured.length > 0) line += ` · ${notConfigured.length} belum dikonfigurasi`;
    if (unmeasuredCount > 0) line += ` · ${unmeasuredCount} belum diperiksa`;
    summaryLines.push(line);
  } else if (unmeasuredCount > 0 && healthyCount > 0) {
    let line = `${healthyCount} normal`;
    if (notConfigured.length > 0) line += ` · ${notConfigured.length} belum dikonfigurasi`;
    line += ` · ${unmeasuredCount} belum diperiksa`;
    summaryLines.push(line);
  } else if (unmeasuredCount > 0 && healthyCount === 0) {
    summaryLines.push(`${unmeasuredCount} source belum diperiksa (menunggu probe)`);
  } else if (notConfigured.length > 0) {
    summaryLines.push(`${healthyCount}/${configuredCount} source terkonfigurasi normal · ${notConfigured.length} belum dikonfigurasi`);
  } else {
    summaryLines.push(`${healthyCount}/${entries.length} source normal`);
  }
  summaryLines.push(esc(formatProbeCoverageSummary(entries, healthy, readerEvidenceCount, entries.length + missingCount, metadataById)));
  if (decoded) {
    summaryLines.push(`Gambar reader terdekode di server: ${decoded} sumber (satu sampel per sumber).`);
  }
  sections.push(summaryLines.join("\n"));

  if (unhealthy.length) {
    const lines = unhealthy.map(([sourceId, snapshot]) => {
      const guidance = failureGuidance(snapshot.lastFailureCode, snapshot.stage);
      const nsfwBadge = isSourceNsfw(sourceId, metadataById) ? " [NSFW]" : "";
      const code = esc(snapshot.lastFailureCode || snapshot.status);
      const stage = esc(snapshot.stage || "source");
      const warn = snapshot.status === "DEGRADED" && snapshot.lastFailureCode
        ? `\nPeringatan probe (${snapshot.consecutiveFailures}/3), reader belum tentu terganggu.`
        : "";
      return `${statusIcon(snapshot.status)} <b>${esc(sourceDisplayName(sourceId))}</b>${nsfwBadge}\n${stage} · <code>${code}</code> · ${esc(formatLatency(snapshot.latencyMs))}${warn}\n→ ${esc(guidance.action)}`;
    });
    sections.push(`<b>Perlu perhatian</b>\n${lines.join("\n\n")}`);
  }

  if (slow.length) {
    const lines = slow.map(
      ([sourceId, snapshot]) => `🟠 ${esc(sourceDisplayLabel(sourceId, metadataById))} · ${esc(formatLatency(snapshot.latencyMs))}`,
    );
    sections.push(`<b>Lambat</b>\n${lines.join("\n")}`);
  }

  if (notConfigured.length > 0) {
    sections.push(
      `⚪ Belum dikonfigurasi (non-alert): ${notConfigured.map(([id]) => esc(sourceDisplayLabel(id, metadataById))).join(", ")}`,
    );
  }

  if (!unhealthy.length && !slow.length) {
    const tail: string[] = [];
    if (averageLatency) tail.push(`Rata-rata ${esc(formatLatency(averageLatency))}`);
    tail.push(
      unmeasuredCount > 0
        ? "Source yang terukur berjalan normal, tetapi status keseluruhan belum dapat dipastikan."
        : "Tidak ada tindakan.",
    );
    sections.push(tail.join("\n"));
  }

  return sections.join("\n\n").trim();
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

  const parseMode = options.parseMode ?? "Markdown";
  const chunks =
    parseMode === "HTML"
      ? splitTelegramHtmlMessage(text, TELEGRAM_MAX_MESSAGE_LENGTH)
      : [text];

  async function postTelegramChunk(chunk: string): Promise<boolean> {
    const response = await fetch(
      `https://api.telegram.org/bot${botToken}/sendMessage`,
      {
        method: "POST",
        signal: AbortSignal.timeout(5000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text: chunk,
          parse_mode: parseMode,
        }),
      }
    );

    if (!response.ok) {
      const errorText = await response.text();
      logger.error("Failed to send Telegram alert", { status: response.status });

      if (response.status === 400 && errorText.includes("can't parse entities")) {
        const plainFallback = parseMode === "HTML" ? stripTelegramHtml(chunk) : chunk;
        const fallbackResponse = await fetch(
          `https://api.telegram.org/bot${botToken}/sendMessage`,
          {
            method: "POST",
            signal: AbortSignal.timeout(5000),
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              chat_id: chatId,
              text: plainFallback,
            }),
          }
        );

        if (fallbackResponse.ok) {
          logger.info("Successfully delivered Telegram alert via plain-text fallback");
          return true;
        }
        void fallbackResponse.body?.cancel().catch(() => undefined);
        logger.error("Failed to send Telegram alert plain-text fallback", {
          status: fallbackResponse.status,
        });
      }

      return false;
    }

    return true;
  }

  try {
    for (const chunk of chunks) {
      const ok = await postTelegramChunk(chunk);
      if (!ok) return false;
    }
    return await finishDelivery();
  } catch {
    // Do not log fetch exception messages which may include the bot URL.
    logger.error("Telegram notifier error");
    return false;
  }
}
