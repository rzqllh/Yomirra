import { NextResponse, type NextRequest } from "next/server";
import { applyRateLimitHeaders, checkRateLimit } from "@/server/lib/security/rate-limit";
import { readBoundedJson } from "@/server/lib/security/read-bounded-json";
import { mappingsSchema } from "./mappings.schema";
import { getLibraryMappings } from "./mappings.service";
import { parseDisabledSourceIdsCookie } from "@/shared/sources/discovery-source-policy";

// A private, read-only lookup. Never send saved IDs, folder names or reading progress.
export async function postMappings(request: NextRequest) {
  const limit = await checkRateLimit(request, 60, 60, false, "library-mappings");
  const reply = (data: unknown, status = 200) => applyRateLimitHeaders(
    NextResponse.json({ data }, { status, headers: { "Cache-Control": "private, no-store" } }), limit,
  );
  if (!limit.success) return reply([], 429);
  const body = await readBoundedJson(request, 160 * 1024);
  if (!body.ok) return reply([], body.status);
  const parsed = mappingsSchema.safeParse(body.data);
  if (!parsed.success) return reply([], 400);
  try {
    const disabled = parseDisabledSourceIdsCookie(request.cookies.get("yomirra-disabled-sources")?.value);
    return reply(await getLibraryMappings(parsed.data, disabled));
  } catch {
    return reply([], 503);
  }
}
