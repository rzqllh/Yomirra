import { sourceFlushSchema } from "@/server/common/validation/admin-input.schema";
import { NextRequest, NextResponse } from "next/server";
import { requireAdminAuth } from "@/server/lib/auth/admin-auth";
import { checkRateLimitPolicy, createRateLimitRejection } from "@/server/lib/security/rate-limit";
import { readBoundedJson } from "@/server/lib/security/read-bounded-json";
import { flushSourceCache } from "@/server/lib/sources/admin-source-service";
import { recordAdminAudit } from "@/server/lib/admin/audit-service";
import { logger } from "@/server/config/logger";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const auth = await requireAdminAuth(req);
  if (!auth.authorized) {
    return auth.response;
  }

  const rateLimit = await checkRateLimitPolicy(req, "adminExpensive", "source-flush");
  if (!rateLimit.success) {
    return createRateLimitRejection(rateLimit);
  }

  try {
    const body = req.body ? await readBoundedJson(req, 4 * 1024) : { ok: true as const, data: {} };
    if (!body.ok) {
      return NextResponse.json({ error: body.status === 413 ? "Payload terlalu besar" : "Body permintaan tidak valid" }, { status: body.status });
    }
    const parsed = sourceFlushSchema.safeParse(body.data);
    if (!parsed.success) return NextResponse.json({ error: "Body permintaan tidak valid" }, { status: 400 });
    const { sourceId } = parsed.data;

    const result = await flushSourceCache(sourceId);

    await recordAdminAudit({
      actor: { uid: auth.admin.uid, email: auth.admin.email },
      action: "source.cache.flush",
      targetType: "cache",
      targetId: sourceId || "all",
      summary: sourceId
        ? `Membersihkan cache untuk sumber '${sourceId}'`
        : "Membersihkan seluruh cache sumber",
      metadata: { deletedCount: result.deletedCount, flushedCount: result.flushedCount, sourceId },
    }).catch(() => null);

    return NextResponse.json(result);
  } catch (error) {
    logger.error("Gagal membersihkan cache sumber", { error });
    return NextResponse.json({ error: "Gagal membersihkan cache sumber" }, { status: 500 });
  }
}
