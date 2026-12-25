import { summaryRequestSchema } from "@/server/common/validation/ai-input.schema";
import { AI_TEXT_BODY_LIMIT, withAiRequest } from "@/server/lib/ai/request-admission";
import { requireAuthorizedAiAccess } from "@/server/lib/ai/public-ai-gate";
import { NextRequest, NextResponse } from "next/server";
import { checkRateLimitPolicy, createRateLimitRejection, getRateLimitIdentity } from "@/server/lib/security/rate-limit";
import { generateTitleSummary } from "@/server/lib/ai/ai-text-service";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const rateLimit = await checkRateLimitPolicy(req, "publicAi");
  if (!rateLimit.success) {
    return createRateLimitRejection(rateLimit);
  }

  const access = await requireAuthorizedAiAccess(req);
  if (!access.allowed) {
    return access.response;
  }

  return withAiRequest(req, AI_TEXT_BODY_LIMIT, async (body) => {
    try {
      const parsed = summaryRequestSchema.safeParse(body);
      if (!parsed.success) {
        return NextResponse.json(
          { error: parsed.error.issues.some(issue => issue.path[0] === "title") ? "Parameter 'title' wajib diisi" : "Format request tidak valid" },
          { status: 400 }
        );
      }

      const result = await generateTitleSummary(parsed.data, getRateLimitIdentity(req));

      if (!result.success) {
        return NextResponse.json(
          { error: result.error || "Gagal menghasilkan ringkasan AI", code: result.code },
          { status: 422 }
        );
      }

      return NextResponse.json({
        success: true,
        summary: result.summary,
      });
    } catch {
      return NextResponse.json(
        { error: "Format request tidak valid" },
        { status: 400 }
      );
    }
  });
}
