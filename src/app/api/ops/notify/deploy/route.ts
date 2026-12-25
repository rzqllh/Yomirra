import { deploymentNotifySchema } from "@/server/common/validation/ops-input.schema";
import { NextResponse } from "next/server";
import { env } from "@/server/config/env";
import { secretsEqual } from "@/server/lib/auth/admin-auth";
import { readBoundedJson } from "@/server/lib/security/read-bounded-json";
import { sendTelegramMessage } from "@/server/lib/ops/telegram-notifier";
import { AlertSeverity } from "@/server/lib/ops/severity";
import { sourceRegistry } from "@/shared/sources/source-registry";
import { logger } from "@/server/config/logger";
import { redis } from "@/server/lib/cache/redis";

export async function POST(req: Request) {
  const authHeader = req.headers.get("authorization");
  if (!env.VERCEL_DEPLOY_SECRET || !authHeader || !secretsEqual(authHeader, `Bearer ${env.VERCEL_DEPLOY_SECRET}`)) {
    logger.warn("Unauthorized attempt to trigger deploy notify");
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = req.body ? await readBoundedJson(req, 16 * 1024) : { ok: true as const, data: {} };
    if (!body.ok) return NextResponse.json({ error: body.status === 413 ? "Payload too large" : "Invalid payload" }, { status: body.status });
    const parsed = deploymentNotifySchema.safeParse(body.data);
    if (!parsed.success) return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
    const commitHash = parsed.data.commit || process.env.VERCEL_GIT_COMMIT_SHA || "unknown";
    const environment = process.env.NODE_ENV || "production";
    const url = env.NEXT_PUBLIC_APP_URL;

    // Check Redis connection as part of smoke test
    let redisStatus = "✅ OK";
    try {
      await redis.ping();
    } catch {
      redisStatus = "❌ DOWN";
    }

    const activeSources = sourceRegistry.filter(s => s.isEnabled).length;
    const totalSources = sourceRegistry.length;

    const message = `🚀 *Deployment berhasil*\n\n` +
      `Environment: \`${environment}\`\n` +
      `Commit: \`${commitHash.substring(0, 7)}\`\n` +
      `URL: [Yomirra](${url})\n\n` +
      `*Smoke test*\n` +
      `Redis: ${redisStatus}\n` +
      `Source aktif: ${activeSources} / ${totalSources}`;

    await sendTelegramMessage(message, {
      severity: AlertSeverity.INFO,
      event: "DEPLOYMENT_SUCCESS"
    });

    return NextResponse.json({ success: true });
  } catch (error: any) {
    logger.error("Deploy notify error", { error: error.message });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
