import { coreSourceOverrideSchema } from "@/server/common/validation/admin-input.schema";
import { NextRequest, NextResponse } from "next/server";
import { requireAdminAuth } from "@/server/lib/auth/admin-auth";
import { checkRateLimitPolicy, createRateLimitRejection } from "@/server/lib/security/rate-limit";
import { readBoundedJson } from "@/server/lib/security/read-bounded-json";
import { 
  getSourceHealthMatrix, 
  saveCoreSourceOverride,
} from "@/server/lib/sources/admin-source-service";
import { recordAdminAudit } from "@/server/lib/admin/audit-service";
import { logger } from "@/server/config/logger";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await requireAdminAuth(req);
  if (!auth.authorized) {
    return auth.response;
  }

  try {
    const matrix = await getSourceHealthMatrix();
    return NextResponse.json({ sources: matrix });
  } catch (error) {
    logger.error("Gagal mengambil matriks status sumber", { error });
    return NextResponse.json(
      { error: "Gagal memuat status sumber data" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  const auth = await requireAdminAuth(req);
  if (!auth.authorized) {
    return auth.response;
  }

  const rateLimit = await checkRateLimitPolicy(req, "adminMutation", "source-config");
  if (!rateLimit.success) {
    return createRateLimitRejection(rateLimit);
  }

  try {
    const parsedBody = await readBoundedJson(req, 16 * 1024);
    if (!parsedBody.ok || !parsedBody.data || typeof parsedBody.data !== "object" || Array.isArray(parsedBody.data)) {
      return NextResponse.json(
        { error: !parsedBody.ok && parsedBody.status === 413 ? "Payload konfigurasi sumber terlalu besar" : "Payload konfigurasi sumber tidak valid" },
        { status: parsedBody.ok ? 400 : parsedBody.status }
      );
    }
    const parsed = coreSourceOverrideSchema.safeParse(parsedBody.data);
    if (!parsed.success) {
      const missingId = parsed.error.issues.some(issue => issue.path[0] === "sourceId");
      return NextResponse.json({ error: missingId ? "sourceId wajib disertakan" : "Payload konfigurasi sumber tidak valid" }, { status: 400 });
    }
    const body = parsed.data;

    const saved = await saveCoreSourceOverride(body.sourceId, {
      isEnabled: body.isEnabled,
      activeDomain: body.activeDomain,
      mirrors: body.mirrors,
      rateLimit: body.rateLimit,
    });

    logger.info("Core source override berhasil disimpan ke Redis", { saved });

    await recordAdminAudit({
      actor: { uid: auth.admin.uid, email: auth.admin.email },
      action: "source.override.update",
      targetType: "source",
      targetId: body.sourceId,
      summary: `Memperbarui konfigurasi runtime untuk '${body.sourceId}'`,
      metadata: {
        isEnabled: body.isEnabled,
        activeDomain: body.activeDomain,
        mirrors: body.mirrors,
      },
    }).catch(() => null);

    return NextResponse.json({
      success: true,
      override: saved,
      message: `Konfigurasi dinamis untuk '${body.sourceId}' berhasil diperbarui`,
    });
  } catch (error) {
    logger.error("Gagal menyimpan override core source", { error });
    return NextResponse.json(
      { error: "Gagal memperbarui konfigurasi sumber" },
      { status: 500 }
    );
  }
}
