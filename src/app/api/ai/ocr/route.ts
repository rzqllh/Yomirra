import { ocrRequestSchema } from "@/server/common/validation/ai-input.schema";
import { AI_IMAGE_BODY_LIMIT, withAiRequest } from "@/server/lib/ai/request-admission";
import { requireAuthorizedAiAccess } from "@/server/lib/ai/public-ai-gate";
import { NextRequest, NextResponse } from "next/server";
import { checkRateLimitPolicy, createRateLimitRejection } from "@/server/lib/security/rate-limit";
import { performPageOCR } from "@/server/lib/ai/ocr-service";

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

  return withAiRequest(req, AI_IMAGE_BODY_LIMIT, async (body) => {
    try {
      const parsed = ocrRequestSchema.safeParse(body);
      if (!parsed.success) return NextResponse.json({ error: "Format request tidak valid" }, { status: 400 });
      const { pageUrl, imageBase64, mimeType } = parsed.data;

      if (!pageUrl && !imageBase64) {
        return NextResponse.json(
          { error: "Salah satu parameter 'pageUrl' atau 'imageBase64' wajib diisi" },
          { status: 400 }
        );
      }

      const result = await performPageOCR({
        imageUrl: pageUrl,
        imageBase64,
        mimeType,
      });

      if (!result.success) {
        return NextResponse.json(
          { error: result.error || "Gagal melakukan OCR halaman", code: result.code },
          { status: result.code === "BYOK_REQUIRED" ? 403 : 422 }
        );
      }

      return NextResponse.json({
        success: true,
        text: result.text,
        lines: result.lines,
      });
    } catch {
      return NextResponse.json(
        { error: "Format request tidak valid" },
        { status: 400 }
      );
    }
  });
}
