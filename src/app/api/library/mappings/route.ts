import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { discoverySourceIds } from "@/server/lib/explore/reader-radar";
import { applyRateLimitHeaders, checkRateLimit } from "@/server/lib/security/rate-limit";
import { readBoundedJson } from "@/server/lib/security/read-bounded-json";
import { sourceMappingSchema } from "@/server/lib/sources/canonical-schema";
import { getCanonicalStore } from "@/server/lib/sources/canonical-store";
import { parseDisabledSourceIdsCookie } from "@/shared/sources/discovery-source-policy";

const input = z.array(z.strictObject({
  sourceId: sourceMappingSchema.shape.sourceId, mangaId: sourceMappingSchema.shape.sourceSlug,
})).min(1).max(100);

// A private, read-only lookup. Never send saved IDs, folder names or reading progress.
export async function POST(request: NextRequest) {
  const limit = await checkRateLimit(request, 60, 60, false, "library-mappings");
  const reply = (data: unknown, status = 200) => applyRateLimitHeaders(
    NextResponse.json({ data }, { status, headers: { "Cache-Control": "private, no-store" } }), limit,
  );
  if (!limit.success) return reply([], 429);
  const body = await readBoundedJson(request, 160 * 1024);
  if (!body.ok) return reply([], body.status);
  const parsed = input.safeParse(body.data);
  if (!parsed.success) return reply([], 400);
  try {
    const disabled = parseDisabledSourceIdsCookie(request.cookies.get("yomirra-disabled-sources")?.value);
    const allowed = await discoverySourceIds("all", disabled, { hideNsfw: true });
    const refs = parsed.data.filter((ref) => allowed.has(ref.sourceId))
      .map(({ sourceId, mangaId }) => ({ sourceId, sourceSlug: mangaId }));
    if (!refs.length) return reply([]);
    const rows = await getCanonicalStore().lookupMirrors(refs);
    return reply(rows.filter((row) => allowed.has(row.sourceId))
      .map(({ canonicalId, sourceId, sourceSlug }) => ({ canonicalId, sourceId, mangaId: sourceSlug })));
  } catch {
    return reply([], 503);
  }
}
