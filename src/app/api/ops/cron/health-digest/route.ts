import { NextResponse } from "next/server";
import { isOpsCronAuthorized } from "@/server/lib/auth/cron";
import { sendHealthDigest } from "@/server/lib/ops/health-digest";
import { logger } from "@/shared/logger";
import { sourceHealthStore } from "@/server/lib/sources/health/health-store";
import { readerCoverage } from "@/server/lib/sources/health/health-evidence";
import { getRuntimeSources } from "@/server/lib/sources/runtime-sources";
import { isDiscoverySourceSystemEligible } from "@/shared/sources/discovery-source-policy";
import { CRON_SLOT_HEADER, runWithCronSlot } from "@/server/lib/ops/cron-slot-guard";

export const dynamic = "force-dynamic";

// The watchdog must never trigger provider probes or send a digest.
export async function GET(req: Request) {
  const headers = { "Cache-Control": "private, no-store" };
  if (!isOpsCronAuthorized(req)) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401, headers });
  const sources = await getRuntimeSources();
  const ids = sources.filter(source => isDiscoverySourceSystemEligible(source) && !source.isNsfw)
    .map(source => source.id.toLowerCase().trim());
  const snapshots = await sourceHealthStore.getAllSnapshots(ids);
  return NextResponse.json(readerCoverage(ids, snapshots), { headers });
}

export async function POST(req: Request) {
  if (!isOpsCronAuthorized(req)) {
    logger.warn("Unauthorized attempt to trigger ops health digest cron");
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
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
    return NextResponse.json({ ok: true, success: true, timestamp: new Date().toISOString() });
  }
  return NextResponse.json({ ok: false, error: "Failed to send digest or unconfigured" }, { status: 500 });
}
