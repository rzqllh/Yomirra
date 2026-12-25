import { readRuntimeEnv } from "@/server/config/runtime-env.schema";
import { readPublicEnv } from "@/shared/config/public-env.schema";
import { telegramUpdateSchema } from "@/server/common/validation/ops-input.schema";
import { after, NextResponse } from "next/server";
import { env } from "@/server/config/env";
import { secretsEqual } from "@/server/lib/auth/admin-auth";
import { readBoundedJson } from "@/server/lib/security/read-bounded-json";
import { logger } from "@/server/config/logger";
import { sendTelegramMessage, type TelegramMessageOptions } from "@/server/lib/ops/telegram-notifier";
import { AlertSeverity } from "@/server/lib/ops/severity";
import { redis, isRedisConfigured } from "@/server/lib/cache/redis";
import { getSourceMetadata } from "@/shared/sources/source-registry";
import { isDiscoverySourceSystemEligible } from "@/shared/sources/discovery-source-policy";
import { getRuntimeSource, getRuntimeSources } from "@/server/lib/sources/runtime-sources";
import { sourceHealthStore } from "@/server/lib/sources/health/health-store";
import { probeSourceHealth } from "@/server/lib/sources/health/probe";
import { hasReaderImageEvidence, hasReaderPageEvidence } from "@/server/lib/sources/health/probe-coverage";
import { describeHealthEvidence } from "@/server/lib/sources/health/health-evidence";
import type { SourceHealthSnapshot } from "@/server/lib/sources/health/types";
import { notifySourceHealthTransition, sendHealthDigest } from "@/server/lib/ops/health-digest";
import { collectOpsStackState, formatOpsStackReport, formatStackQuotaSection } from "@/server/lib/ops/ops-stack-state";
import { buildOperationsOverview } from "@/server/lib/ops/operations-overview";
import { triggerBackgroundProbe } from "@/server/lib/sources/health/background-probe";
import { getUnifiedCatalogMode } from "@/server/lib/catalog/shadow-comparator";
import {
  failureGuidance,
  formatLatency,
  formatWibTime,
  isNotConfiguredSnapshot,
  isSourceNsfw,
  sortEntriesSfwFirst,
  sourceDisplayLabel,
  sourceDisplayName,
  statusIcon,
  type SourceMetadataMap,
} from "@/server/lib/ops/message-format";

export const dynamic = "force-dynamic";

function isFreshOpsSnapshot(
  snapshot: SourceHealthSnapshot | null | undefined,
  nowMs = Date.now()
): snapshot is SourceHealthSnapshot {
  return Boolean(snapshot && describeHealthEvidence(snapshot, nowMs).listingFresh);
}

export async function POST(req: Request) {
  const secretToken = req.headers.get("x-telegram-bot-api-secret-token");
  if (!env.TELEGRAM_WEBHOOK_SECRET || !secretToken || !secretsEqual(secretToken, env.TELEGRAM_WEBHOOK_SECRET)) {
    logger.warn("Unauthorized webhook attempt: invalid or missing secret token");
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const parsedBody = await readBoundedJson(req, 64 * 1024);
    if (!parsedBody.ok) {
      return NextResponse.json(
        { error: parsedBody.status === 413 ? "Payload too large" : "Invalid payload" },
        { status: parsedBody.status },
      );
    }
    const parsed = telegramUpdateSchema.safeParse(parsedBody.data);
    if (!parsed.success) return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
    const message = parsed.data.message;
    if (!message?.text || !message.chat) {
      return NextResponse.json({ success: true });
    }

    const chatId = message.chat.id.toString();
    const text = message.text.trim();

    if (!env.TELEGRAM_ALLOWED_CHAT_IDS) {
      logger.warn("Unauthorized webhook attempt: TELEGRAM_ALLOWED_CHAT_IDS is not configured");
      return NextResponse.json({ success: true });
    }

    const allowed = env.TELEGRAM_ALLOWED_CHAT_IDS.split(",").map((value) => value.trim());
    if (!allowed.includes(chatId)) {
      logger.warn(`Unauthorized webhook attempt from chat ID: ${chatId}`);
      return NextResponse.json({ success: true });
    }

    if (!text.startsWith("/")) {
      return NextResponse.json({ success: true });
    }

    try {
      const rateLimitKey = `yomirra:ops:rl:telegram:${chatId}`;
      const currentCount = await redis.incr(rateLimitKey);
      if (currentCount === 1) await redis.expire(rateLimitKey, 60);
      if (currentCount > 10) {
        return NextResponse.json({ success: true });
      }
    } catch {
      // Commands remain available if Redis is temporarily unavailable.
    }

    const args = text.split(/\s+/);
    const command = args[0].toLowerCase();

    // This scope is reached only after webhook secret and chat authorization.
    const sendCommandReply = (message: string, options: TelegramMessageOptions) =>
      sendTelegramMessage(message, { ...options, isManualTest: true });

    switch (command) {
      case "/start":
      case "/help": {
        let message = "🤖 *Yomirra Ops Bot — Perintah Operasional*\n\n";
        message += "• `/status` — Ringkasan sumber, infrastruktur, dan bukti probe tersimpan\n";
        message += "• `/health` — Jalankan probe katalog\n";
        message += "• `/infra` (`/ops`, `/stack`) — Status infrastruktur\n";
        message += "• `/catalog` — Mode katalog dan snapshot aktif\n";
        message += "• `/quota` — Metrik lokal dan ketersediaan data penggunaan akun\n";
        message += "• `/sources` — Daftar semua source aktif (SFW & NSFW) & status terkini\n";
        message += "• `/source <id>` — Detail kesehatan, rolling stats 24j, & latency\n";
        message += "• `/issues` (`/errors`) — Daftar kendala aktif\n";
        message += "• `/recheck <id>` — Trigger deep probe langsung ke source tertentu\n";
        message += "• `/version` — Info lingkungan runtime, commit SHA, Unified Catalog, & Redis\n";
        message += "• `/help` — Panduan daftar perintah ini";
        await sendCommandReply(message, { severity: AlertSeverity.INFO });
        break;
      }

      case "/health":
        await sendHealthDigest(false, true);
        break;

      case "/status": {
        const overview = await buildOperationsOverview();
        if (overview.hasStale) {
          await triggerBackgroundProbe((task) => {
            try {
              after(() => task);
            } catch {
              void task;
            }
          }).catch(() => false);
        }
        await sendCommandReply(overview.text, { severity: AlertSeverity.INFO });
        break;
      }

      case "/catalog":
      case "/quota": {
        const stack = await collectOpsStackState();
        const report = command === "/catalog"
          ? `*KATALOG*\nMode: \`${stack.catalog.mode}\` · Pointer: \`${stack.catalog.activePointerState}\`\nSnapshot: \`${stack.catalog.pinnedSnapshotShort ?? stack.catalog.primarySnapshotShort ?? "belum terverifikasi"}\``
          : formatStackQuotaSection(stack);
        await sendCommandReply(report, { severity: AlertSeverity.INFO });
        break;
      }

      case "/infra":
      case "/ops":
      case "/stack": {
        const stack = await collectOpsStackState();
        const report = formatOpsStackReport(stack);
        await sendCommandReply(report, { severity: AlertSeverity.INFO });
        break;
      }

      case "/sources": {
        const runtimeSources = await getRuntimeSources();
        const active = runtimeSources.filter(isDiscoverySourceSystemEligible);
        const snapshots = await sourceHealthStore.getAllSnapshots(active.map((source) => source.id));
        const nowMs = Date.now();
        const sfwSources = active.filter((source) => !source.isNsfw);
        const nsfwSources = active.filter((source) => Boolean(source.isNsfw));

        const formatSourceGroup = async (
          title: string,
          group: typeof active,
        ): Promise<string> => {
          if (group.length === 0) return "";
          let section = `*${title} (${group.length})*\n`;
          for (const source of group) {
            const rawSnapshot = snapshots[source.id];
            const snapshot = isFreshOpsSnapshot(rawSnapshot, nowMs) ? rawSnapshot : undefined;
            const notConfigured = isNotConfiguredSnapshot(snapshot);
            const status = notConfigured ? "UNKNOWN · NOT_CONFIGURED" : snapshot?.status || "UNKNOWN";
            const evidence = describeHealthEvidence(rawSnapshot, nowMs);
            const rolling = await sourceHealthStore.getRollingStats(source.id);

            section += `${statusIcon(snapshot?.status || "UNKNOWN")} *${source.name}* (\`${source.id}\`) · ${status}`;
            section += ` · ${evidence.status}`;
            if (!notConfigured && snapshot?.latencyMs && Number.isFinite(snapshot.latencyMs) && snapshot.latencyMs > 0) {
              section += ` · ${formatLatency(snapshot.latencyMs)}`;
            }
            if (rolling.hasSufficientData && rolling.successRate !== "-") {
              section += ` · ${rolling.successRate} (24j)`;
            }
            section += "\n";
          }
          return section;
        };

        let message = `📚 *Yomirra · Sources*\n\n${active.length} source aktif (${sfwSources.length} SFW · ${nsfwSources.length} NSFW)\n\n`;
        const sfwSection = await formatSourceGroup("SFW", sfwSources);
        const nsfwSection = await formatSourceGroup("NSFW", nsfwSources);
        if (sfwSection) message += `${sfwSection}\n`;
        if (nsfwSection) message += `${nsfwSection}\n`;

        message += "_Gunakan `/source <id>` untuk detail atau `/recheck <id>` untuk probe._";
        await sendCommandReply(message.trim(), { severity: AlertSeverity.INFO });
        break;
      }

      case "/source": {
        const sourceId = args[1]?.toLowerCase();
        if (!sourceId) {
          await sendCommandReply("Gunakan: `/source <id>`\nContoh: `/source shinigami`", {
            severity: AlertSeverity.INFO,
          });
          break;
        }

        const meta = (await getRuntimeSource(sourceId)) ?? getSourceMetadata(sourceId);
        if (!meta) {
          await sendCommandReply(`Source \`${sourceId}\` tidak ditemukan di registry.`, {
            severity: AlertSeverity.WARNING,
          });
          break;
        }

        const rawSnapshot = await sourceHealthStore.getSnapshot(sourceId);
        const snapshot = isFreshOpsSnapshot(rawSnapshot) ? rawSnapshot : null;
        const rolling = await sourceHealthStore.getRollingStats(sourceId);
        const status = snapshot?.status || "UNKNOWN";
        const notConfigured = isNotConfiguredSnapshot(snapshot);
        const evidence = describeHealthEvidence(rawSnapshot);
        const nsfwTag = meta.isNsfw ? " [NSFW]" : "";

        let message = `🔎 *${meta.name}${nsfwTag}* (\`${meta.id}\`)\n\n`;
        message += `Status: ${statusIcon(status)} ${notConfigured ? "UNKNOWN · NOT_CONFIGURED" : status}\n`;
        message += `Operasional: ${evidence.status}${evidence.diagnostic?.httpStatus ? ` · HTTP ${evidence.diagnostic.httpStatus}` : ""}\n`;
        if (evidence.readerAt) message += `Decode reader: ${formatWibTime(evidence.readerAt)}${evidence.readerFresh ? "" : " (kedaluwarsa)"}\n`;
        message += `Latency terkini: ${notConfigured ? "belum dikonfigurasi" : snapshot && snapshot.latencyMs ? formatLatency(snapshot.latencyMs) : "belum terukur"}\n`;
        if (rawSnapshot?.lastCheckedAt) {
          message += `Terakhir dicek: ${formatWibTime(rawSnapshot.lastCheckedAt)}${snapshot ? "" : " (kedaluwarsa)"}\n`;
        }

        message += "\n*Statistik 24 Jam*\n";
        message += `• Success rate: ${rolling.successRate}\n`;
        message += `• p95 Latency: ${rolling.p95Latency}\n`;
        message += `• Sampel: ${rolling.totalSamples} probe${rolling.hasSufficientData ? "" : " (butuh ≥3 sampel)"}\n`;

        if (isNotConfiguredSnapshot(snapshot)) {
          const guidance = failureGuidance("NOT_CONFIGURED", snapshot?.stage);
          message += "\n*Status Konfigurasi*\n";
          message += `\`NOT_CONFIGURED\`\n${guidance.cause}\n\n*Tindakan*\n${guidance.action}\n`;
        } else if (snapshot && snapshot.status !== "HEALTHY" && snapshot.status !== "UNKNOWN") {
          const guidance = failureGuidance(snapshot.lastFailureCode, snapshot.stage);
          message += "\n*Masalah Terdeteksi*\n";
          message += `\`${snapshot.lastFailureCode || snapshot.status}\``;
          if (snapshot.stage) message += ` · stage \`${snapshot.stage}\``;
          message += `\n${guidance.cause}\n\n*Tindakan*\n${guidance.action}\n`;
        } else if (status === "UNKNOWN") {
          message += "\n_Source ini belum memiliki probe katalog segar._\n";
        }

        message += `\nPerintah recheck: \`/recheck ${meta.id}\``;
        await sendCommandReply(message.trim(), { severity: AlertSeverity.INFO });
        break;
      }

      case "/issues":
      case "/errors": {
        const runtimeSources = await getRuntimeSources();
        const eligibleSources = runtimeSources.filter(isDiscoverySourceSystemEligible);
        const sourceIds = eligibleSources.map((source) => source.id);
        const metadataMap: SourceMetadataMap = new Map(
          eligibleSources.map((source) => [source.id.toLowerCase().trim(), { isNsfw: source.isNsfw }]),
        );
        const snapshots = await sourceHealthStore.getAllSnapshots(sourceIds);
        const nowMs = Date.now();
        const activeErrors: Array<[string, SourceHealthSnapshot]> = [];
        const coverage = new Map<string, string[]>();
        const dispositions = {
          "Not configured": "Belum dikonfigurasi",
          Disabled: "Dinonaktifkan",
          "Cache-only": "Hanya tersedia dari cache",
          Stale: "Bukti probe kedaluwarsa",
          Unknown: "Bukti operasional belum lengkap",
          Operational: "Operasional terverifikasi",
        };
        for (const sourceId of sourceIds) {
          const snap = snapshots[sourceId];
          const { status } = describeHealthEvidence(snap, nowMs);
          if (status === "Degraded" || status === "Unavailable") {
            if (snap) activeErrors.push([sourceId, snap]);
            continue;
          }
          const label = dispositions[status];
          const sources = coverage.get(label) ?? [];
          sources.push(sourceDisplayLabel(sourceId, metadataMap));
          coverage.set(label, sources);
        }

        const coverageNote = [...coverage]
          .map(([label, sources]) => `_${label} (${sources.length}): ${sources.join(", ")}_`)
          .join("\n");

        if (activeErrors.length === 0) {
          const message = ["*Tidak ada error aktif pada bukti probe yang masih berlaku*", coverageNote]
            .filter(Boolean).join("\n\n");
          await sendCommandReply(message, { severity: AlertSeverity.INFO });
          break;
        }

        const sortedErrors = sortEntriesSfwFirst(activeErrors, metadataMap);
        let message = `⚠️ *Error aktif · ${sortedErrors.length}*\n\n`;
        for (const [sourceId, snapshot] of sortedErrors) {
          const guidance = failureGuidance(snapshot.lastFailureCode, snapshot.stage);
          const tag = isSourceNsfw(sourceId, metadataMap) ? " [NSFW]" : "";
          message += `${statusIcon(snapshot.status)} *${sourceDisplayName(sourceId)}${tag}* (\`${sourceId}\`)\n`;
          const httpStatus = snapshot.lastFailureHttpStatus ? ` · HTTP ${snapshot.lastFailureHttpStatus}` : "";
          message += `${snapshot.stage || "source"} · \`${snapshot.lastFailureCode || snapshot.status}\`${httpStatus}\n`;
          message += `→ ${guidance.action}\n`;
          message += `Langkah: \`/recheck ${sourceId}\`\n\n`;
        }

        await sendCommandReply([message.trim(), coverageNote].filter(Boolean).join("\n\n"), {
          severity: AlertSeverity.WARNING,
        });
        break;
      }

      case "/recheck": {
        const sourceId = args[1]?.toLowerCase();
        if (!sourceId) {
          await sendCommandReply("Gunakan: `/recheck <id>`\nContoh: `/recheck shinigami`", {
            severity: AlertSeverity.INFO,
          });
          break;
        }

        const meta = (await getRuntimeSource(sourceId)) ?? getSourceMetadata(sourceId);
        if (!meta) {
          await sendCommandReply(`Source \`${sourceId}\` tidak ditemukan di registry.`, {
            severity: AlertSeverity.WARNING,
          });
          break;
        }

        try {
          const recheckLimitKey = `yomirra:ops:rl:recheck:${sourceId}`;
          const count = await redis.incr(recheckLimitKey);
          if (count === 1) await redis.expire(recheckLimitKey, 60);
          if (count > 2) {
            await sendCommandReply(
              `Recheck *${meta.name}* terlalu sering. Tunggu sekitar 1 menit sebelum mencoba lagi.`,
              { severity: AlertSeverity.WARNING }
            );
            break;
          }
        } catch {
          // A probe is still useful when Redis is unavailable.
        }

        await sendCommandReply(`Mengecek ulang *${meta.name}*…`, {
          severity: AlertSeverity.INFO,
        });

        try {
          const snapshot = await probeSourceHealth(sourceId, {
            deep: true,
            decodeImage: true,
            signal: AbortSignal.timeout(25000),
            onTransition: async transition => { await notifySourceHealthTransition(transition).catch(() => false); },
          });

          if (snapshot.status === "HEALTHY") {
            const stageSummary = hasReaderImageEvidence(snapshot)
              ? "listing + detail + chapter + satu gambar reader terdekode di server"
              : hasReaderPageEvidence(snapshot)
              ? "listing + detail + chapter + referensi halaman"
              : snapshot.metadata?.pagesSkipped
                ? `deep probe hingga stage \`${snapshot.stage || "chapters"}\` (halaman dilewati: \`${snapshot.metadata.pagesSkipped}\`)`
                : `deep probe hingga stage \`${snapshot.stage || "search"}\``;
            let reply = `🟢 *${meta.name} normal*\n\n`;
            reply += `• Stage diuji: ${stageSummary}\n`;
            reply += `• Latency: ${formatLatency(snapshot.latencyMs)}\n`;
            if (snapshot.resolvedHost) reply += `• Host: \`${snapshot.resolvedHost}\`\n`;
            reply += "\nTidak ada tindakan lanjutan yang diperlukan.";
            await sendCommandReply(reply, { severity: AlertSeverity.INFO });
          } else if (isNotConfiguredSnapshot(snapshot)) {
            const guidance = failureGuidance("NOT_CONFIGURED", snapshot.stage);
            let reply = `⚪ *${meta.name} belum dikonfigurasi*\n\n`;
            reply += "• Status: `UNKNOWN` (`NOT_CONFIGURED`)\n";
            if (snapshot.stage) reply += `• Stage: \`${snapshot.stage}\`\n`;
            reply += `\n*Catatan*\n${guidance.cause}\n\n*Tindakan*\n${guidance.action}`;
            await sendCommandReply(reply, { severity: AlertSeverity.INFO });
          } else {
            const guidance = failureGuidance(snapshot.lastFailureCode, snapshot.stage);
            let reply = `${statusIcon(snapshot.status)} *${meta.name} masih bermasalah*\n\n`;
            reply += `• Status: \`${snapshot.status}\`\n`;
            reply += `• Code: \`${snapshot.lastFailureCode || "UNKNOWN_ERROR"}\`\n`;
            if (snapshot.stage) reply += `• Stage: \`${snapshot.stage}\`\n`;
            reply += `• Latency: ${formatLatency(snapshot.latencyMs)}\n`;
            reply += `\n*Penyebab*\n${guidance.cause}\n\n*Tindakan*\n${guidance.action}`;
            await sendCommandReply(reply, { severity: AlertSeverity.WARNING });
          }
        } catch {
          await sendCommandReply(
            `🔴 *Recheck ${meta.name} gagal dieksekusi*\n\nProbe dibatalkan atau tidak selesai dalam batas waktu.`,
            { severity: AlertSeverity.CRITICAL }
          );
        }
        break;
      }

      case "/version": {
        const runtimeSources = await getRuntimeSources();
        const activeSources = runtimeSources.filter(isDiscoverySourceSystemEligible).length;
        const totalSources = runtimeSources.length;
        const commitHash =
          readRuntimeEnv("VERCEL_GIT_COMMIT_SHA", process.env.VERCEL_GIT_COMMIT_SHA) ||
          readPublicEnv("NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA", process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA) ||
          "local";
        const envName = readRuntimeEnv("VERCEL_ENV", process.env.VERCEL_ENV) || process.env.NODE_ENV || "development";

        let message = `⚙️ *Yomirra · Ops & Sistem*\n\n`;
        message += `• Environment: \`${envName}\`\n`;
        message += `• Commit: \`${commitHash.substring(0, 7)}\`\n`;
        message += `• Unified Catalog: \`${getUnifiedCatalogMode()}\`\n`;
        message += `• Source aktif: ${activeSources} / ${totalSources}\n`;
        message += `• Cache/Redis: ${isRedisConfigured ? "✅ Terhubung (Upstash)" : "⚠️ In-Memory Fallback"}\n`;
        message += `• App URL: ${env.NEXT_PUBLIC_APP_URL || "https://www.yomirra.web.id"}`;

        await sendCommandReply(message, { severity: AlertSeverity.INFO });
        break;
      }

      default:
        await sendCommandReply(
          `Perintah \`${command}\` tidak dikenali.\nKetik \`/help\` untuk melihat daftar perintah.`,
          { severity: AlertSeverity.INFO }
        );
        break;
    }

    return NextResponse.json({ success: true });
  } catch (error: any) {
    logger.error("Telegram webhook error", { error: error.message });
    return NextResponse.json({ success: true });
  }
}
