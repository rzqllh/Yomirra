import { NextResponse } from "next/server";
import { env } from "@/env";
import { secretsEqual } from "@/server/lib/auth/admin-auth";
import { readBoundedJson } from "@/server/lib/security/read-bounded-json";
import { logger } from "@/shared/logger";
import { sendTelegramMessage } from "@/server/lib/ops/telegram-notifier";
import { AlertSeverity } from "@/server/lib/ops/severity";
import { redis, isRedisConfigured } from "@/server/lib/cache/redis";
import { getPendingSourceMetadata, getSourceMetadata } from "@/shared/sources/source-registry";
import { isDiscoverySourceSystemEligible } from "@/shared/sources/discovery-source-policy";
import { getRuntimeSource, getRuntimeSources } from "@/server/lib/sources/runtime-sources";
import { sourceHealthStore } from "@/server/lib/sources/health/health-store";
import { probeSourceHealth } from "@/server/lib/sources/health/probe";
import { hasReaderPageEvidence } from "@/server/lib/sources/health/probe-coverage";
import type { SourceHealthSnapshot } from "@/server/lib/sources/health/types";
import { sendHealthDigest } from "@/server/lib/ops/health-digest";
import { collectOpsStackState, formatCompactStackLine, formatOpsStackReport, formatStackQuotaSection } from "@/server/lib/ops/ops-stack-state";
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

const MAX_OPS_SNAPSHOT_AGE_MS = 12 * 60 * 60 * 1000;

function isFreshOpsSnapshot(
  snapshot: SourceHealthSnapshot | null | undefined,
  nowMs = Date.now()
): snapshot is SourceHealthSnapshot {
  if (!snapshot?.lastCheckedAt) return false;
  const checkedMs = Date.parse(snapshot.lastCheckedAt);
  return Number.isFinite(checkedMs) && checkedMs <= nowMs && nowMs - checkedMs <= MAX_OPS_SNAPSHOT_AGE_MS;
}

async function collectSourceEvidence() {
  const runtimeSources = await getRuntimeSources();
  const stagedKiryuu = getPendingSourceMetadata("kiryuu");
  const sources = stagedKiryuu && !runtimeSources.some(source => source.id === stagedKiryuu.id)
    ? [...runtimeSources, stagedKiryuu]
    : runtimeSources;
  const eligibleSources = sources.filter(isDiscoverySourceSystemEligible);
  const metadata: SourceMetadataMap = new Map(
    sources.map(source => [source.id, { isNsfw: source.isNsfw }]),
  );
  const snapshots = await sourceHealthStore.getAllSnapshots(eligibleSources.map(source => source.id));
  const now = Date.now();
  const issues: Array<[string, SourceHealthSnapshot]> = [];
  const coverage = new Map<string, string[]>();

  for (const source of sources) {
    const snapshot = snapshots[source.id];
    let label: string;
    if (!isDiscoverySourceSystemEligible(source)) label = "Dinonaktifkan";
    else if (!snapshot) label = "Belum diperiksa";
    else if (!isFreshOpsSnapshot(snapshot, now)) label = "Bukti probe kedaluwarsa";
    else if (isNotConfiguredSnapshot(snapshot)) label = "Belum dikonfigurasi";
    else if (snapshot.status === "UNKNOWN" || !snapshot.status) label = "Bukti probe belum cukup";
    else if (snapshot.status === "HEALTHY") {
      label = hasReaderPageEvidence(snapshot) ? "Referensi halaman tersedia" : "Probe normal pada tahap yang diperiksa";
    } else {
      issues.push([source.id, snapshot]);
      continue;
    }
    const names = coverage.get(label) ?? [];
    names.push(`${source.name}${source.isNsfw ? " [NSFW]" : ""}`);
    coverage.set(label, names);
  }

  return {
    issues: sortEntriesSfwFirst(issues, metadata),
    metadata,
    coverage: [...coverage].map(([label, names]) => `_${label} (${names.length}): ${names.join(", ")}_`).join("\n"),
  };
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
    const body = parsedBody.data as any;
    if (!body?.message?.text) {
      return NextResponse.json({ success: true });
    }

    const chatId = body.message.chat.id.toString();
    const text = body.message.text.trim();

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

    switch (command) {
      case "/start":
      case "/help": {
        let message = "🤖 *Yomirra Ops Bot — Perintah Operasional*\n\n";
        message += "• `/status` — Ringkasan bukti probe tersimpan dan status stack\n";
        message += "• `/health` — Jalankan probe sumber yang tersedia\n";
        message += "• `/infra` (`/ops`, `/stack`) — Status stack dan kuota lokal\n";
        message += "• `/catalog` — Mode dan pointer katalog\n";
        message += "• `/quota` — Penghitung kuota lokal\n";
        message += "• `/sources` — Daftar semua source aktif (SFW & NSFW) & status terkini\n";
        message += "• `/source <id>` — Detail kesehatan, rolling stats 24j, & latency\n";
        message += "• `/issues` (`/errors`) — Kendala aktif dan cakupan probe\n";
        message += "• `/recheck <id>` — Trigger deep probe langsung ke source tertentu\n";
        message += "• `/version` — Info lingkungan runtime, commit SHA, Unified Catalog, & Redis\n";
        message += "• `/help` — Panduan daftar perintah ini";
        await sendTelegramMessage(message, { severity: AlertSeverity.INFO });
        break;
      }

      case "/health":
        await sendHealthDigest();
        break;

      case "/status": {
        const [evidence, stack] = await Promise.all([collectSourceEvidence(), collectOpsStackState()]);
        const problems = evidence.issues.map(([id, snapshot]) =>
          `• ${sourceDisplayLabel(id, evidence.metadata)} · ${snapshot.lastFailureCode || snapshot.status}`,
        );
        await sendTelegramMessage([
          "*Yomirra · Status*",
          `Masalah aktif pada bukti probe segar: ${problems.length}`,
          problems.join("\n"),
          evidence.coverage,
          "_Decode gambar reader belum diukur._",
          formatCompactStackLine(stack),
        ].filter(Boolean).join("\n\n"), { severity: AlertSeverity.INFO });
        break;
      }

      case "/catalog": {
        const { catalog } = await collectOpsStackState();
        const snapshot = catalog.activePointerState === "slot-b" ? catalog.standbySnapshotShort
          : catalog.activePointerState === "slot-a" || catalog.activePointerState === "null-default-a"
            ? catalog.primarySnapshotShort : null;
        await sendTelegramMessage(
          `*Yomirra · Katalog*\nMode: \`${catalog.mode}\`\nPointer: \`${catalog.activePointerState}\`\nSnapshot terpilih: ${snapshot ? `\`${snapshot}\`` : "belum terverifikasi"}`,
          { severity: AlertSeverity.INFO },
        );
        break;
      }

      case "/quota": {
        const stack = await collectOpsStackState();
        await sendTelegramMessage(formatStackQuotaSection(stack), { severity: AlertSeverity.INFO });
        break;
      }

      case "/infra":
      case "/ops":
      case "/stack": {
        const stack = await collectOpsStackState();
        const report = formatOpsStackReport(stack);
        await sendTelegramMessage(report, { severity: AlertSeverity.INFO });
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
            const rolling = await sourceHealthStore.getRollingStats(source.id);

            section += `${statusIcon(snapshot?.status || "UNKNOWN")} *${source.name}* (\`${source.id}\`) · ${status}`;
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
        await sendTelegramMessage(message.trim(), { severity: AlertSeverity.INFO });
        break;
      }

      case "/source": {
        const sourceId = args[1]?.toLowerCase();
        if (!sourceId) {
          await sendTelegramMessage("Gunakan: `/source <id>`\nContoh: `/source shinigami`", {
            severity: AlertSeverity.INFO,
          });
          break;
        }

        const meta = (await getRuntimeSource(sourceId)) ?? getSourceMetadata(sourceId);
        if (!meta) {
          await sendTelegramMessage(`Source \`${sourceId}\` tidak ditemukan di registry.`, {
            severity: AlertSeverity.WARNING,
          });
          break;
        }

        const rawSnapshot = await sourceHealthStore.getSnapshot(sourceId);
        const snapshot = isFreshOpsSnapshot(rawSnapshot) ? rawSnapshot : null;
        const rolling = await sourceHealthStore.getRollingStats(sourceId);
        const status = snapshot?.status || "UNKNOWN";
        const notConfigured = isNotConfiguredSnapshot(snapshot);
        const nsfwTag = meta.isNsfw ? " [NSFW]" : "";

        let message = `🔎 *${meta.name}${nsfwTag}* (\`${meta.id}\`)\n\n`;
        message += `Status: ${statusIcon(status)} ${notConfigured ? "UNKNOWN · NOT_CONFIGURED" : status}\n`;
        message += `Latency terkini: ${notConfigured ? "belum dikonfigurasi" : snapshot && snapshot.latencyMs ? formatLatency(snapshot.latencyMs) : "belum terukur"}\n`;
        if (rawSnapshot?.lastCheckedAt) {
          message += `Terakhir dicek: ${formatWibTime(rawSnapshot.lastCheckedAt)}${snapshot ? "" : " (kedaluwarsa >12j)"}\n`;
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
          message += "\n_Source ini belum memiliki probe segar dalam 12 jam terakhir._\n";
        }

        message += `\nPerintah recheck: \`/recheck ${meta.id}\``;
        await sendTelegramMessage(message.trim(), { severity: AlertSeverity.INFO });
        break;
      }

      case "/issues":
      case "/errors": {
        const { issues, coverage, metadata } = await collectSourceEvidence();
        let message = issues.length
          ? `⚠️ *Error aktif · ${issues.length}*\n\n`
          : "*Tidak ada error aktif pada bukti probe yang masih berlaku*";
        for (const [sourceId, snapshot] of issues) {
          const guidance = failureGuidance(snapshot.lastFailureCode, snapshot.stage);
          const tag = isSourceNsfw(sourceId, metadata) ? " [NSFW]" : "";
          message += `${statusIcon(snapshot.status)} *${sourceDisplayName(sourceId)}${tag}* (\`${sourceId}\`)\n`;
          const httpStatus = snapshot.lastFailureHttpStatus ? ` · HTTP ${snapshot.lastFailureHttpStatus}` : "";
          message += `${snapshot.stage || "source"} · \`${snapshot.lastFailureCode || snapshot.status}\`${httpStatus}\n`;
          message += `→ ${guidance.action}\n`;
          message += `Langkah: \`/recheck ${sourceId}\`\n\n`;
        }

        await sendTelegramMessage([
          message.trim(),
          coverage,
          "_Decode gambar reader belum diukur._",
        ].filter(Boolean).join("\n\n"), {
          severity: issues.length ? AlertSeverity.WARNING : AlertSeverity.INFO,
        });
        break;
      }

      case "/recheck": {
        const sourceId = args[1]?.toLowerCase();
        if (!sourceId) {
          await sendTelegramMessage("Gunakan: `/recheck <id>`\nContoh: `/recheck shinigami`", {
            severity: AlertSeverity.INFO,
          });
          break;
        }

        const meta = (await getRuntimeSource(sourceId)) ?? getSourceMetadata(sourceId);
        if (!meta) {
          await sendTelegramMessage(`Source \`${sourceId}\` tidak ditemukan di registry.`, {
            severity: AlertSeverity.WARNING,
          });
          break;
        }

        try {
          const recheckLimitKey = `yomirra:ops:rl:recheck:${sourceId}`;
          const count = await redis.incr(recheckLimitKey);
          if (count === 1) await redis.expire(recheckLimitKey, 60);
          if (count > 2) {
            await sendTelegramMessage(
              `Recheck *${meta.name}* terlalu sering. Tunggu sekitar 1 menit sebelum mencoba lagi.`,
              { severity: AlertSeverity.WARNING }
            );
            break;
          }
        } catch {
          // A probe is still useful when Redis is unavailable.
        }

        await sendTelegramMessage(`Mengecek ulang *${meta.name}*…`, {
          severity: AlertSeverity.INFO,
        });

        try {
          const snapshot = await probeSourceHealth(sourceId, { deep: true });

          if (snapshot.status === "HEALTHY") {
            const stageSummary = hasReaderPageEvidence(snapshot)
              ? "deep probe (listing + detail + chapter + referensi halaman)"
              : snapshot.metadata?.pagesSkipped
                ? `deep probe hingga stage \`${snapshot.stage || "chapters"}\` (halaman dilewati: \`${snapshot.metadata.pagesSkipped}\`)`
                : `deep probe hingga stage \`${snapshot.stage || "search"}\``;
            let reply = `🟢 *${meta.name} normal*\n\n`;
            reply += `• Stage diuji: ${stageSummary}\n`;
            reply += "• Decode gambar reader belum diukur.\n";
            reply += `• Latency: ${formatLatency(snapshot.latencyMs)}\n`;
            if (snapshot.resolvedHost) reply += `• Host: \`${snapshot.resolvedHost}\`\n`;
            reply += "\nTidak ada tindakan lanjutan yang diperlukan.";
            await sendTelegramMessage(reply, { severity: AlertSeverity.INFO });
          } else if (isNotConfiguredSnapshot(snapshot)) {
            const guidance = failureGuidance("NOT_CONFIGURED", snapshot.stage);
            let reply = `⚪ *${meta.name} belum dikonfigurasi*\n\n`;
            reply += "• Status: `UNKNOWN` (`NOT_CONFIGURED`)\n";
            if (snapshot.stage) reply += `• Stage: \`${snapshot.stage}\`\n`;
            reply += `\n*Catatan*\n${guidance.cause}\n\n*Tindakan*\n${guidance.action}`;
            await sendTelegramMessage(reply, { severity: AlertSeverity.INFO });
          } else {
            const guidance = failureGuidance(snapshot.lastFailureCode, snapshot.stage);
            let reply = `${statusIcon(snapshot.status)} *${meta.name} masih bermasalah*\n\n`;
            reply += `• Status: \`${snapshot.status}\`\n`;
            reply += `• Code: \`${snapshot.lastFailureCode || "UNKNOWN_ERROR"}\`\n`;
            if (snapshot.stage) reply += `• Stage: \`${snapshot.stage}\`\n`;
            reply += `• Latency: ${formatLatency(snapshot.latencyMs)}\n`;
            reply += `\n*Penyebab*\n${guidance.cause}\n\n*Tindakan*\n${guidance.action}`;
            await sendTelegramMessage(reply, { severity: AlertSeverity.WARNING });
          }
        } catch (error: any) {
          await sendTelegramMessage(
            `🔴 *Recheck ${meta.name} gagal dieksekusi*\n\n${error.message || "Probe tidak bisa dijalankan."}`,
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
          process.env.VERCEL_GIT_COMMIT_SHA ||
          process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA ||
          "local";
        const envName = process.env.VERCEL_ENV || process.env.NODE_ENV || "development";

        let message = `⚙️ *Yomirra · Ops & Sistem*\n\n`;
        message += `• Environment: \`${envName}\`\n`;
        message += `• Commit: \`${commitHash.substring(0, 7)}\`\n`;
        message += `• Unified Catalog: \`${getUnifiedCatalogMode()}\`\n`;
        message += `• Source aktif: ${activeSources} / ${totalSources}\n`;
        message += `• Cache/Redis: ${isRedisConfigured ? "✅ Terhubung (Upstash)" : "⚠️ In-Memory Fallback"}\n`;
        message += `• App URL: ${env.NEXT_PUBLIC_APP_URL || "https://www.yomirra.web.id"}`;

        await sendTelegramMessage(message, { severity: AlertSeverity.INFO });
        break;
      }

      default:
        await sendTelegramMessage(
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
