import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { resolveAlias } from "@/server/lib/search/alias-rescue";
import { activeTitleSources } from "@/server/lib/search/title-fanout";
import { getVerifiedRequestReadOptions } from "@/server/lib/sources/content-access";
import { applyRateLimitHeaders, checkRateLimit, getRateLimitIdentity } from "@/server/lib/security/rate-limit";
import { readBoundedJson } from "@/server/lib/security/read-bounded-json";

const input = z.strictObject({
  query: z.string().trim().min(1).max(200),
  sourceIds: z.array(z.string().trim().min(1).max(64)).min(1).max(64).optional(),
  trigger: z.enum(["empty", "explicit"]),
});

export async function POST(request: NextRequest) {
  const limit = await checkRateLimit(request, 10, 3600, false, "resolve-alias");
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
    const readOptions = await getVerifiedRequestReadOptions(request);
    const sourceIds = await activeTitleSources({ sourceIds: parsed.data.sourceIds }, readOptions);
    return json(await resolveAlias(parsed.data.query, getRateLimitIdentity(request), {
      sourceIds, readOptions, signal: request.signal,
    }));
  } catch {
    return json(fallback);
  }
}
