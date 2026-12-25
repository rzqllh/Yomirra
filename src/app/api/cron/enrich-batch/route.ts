import { isCronAuthorized } from "@/server/lib/auth/cron";
import { runEnrichmentBatch } from "@/server/lib/workers/enrichment-batch";
import { logger } from "@/server/config/logger";

export const maxDuration = 180;

let running = false;

export async function POST(request: Request) {
  const headers = { "Cache-Control": "private, no-store" };
  if (!isCronAuthorized(request)) return Response.json({ error: "Unauthorized" }, { status: 401, headers });
  if (running) return Response.json({ error: "Batch already running" }, { status: 409, headers });

  running = true;
  try {
    return Response.json(await runEnrichmentBatch(), { headers });
  } catch {
    logger.error("Enrichment queue unavailable");
    return Response.json({ error: "Queue unavailable" }, { status: 503, headers });
  } finally {
    running = false;
  }
}
