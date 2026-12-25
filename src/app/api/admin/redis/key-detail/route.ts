import { redisKeySchema } from "@/server/common/validation/admin-input.schema";
import { NextRequest, NextResponse } from "next/server";
import { requireAdminAuth } from "@/server/lib/auth/admin-auth";
import {
  applyRateLimitHeaders,
  checkRateLimitPolicy,
  createRateLimitRejection,
} from "@/server/lib/security/rate-limit";
import { getRedisKeyDetail } from "@/server/lib/cache/admin-redis-service";
import { isApplicationRedisKey } from "@/server/lib/cache/redis-key-scope";
import { logger } from "@/server/config/logger";

function noStore(response: NextResponse) {
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export async function GET(req: NextRequest) {
  const auth = await requireAdminAuth(req);
  if (!auth.authorized) {
    return noStore(auth.response);
  }

  const rateLimit = await checkRateLimitPolicy(req, "adminExpensive", "redis-key-detail");
  if (!rateLimit.success) return noStore(createRateLimitRejection(rateLimit));

  try {
    const { searchParams } = new URL(req.url);
    const parsed = redisKeySchema.safeParse(searchParams.get("key"));

    if (!parsed.success) {
      const response = NextResponse.json(
        { error: "Parameter 'key' wajib diisi" },
        { status: 400 }
      );
      return noStore(applyRateLimitHeaders(response, rateLimit));
    }

    const key = parsed.data;
    if (!isApplicationRedisKey(key)) {
      const response = NextResponse.json(
        { error: "Key harus berada dalam namespace aplikasi" },
        { status: 400 }
      );
      return noStore(applyRateLimitHeaders(response, rateLimit));
    }

    const detail = await getRedisKeyDetail(key);
    if (!detail) {
      const response = NextResponse.json(
        { error: `Key '${key}' tidak ditemukan` },
        { status: 404 }
      );
      return noStore(applyRateLimitHeaders(response, rateLimit));
    }

    const response = NextResponse.json({
      success: true,
      detail,
    });
    return noStore(applyRateLimitHeaders(response, rateLimit));
  } catch (error) {
    logger.error("Gagal mengambil detail key Redis", { error });
    const response = NextResponse.json(
      { error: "Gagal mengambil detail key Redis" },
      { status: 500 }
    );
    return noStore(applyRateLimitHeaders(response, rateLimit));
  }
}
