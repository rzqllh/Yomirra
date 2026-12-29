import { NextResponse } from "next/server";
import { env } from "@/env";
import { secretsEqual } from "@/server/lib/auth/admin-auth";
import { sendHealthDigest } from "@/server/lib/ops/health-digest";
import { logger } from "@/shared/logger";
import { sourceHealthStore } from "@/server/lib/sources/health/health-store";
import { readerCoverage } from "@/server/lib/sources/health/health-evidence";
import { getRuntimeSources } from "@/server/lib/sources/runtime-sources";
import { isDiscoverySourceSystemEligible } from "@/shared/sources/discovery-source-policy";

import { CRON_SLOT_HEADER, runWithCronSlot } from "@/server/lib/ops/cron-slot-guard";

export const dynamic = "force-dynamic";

function authorized(req: Request) {
  const expectedSecret = env.OPS_CRON_SECRET || env.CRON_SECRET;
  const authHeader = req.headers.get("authorization");
  return expectedSecret && authHeader && secretsEqual(authHeader, `Bearer ${expectedSecret}`);
}

// The watchdog must never trigger provider probes or send a digest.
export async function GET(req: Request) {
  const headers = { "Cache-Control": "private, no-store" };
  if (!authorized(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers });
  const sources = await getRuntimeSources();
  const ids = sources.filter(source => isDiscoverySourceSystemEligible(source) && !source.isNsfw)
    .map(source => source.id.toLowerCase().trim());
  const snapshots = await sourceHealthStore.getAllSnapshots(ids);
  return NextResponse.json(readerCoverage(ids, snapshots), { headers });
}

export async function POST(req: Request) {
  if (!authorized(req)) {
    logger.warn("Unauthorized attempt to trigger ops health digest cron");
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const outcome = await runWithCronSlot(
    "health-digest",
    req.headers.get(CRON_SLOT_HEADER),
    () => sendHealthDigest(),
  );

  if (outcome.skipped) {
    return NextResponse.json({ ok: true, skipped: true, reason: outcome.reason, slot: outcome.slot });
  }

  if (outcome.ok) {
    return NextResponse.json({ success: true, timestamp: new Date().toISOString() });
  } else {
    return NextResponse.json({ error: "Failed to send digest or unconfigured" }, { status: 500 });
  }
}
