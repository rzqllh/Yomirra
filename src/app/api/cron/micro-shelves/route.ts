import { isCronAuthorized } from "@/server/lib/auth/cron";
import { runMicroShelvesCron } from "@/server/lib/workers/micro-shelves-cron";
import { logger } from "@/server/config/logger";

export const maxDuration = 180;
let running = false;

export async function POST(request: Request) {
  const headers = { "Cache-Control": "private, no-store" };
  if (!isCronAuthorized(request)) return Response.json({ error: "Unauthorized" }, { status: 401, headers });
  if (running) return Response.json({ error: "Batch already running" }, { status: 409, headers });
  running = true;
  try {
    return Response.json(await runMicroShelvesCron(), { headers });
  } catch {
    logger.error("Editorial publication unavailable");
    return Response.json({ error: "Publication unavailable" }, { status: 503, headers });
  } finally {
    running = false;
  }
}
