export const dynamic = "force-dynamic";
import { NextRequest, NextResponse } from "next/server";
import { ADULT_SESSION_COOKIE, createVerifiedAdultSession } from "@/server/lib/auth/admin-auth";
import {
  applyRateLimitHeaders,
  checkRateLimitPolicy,
  createRateLimitRejection,
} from "@/server/lib/security/rate-limit";

const AGE_SESSION_SECONDS = 60 * 60;

function sameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try { return new URL(origin).origin === request.nextUrl.origin; }
  catch { return false; }
}

export async function POST(request: NextRequest) {
  const rateLimit = await checkRateLimitPolicy(request, "adultSession");
  if (!rateLimit.success) {
    return createRateLimitRejection(rateLimit);
  }

  const respond = (response: NextResponse) => {
    response.headers.set("Cache-Control", "private, no-store");
    return applyRateLimitHeaders(response, rateLimit);
  };

  if (!sameOrigin(request)) {
    return respond(
      NextResponse.json({ error: { code: "CONTENT_RESTRICTED", message: "Permintaan ditolak." } }, { status: 403 }),
    );
  }
  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const session = await createVerifiedAdultSession(token);
  if (!session) {
    return respond(
      NextResponse.json({
        error: { code: "CONTENT_RESTRICTED", message: "Akun belum memiliki verifikasi usia 18+." },
      }, { status: 403 }),
    );
  }
  const response = NextResponse.json({ data: { verified: true } });
  response.cookies.set(ADULT_SESSION_COOKIE, session, {
    httpOnly: true, secure: process.env.NODE_ENV === "production",
    sameSite: "lax", path: "/", maxAge: AGE_SESSION_SECONDS,
  });
  return respond(response);
}

export async function DELETE(request: NextRequest) {
  const rateLimit = await checkRateLimitPolicy(request, "adultSession");
  if (!rateLimit.success) {
    return createRateLimitRejection(rateLimit);
  }

  const respond = (response: NextResponse) => {
    response.headers.set("Cache-Control", "private, no-store");
    return applyRateLimitHeaders(response, rateLimit);
  };

  if (!sameOrigin(request)) return respond(new NextResponse(null, { status: 403 }));
  const response = NextResponse.json({ data: { verified: false } });
  response.cookies.set(ADULT_SESSION_COOKIE, "", {
    httpOnly: true, secure: process.env.NODE_ENV === "production",
    sameSite: "lax", path: "/", maxAge: 0,
  });
  return respond(response);
}
