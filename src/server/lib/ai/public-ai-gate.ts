import { readRuntimeEnv } from "@/server/config/runtime-env.schema";
import { NextResponse } from "next/server";
import { verifyAdminRequest } from "@/server/lib/auth/admin-auth";

export async function requireAuthorizedAiAccess(
  req: Request,
): Promise<{ allowed: true } | { allowed: false; response: NextResponse }> {
  if (readRuntimeEnv("YOMIRRA_PUBLIC_GEMINI_ALLOWED", process.env.YOMIRRA_PUBLIC_GEMINI_ALLOWED) === "yes") {
    return { allowed: true };
  }

  try {
    const admin = await verifyAdminRequest(req);
    if (admin.isAdmin === true) {
      return { allowed: true };
    }
  } catch {
    // Fail closed if admin verification throws unexpectedly.
  }

  return {
    allowed: false,
    response: NextResponse.json(
      {
        error: "Fitur AI publik dinonaktifkan sementara demi kepatuhan layanan dan kuota.",
        code: "AI_PUBLIC_DISABLED",
      },
      {
        status: 403,
        headers: { "Cache-Control": "private, no-store" },
      },
    ),
  };
}
