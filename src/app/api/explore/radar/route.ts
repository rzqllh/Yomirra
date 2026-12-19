import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { discoverySourceIds, loadRadarPage } from "@/server/lib/explore/reader-radar";
import { getVerifiedRequestReadOptions } from "@/server/lib/sources/content-access";
import { parseDisabledSourceIdsCookie } from "@/shared/sources/discovery-source-policy";

const filters = z.object({
  sourceId: z.string().trim().min(1).max(64),
  chips: z.array(z.string().max(80).regex(/^(mcArchetype|tone|pacing|flags):.+$/)).max(32),
  page: z.coerce.number().int().min(1).max(10000),
});

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const input = filters.safeParse({
    sourceId: params.get("source") ?? "all", chips: params.getAll("chip"), page: params.get("page") ?? 1,
  });
  const headers = { "Cache-Control": "private, no-store" };
  if (!input.success) return NextResponse.json({ error: { code: "INVALID_FILTERS" } }, { status: 400, headers });
  try {
    const options = await getVerifiedRequestReadOptions(request);
    const disabled = parseDisabledSourceIdsCookie(request.cookies.get("yomirra-disabled-sources")?.value);
    const { sourceId, chips, page } = input.data;
    const sources = await discoverySourceIds(sourceId, disabled, options);
    const data = await loadRadarPage(sources, options, chips, page, request.signal);
    return NextResponse.json({ data }, { headers });
  } catch {
    return NextResponse.json({ error: { code: "RADAR_UNAVAILABLE" } }, { status: 503, headers });
  }
}
