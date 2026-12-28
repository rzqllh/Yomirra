import { NextResponse } from "next/server";
import { env } from "@/env";
import { secretsEqual } from "@/server/lib/auth/admin-auth";
import { sendDailyDigest } from "@/server/lib/ops/daily-digest";
import { logger } from "@/shared/logger";

import { CRON_SLOT_HEADER, runWithCronSlot } from "@/server/lib/ops/cron-slot-guard";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const expectedSecret = env.OPS_CRON_SECRET || env.CRON_SECRET;
  const authHeader = req.headers.get("authorization");

  if (!expectedSecret || !authHeader || !secretsEqual(authHeader, `Bearer ${expectedSecret}`)) {
    logger.warn("Unauthorized attempt to trigger daily digest cron");
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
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
    return NextResponse.json({ success: true, timestamp: new Date().toISOString() });
  } else {
    return NextResponse.json({ error: "Failed to send daily digest or unconfigured" }, { status: 500 });
  }
}
