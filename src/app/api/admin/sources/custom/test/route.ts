import { NextRequest, NextResponse } from "next/server";
import { requireAdminAuth } from "@/server/lib/auth/admin-auth";
import { checkRateLimitPolicy, createRateLimitRejection } from "@/server/lib/security/rate-limit";
import { testCustomSourceParser } from "@/server/lib/sources/custom-source-service";
import { readBoundedJson } from "@/server/lib/security/bounded-json";
import { CustomSourceSchema } from "@/shared/sources/custom-source-schema";
import { logger } from "@/server/config/logger";

const MAX_TEST_BODY_BYTES = 16 * 1024;

export async function POST(req: NextRequest) {
  const auth = await requireAdminAuth(req);
  if (!auth.authorized) {
    return auth.response;
  }

  const rateLimit = await checkRateLimitPolicy(req, "adminExpensive", "source-test");
  if (!rateLimit.success) {
    return createRateLimitRejection(rateLimit);
  }

  let body: unknown;
  try {
    body = await readBoundedJson(req, MAX_TEST_BODY_BYTES);
  } catch {
    return NextResponse.json({ error: "Body permintaan tidak valid" }, { status: 400 });
  }

  const parsed = CustomSourceSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Konfigurasi sumber tidak valid untuk diuji", details: parsed.error.format() },
      { status: 400 }
    );
  }

  try {
    const result = await testCustomSourceParser(parsed.data);
    return NextResponse.json({
      success: result.success,
      result,
    });
  } catch (error) {
    logger.error("Gagal menguji parser custom source", { error });
    return NextResponse.json(
      { error: "Terjadi kesalahan saat menguji parser" },
      { status: 500 }
    );
  }
}
