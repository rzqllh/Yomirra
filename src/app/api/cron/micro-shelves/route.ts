import { isCronAuthorized } from "@/server/lib/auth/cron";
import { CRON_SLOT_HEADER, runWithCronSlot } from "@/server/lib/ops/cron-slot-guard";
import { runMicroShelvesCron } from "@/server/lib/workers/micro-shelves-cron";
import { logger } from "@/shared/logger";

export const maxDuration = 180;
let running = false;

export async function POST(request: Request) {
  const headers = { "Cache-Control": "private, no-store" };
  if (!isCronAuthorized(request)) return Response.json({ ok: false, error: "Unauthorized" }, { status: 401, headers });
  if (running) return Response.json({ ok: false, error: "Batch already running" }, { status: 409, headers });
  running = true;
  try {
    let payload: unknown;
    const outcome = await runWithCronSlot(
      "micro-shelves",
      request.headers.get(CRON_SLOT_HEADER),
      async () => {
        payload = await runMicroShelvesCron();
        return true;
      },
    );
    if (outcome.skipped) {
      return Response.json(
        { ok: true, skipped: true, reason: outcome.reason, slot: outcome.slot },
        { headers },
      );
    }
    return Response.json(payload, { headers });
  } catch {
    logger.error("Editorial publication unavailable");
    return Response.json({ ok: false, error: "Publication unavailable" }, { status: 503, headers });
  } finally {
    running = false;
  }
}
