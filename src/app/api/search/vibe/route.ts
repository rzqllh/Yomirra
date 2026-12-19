import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { searchVibe } from "@/server/lib/search/vibe-search";
import { getVerifiedRequestReadOptions } from "@/server/lib/sources/content-access";
import { applyRateLimitHeaders, checkRateLimit, getRateLimitIdentity } from "@/server/lib/security/rate-limit";
import { readBoundedJson } from "@/server/lib/security/read-bounded-json";

const sourceIds = z.array(z.string().trim().min(1).max(64)).max(64).optional();
const input = z.strictObject({
  query: z.string().trim().min(1).max(300),
  sourceIds, disabledSourceIds: sourceIds,
});

export async function POST(request: NextRequest) {
  const limit = await checkRateLimit(request, 10, 3600, false, "search-vibe");
  const json = (data: unknown, status = 200) => applyRateLimitHeaders(
    NextResponse.json({ data }, { status, headers: { "Cache-Control": "private, no-store" } }), limit,
  );
  const fallback = { ok: false, fallback: true };
  if (!limit.success) return json(fallback);
  const body = await readBoundedJson(request, 8192);
  if (!body.ok) return json(fallback, body.status);
  const parsed = input.safeParse(body.data);
  if (!parsed.success) return json(fallback, 400);
  try {
    const { query, ...scope } = parsed.data;
    return json(await searchVibe(query, getRateLimitIdentity(request), scope, await getVerifiedRequestReadOptions(request)));
  } catch {
    return json(fallback);
  }
}
