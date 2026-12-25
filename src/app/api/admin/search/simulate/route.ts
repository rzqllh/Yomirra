import { simulationSchema } from "@/server/common/validation/admin-input.schema";
import { NextRequest, NextResponse } from "next/server";
import { requireAdminAuth } from "@/server/lib/auth/admin-auth";
import { checkRateLimitPolicy, createRateLimitRejection } from "@/server/lib/security/rate-limit";
import { readBoundedJson } from "@/server/lib/security/read-bounded-json";
import { simulateSearchRanking } from "@/server/lib/search/admin-search-service";
import { logger } from "@/server/config/logger";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const auth = await requireAdminAuth(req);
  if (!auth.authorized) {
    return auth.response;
  }

  const rateLimit = await checkRateLimitPolicy(req, "adminExpensive", "search-simulate");
  if (!rateLimit.success) {
    return createRateLimitRejection(rateLimit);
  }

  try {
    const parsedBody = await readBoundedJson(req, 8 * 1024);
    if (!parsedBody.ok || !parsedBody.data || typeof parsedBody.data !== "object" || Array.isArray(parsedBody.data)) {
      return NextResponse.json(
        { error: !parsedBody.ok && parsedBody.status === 413 ? "Payload simulasi terlalu besar" : "Gagal memproses simulasi pencarian" },
        { status: parsedBody.ok ? 400 : parsedBody.status }
      );
    }
    const parsed = simulationSchema.safeParse(parsedBody.data);
    if (!parsed.success) {
      return NextResponse.json({ error: "Parameter 'query' wajib diisi" }, { status: 400 });
    }

    const simulation = await simulateSearchRanking(parsed.data.query);
    return NextResponse.json(simulation);
  } catch (error) {
    logger.error("Gagal melakukan simulasi ranking pencarian", { error });
    return NextResponse.json({ error: "Gagal memproses simulasi pencarian" }, { status: 400 });
  }
}
