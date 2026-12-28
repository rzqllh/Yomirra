import { NextResponse } from "next/server";
import { isOpsCronAuthorized } from "@/server/lib/auth/cron";
import { sendDailyDigest } from "@/server/lib/ops/daily-digest";
import { logger } from "@/shared/logger";
import { CRON_SLOT_HEADER, runWithCronSlot } from "@/server/lib/ops/cron-slot-guard";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!isOpsCronAuthorized(req)) {
    logger.warn("Unauthorized attempt to trigger daily digest cron");
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const outcome = await runWithCronSlot(
    "daily-digest",
    req.headers.get(CRON_SLOT_HEADER),
    () => sendDailyDigest(),
  );

  if (outcome.skipped) {
    return NextResponse.json({ ok: true, skipped: true, reason: outcome.reason, slot: outcome.slot });
  }

  if (outcome.ok) {
    return NextResponse.json({ ok: true, success: true, timestamp: new Date().toISOString() });
  }
  return NextResponse.json({ ok: false, error: "Failed to send daily digest or unconfigured" }, { status: 500 });
}
