import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { searchPlot } from "@/server/lib/search/plot-detective";
import { activeTitleSources } from "@/server/lib/search/title-fanout";
import { getVerifiedRequestReadOptions } from "@/server/lib/sources/content-access";
import { applyRateLimitHeaders, checkRateLimit, getRateLimitIdentity } from "@/server/lib/security/rate-limit";
import { readBoundedJson } from "@/server/lib/security/read-bounded-json";

const ids = z.array(z.string().trim().min(1).max(64)).max(64);
const input = z.strictObject({
  query: z.string().trim().min(1).max(1200),
  sourceIds: ids.min(1).optional(),
  disabledSourceIds: ids.optional(),
});

export async function POST(request: NextRequest) {
  const limit = await checkRateLimit(request, 6, 3600, false, "plot-detective");
  const json = (data: unknown, status = 200) => applyRateLimitHeaders(
    NextResponse.json({ data }, { status, headers: { "Cache-Control": "private, no-store" } }), limit,
  );
  const fallback = { ok: false, fallback: true };
  if (!limit.success) return json(fallback);
  const body = await readBoundedJson(request, 8192);
  if (!body.ok) return json(fallback, body.status);
  const parsed = input.safeParse(body.data);
  if (!parsed.success || (parsed.data.sourceIds && parsed.data.disabledSourceIds)) return json(fallback, 400);
  try {
    const { query, ...scope } = parsed.data;
    const readOptions = await getVerifiedRequestReadOptions(request);
    const sourceIds = await activeTitleSources(scope, readOptions);
    return json(await searchPlot(query, getRateLimitIdentity(request), { sourceIds, readOptions, signal: request.signal }));
  } catch {
    return json(fallback);
  }
}
