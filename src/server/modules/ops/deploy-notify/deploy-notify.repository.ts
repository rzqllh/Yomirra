import { sendTelegramMessage } from "@/server/lib/ops/telegram-notifier";
import { AlertSeverity } from "@/server/lib/ops/severity";
import { redis } from "@/server/lib/cache/redis";

export async function readDeployRedisState() {
  try {
    await redis.ping();
    return "✅ OK";
  } catch {
    return "❌ DOWN";
  }
}

export function sendDeployNotification(message: string) {
  return sendTelegramMessage(message, { severity: AlertSeverity.INFO, event: "DEPLOYMENT_SUCCESS" });
}
