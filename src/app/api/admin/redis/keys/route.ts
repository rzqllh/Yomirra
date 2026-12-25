import { redisScanSchema, redisDeleteSchema } from "@/server/common/validation/admin-input.schema";
import { NextRequest, NextResponse } from "next/server";
import { requireAdminAuth } from "@/server/lib/auth/admin-auth";
import { readBoundedJson } from "@/server/lib/security/read-bounded-json";
import {
  applyRateLimitHeaders,
  checkRateLimitPolicy,
  createRateLimitRejection,
} from "@/server/lib/security/rate-limit";
import { scanRedisKeys, deleteRedisKey } from "@/server/lib/cache/admin-redis-service";
import { isApplicationRedisKey, isApplicationRedisPattern } from "@/server/lib/cache/redis-key-scope";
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

  const rateLimit = await checkRateLimitPolicy(req, "adminExpensive", "redis-keys-inspection");
  if (!rateLimit.success) return noStore(createRateLimitRejection(rateLimit));

  try {
    const { searchParams } = new URL(req.url);
    const pattern = searchParams.get("pattern") || "yomirra:*";
    if (!isApplicationRedisPattern(pattern)) {
      const response = NextResponse.json(
        { error: "Pattern harus berada dalam namespace aplikasi" },
        { status: 400 }
      );
      return noStore(applyRateLimitHeaders(response, rateLimit));
    }
    const parsed = redisScanSchema.safeParse({ pattern, limit: searchParams.get("limit") || "100" });
    if (!parsed.success) {
      const response = NextResponse.json({ error: "Parameter limit tidak valid" }, { status: 400 });
      return noStore(applyRateLimitHeaders(response, rateLimit));
    }
    const { limit } = parsed.data;

    const keys = await scanRedisKeys(pattern, limit);
    const response = NextResponse.json({
      success: true,
      pattern,
      count: keys.length,
      keys,
    });
    return noStore(applyRateLimitHeaders(response, rateLimit));
  } catch (error) {
    logger.error("Gagal scan Redis keys", { error });
    const response = NextResponse.json(
      { error: "Gagal mengambil daftar key Redis" },
      { status: 500 }
    );
    return noStore(applyRateLimitHeaders(response, rateLimit));
  }
}

export async function DELETE(req: NextRequest) {
  const auth = await requireAdminAuth(req);
  if (!auth.authorized) {
    return noStore(auth.response);
  }

  const rateLimit = await checkRateLimitPolicy(req, "adminMutation", "redis-key-delete");
  if (!rateLimit.success) {
    return createRateLimitRejection(rateLimit);
  }

  try {
    const parsedBody = await readBoundedJson(req, 4 * 1024);
    if (!parsedBody.ok || !parsedBody.data || typeof parsedBody.data !== "object" || Array.isArray(parsedBody.data)) {
      const response = NextResponse.json(
        { error: !parsedBody.ok && parsedBody.status === 413 ? "Payload terlalu besar" : "Body permintaan tidak valid" },
        { status: parsedBody.ok ? 400 : parsedBody.status }
      );
      return noStore(applyRateLimitHeaders(response, rateLimit));
    }
    const parsed = redisDeleteSchema.safeParse(parsedBody.data);

    if (!parsed.success) {
      const response = NextResponse.json(
        { error: "Key harus berupa string yang valid" },
        { status: 400 }
      );
      return noStore(applyRateLimitHeaders(response, rateLimit));
    }

    const { key } = parsed.data;
    if (!isApplicationRedisKey(key)) {
      const response = NextResponse.json(
        { error: "Key harus berada dalam namespace aplikasi" },
        { status: 400 }
      );
      return noStore(applyRateLimitHeaders(response, rateLimit));
    }

    const success = await deleteRedisKey(key);
    const response = NextResponse.json({
      success,
      key,
      message: success ? `Key '${key}' berhasil dihapus` : `Key '${key}' tidak ditemukan atau gagal dihapus`,
    });
    return noStore(applyRateLimitHeaders(response, rateLimit));
  } catch (error) {
    logger.error("Gagal menghapus key Redis", { error });
    const response = NextResponse.json(
      { error: "Gagal menghapus key Redis" },
      { status: 500 }
    );
    return noStore(applyRateLimitHeaders(response, rateLimit));
  }
}
