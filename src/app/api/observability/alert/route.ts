import { NextResponse } from "next/server";
import { z } from "zod";
import { secretsEqual } from "@/server/lib/auth/admin-auth";
import { readBoundedJson } from "@/server/lib/security/read-bounded-json";
import { sendTelegramMessage } from "@/server/lib/ops/telegram-notifier";
import { AlertSeverity } from "@/server/lib/ops/severity";
import { env } from "@/server/config/env";

export const dynamic = "force-dynamic";

const alertPayloadSchema = z.object({
  sourceId: z.string().trim().min(1).max(80),
  oldStatus: z.string().trim().max(40).optional(),
  newStatus: z.string().trim().min(1).max(40),
  message: z.string().trim().max(500).optional(),
});

/**
 * Legacy compatibility wrapper for observability alert POST requests.
 * Eliminates duplicate Telegram fetch implementations by delegating to the unified ops notifier.
 */
export async function POST(req: Request) {
  const secret = env.OPS_CRON_SECRET || env.CRON_SECRET;
  const authHeader = req.headers.get("authorization");
  if (!secret || !authHeader || !secretsEqual(authHeader, `Bearer ${secret}`)) {
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  try {
    const parsedBody = await readBoundedJson(req, 16 * 1024);
    if (!parsedBody.ok) {
      return NextResponse.json(
        { error: parsedBody.status === 413 ? "Payload too large" : "Invalid JSON" },
        { status: parsedBody.status, headers: { "Cache-Control": "private, no-store" } },
      );
    }

    const parsed = alertPayloadSchema.safeParse(parsedBody.data);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid fields" },
        { status: 400, headers: { "Cache-Control": "private, no-store" } },
      );
    }

    const { sourceId, oldStatus, newStatus, message } = parsed.data;

    const severity =
      newStatus === "BROKEN" || newStatus === "DEGRADED" || newStatus === "down"
        ? AlertSeverity.CRITICAL
        : newStatus === "HEALTHY" || newStatus === "ok"
        ? AlertSeverity.RECOVERY
        : AlertSeverity.WARNING;

    const isRecovery = severity === AlertSeverity.RECOVERY;
    const text =
      `${isRecovery ? "🟢" : "🔴"} *${sourceId} ${isRecovery ? "pulih" : "bermasalah"}*\n\n` +
      `Status: \`${oldStatus || "UNKNOWN"}\` → \`${newStatus}\`` +
      (message ? `\nDetail: ${message}` : "");

    const delivered = await sendTelegramMessage(text, {
      severity,
      sourceId,
      fingerprint: `obs:${sourceId}`,
    });

    return NextResponse.json(
      { success: true, delivered },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch {
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500, headers: { "Cache-Control": "private, no-store" } },
    );
  }
}
